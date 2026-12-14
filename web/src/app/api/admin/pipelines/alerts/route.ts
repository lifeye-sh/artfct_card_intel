import { NextResponse } from "next/server";
import { requireAdminApiSession } from "@/lib/auth";
import { dbQuery } from "@/lib/db";
import { listAlertEvents } from "@/lib/pipelines";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const auth = await requireAdminApiSession();
  if (!auth.ok) return auth.response;
  try {
    const { searchParams } = new URL(request.url);
    const limit = Math.min(100, Math.max(1, Number(searchParams.get("limit") ?? 25)));
    const offset = Math.max(0, Number(searchParams.get("offset") ?? 0));
    const status = (searchParams.get("status") ?? "").trim() || undefined;
    const severity = (searchParams.get("severity") ?? "").trim() || undefined;
    const res = await listAlertEvents({ status, severity, limit, offset });
    return NextResponse.json({ ok: true, ...res, limit, offset });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "读取告警列表失败" },
      { status: 500 },
    );
  }
}

export async function PATCH(request: Request) {
  const auth = await requireAdminApiSession();
  if (!auth.ok) return auth.response;
  try {
    const body = (await request.json()) as {
      alert_id?: number;
      action?: "ack" | "resolve";
    };
    const id = Number(body.alert_id);
    if (!Number.isFinite(id) || id <= 0) {
      return NextResponse.json({ ok: false, error: "缺少有效 alert_id" }, { status: 400 });
    }
    if (body.action === "ack") {
      await dbQuery(
        `
        UPDATE admin_ops.alert_events
        SET status = 'acknowledged', acknowledged_by = $2, acknowledged_at = NOW()
        WHERE alert_id = $1 AND status = 'firing'
        `,
        [id, auth.session.actor],
      );
    } else if (body.action === "resolve") {
      await dbQuery(
        `
        UPDATE admin_ops.alert_events
        SET status = 'resolved', resolved_at = NOW()
        WHERE alert_id = $1 AND status <> 'resolved'
        `,
        [id],
      );
    } else {
      return NextResponse.json({ ok: false, error: "action 仅支持 ack / resolve" }, { status: 400 });
    }
    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "更新告警状态失败" },
      { status: 400 },
    );
  }
}
