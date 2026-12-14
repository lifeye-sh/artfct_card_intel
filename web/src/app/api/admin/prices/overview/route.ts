import { NextResponse } from "next/server";
import { getCurrentAdminSession } from "@/lib/auth";
import { dbQuery, formatDbErrorMessage } from "@/lib/db";

export const runtime = "nodejs";

export async function GET() {
  const session = await getCurrentAdminSession();
  if (!session) return NextResponse.json({ ok: false, error: "未登录" }, { status: 401 });

  try {
    const [coverageRes, partnerAnonymityRes, fxRes] = await Promise.all([
      dbQuery<{
        game_code: string;
        language: string;
        total_cards: string;
        priced_cards: string;
        real_owned_cards: string;
        last_updated: string | null;
      }>(`
        SELECT
          game_code,
          language,
          COUNT(*) AS total_cards,
          COUNT(*) FILTER (WHERE reference_price_hkd IS NOT NULL AND reference_price_hkd > 0) AS priced_cards,
          COUNT(*) FILTER (WHERE data_source_mode IN ('real_owned', 'hybrid')) AS real_owned_cards,
          MAX(updated_at)::text AS last_updated
        FROM price_engine.card_price_summary
        GROUP BY game_code, language
        ORDER BY game_code, language
      `),
      dbQuery<{
        region_code: string;
        distinct_stores: string;
        valid_sales: string;
      }>(`
        SELECT
          region_code,
          COUNT(DISTINCT partner_store_id) AS distinct_stores,
          COUNT(*) FILTER (WHERE is_outlier = FALSE) AS valid_sales
        FROM price_engine.partner_store_sales
        GROUP BY region_code
        ORDER BY region_code
      `),
      dbQuery<{
        rate_date: string;
        base_currency: string;
        quote_currency: string;
        rate: string;
        source_code: string;
      }>(`
        SELECT DISTINCT ON (base_currency, quote_currency)
               rate_date::text, base_currency, quote_currency, rate::text, source_code
        FROM price_engine.fx_daily_rates
        ORDER BY base_currency, quote_currency, rate_date DESC
      `),
    ]);

    return NextResponse.json(
      {
        ok: true,
        coverage: coverageRes.rows.map((r) => ({
          gameCode: r.game_code,
          language: r.language,
          totalCards: Number(r.total_cards),
          pricedCards: Number(r.priced_cards),
          realOwnedCards: Number(r.real_owned_cards),
          lastUpdated: r.last_updated,
        })),
        partnerRegions: partnerAnonymityRes.rows.map((r) => ({
          regionCode: r.region_code,
          distinctStores: Number(r.distinct_stores),
          validSales: Number(r.valid_sales),
          meetsAnonymityThreshold: Number(r.distinct_stores) >= 2,
        })),
        fxRates: fxRes.rows.map((r) => ({
          rateDate: r.rate_date,
          baseCurrency: r.base_currency,
          quoteCurrency: r.quote_currency,
          rate: Number(r.rate),
          sourceCode: r.source_code,
        })),
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return NextResponse.json({ ok: false, error: formatDbErrorMessage(error) }, { status: 500 });
  }
}
