import { NextResponse } from "next/server";
import { getCurrentAdminSession } from "@/lib/auth";
import { listAuditLogs } from "@/lib/audit";
import { formatDbErrorMessage } from "@/lib/db";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const session = await getCurrentAdminSession();
  if (!session) {
    return NextResponse.json({ ok: false, error: "未登录" }, { status: 401 });
  }
  try {
    const { searchParams } = new URL(request.url);
    const data = await listAuditLogs({
      action: searchParams.get("action") ?? undefined,
      table: searchParams.get("table") ?? undefined,
      recordPk: searchParams.get("recordPk") ?? undefined,
      limit: Number(searchParams.get("limit") ?? 50),
      offset: Number(searchParams.get("offset") ?? 0),
    });
    return NextResponse.json(
      { ok: true, ...data },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: formatDbErrorMessage(error), items: [], total: 0 },
      { status: 500 },
    );
  }
}
