import { NextResponse } from "next/server";
import { requireAdminApiSession } from "@/lib/auth";
import { dbQuery } from "@/lib/db";
import { scrubJobRow } from "@/lib/db-ops";

export const runtime = "nodejs";

export async function GET(
  request: Request,
  context: { params: Promise<{ jobId: string }> },
) {
  const auth = await requireAdminApiSession();
  if (!auth.ok) return auth.response;

  try {
    const { jobId } = await context.params;
    const url = new URL(request.url);
    const afterSeq = Math.max(0, Number(url.searchParams.get("after_seq") ?? 0) || 0);
    const level = (url.searchParams.get("level") ?? "").trim().toUpperCase();
    const q = (url.searchParams.get("q") ?? "").trim();

    const jobRes = await dbQuery<Record<string, unknown>>(
      `
      SELECT
        job_id::text, job_type, status, trigger_source, params_json,
        progress_pct, current_stage, stage_details_json, cancel_requested,
        artifact_path, download_filename, artifact_size_bytes::text, artifact_sha256,
        remote_key, pre_restore_backup_id, qa_report_json, diff_summary_json,
        error_message, created_by, created_at::text, started_at::text,
        finished_at::text, heartbeat_at::text
      FROM admin_ops.db_ops_jobs
      WHERE job_id = $1::uuid
      `,
      [jobId],
    );
    if (!jobRes.rows[0]) {
      return NextResponse.json({ ok: false, error: "任务不存在" }, { status: 404 });
    }

    const logConds = ["job_id = $1::uuid", "seq > $2"];
    const logParams: unknown[] = [jobId, afterSeq];
    if (["INFO", "WARN", "ERROR"].includes(level)) {
      logParams.push(level);
      logConds.push(`level = $${logParams.length}`);
    }
    if (q) {
      logParams.push(`%${q}%`);
      logConds.push(`(message ILIKE $${logParams.length} OR stage ILIKE $${logParams.length})`);
    }

    const logsRes = await dbQuery<{
      log_id: string;
      seq: number;
      ts: string;
      level: string;
      stage: string;
      message: string;
      meta_json: Record<string, unknown>;
    }>(
      `
      SELECT log_id::text, seq, ts::text, level, stage, message, meta_json
      FROM admin_ops.db_ops_job_logs
      WHERE ${logConds.join(" AND ")}
      ORDER BY seq ASC
      LIMIT 500
      `,
      logParams,
    );

    const lastSeq = logsRes.rows.length > 0 ? logsRes.rows[logsRes.rows.length - 1].seq : afterSeq;
    return NextResponse.json(
      {
        ok: true,
        job: scrubJobRow(jobRes.rows[0]),
        logs: logsRes.rows,
        lastSeq,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "读取任务详情与日志失败" },
      { status: 500 },
    );
  }
}

export async function POST(
  request: Request,
  context: { params: Promise<{ jobId: string }> },
) {
  const auth = await requireAdminApiSession();
  if (!auth.ok) return auth.response;

  try {
    const { jobId } = await context.params;
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const action = String(body.action ?? "").trim();

    if (action === "cancel") {
      // If still queued, transition directly to cancelled; if running, set cancel_requested flag
      const res = await dbQuery<{ status: string; cancel_requested: boolean }>(
        `
        UPDATE admin_ops.db_ops_jobs
        SET cancel_requested = TRUE,
            status = CASE WHEN status = 'queued' THEN 'cancelled' ELSE status END,
            current_stage = CASE WHEN status = 'queued' THEN 'cancelled' ELSE current_stage END,
            finished_at = CASE WHEN status = 'queued' THEN NOW() ELSE finished_at END,
            error_message = CASE WHEN status = 'queued' THEN '已由管理员取消排队任务' ELSE error_message END,
            params_json = params_json - 'passphrase_enc'
        WHERE job_id = $1::uuid
          AND status IN ('queued', 'running')
        RETURNING status, cancel_requested
        `,
        [jobId],
      );
      if (!res.rows[0]) {
        return NextResponse.json({ ok: false, error: "任务已结束或不存在，无法取消" }, { status: 400 });
      }
      return NextResponse.json({ ok: true, ...res.rows[0] }, { status: 200 });
    }

    return NextResponse.json({ ok: false, error: `未知操作: ${action}` }, { status: 400 });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "操作任务失败" },
      { status: 500 },
    );
  }
}
