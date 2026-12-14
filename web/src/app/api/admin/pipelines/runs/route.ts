import { NextResponse } from "next/server";
import { requireAdminApiSession } from "@/lib/auth";
import { enqueuePipelineRun, listPipelineRuns } from "@/lib/pipelines";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const auth = await requireAdminApiSession();
  if (!auth.ok) return auth.response;
  try {
    const { searchParams } = new URL(request.url);
    const limit = Math.min(100, Math.max(1, Number(searchParams.get("limit") ?? 25)));
    const offset = Math.max(0, Number(searchParams.get("offset") ?? 0));
    const sourceKey = (searchParams.get("sourceKey") ?? "").trim() || undefined;
    const status = (searchParams.get("status") ?? "").trim() || undefined;
    const triggerType = (searchParams.get("triggerType") ?? "").trim() || undefined;
    const res = await listPipelineRuns({ sourceKey, status, triggerType, limit, offset });
    return NextResponse.json({ ok: true, ...res, limit, offset });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "查询运行记录失败" },
      { status: 500 },
    );
  }
}

export async function POST(request: Request) {
  const auth = await requireAdminApiSession();
  if (!auth.ok) return auth.response;
  try {
    const body = (await request.json()) as {
      source_key?: string;
      params_json?: Record<string, unknown>;
      artifact_path?: string;
      priority?: number;
    };
    const sourceKey = (body.source_key ?? "").trim();
    if (!sourceKey) {
      return NextResponse.json({ ok: false, error: "缺少 source_key" }, { status: 400 });
    }
    const runId = await enqueuePipelineRun({
      sourceKey,
      triggerType: "manual",
      triggeredBy: auth.session.actor,
      paramsJson: body.params_json ?? {},
      artifactPath: body.artifact_path ?? null,
      priority: body.priority ?? 70,
    });
    return NextResponse.json({ ok: true, run_id: runId });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "触发任务入队失败" },
      { status: 400 },
    );
  }
}
