import fs from "node:fs";
import path from "node:path";
import { NextResponse } from "next/server";
import { requireAdminApiSession } from "@/lib/auth";
import { dbQuery } from "@/lib/db";
import { assertPathInsideDbOps, runPythonDbOpsCli } from "@/lib/db-ops";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const auth = await requireAdminApiSession();
  if (!auth.ok) return auth.response;

  try {
    const url = new URL(request.url);
    const limit = Math.min(200, Math.max(1, Number(url.searchParams.get("limit") ?? 50) || 50));
    const res = await dbQuery<{
      backup_id: string;
      job_id: string | null;
      trigger_type: string;
      domains: string[];
      schema_version: string;
      pg_version: string;
      encrypted: boolean;
      includes_secrets: boolean;
      size_bytes: string;
      sha256: string;
      local_path: string | null;
      local_status: string;
      remote_driver: string | null;
      remote_bucket: string | null;
      remote_key: string | null;
      remote_status: string;
      is_pinned: boolean;
      note: string | null;
      last_verified_at: string | null;
      verify_status: string | null;
      verify_report_json: Record<string, unknown> | null;
      created_by: string;
      created_at: string;
      expires_local_at: string | null;
      expires_remote_at: string | null;
    }>(
      `
      SELECT
        backup_id, job_id::text, trigger_type, domains, schema_version, pg_version,
        encrypted, includes_secrets, size_bytes::text, sha256,
        local_path, local_status, remote_driver, remote_bucket, remote_key, remote_status,
        is_pinned, note, last_verified_at::text, verify_status, verify_report_json,
        created_by, created_at::text, expires_local_at::text, expires_remote_at::text
      FROM admin_ops.db_backup_records
      ORDER BY created_at DESC
      LIMIT $1
      `,
      [limit],
    );

    const items = res.rows.map((row) => {
      let localFileExists = false;
      if (row.local_path && row.local_status === "present") {
        try {
          const safe = assertPathInsideDbOps(row.local_path);
          localFileExists = fs.existsSync(safe);
        } catch {
          localFileExists = false;
        }
      }
      return { ...row, local_file_exists: localFileExists };
    });

    return NextResponse.json({ ok: true, items }, { status: 200, headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "读取备份台账失败" },
      { status: 500 },
    );
  }
}

export async function POST(request: Request) {
  const auth = await requireAdminApiSession();
  if (!auth.ok) return auth.response;

  try {
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const action = String(body.action ?? "").trim();

    if (action === "toggle_pin") {
      const backupId = String(body.backupId ?? "").trim();
      if (!backupId) return NextResponse.json({ ok: false, error: "缺少 backupId" }, { status: 400 });
      const res = await dbQuery<{ is_pinned: boolean }>(
        `
        UPDATE admin_ops.db_backup_records
        SET is_pinned = NOT is_pinned
        WHERE backup_id = $1
        RETURNING is_pinned
        `,
        [backupId],
      );
      if (!res.rows[0]) return NextResponse.json({ ok: false, error: "备份记录不存在" }, { status: 404 });
      return NextResponse.json({ ok: true, backupId, is_pinned: res.rows[0].is_pinned }, { status: 200 });
    }

    if (action === "delete_local") {
      const backupId = String(body.backupId ?? "").trim();
      if (!backupId) return NextResponse.json({ ok: false, error: "缺少 backupId" }, { status: 400 });
      const rowRes = await dbQuery<{ local_path: string | null; is_pinned: boolean }>(
        `SELECT local_path, is_pinned FROM admin_ops.db_backup_records WHERE backup_id = $1`,
        [backupId],
      );
      const row = rowRes.rows[0];
      if (!row) return NextResponse.json({ ok: false, error: "备份记录不存在" }, { status: 404 });
      if (row.is_pinned) {
        return NextResponse.json({ ok: false, error: "该备份已开启 Pin 永久保护，请先取消 Pin 再删除本地文件" }, { status: 400 });
      }
      if (row.local_path) {
        const safe = assertPathInsideDbOps(row.local_path);
        for (const p of [safe, `${safe}.sha256`, path.join(path.dirname(safe), `${backupId}.meta.json`)]) {
          if (fs.existsSync(p)) fs.unlinkSync(p);
        }
      }
      await dbQuery(
        `UPDATE admin_ops.db_backup_records SET local_status = 'pruned' WHERE backup_id = $1`,
        [backupId],
      );
      return NextResponse.json({ ok: true, backupId, local_status: "pruned" }, { status: 200 });
    }

    if (action === "scan_remote") {
      const res = await runPythonDbOpsCli<{ count: number; backups: unknown[] }>(["dr-list"], {
        timeoutMs: 45_000,
      });
      if (!res.ok || !res.data) {
        return NextResponse.json(
          { ok: false, error: res.stderr || res.stdout || "扫描异地私有桶失败（请先配置并测试异地存储）" },
          { status: 400 },
        );
      }
      return NextResponse.json({ ok: true, ...res.data }, { status: 200 });
    }

    return NextResponse.json({ ok: false, error: `未知操作: ${action}` }, { status: 400 });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "备份台账操作失败" },
      { status: 500 },
    );
  }
}
