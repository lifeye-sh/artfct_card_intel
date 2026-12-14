import { NextResponse } from "next/server";
import { requireAdminApiSession } from "@/lib/auth";
import { resolvePipelineDataItem } from "@/lib/pipelines";

export const runtime = "nodejs";

export async function PATCH(
  request: Request,
  context: { params: Promise<{ itemId: string }> },
) {
  const auth = await requireAdminApiSession();
  if (!auth.ok) return auth.response;
  try {
    const { itemId } = await context.params;
    const body = (await request.json()) as { resolution?: "accepted" | "rejected" };
    if (body.resolution !== "accepted" && body.resolution !== "rejected") {
      return NextResponse.json({ ok: false, error: "resolution 必须是 accepted 或 rejected" }, { status: 400 });
    }
    await resolvePipelineDataItem(Number(itemId), body.resolution, auth.session.actor);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "更新样本状态失败" },
      { status: 400 },
    );
  }
}
