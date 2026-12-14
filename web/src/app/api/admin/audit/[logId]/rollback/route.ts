import { NextResponse } from "next/server";
import { getCurrentAdminSession } from "@/lib/auth";
import { rollbackAuditLogById } from "@/lib/audit";
import { formatDbErrorMessage } from "@/lib/db";

export const runtime = "nodejs";

export async function POST(
  request: Request,
  context: { params: Promise<{ logId: string }> },
) {
  const session = await getCurrentAdminSession();
  if (!session) {
    return NextResponse.json({ ok: false, error: "未登录" }, { status: 401 });
  }

  const { logId: rawId } = await context.params;
  const logId = Number.parseInt(rawId, 10);
  if (!Number.isFinite(logId) || logId <= 0) {
    return NextResponse.json({ ok: false, error: "无效的审计日志 ID" }, { status: 400 });
  }

  const body = (await request.json().catch(() => ({}))) as { note?: string };
  try {
    const result = await rollbackAuditLogById({
      logId,
      actor: session.sub,
      note: typeof body?.note === "string" && body.note.trim() ? body.note.trim() : undefined,
    });
    return NextResponse.json({ ok: true, ...result }, { status: 200 });
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: formatDbErrorMessage(error) },
      { status: 400 },
    );
  }
}
