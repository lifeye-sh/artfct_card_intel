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
      status?: "ready_for_stage" | "failed";
      metrics?: Record<string, unknown>;
      error_message?: string;
    };

    if (body.status === "failed") {
      await dbQuery(
        `
        UPDATE admin_ops.pipeline_runs
        SET status = 'failed',
            error_message = $2,
            worker_id = NULL,
            lease_expires_at = NULL,
            finished_at = NOW()
        WHERE run_id = $1::uuid AND source_key = $3
        `,
        [runId, body.error_message ?? "外部采集端上报失败", auth.source_key],
      );
      return NextResponse.json({ ok: true, status: "failed" });
    }

    // Hand off to standalone Worker for Stages 2-6 (Stage -> Diff/Gate -> Load -> Post-Hook -> QA)
    const upd = await dbQuery(
      `
      UPDATE admin_ops.pipeline_runs
      SET status = 'queued',
          current_stage = 'stage',
          progress_pct = 20,
          worker_id = NULL,
          lease_expires_at = NULL,
          metrics_json = CASE WHEN $2::jsonb IS NOT NULL THEN metrics_json || $2::jsonb ELSE metrics_json END
      WHERE run_id = $1::uuid AND source_key = $3
      `,
      [runId, body.metrics ? JSON.stringify(body.metrics) : null, auth.source_key],
    );
    if (upd.rowCount === 0) {
      return NextResponse.json({ ok: false, error: "批次不存在或无权限" }, { status: 404 });
    }

    await dbQuery(
      `
      UPDATE admin_ops.pipeline_run_stages
      SET status = 'succeeded', finished_at = NOW()
      WHERE run_id = $1::uuid AND stage_name = 'collect'
      `,
      [runId],
    );
    await dbQuery(
      `
      INSERT INTO admin_ops.pipeline_run_logs (run_id, stage_name, level, event_code, message)
      VALUES ($1::uuid, 'collect', 'INFO', 'EXTERNAL_HANDOFF', '外部采集已完成，已移交独立 Worker 执行 Stage 2-6 校验与迁入')
      `,
      [runId],
    );

    return NextResponse.json({ ok: true, status: "queued_for_worker" });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "收尾交接失败" },
      { status: 400 },
    );
  }
}
