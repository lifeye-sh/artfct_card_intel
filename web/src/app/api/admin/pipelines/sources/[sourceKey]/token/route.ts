import { NextResponse } from "next/server";
import { requireAdminApiSession } from "@/lib/auth";
import { rotateSourceCollectorToken } from "@/lib/pipelines";

export const runtime = "nodejs";

export async function POST(
  _request: Request,
  context: { params: Promise<{ sourceKey: string }> },
) {
  const auth = await requireAdminApiSession();
  if (!auth.ok) return auth.response;
  try {
    const { sourceKey } = await context.params;
    const res = await rotateSourceCollectorToken(decodeURIComponent(sourceKey), auth.session.actor);
    return NextResponse.json({ ok: true, ...res });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "轮换外部采集令牌失败" },
      { status: 400 },
    );
  }
}
