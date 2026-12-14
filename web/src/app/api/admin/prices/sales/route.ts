import { NextResponse } from "next/server";
import { getCurrentAdminSession } from "@/lib/auth";
import { auditedUpdateRecord } from "@/lib/audit";
import { dbQuery, formatDbErrorMessage } from "@/lib/db";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const session = await getCurrentAdminSession();
  if (!session) return NextResponse.json({ ok: false, error: "未登录" }, { status: 401 });
  const { searchParams } = new URL(request.url);
  const canonicalId = (searchParams.get("canonicalId") ?? "").trim();
  const outlierOnly = searchParams.get("outlierOnly") === "1";
  const limit = Math.min(Math.max(Number(searchParams.get("limit") ?? 30), 1), 200);
  const offset = Math.max(Number(searchParams.get("offset") ?? 0), 0);

  try {
    const where: string[] = [];
    const vals: unknown[] = [];
    if (canonicalId) {
      vals.push(`%${canonicalId}%`);
      where.push(`canonical_id ILIKE $${vals.length}`);
    }
    if (outlierOnly) {
      where.push(`is_outlier = TRUE`);
    }
    const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
    const [countRes, res] = await Promise.all([
      dbQuery<{ cnt: string }>(`SELECT COUNT(*) AS cnt FROM price_engine.owned_external_sales ${whereSql}`, vals),
      dbQuery(
        `
        SELECT sale_id, canonical_id, source_platform, sold_at::text, price_original, currency,
               price_usd, ROUND(price_usd * 7.8, 2) AS price_hkd,
               condition_type, grading_company, grade, region_code, is_outlier
        FROM price_engine.owned_external_sales
        ${whereSql}
        ORDER BY sold_at DESC, sale_id DESC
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
  const body = (await request.json().catch(() => null)) as { saleId?: number; isOutlier?: boolean } | null;
  if (!body?.saleId || typeof body.isOutlier !== "boolean") {
    return NextResponse.json({ ok: false, error: "缺少 saleId 或 isOutlier" }, { status: 400 });
  }
  try {
    const res = await auditedUpdateRecord({
      actor: session.sub,
      schemaName: "price_engine",
      tableName: "owned_external_sales",
      pkValue: Number(body.saleId),
      patch: { is_outlier: body.isOutlier },
      lockFields: true,
      lockReason: "outlier_manual_review",
      note: body.isOutlier ? "标定离群异常成交（保留原金额）" : "恢复为有效成交",
    });
    return NextResponse.json({ ok: true, ...res });
  } catch (error) {
    return NextResponse.json({ ok: false, error: formatDbErrorMessage(error) }, { status: 400 });
  }
}
