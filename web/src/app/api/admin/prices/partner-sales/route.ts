import { NextResponse } from "next/server";
import { z } from "zod";
import { getCurrentAdminSession } from "@/lib/auth";
import { recordAuditLog } from "@/lib/audit";
import { dbQuery, formatDbErrorMessage, withTransaction } from "@/lib/db";

export const runtime = "nodejs";

const AddPartnerSaleSchema = z.object({
  canonicalId: z.string().min(3).max(64),
  partnerStoreId: z.string().min(2).max(64),
  soldAt: z.string().min(8),
  priceOriginal: z.number().positive(),
  currency: z.string().min(3).max(8).default("HKD"),
  conditionType: z.enum(["RAW", "GRADED"]).default("RAW"),
  rawCondition: z.string().max(32).nullable().optional(),
  gradingCompany: z.string().max(16).nullable().optional(),
  grade: z.string().max(32).nullable().optional(),
  regionCode: z.string().min(2).max(16).default("HK"),
  channel: z.string().max(32).default("quick_log"),
});

const FX_FALLBACK_TO_USD: Record<string, number> = {
  USD: 1,
  HKD: 1 / 7.8,
  JPY: 0.052 / 7.8,
  TWD: 0.24 / 7.8,
  CNY: 1.08 / 7.8,
};

export async function GET(request: Request) {
  const session = await getCurrentAdminSession();
  if (!session) return NextResponse.json({ ok: false, error: "未登录" }, { status: 401 });
  const { searchParams } = new URL(request.url);
  const storeId = (searchParams.get("storeId") ?? "").trim();
  const limit = Math.min(Math.max(Number(searchParams.get("limit") ?? 30), 1), 200);
  const offset = Math.max(Number(searchParams.get("offset") ?? 0), 0);

  try {
    const vals: unknown[] = [];
    const whereSql = storeId ? (vals.push(storeId), "WHERE ps.partner_store_id = $1") : "";
    const [countRes, res] = await Promise.all([
      dbQuery<{ cnt: string }>(`SELECT COUNT(*) AS cnt FROM price_engine.partner_store_sales ps ${whereSql}`, vals),
      dbQuery(
        `
        SELECT ps.partner_sale_id, ps.canonical_id, ps.partner_store_id, st.store_name,
               ps.channel, ps.sold_at::text, ps.price_original, ps.currency, ps.price_usd,
               ps.condition_type, ps.grading_company, ps.grade, ps.region_code, ps.is_outlier
        FROM price_engine.partner_store_sales ps
        LEFT JOIN price_engine.partner_stores st ON st.store_id = ps.partner_store_id
        ${whereSql}
        ORDER BY ps.sold_at DESC, ps.partner_sale_id DESC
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

export async function POST(request: Request) {
  const session = await getCurrentAdminSession();
  if (!session) return NextResponse.json({ ok: false, error: "未登录" }, { status: 401 });

  const parsed = AddPartnerSaleSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ ok: false, error: parsed.error.issues[0]?.message ?? "成交记录参数无效" }, { status: 400 });
  }

  try {
    const d = parsed.data;
    const ccy = d.currency.trim().toUpperCase();
    const fxToUsd = FX_FALLBACK_TO_USD[ccy] ?? 1 / 7.8;
    const priceUsd = Math.round(d.priceOriginal * fxToUsd * 10000) / 10000;

    const inserted = await withTransaction(async (client) => {
      const cardCheck = await client.query(`SELECT 1 FROM catalog.cards WHERE canonical_id = $1`, [d.canonicalId.trim()]);
      if (cardCheck.rowCount === 0) {
        throw new Error(`主卡库不存在 canonical_id=${d.canonicalId.trim()}（禁止写入孤儿成交）`);
      }
      const ins = await client.query<Record<string, unknown>>(
        `
        INSERT INTO price_engine.partner_store_sales (
          canonical_id, variant_id, partner_store_id, store_tx_ref, channel,
          sold_at, price_original, currency, fx_rate_to_usd, price_usd,
          condition_type, raw_condition, grading_company, grade, region_code,
          is_outlier, verification_tier, raw_snapshot_ref, ingested_at
        )
        VALUES ($1, NULL, $2, $3, $4, $5::timestamptz, $6, $7, $8, $9, $10, $11, $12, $13, $14, FALSE, 'partner_verified', 'admin_quick_log', NOW())
        RETURNING *
        `,
        [
          d.canonicalId.trim(),
          d.partnerStoreId.trim(),
          `ADM-${Date.now().toString(36).toUpperCase()}`,
          d.channel,
          d.soldAt,
          d.priceOriginal,
          ccy,
          fxToUsd,
          priceUsd,
          d.conditionType,
          d.rawCondition ?? (d.conditionType === "RAW" ? "NM" : null),
          d.conditionType === "GRADED" ? d.gradingCompany ?? "PSA" : null,
          d.conditionType === "GRADED" ? d.grade ?? "10" : null,
          d.regionCode.trim().toUpperCase(),
        ],
      );
      await recordAuditLog(client, {
        actor: session.sub,
        action: "create",
        schemaName: "price_engine",
        tableName: "partner_store_sales",
        recordPk: String(ins.rows[0].partner_sale_id),
        beforeJson: null,
        afterJson: ins.rows[0],
        changedFields: ["canonical_id", "price_original", "currency", "condition_type"],
        note: `合作店 ${d.partnerStoreId} 速记实单`,
      });
      return ins.rows[0];
    });

    return NextResponse.json({ ok: true, item: inserted }, { status: 201 });
  } catch (error) {
    return NextResponse.json({ ok: false, error: formatDbErrorMessage(error) }, { status: 400 });
  }
}
