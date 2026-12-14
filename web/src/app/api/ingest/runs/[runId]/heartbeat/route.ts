import { NextResponse } from "next/server";
import { dbQuery } from "@/lib/db";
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
    const body = (await request.json().catch(() => ({}))) as {
      progress_pct?: number;
      metrics?: Record<string, unknown>;
      checkpoint_json?: Record<string, unknown>;
      log_message?: string;
      log_level?: "INFO" | "WARN" | "ERROR";
    };

    const upd = await dbQuery<{ cancel_requested: boolean }>(
      `
      UPDATE admin_ops.pipeline_runs
      SET lease_expires_at = NOW() + INTERVAL '180 seconds',
          progress_pct = COALESCE($2, progress_pct),
          metrics_json = CASE WHEN $3::jsonb IS NOT NULL THEN metrics_json || $3::jsonb ELSE metrics_json END,
          checkpoint_json = CASE WHEN $4::jsonb IS NOT NULL THEN checkpoint_json || $4::jsonb ELSE checkpoint_json END
      WHERE run_id = $1::uuid AND source_key = $5
      RETURNING cancel_requested
      `,
      [
        runId,
        body.progress_pct != null ? Math.min(95, Math.max(0, Number(body.progress_pct))) : null,
        body.metrics ? JSON.stringify(body.metrics) : null,
        body.checkpoint_json ? JSON.stringify(body.checkpoint_json) : null,
        auth.source_key,
      ],
    );
    if (upd.rowCount === 0) {
      return NextResponse.json({ ok: false, error: "批次不存在或无权限" }, { status: 404 });
    }

    if (body.log_message?.trim()) {
      await dbQuery(
        `
        INSERT INTO admin_ops.pipeline_run_logs (run_id, stage_name, level, event_code, message)
        VALUES ($1::uuid, 'collect', $2, 'EXTERNAL_HEARTBEAT', $3)
        `,
        [runId, body.log_level ?? "INFO", body.log_message.trim().slice(0, 1000)],
      );
    }

    return NextResponse.json({
      ok: true,
      cancel_requested: Boolean(upd.rows[0]?.cancel_requested),
    });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "上报心跳失败" },
      { status: 400 },
    );
  }
}
