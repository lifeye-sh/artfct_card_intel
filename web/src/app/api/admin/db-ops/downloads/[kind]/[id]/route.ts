import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { NextResponse } from "next/server";
import { requireAdminApiSession } from "@/lib/auth";
import { dbQuery } from "@/lib/db";
import { assertPathInsideDbOps, resolveDbOpsDir, runPythonDbOpsCli } from "@/lib/db-ops";

export const runtime = "nodejs";

function streamFileResponse(
  filePath: string,
  downloadName: string,
  contentType: string,
  sha256?: string | null,
): NextResponse {
  const safePath = assertPathInsideDbOps(filePath);
  if (!fs.existsSync(safePath) || !fs.statSync(safePath).isFile()) {
    return NextResponse.json({ ok: false, error: "文件不存在或已被清理" }, { status: 404 });
  }
  const stat = fs.statSync(safePath);
  const nodeStream = fs.createReadStream(safePath);
  const webStream = Readable.toWeb(nodeStream) as unknown as ReadableStream;
  const headers = new Headers({
    "Content-Type": contentType,
    "Content-Length": String(stat.size),
    "Content-Disposition": `attachment; filename="${encodeURIComponent(downloadName)}"`,
    "Cache-Control": "no-store",
  });
  if (sha256) {
    headers.set("X-Content-SHA256", sha256);
  }
  return new NextResponse(webStream, { status: 200, headers });
}

export async function GET(
  _request: Request,
  context: { params: Promise<{ kind: string; id: string }> },
) {
  const auth = await requireAdminApiSession();
  if (!auth.ok) return auth.response;

  try {
    const { kind, id } = await context.params;
    const cleanId = decodeURIComponent(id || "").trim();
    if (!cleanId) {
      return NextResponse.json({ ok: false, error: "缺少下载标识 id" }, { status: 400 });
    }

    if (kind === "job-log") {
      const [jobRes, logsRes] = await Promise.all([
        dbQuery<{ job_type: string; status: string; created_at: string }>(
          `SELECT job_type, status, created_at::text FROM admin_ops.db_ops_jobs WHERE job_id = $1::uuid`,
          [cleanId],
        ),
        dbQuery<{ seq: number; ts: string; level: string; stage: string; message: string }>(
          `
          SELECT seq, ts::text, level, stage, message
          FROM admin_ops.db_ops_job_logs
          WHERE job_id = $1::uuid
          ORDER BY seq ASC
          `,
          [cleanId],
        ),
      ]);
      const job = jobRes.rows[0];
      if (!job) return NextResponse.json({ ok: false, error: "任务不存在" }, { status: 404 });

      const header = `# ARTFCT Card-Intel DB Ops Log\n# job_id=${cleanId}\n# job_type=${job.job_type}\n# status=${job.status}\n# created_at=${job.created_at}\n\n`;
      const body =
        header +
        logsRes.rows.map((l) => `[${l.ts}] [#${l.seq}] [${l.level}] [${l.stage}] ${l.message}`).join("\n") +
        "\n";
      const buf = Buffer.from(body, "utf8");
      return new NextResponse(buf, {
        status: 200,
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "Content-Length": String(buf.length),
          "Content-Disposition": `attachment; filename="dbops_${job.job_type}_${cleanId.slice(0, 8)}.log"`,
          "Cache-Control": "no-store",
        },
      });
    }

    if (kind === "job-artifact") {
      const jobRes = await dbQuery<{
        artifact_path: string | null;
        download_filename: string | null;
        artifact_sha256: string | null;
      }>(
        `
        SELECT artifact_path, download_filename, artifact_sha256
        FROM admin_ops.db_ops_jobs
        WHERE job_id = $1::uuid
        `,
        [cleanId],
      );
      const row = jobRes.rows[0];
      if (!row || !row.artifact_path) {
        return NextResponse.json({ ok: false, error: "该任务没有可下载的产出文件" }, { status: 404 });
      }
      const fname = row.download_filename || path.basename(row.artifact_path);
      const ctype = fname.endsWith(".csv")
        ? "text/csv; charset=utf-8"
        : fname.endsWith(".jsonl")
          ? "application/x-ndjson; charset=utf-8"
          : "application/octet-stream";
      return streamFileResponse(row.artifact_path, fname, ctype, row.artifact_sha256);
    }

    if (kind === "backup" || kind === "backup-sha256" || kind === "backup-meta") {
      const bRes = await dbQuery<{
        backup_id: string;
        local_path: string | null;
        local_status: string;
        remote_key: string | null;
        remote_status: string;
        sha256: string;
      }>(
        `
        SELECT backup_id, local_path, local_status, remote_key, remote_status, sha256
        FROM admin_ops.db_backup_records
        WHERE backup_id = $1
        `,
        [cleanId],
      );
      const row = bRes.rows[0];
      if (!row) return NextResponse.json({ ok: false, error: "备份记录不存在" }, { status: 404 });

      let localPath = row.local_path ? assertPathInsideDbOps(row.local_path) : "";
      if (!localPath || !fs.existsSync(localPath)) {
        // Transparent backend proxy fetch from off-site private bucket (never exposes AK/SK to browser!)
        if (row.remote_status === "uploaded" && row.remote_key) {
          const dl = await runPythonDbOpsCli<{ local_path: string }>(
            ["dr-download", "--backup-id", row.backup_id, "--remote-key", row.remote_key],
            { timeoutMs: 180_000 },
          );
          if (!dl.ok || !dl.data?.local_path) {
            return NextResponse.json(
              { ok: false, error: dl.stderr || "从异地桶中转拉取备份文件失败" },
              { status: 502 },
            );
          }
          localPath = assertPathInsideDbOps(dl.data.local_path);
        } else {
          return NextResponse.json({ ok: false, error: "本地备份文件已清理且无可用异地副本" }, { status: 404 });
        }
      }

      if (kind === "backup") {
        return streamFileResponse(localPath, path.basename(localPath), "application/octet-stream", row.sha256);
      }
      if (kind === "backup-sha256") {
        const shaFile = `${localPath}.sha256`;
        if (fs.existsSync(shaFile)) {
          return streamFileResponse(shaFile, path.basename(shaFile), "text/plain; charset=utf-8");
        }
        const content = `${row.sha256}  ${path.basename(localPath)}\n`;
        return new NextResponse(content, {
          status: 200,
          headers: {
            "Content-Type": "text/plain; charset=utf-8",
            "Content-Disposition": `attachment; filename="${path.basename(localPath)}.sha256"`,
            "Cache-Control": "no-store",
          },
        });
      }
      const metaFile = path.join(path.dirname(localPath), `${row.backup_id}.meta.json`);
      return streamFileResponse(metaFile, `${row.backup_id}.meta.json`, "application/json; charset=utf-8");
    }

    if (kind === "remote-backup") {
      // Download any off-site recovery point by backup_id (even on a fresh host with empty local ledger)
      const cacheDir = path.join(resolveDbOpsDir(), "backups");
      const dl = await runPythonDbOpsCli<{ local_path: string; sha256: string }>(
        ["dr-download", "--backup-id", cleanId, "--out", cacheDir],
        { timeoutMs: 180_000 },
      );
      if (!dl.ok || !dl.data?.local_path) {
        return NextResponse.json(
          { ok: false, error: dl.stderr || "从异地私有桶拉取备份包失败" },
          { status: 502 },
        );
      }
      return streamFileResponse(
        dl.data.local_path,
        path.basename(dl.data.local_path),
        "application/octet-stream",
        dl.data.sha256,
      );
    }

    return NextResponse.json({ ok: false, error: `不支持的下载类型: ${kind}` }, { status: 400 });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "下载失败" },
      { status: 500 },
    );
  }
}
