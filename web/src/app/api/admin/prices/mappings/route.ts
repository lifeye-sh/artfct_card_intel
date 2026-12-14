import { NextResponse } from "next/server";
import { getCurrentAdminSession } from "@/lib/auth";
import { auditedUpdateRecord } from "@/lib/audit";
import { dbQuery, formatDbErrorMessage } from "@/lib/db";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const session = await getCurrentAdminSession();
  if (!session) return NextResponse.json({ ok: false, error: "未登录" }, { status: 401 });
  const { searchParams } = new URL(request.url);
  const q = (searchParams.get("q") ?? "").trim();
  const status = (searchParams.get("status") ?? "").trim();
  const limit = Math.min(Math.max(Number(searchParams.get("limit") ?? 30), 1), 200);
  const offset = Math.max(Number(searchParams.get("offset") ?? 0), 0);

  try {
    const where: string[] = [];
    const vals: unknown[] = [];
    if (q) {
      vals.push(`%${q}%`);
      const p = `$${vals.length}`;
      where.push(`(canonical_id ILIKE ${p} OR external_item_id ILIKE ${p})`);
    }
    if (status) {
      vals.push(status);
      where.push(`review_status = $${vals.length}`);
    }
    const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
    const [countRes, res] = await Promise.all([
      dbQuery<{ cnt: string }>(`SELECT COUNT(*) AS cnt FROM price_engine.external_card_mappings ${whereSql}`, vals),
      dbQuery(
        `
        SELECT mapping_id, canonical_id, source_platform, external_item_id,
               language_code, condition_scope, grading_company, grade,
               match_confidence, review_status, refresh_tier, last_synced_at::text
        FROM price_engine.external_card_mappings
        ${whereSql}
        ORDER BY refresh_tier ASC, mapping_id DESC
        LIMIT $${vals.length + 1} OFFSET $${vals.length + 2}
        `,
        [...vals, limit, offset],
      ),
    ]);
    return NextResponse.json(
      { ok: true, total: Number(countRes.rows[0]?.cnt ?? 0), items: res.rows },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return NextResponse.json({ ok: false, error: formatDbErrorMessage(error), total: 0, items: [] }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  const session = await getCurrentAdminSession();
  if (!session) return NextResponse.json({ ok: false, error: "未登录" }, { status: 401 });
  const body = (await request.json().catch(() => null)) as { mappingId?: number; patch?: Record<string, unknown> } | null;
  if (!body?.mappingId || !body.patch) {
    return NextResponse.json({ ok: false, error: "缺少 mappingId 或 patch" }, { status: 400 });
  }
  try {
    const res = await auditedUpdateRecord({
      actor: session.sub,
      schemaName: "price_engine",
      tableName: "external_card_mappings",
      pkValue: Number(body.mappingId),
      patch: body.patch,
      lockFields: true,
      lockReason: "external_mapping_review",
    });
    return NextResponse.json({ ok: true, ...res });
  } catch (error) {
    return NextResponse.json({ ok: false, error: formatDbErrorMessage(error) }, { status: 400 });
  }
}
