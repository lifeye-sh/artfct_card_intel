import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { NextResponse } from "next/server";
import { dbQuery } from "@/lib/db";
import { getCardIntelServiceRoot } from "@/lib/migration-runner";
import { verifyCollectorToken } from "@/lib/pipelines";

export const runtime = "nodejs";

export async function POST(
  request: Request,
  context: { params: Promise<{ runId: string }> },
) {
  const auth = await verifyCollectorToken(request.headers.get("x-collector-token"));
  if (!auth) {
    return NextResponse.json({ ok: false, error: "无效或缺失 X-Collector-Token" }, { status: 401 });
  }

  try {
    const { runId } = await context.params;
    const contentType = request.headers.get("content-type") ?? "";
    let filename = "delta.json";
    let buffer: Buffer;

    if (contentType.includes("multipart/form-data")) {
      const fd = await request.formData();
      const file = fd.get("file");
      if (!(file instanceof File)) {
        return NextResponse.json({ ok: false, error: "multipart 请求缺少 file 字段" }, { status: 400 });
      }
      filename = path.basename(file.name).replace(/[^a-zA-Z0-9._-]/g, "_") || "delta.json";
      buffer = Buffer.from(await file.arrayBuffer());
    } else {
      const text = await request.text();
      if (!text.trim()) {
        return NextResponse.json({ ok: false, error: "产物内容不能为空" }, { status: 400 });
      }
      filename = contentType.includes("ndjson") ? "delta.jsonl" : "delta.json";
      buffer = Buffer.from(text, "utf8");
    }

    const sha256 = crypto.createHash("sha256").update(buffer).digest("hex");
    const expectedSha = request.headers.get("x-artifact-sha256")?.trim().toLowerCase();
    if (expectedSha && expectedSha !== sha256) {
      return NextResponse.json({ ok: false, error: "SHA-256 校验不匹配" }, { status: 400 });
    }

    const stageDir = path.join(getCardIntelServiceRoot(), ".staging", runId);
    await fs.mkdir(stageDir, { recursive: true });
    const fullPath = path.join(stageDir, filename);
    await fs.writeFile(fullPath, buffer);

    const upd = await dbQuery(
      `
      UPDATE admin_ops.pipeline_runs
      SET artifact_path = $2,
          artifact_sha256 = $3
      WHERE run_id = $1::uuid AND source_key = $4
      `,
      [runId, fullPath, sha256, auth.source_key],
    );
    if (upd.rowCount === 0) {
      return NextResponse.json({ ok: false, error: "批次不存在或无权限" }, { status: 404 });
    }

    await dbQuery(
      `
      INSERT INTO admin_ops.pipeline_run_logs (run_id, stage_name, level, event_code, message)
      VALUES ($1::uuid, 'collect', 'INFO', 'ARTIFACT_UPLOADED', $2)
      `,
      [runId, `已接收外部产物 ${filename}（${(buffer.byteLength / 1024).toFixed(1)} KB, sha256=${sha256.slice(0, 12)}）`],
    );

    return NextResponse.json({
      ok: true,
      artifact_path: fullPath,
      sha256,
      bytes: buffer.byteLength,
    });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "上传增量产物失败" },
      { status: 400 },
    );
  }
}
