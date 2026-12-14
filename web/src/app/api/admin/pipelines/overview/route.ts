import { NextResponse } from "next/server";
import { requireAdminApiSession } from "@/lib/auth";
import { getPipelinesOverview } from "@/lib/pipelines";

export const runtime = "nodejs";

export async function GET() {
  const auth = await requireAdminApiSession();
  if (!auth.ok) return auth.response;
  try {
    const data = await getPipelinesOverview();
    return NextResponse.json({ ok: true, ...data });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "读取采集管线态势失败" },
      { status: 500 },
    );
  }
}
