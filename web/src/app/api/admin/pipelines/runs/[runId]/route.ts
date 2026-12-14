import { NextResponse } from "next/server";
import { requireAdminApiSession } from "@/lib/auth";
import {
  approvePipelineRun,
  cancelPipelineRun,
  getPipelineRunDetail,
  rejectPipelineRun,
  retryPipelineRunFromCheckpoint,
  rollbackPipelineRun,
} from "@/lib/pipelines";

export const runtime = "nodejs";

export async function GET(
  request: Request,
  context: { params: Promise<{ runId: string }> },
) {
  const auth = await requireAdminApiSession();
  if (!auth.ok) return auth.response;
  try {
    const { runId } = await context.params;
    const { searchParams } = new URL(request.url);
    const level = (searchParams.get("level") ?? "").trim().toUpperCase() || undefined;
    const detail = await getPipelineRunDetail(runId, level);
    if (!detail) {
      return NextResponse.json({ ok: false, error: "未找到对应运行批次" }, { status: 404 });
    }
    return NextResponse.json({ ok: true, ...detail });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "读取运行详情失败" },
      { status: 500 },
    );
  }
}

export async function POST(
  request: Request,
  context: { params: Promise<{ runId: string }> },
) {
  const auth = await requireAdminApiSession();
  if (!auth.ok) return auth.response;
  try {
    const { runId } = await context.params;
    const body = (await request.json()) as {
      action?: "approve" | "reject" | "cancel" | "retry" | "rollback";
      force_override_locked?: boolean;
      note?: string;
    };
    const action = body.action;
    if (action === "approve") {
      const res = await approvePipelineRun(runId, auth.session.actor, Boolean(body.force_override_locked));
      return NextResponse.json({ ok: true, action, result: res });
    }
    if (action === "reject") {
      await rejectPipelineRun(runId, auth.session.actor, body.note);
      return NextResponse.json({ ok: true, action });
    }
    if (action === "cancel") {
      const res = await cancelPipelineRun(runId, auth.session.actor);
      return NextResponse.json({ ok: true, action, result: res });
    }
    if (action === "retry") {
      const newRunId = await retryPipelineRunFromCheckpoint(runId, auth.session.actor);
      return NextResponse.json({ ok: true, action, new_run_id: newRunId });
    }
    if (action === "rollback") {
      const summary = await rollbackPipelineRun(runId, auth.session.actor);
      return NextResponse.json({ ok: true, action, summary });
    }
    return NextResponse.json({ ok: false, error: "不支持的操作类型" }, { status: 400 });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "执行批次动作失败" },
      { status: 400 },
    );
  }
}
