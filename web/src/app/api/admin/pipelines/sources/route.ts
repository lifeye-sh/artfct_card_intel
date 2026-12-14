import { NextResponse } from "next/server";
import { requireAdminApiSession } from "@/lib/auth";
import { getPipelinesOverview, updatePipelineSource } from "@/lib/pipelines";

export const runtime = "nodejs";

export async function GET() {
  const auth = await requireAdminApiSession();
  if (!auth.ok) return auth.response;
  try {
    const data = await getPipelinesOverview();
    return NextResponse.json({ ok: true, items: data.sources });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "读取数据源列表失败" },
      { status: 500 },
    );
  }
}

export async function PATCH(request: Request) {
  const auth = await requireAdminApiSession();
  if (!auth.ok) return auth.response;
  try {
    const body = (await request.json()) as {
      source_key?: string;
      schedule_enabled?: boolean;
      schedule_type?: string;
      run_time_hhmm?: string | null;
      interval_minutes?: number | null;
      timezone?: string;
      gate_policy?: string;
      rate_limit_rpm?: number;
      sla_freshness_hours?: number;
      breaker_config_json?: Record<string, unknown>;
      source_config_json?: Record<string, unknown>;
      reset_circuit?: boolean;
      reset_checkpoint?: boolean;
    };
    const sourceKey = (body.source_key ?? "").trim();
    if (!sourceKey) {
      return NextResponse.json({ ok: false, error: "缺少 source_key" }, { status: 400 });
    }
    await updatePipelineSource(sourceKey, body, auth.session.actor);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "更新数据源配置失败" },
      { status: 400 },
    );
  }
}
