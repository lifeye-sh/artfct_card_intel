import { NextResponse } from "next/server";
import { requireAdminApiSession } from "@/lib/auth";
import { getCardLineage } from "@/lib/pipelines";

export const runtime = "nodejs";

export async function GET(
  _request: Request,
  context: { params: Promise<{ canonicalId: string }> },
) {
  const auth = await requireAdminApiSession();
  if (!auth.ok) return auth.response;
  try {
    const { canonicalId } = await context.params;
    const data = await getCardLineage(decodeURIComponent(canonicalId));
    return NextResponse.json({ ok: true, ...data });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "查询单卡数据血缘失败" },
      { status: 500 },
    );
  }
}
