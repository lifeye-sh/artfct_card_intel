import { NextResponse } from "next/server";
import { getCurrentAdminSession } from "@/lib/auth";
import { auditedUpdateRecord } from "@/lib/audit";
import { dbQuery, formatDbErrorMessage } from "@/lib/db";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const session = await getCurrentAdminSession();
  if (!session) return NextResponse.json({ ok: false, error: "未登录" }, { status: 401 });
  const { searchParams } = new URL(request.url);
  const status = (searchParams.get("status") ?? "").trim();
  const limit = Math.min(Math.max(Number(searchParams.get("limit") ?? 30), 1), 200);
  const offset = Math.max(Number(searchParams.get("offset") ?? 0), 0);

  try {
    const vals: unknown[] = [];
    const whereSql = status ? (vals.push(status), "WHERE status = $1") : "";
    const [countRes, queueRes, quotaRes] = await Promise.all([
      dbQuery<{ cnt: string }>(`SELECT COUNT(*) AS cnt FROM grading_intel.psa_refresh_queue ${whereSql}`, vals),
      dbQuery(
        `
        SELECT queue_id, canonical_id, cert_number, psa_spec_id,
               priority_score, status, source_hint, last_error, last_refreshed_at::text, updated_at::text
        FROM grading_intel.psa_refresh_queue
        ${whereSql}
        ORDER BY priority_score DESC, queue_id ASC
        LIMIT $${vals.length + 1} OFFSET $${vals.length + 2}
        `,
        [...vals, limit, offset],
      ),
      dbQuery(`
        SELECT ledger_id, provider, quota_date_utc::text, calls_used, daily_limit, updated_at::text
        FROM grading_intel.api_quota_ledger
        ORDER BY quota_date_utc DESC
        LIMIT 14
      `),
    ]);
    return NextResponse.json(
      { ok: true, total: Number(countRes.rows[0]?.cnt ?? 0), queue: queueRes.rows, quotas: quotaRes.rows },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return NextResponse.json({ ok: false, error: formatDbErrorMessage(error), total: 0, queue: [], quotas: [] }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  const session = await getCurrentAdminSession();
  if (!session) return NextResponse.json({ ok: false, error: "未登录" }, { status: 401 });
  const body = (await request.json().catch(() => null)) as { queueId?: number; patch?: Record<string, unknown> } | null;
  if (!body?.queueId || !body.patch) {
    return NextResponse.json({ ok: false, error: "缺少 queueId 或 patch" }, { status: 400 });
  }
  try {
    const res = await auditedUpdateRecord({
      actor: session.sub,
      schemaName: "grading_intel",
      tableName: "psa_refresh_queue",
      pkValue: Number(body.queueId),
      patch: body.patch,
      lockFields: false,
    });
    return NextResponse.json({ ok: true, ...res });
  } catch (error) {
    return NextResponse.json({ ok: false, error: formatDbErrorMessage(error) }, { status: 400 });
  }
}
