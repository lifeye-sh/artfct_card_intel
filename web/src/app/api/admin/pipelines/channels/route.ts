import { NextResponse } from "next/server";
import { requireAdminApiSession } from "@/lib/auth";
import { dbQuery } from "@/lib/db";
import { listAlertChannels, testAlertChannel } from "@/lib/pipelines";

export const runtime = "nodejs";

export async function GET() {
  const auth = await requireAdminApiSession();
  if (!auth.ok) return auth.response;
  try {
    const items = await listAlertChannels();
    return NextResponse.json({ ok: true, items });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "读取告警通道失败" },
      { status: 500 },
    );
  }
}

export async function POST(request: Request) {
  const auth = await requireAdminApiSession();
  if (!auth.ok) return auth.response;
  try {
    const body = (await request.json()) as {
      action?: "create" | "test";
      channel_id?: number;
      name?: string;
      channel_type?: string;
      endpoint_url?: string;
      signing_secret?: string;
      min_severity?: string;
      cooldown_minutes?: number;
      notify_on_resolve?: boolean;
      enabled?: boolean;
    };

    if (body.action === "test") {
      const cid = Number(body.channel_id);
      if (!Number.isFinite(cid) || cid <= 0) {
        return NextResponse.json({ ok: false, error: "缺少有效 channel_id" }, { status: 400 });
      }
      const res = await testAlertChannel(cid);
      return NextResponse.json({ ok: res.ok, message: res.message, test_result: res });
    }

    const name = (body.name ?? "").trim();
    const url = (body.endpoint_url ?? "").trim();
    if (!name || !url || !/^https?:\/\//i.test(url)) {
      return NextResponse.json({ ok: false, error: "请填写通道名称和合法的 http(s) Webhook URL" }, { status: 400 });
    }
    const res = await dbQuery<{ channel_id: number }>(
      `
      INSERT INTO admin_ops.alert_channels (
        name, channel_type, endpoint_url, signing_secret,
        min_severity, cooldown_minutes, notify_on_resolve, enabled, updated_by
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
      RETURNING channel_id
      `,
      [
        name,
        body.channel_type ?? "custom_webhook",
        url,
        body.signing_secret?.trim() || null,
        body.min_severity ?? "P1",
        Math.max(0, Number(body.cooldown_minutes ?? 60)),
        body.notify_on_resolve !== false,
        body.enabled !== false,
        auth.session.actor,
      ],
    );
    return NextResponse.json({ ok: true, channel_id: res.rows[0]?.channel_id });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "操作告警通道失败" },
      { status: 400 },
    );
  }
}

export async function PATCH(request: Request) {
  const auth = await requireAdminApiSession();
  if (!auth.ok) return auth.response;
  try {
    const body = (await request.json()) as {
      channel_id?: number;
      enabled?: boolean;
      min_severity?: string;
      cooldown_minutes?: number;
      notify_on_resolve?: boolean;
    };
    const cid = Number(body.channel_id);
    if (!Number.isFinite(cid) || cid <= 0) {
      return NextResponse.json({ ok: false, error: "缺少 channel_id" }, { status: 400 });
    }
    await dbQuery(
      `
      UPDATE admin_ops.alert_channels
      SET enabled = COALESCE($2, enabled),
          min_severity = COALESCE($3, min_severity),
          cooldown_minutes = COALESCE($4, cooldown_minutes),
          notify_on_resolve = COALESCE($5, notify_on_resolve),
          updated_by = $6,
          updated_at = NOW()
      WHERE channel_id = $1
      `,
      [
        cid,
        body.enabled ?? null,
        body.min_severity ?? null,
        body.cooldown_minutes ?? null,
        body.notify_on_resolve ?? null,
        auth.session.actor,
      ],
    );
    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "更新告警通道失败" },
      { status: 400 },
    );
  }
}

export async function DELETE(request: Request) {
  const auth = await requireAdminApiSession();
  if (!auth.ok) return auth.response;
  try {
    const { searchParams } = new URL(request.url);
    const cid = Number(searchParams.get("channelId"));
    if (!Number.isFinite(cid) || cid <= 0) {
      return NextResponse.json({ ok: false, error: "缺少 channelId" }, { status: 400 });
    }
    await dbQuery(`DELETE FROM admin_ops.alert_channels WHERE channel_id = $1`, [cid]);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "删除告警通道失败" },
      { status: 400 },
    );
  }
}
