import { NextResponse } from "next/server";
import { dbQuery, formatDbErrorMessage } from "@/lib/db";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  let cardId = (searchParams.get("cardId") ?? "").trim();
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
        clauses.push(`(LOWER(c.card_number) = LOWER($${vals.length}) OR LTRIM(SPLIT_PART(c.card_number, '/', 1), '0') = LTRIM($${vals.length}, '0'))`);
      }
      if (nameParam) {
        vals.push(`%${nameParam}%`);
        const p = `$${vals.length}`;
        clauses.push(`(COALESCE(c.name_tc,'') ILIKE ${p} OR COALESCE(c.name_en,'') ILIKE ${p} OR COALESCE(c.name_jp,'') ILIKE ${p})`);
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

    const rawNm = row.raw_nm_hkd != null ? Number(row.raw_nm_hkd) : null;
    const psa10 = row.psa10_hkd != null ? Number(row.psa10_hkd) : null;
    const psa9 = row.psa9_hkd != null ? Number(row.psa9_hkd) : null;
    const refPrice = row.reference_price_hkd != null ? Number(row.reference_price_hkd) : null;

    let selectedPrice: number | null = refPrice;
    let selectedConditionType: string | null = rawNm != null ? "RAW" : "GRADED";
    let selectedGrader: string | null = null;
    let selectedGrade: string | null = null;

    if (condition === "RAW") {
      selectedPrice = rawNm;
      selectedConditionType = "RAW";
    } else if (grader === "PSA" && grade === "10") {
      selectedPrice = psa10;
      selectedConditionType = "GRADED";
      selectedGrader = "PSA";
      selectedGrade = "10";
    } else if (grader === "PSA" && grade === "9") {
      selectedPrice = psa9;
      selectedConditionType = "GRADED";
      selectedGrader = "PSA";
      selectedGrade = "9";
    }

    return NextResponse.json(
      {
        available: selectedPrice != null,
        cardId,
        canonical_id: cardId,
        priceHKD: selectedPrice,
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
        real_market_summary: {
          has_real_engine_data: row.data_source_mode === "real_owned" || row.data_source_mode === "hybrid",
          provenance_label: row.provenance_label ?? null,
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
