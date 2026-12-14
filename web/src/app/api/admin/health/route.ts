import { NextResponse } from "next/server";
import { getCurrentAdminSession } from "@/lib/auth";
import { getDataHealthSnapshot } from "@/lib/health";

export const runtime = "nodejs";

export async function GET() {
  const session = await getCurrentAdminSession();
  if (!session) {
    return NextResponse.json({ ok: false, error: "未登录" }, { status: 401 });
  }
  const snapshot = await getDataHealthSnapshot();
  return NextResponse.json(
    { ok: true, snapshot },
    { status: 200, headers: { "Cache-Control": "no-store" } },
  );
}
