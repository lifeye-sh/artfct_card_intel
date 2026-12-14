import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { dbQuery } from "@/lib/db";
import { verifyCollectorToken } from "@/lib/pipelines";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const token = request.headers.get("x-collector-token");
  const auth = await verifyCollectorToken(token);
  if (!auth) {
    return NextResponse.json(
      { ok: false, error: "无效或缺失 X-Collector-Token" },
      { status: 401 },
    );
  }

  try {
    const body = (await request.json().catch(() => ({}))) as {
      source_key?: string;
      collector_id?: string;
      params_json?: Record<string, unknown>;
      checkpoint_json?: Record<string, unknown>;
    };
    const sourceKey = (body.source_key ?? auth.source_key).trim();
    if (sourceKey !== auth.source_key) {
      return NextResponse.json(
        { ok: false, error: "令牌仅授权操作其绑定的数据源" },
        { status: 403 },
      );
    }

    const runId = crypto.randomUUID();
    const actor = (body.collector_id ?? `external:${sourceKey}`).slice(0, 120);
    await dbQuery(
      `
      INSERT INTO admin_ops.pipeline_runs (
        run_id, source_key, trigger_type, triggered_by,
        status, current_stage, worker_id, lease_expires_at,
        params_json, checkpoint_json, started_at
      )
      VALUES (
        $1::uuid, $2, 'external_push', $3,
        'running', 'collect', $3, NOW() + INTERVAL '180 seconds',
        $4::jsonb, $5::jsonb, NOW()
      )
      `,
      [
        runId,
        sourceKey,
        actor,
        JSON.stringify(body.params_json ?? {}),
        JSON.stringify(body.checkpoint_json ?? {}),
      ],
    );
    await dbQuery(
      `
      INSERT INTO admin_ops.pipeline_run_stages (run_id, stage_name, status, started_at)
      VALUES ($1::uuid, 'collect', 'running', NOW())
      ON CONFLICT (run_id, stage_name) DO NOTHING
      `,
      [runId],
    );
    await dbQuery(
      `
      INSERT INTO admin_ops.pipeline_run_logs (run_id, stage_name, level, event_code, message)
      VALUES ($1::uuid, 'collect', 'INFO', 'EXTERNAL_REGISTERED', $2)
      `,
      [runId, `外部采集器 ${actor} 已注册启动批次 ${runId.slice(0, 8)}`],
    );

    return NextResponse.json({ ok: true, run_id: runId, source_key: sourceKey });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "注册外部批次失败" },
      { status: 400 },
    );
  }
}
