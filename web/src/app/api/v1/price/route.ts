import { NextResponse } from "next/server";
import { dbQuery, formatDbErrorMessage } from "@/lib/db";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  let cardId = (searchParams.get("cardId") ?? "").trim();
  const variantId = (searchParams.get("variantId") ?? "").trim();
  const setParam = (searchParams.get("set") ?? "").trim();
  const numberParam = (searchParams.get("number") ?? "").trim();
  const nameParam = (searchParams.get("name") ?? "").trim();
  const condition = (searchParams.get("condition") ?? "").trim().toUpperCase();
  const grader = (searchParams.get("grader") ?? "").trim().toUpperCase();
  const grade = (searchParams.get("grade") ?? "").trim();

  try {
    if (!cardId && (setParam || numberParam || nameParam)) {
      const clauses: string[] = [];
      const vals: unknown[] = [];
      if (setParam) {
        vals.push(setParam);
        clauses.push(`(c.set_id = $${vals.length} OR LOWER(c.set_code) = LOWER($${vals.length}))`);
      }
      if (numberParam) {
        vals.push(numberParam.replace(/^#/, ""));
        clauses.push(
          `(LOWER(c.card_number) = LOWER($${vals.length}) OR LTRIM(SPLIT_PART(c.card_number, '/', 1), '0') = LTRIM($${vals.length}, '0'))`,
        );
      }
      if (nameParam) {
        vals.push(`%${nameParam}%`);
        const p = `$${vals.length}`;
        clauses.push(
          `(COALESCE(c.name_tc,'') ILIKE ${p} OR COALESCE(c.name_en,'') ILIKE ${p} OR COALESCE(c.name_jp,'') ILIKE ${p})`,
        );
      }
      if (clauses.length > 0) {
        const lookup = await dbQuery<{ canonical_id: string }>(
          `SELECT c.canonical_id FROM catalog.cards c WHERE ${clauses.join(" AND ")} LIMIT 1`,
          vals,
        );
        cardId = lookup.rows[0]?.canonical_id ?? "";
      }
    }

    if (!cardId) {
      return NextResponse.json(
        {
          available: false,
          cardId: null,
          canonical_id: null,
          priceHKD: null,
          freshnessStatus: null,
          verifiedFreshToday: false,
          currencySource: null,
          rawPrice: null,
          conditionType: null,
          priceType: null,
          grader: null,
          grade: null,
          marketRegion: null,
          updatedAt: null,
          provider: null,
          source: "unavailable",
        },
        { status: 200 },
      );
    }

    const res = await dbQuery<Record<string, unknown>>(
      `SELECT * FROM price_engine.card_price_summary WHERE canonical_id = $1`,
      [cardId],
    );
    const row = res.rows[0];
    if (!row) {
      return NextResponse.json(
        {
          available: false,
          cardId,
          canonical_id: cardId,
          priceHKD: null,
          freshnessStatus: null,
          verifiedFreshToday: false,
          currencySource: null,
          rawPrice: null,
          conditionType: null,
          priceType: null,
          grader: null,
          grade: null,
          marketRegion: null,
          updatedAt: null,
          provider: null,
          source: "unavailable",
          prices: { raw_nm_hkd: null, psa10_hkd: null, psa9_hkd: null },
          real_market_summary: { has_real_engine_data: false, provenance_label: null },
        },
        { status: 200 },
      );
    }

    const freshnessStatus = (row.freshness_status as "fresh" | "stale" | null) ?? null;
    const isSummaryFresh = freshnessStatus === "fresh" || (freshnessStatus === null && row.reference_price_hkd != null);

    const rawNm = isSummaryFresh && row.raw_nm_hkd != null ? Number(row.raw_nm_hkd) : null;
    const psa10 = isSummaryFresh && row.psa10_hkd != null ? Number(row.psa10_hkd) : null;
    const psa9 = isSummaryFresh && row.psa9_hkd != null ? Number(row.psa9_hkd) : null;
    const refPrice = isSummaryFresh && row.reference_price_hkd != null ? Number(row.reference_price_hkd) : null;

    // P0 Price Redline: NEVER initialize selectedPrice to refPrice (PSA 10) when a specific tier is queried!
    let selectedPrice: number | null = null;
    let selectedConditionType: string | null = null;
    let selectedGrader: string | null = null;
    let selectedGrade: string | null = null;
    let selectedAsOfDate: string | null = row.as_of_date ? String(row.as_of_date).slice(0, 10) : null;

    const queryExactFreshRollup = async (
      targetCondition: "RAW" | "GRADED",
      targetGrader: string,
      targetGrade: string,
    ): Promise<{ priceHkd: number; priceDate: string } | null> => {
      const exactRes = await dbQuery<{ price_hkd: string; price_date: string }>(
        `
        SELECT
          ROUND(r.median_price * CASE UPPER(r.currency)
            WHEN 'HKD' THEN 1 WHEN 'JPY' THEN 0.052 WHEN 'TWD' THEN 0.24 WHEN 'CNY' THEN 1.08
            WHEN 'EUR' THEN 8.45 WHEN 'GBP' THEN 9.85 ELSE 7.8 END, 2) AS price_hkd,
          r.price_date::text AS price_date
        FROM price_engine.daily_price_rollups r
        WHERE r.canonical_id = $1
          AND COALESCE(r.variant_id, '') = $2
          AND UPPER(r.condition_type) = $3
          AND UPPER(COALESCE(r.grading_company, '')) = $4
          AND UPPER(COALESCE(r.grade, '')) = $5
          AND r.median_price > 0
          AND r.price_date >= (CURRENT_DATE - INTERVAL '30 days')::date
          AND (
            r.source_type IN ('artfct_platform', 'external_live', 'external_chart')
            OR (r.source_type = 'partner_store_index' AND COALESCE(r.contributing_stores_count, 0) >= 2)
          )
        ORDER BY r.price_date DESC, r.sales_volume DESC
        LIMIT 1
        `,
        [cardId, variantId, targetCondition, targetGrader, targetGrade.toUpperCase()],
      );
      const hit = exactRes.rows[0];
      if (!hit || hit.price_hkd == null) return null;
      const num = Number(hit.price_hkd);
      return Number.isFinite(num) && num > 0 ? { priceHkd: num, priceDate: hit.price_date.slice(0, 10) } : null;
    };

    const hasExplicitTierFilter = Boolean(condition || grader || grade || variantId);

    if (!hasExplicitTierFilter) {
      selectedPrice = refPrice;
      selectedConditionType = psa10 != null || psa9 != null ? "GRADED" : rawNm != null ? "RAW" : null;
      selectedGrader = psa10 != null || psa9 != null ? "PSA" : null;
      selectedGrade = psa10 != null ? "10" : psa9 != null ? "9" : null;
    } else if (condition === "RAW" && !grader && !grade) {
      if (variantId) {
        const hit = await queryExactFreshRollup("RAW", "", "");
        selectedPrice = hit?.priceHkd ?? null;
        selectedAsOfDate = hit?.priceDate ?? selectedAsOfDate;
      } else {
        selectedPrice = rawNm;
      }
      selectedConditionType = "RAW";
    } else if (grader && grade) {
      selectedConditionType = "GRADED";
      selectedGrader = grader;
      selectedGrade = grade;
      if (!variantId && grader === "PSA" && /^10(?:\.0)?$/.test(grade)) {
        selectedPrice = psa10;
      } else if (!variantId && grader === "PSA" && /^9(?:\.0)?$/.test(grade)) {
        selectedPrice = psa9;
      } else {
        const hit = await queryExactFreshRollup("GRADED", grader, grade);
        selectedPrice = hit?.priceHkd ?? null;
        selectedAsOfDate = hit?.priceDate ?? null;
      }
    } else {
      // Partial / ambiguous graded request (e.g. grader without score, or condition=GRADED without grader+grade)
      // Strictly refuse cross-tier fallback!
      selectedPrice = null;
      selectedConditionType = condition || (grader ? "GRADED" : null);
      selectedGrader = grader || null;
      selectedGrade = grade || null;
    }

    return NextResponse.json(
      {
        available: selectedPrice != null,
        cardId,
        canonical_id: cardId,
        variantId: variantId || null,
        priceHKD: selectedPrice,
        freshnessStatus: selectedPrice != null ? "fresh" : freshnessStatus,
        verifiedFreshToday: selectedPrice != null,
        asOfDate: selectedAsOfDate,
        currencySource: "HKD",
        rawPrice: selectedPrice,
        conditionType: selectedConditionType,
        priceType: "market",
        grader: selectedGrader,
        grade: selectedGrade,
        marketRegion: "HK",
        updatedAt: row.updated_at ? String(row.updated_at) : null,
        provider: (row.provenance_label as string | null) ?? "card-intel-pg",
        source: "postgresql",
        prices: {
          raw_nm_hkd: rawNm,
          psa10_hkd: psa10,
          psa9_hkd: psa9,
        },
        stalePrices:
          freshnessStatus === "stale"
            ? {
                raw_nm_hkd: row.stale_raw_nm_hkd != null ? Number(row.stale_raw_nm_hkd) : null,
                psa10_hkd: row.stale_psa10_hkd != null ? Number(row.stale_psa10_hkd) : null,
                psa9_hkd: row.stale_psa9_hkd != null ? Number(row.stale_psa9_hkd) : null,
                as_of_date: row.stale_as_of_date ? String(row.stale_as_of_date).slice(0, 10) : null,
              }
            : null,
        real_market_summary: {
          has_real_engine_data: row.data_source_mode === "real_owned" || row.data_source_mode === "hybrid",
          provenance_label: row.provenance_label ?? null,
          freshness_status: freshnessStatus,
        },
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return NextResponse.json(
      { available: false, cardId: cardId || null, source: "unavailable", error: formatDbErrorMessage(error) },
      { status: 200 },
    );
  }
}
