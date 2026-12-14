import "server-only";
import { dbQuery } from "./db";
import {
  buildTimeframeWindows,
  buildV1ImageProxyUrl,
  calculateAgencyGradingEv,
  extractCharacterBaseName,
  gameCodeToBrandLabel,
  isPlaceholderTcTitle,
  langCodeToDisplayLabel,
  mapReleaseGroupToUiCategory,
  matchesCharacterBoundary,
  normalizeGameCodeInput,
  normalizeLangCodeInput,
  normalizeLanguageCodeHint,
  orderCatalogSets,
  pickLocalizedCardName,
  rankAndDedupeRelatedCards,
  SEVEN_GRADING_AGENCIES,
  type CatalogSortKey,
  type ChartSeriesPoint,
  type GradingAgencyCode,
  type GradingEvEvaluation,
  type RealTimeframeKey,
  type UiLocale,
  type UiSetCategory,
} from "./catalog-v1-core";

export interface V1SetItem {
  id: string;
  code: string;
  label: string;
  name: string;
  nameTc: string | null;
  nameJp: string | null;
  nameEn: string | null;
  nameSc: string | null;
  originalName: string | null;
  brand: string;
  gameCode: string;
  language: string;
  langCode: string;
  languageLabel: string;
  seriesEra: string | null;
  seriesEraLabel: string | null;
  releaseGroup: string | null;
  setCategory: UiSetCategory;
  coverImagePath: string | null;
  coverImageUrl: string | null;
  coverType: "pack" | "card-art" | null;
  symbolImagePath: string | null;
  symbolImageUrl: string | null;
  flagshipPriority: number;
  localImageCount: number;
  pricedCardCount: number;
  printedTotal: number | null;
  maxCardNumber: number | null;
  cardCount: number;
  releaseYear: number | null;
  releaseDate: string | null;
  lockedFields?: string[];
}

export interface V1CardItem {
  cardId: string;
  canonicalId: string;
  setId: string;
  setCode: string;
  setLabel: string;
  gameCode: string;
  language: string;
  langCode: string;
  number: string;
  cardNumber: string;
  sortNumber: number | null;
  name: string;
  nameEn: string | null;
  nameJp: string | null;
  nameTc: string | null;
  nameSc: string | null;
  namesByLocale: { "zh-HK": string; en: string; ja: string; "zh-CN": string };
  hkLegacyNames: string[];
  rarity: string | null;
  cardType: string | null;
  illustrator: string | null;
  releaseYear: string | null;
  imagePath: string | null;
  imageUrl: string | null;
  rawPriceHKD: number | null;
  gradedPriceHKD: number | null;
  gradedLabel: string | null;
  referencePriceHKD: number | null;
  referenceCondition: string | null;
  freshnessStatus?: "fresh" | "stale" | null;
  asOfDate?: string | null;
  dataSourceMode: string | null;
  provenanceLabel: string | null;
  matchedAlias?: string | null;
  catalogOrigin: "OFFICIAL_CATALOG";
  source: "postgresql";
  lockedFields?: string[];
}

export interface V1SealedBoxContentItem {
  contentId: string;
  slotType: "PROMO_CARD" | "BOOSTER_PACK" | "DECK" | "ACCESSORY";
  cardCanonicalId: string | null;
  cardNumberHint: string | null;
  label: string;
  labelTc: string;
  labelSc: string;
  labelEn: string;
  labelJp: string | null;
  quantity: number;
  cardImageUrl: string | null;
}

export interface V1SealedProductItem {
  sealedId: string;
  sealedCanonicalId: string;
  gameCode: string;
  brand: string;
  language: string;
  langCode: string;
  languageLabel: string;
  productCategory: "SPECIAL_BOX" | "BOOSTER_BOX" | "ETB_UPC" | "DECK_GIFT_SET" | "BLISTER_COLLECTION";
  setId: string | null;
  setCode: string;
  seriesEra: string;
  name: string;
  nameTc: string;
  nameSc: string;
  nameEn: string;
  nameJp: string | null;
  releaseDate: string | null;
  releaseYear: number;
  msrpCurrency: string | null;
  msrpAmount: number | null;
  packsCount: number | null;
  promoCardsCount: number;
  shrinkWrapStandard: string;
  imagePath: string | null;
  imageUrl: string | null;
  marketPriceHKD: number | null;
  low30dHKD: number | null;
  high30dHKD: number | null;
  priceDate: string | null;
  priceTrack: "verified_market_snapshot" | "msrp_reference" | null;
  freshnessStatus: "fresh" | "stale" | null;
  barcodes: string[];
  contents: V1SealedBoxContentItem[];
  catalogOrigin: string;
  source: "postgresql";
  lockedFields?: string[];
}

function cleanTcSetTitle(rawTc: string | null | undefined): string | null {
  if (!rawTc || !rawTc.trim()) return null;
  const trimmed = rawTc.trim();
  if (isPlaceholderTcTitle(trimmed)) return null;
  return trimmed;
}

export async function queryV1Sets(params: {
  brand?: string;
  lang?: string;
  includeEmpty?: boolean;
  includeAdminMeta?: boolean;
}) {
  const where: string[] = [];
  const values: unknown[] = [];

  const normBrand = normalizeGameCodeInput(params.brand);
  const normLang = normalizeLangCodeInput(params.lang);

  if (normBrand) {
    values.push(normBrand);
    where.push(`s.game_code = $${values.length}`);
  }
  if (normLang) {
    values.push(normLang);
    where.push(`s.language = $${values.length}`);
  }
  if (!params.includeEmpty) {
    where.push(`s.card_count > 0`);
  }

  const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
  const [setsRes, erasRes, locksRes] = await Promise.all([
    dbQuery<Record<string, unknown>>(
      `
      SELECT s.set_id, s.game_code, s.language, s.set_code, s.series_era,
             s.set_name_primary, s.set_name_jp, s.set_name_en, s.set_name_sc, s.set_name_tc,
             s.release_date::text AS release_date, s.release_year, s.printed_total,
             s.max_card_number, s.card_count, s.release_group, s.cover_image_path,
             s.cover_type, s.symbol_image_path, s.flagship_priority,
             s.local_image_count, s.priced_card_count
      FROM catalog.sets s
      ${whereSql}
      ORDER BY s.flagship_priority DESC, s.release_date DESC NULLS LAST, s.set_code ASC
      `,
      values,
    ),
    dbQuery<{ game_code: string; era_key: string; display_en: string; display_tc: string; display_order: number }>(
      `
      SELECT game_code, era_key, display_en, display_tc, display_order
      FROM catalog.taxonomy_series_eras
      ORDER BY game_code, display_order ASC
      `,
    ),
    params.includeAdminMeta
      ? dbQuery<{ record_pk: string; field_name: string }>(
          `SELECT record_pk, field_name FROM admin_ops.manual_overrides WHERE schema_name = 'catalog' AND table_name = 'sets'`,
        )
      : Promise.resolve({ rows: [] as Array<{ record_pk: string; field_name: string }> }),
  ]);

  const locksBySet = new Map<string, string[]>();
  for (const row of locksRes.rows) {
    const arr = locksBySet.get(row.record_pk) ?? [];
    arr.push(row.field_name);
    locksBySet.set(row.record_pk, arr);
  }

  const eraMeta = new Map<string, { displayTc: string; displayOrder: number }>();
  for (const e of erasRes.rows) {
    if (!normBrand || e.game_code.toUpperCase() === normBrand) {
      eraMeta.set(e.display_en, { displayTc: e.display_tc, displayOrder: e.display_order });
      eraMeta.set(e.era_key, { displayTc: e.display_tc, displayOrder: e.display_order });
    }
  }

  const items: V1SetItem[] = setsRes.rows.map((r) => {
    const setId = String(r.set_id);
    const cleanTc = cleanTcSetTitle(r.set_name_tc as string | null);
    const namePrimary =
      (r.set_name_primary as string | null) ??
      (r.set_name_en as string | null) ??
      (r.set_name_jp as string | null) ??
      String(r.set_code);
    const langCode = String(r.language);
    const displayName =
      langCode === "EN"
        ? ((r.set_name_en as string | null) ?? namePrimary)
        : (cleanTc ?? namePrimary);
    const coverPath = (r.cover_image_path as string | null) ?? null;
    const symbolPath = (r.symbol_image_path as string | null) ?? null;
    const gameCode = String(r.game_code);
    const seriesEra = (r.series_era as string | null) ?? null;
    return {
      id: setId,
      code: String(r.set_code),
      label: `${String(r.set_code)} · ${displayName}`,
      name: displayName,
      nameTc: cleanTc,
      nameJp: (r.set_name_jp as string | null) ?? null,
      nameEn: (r.set_name_en as string | null) ?? null,
      nameSc: (r.set_name_sc as string | null) ?? null,
      originalName: namePrimary,
      brand: gameCodeToBrandLabel(gameCode),
      gameCode,
      language: langCode,
      langCode,
      languageLabel: langCodeToDisplayLabel(langCode),
      seriesEra,
      seriesEraLabel: seriesEra ? (eraMeta.get(seriesEra)?.displayTc ?? seriesEra) : null,
      releaseGroup: (r.release_group as string | null) ?? null,
      setCategory: mapReleaseGroupToUiCategory(r.release_group as string | null),
      coverImagePath: coverPath,
      coverImageUrl: buildV1ImageProxyUrl(coverPath),
      coverType: (r.cover_type as "pack" | "card-art" | null) ?? (coverPath ? "pack" : null),
      symbolImagePath: symbolPath,
      symbolImageUrl: buildV1ImageProxyUrl(symbolPath),
      flagshipPriority: Number(r.flagship_priority ?? 0),
      localImageCount: Number(r.local_image_count ?? 0),
      pricedCardCount: Number(r.priced_card_count ?? 0),
      printedTotal: r.printed_total != null ? Number(r.printed_total) : null,
      maxCardNumber: r.max_card_number != null ? Number(r.max_card_number) : null,
      cardCount: Number(r.card_count ?? 0),
      releaseYear: r.release_year != null ? Number(r.release_year) : null,
      releaseDate: (r.release_date as string | null) ?? null,
      ...(params.includeAdminMeta ? { lockedFields: locksBySet.get(setId) ?? [] } : {}),
    };
  });

  const ordered = orderCatalogSets(items);

  const eraCounts = new Map<string, number>();
  for (const s of ordered) {
    const key = s.seriesEra || "Other";
    eraCounts.set(key, (eraCounts.get(key) ?? 0) + 1);
  }
  const eras = [...eraCounts.entries()]
    .map(([id, count]) => ({
      id,
      label: eraMeta.get(id)?.displayTc ?? id,
      count,
      order: eraMeta.get(id)?.displayOrder ?? 999,
    }))
    .sort((a, b) => a.order - b.order || b.count - a.count)
    .map(({ id, label, count }) => ({ id, label, count }));

  return {
    dbAvailable: true,
    source: "postgresql",
    sets: ordered,
    eras,
  };
}

export async function queryV1Cards(params: {
  setId?: string;
  cardId?: string;
  brand?: string;
  lang?: string;
  number?: string;
  rarities?: string[];
  q?: string;
  missingImageOnly?: boolean;
  sort?: CatalogSortKey;
  uiLang?: UiLocale;
  limit?: number;
  offset?: number;
  includeAdminMeta?: boolean;
}) {
  const uiLang: UiLocale = params.uiLang ?? "zh-HK";
  const where: string[] = [];
  const values: unknown[] = [];

  if (params.cardId?.trim()) {
    values.push(params.cardId.trim());
    where.push(`c.canonical_id = $${values.length}`);
  }
  if (params.setId?.trim()) {
    values.push(params.setId.trim());
    where.push(`(c.set_id = $${values.length} OR LOWER(c.set_code) = LOWER($${values.length}))`);
  }
  const normBrand = normalizeGameCodeInput(params.brand);
  if (normBrand) {
    values.push(normBrand);
    where.push(`c.game_code = $${values.length}`);
  }
  const normLang = normalizeLangCodeInput(params.lang);
  if (normLang) {
    values.push(normLang);
    where.push(`c.language = $${values.length}`);
  }
  if (params.number?.trim()) {
    const cleanNum = params.number.trim().replace(/^#/, "");
    values.push(cleanNum);
    const exactP = `$${values.length}`;
    values.push(`${cleanNum}/%`);
    const prefixP = `$${values.length}`;
    where.push(
      `(LOWER(c.card_number) = LOWER(${exactP}) OR LOWER(c.card_number) LIKE LOWER(${prefixP}) OR LTRIM(SPLIT_PART(c.card_number, '/', 1), '0') = LTRIM(${exactP}, '0'))`,
    );
  }
  if (params.rarities && params.rarities.length > 0) {
    values.push(params.rarities);
    where.push(`c.rarity = ANY($${values.length}::text[])`);
  }
  if (params.missingImageOnly) {
    where.push(`(c.image_path IS NULL OR c.image_path = '')`);
  }
  if (params.q?.trim()) {
    values.push(`%${params.q.trim()}%`);
    const p = `$${values.length}`;
    where.push(
      `(c.canonical_id ILIKE ${p} OR c.card_number ILIKE ${p} OR COALESCE(c.name_tc,'') ILIKE ${p} OR COALESCE(c.name_sc,'') ILIKE ${p} OR COALESCE(c.name_jp,'') ILIKE ${p} OR COALESCE(c.name_en,'') ILIKE ${p})`,
    );
  }

  const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
  const limit = Math.min(Math.max(params.limit ?? 120, 1), 300);
  const offset = Math.max(params.offset ?? 0, 0);

  const sortKey: CatalogSortKey = params.sort ?? "price_desc";
  let orderSql = "cps.reference_price_hkd DESC NULLS LAST, c.sort_number ASC NULLS LAST, c.card_number ASC";
  if (sortKey === "price_asc") {
    orderSql = "cps.reference_price_hkd ASC NULLS LAST, c.sort_number ASC NULLS LAST, c.card_number ASC";
  } else if (sortKey === "number") {
    orderSql = "c.sort_number ASC NULLS LAST, c.card_number ASC, c.canonical_id ASC";
  }

  const [countRes, rowsRes, raritiesRes] = await Promise.all([
    dbQuery<{ cnt: string }>(`SELECT COUNT(*) AS cnt FROM catalog.cards c ${whereSql}`, values),
    dbQuery<Record<string, unknown>>(
      `
      SELECT c.canonical_id, c.set_id, c.set_code, c.game_code, c.language,
             c.card_number, c.sort_number, c.name_jp, c.name_en, c.name_sc, c.name_tc,
             c.rarity, c.card_type, c.illustrator, c.image_path,
             s.set_name_primary, s.set_name_tc, s.release_year,
             cps.raw_nm_hkd, cps.primary_graded_hkd, cps.primary_graded_label,
             cps.reference_price_hkd, cps.freshness_status, cps.as_of_date::text AS as_of_date,
             cps.data_source_mode, cps.provenance_label
      FROM catalog.cards c
      LEFT JOIN catalog.sets s ON s.set_id = c.set_id
      LEFT JOIN price_engine.card_price_summary cps ON cps.canonical_id = c.canonical_id
      ${whereSql}
      ORDER BY ${orderSql}
      LIMIT $${values.length + 1} OFFSET $${values.length + 2}
      `,
      [...values, limit, offset],
    ),
    params.setId?.trim()
      ? dbQuery<{ rarity: string }>(
          `SELECT DISTINCT rarity FROM catalog.cards WHERE (set_id = $1 OR LOWER(set_code) = LOWER($1)) AND rarity IS NOT NULL AND rarity <> '' ORDER BY rarity ASC`,
          [params.setId.trim()],
        )
      : Promise.resolve({ rows: [] as Array<{ rarity: string }> }),
  ]);

  const cids = rowsRes.rows.map((r) => String(r.canonical_id));
  const locksByCard = new Map<string, string[]>();
  if (params.includeAdminMeta && cids.length > 0) {
    const lockRes = await dbQuery<{ record_pk: string; field_name: string }>(
      `
      SELECT record_pk, field_name FROM admin_ops.manual_overrides
      WHERE schema_name = 'catalog' AND table_name = 'cards' AND record_pk = ANY($1::text[])
      `,
      [cids],
    );
    for (const row of lockRes.rows) {
      const arr = locksByCard.get(row.record_pk) ?? [];
      arr.push(row.field_name);
      locksByCard.set(row.record_pk, arr);
    }
  }

  const cards: V1CardItem[] = rowsRes.rows.map((r) => {
    const cid = String(r.canonical_id);
    const names = {
      nameTc: (r.name_tc as string | null) ?? null,
      nameSc: (r.name_sc as string | null) ?? null,
      nameEn: (r.name_en as string | null) ?? null,
      nameJp: (r.name_jp as string | null) ?? null,
    };
    const imgPath = (r.image_path as string | null) ?? null;
    const setCode = String(r.set_code ?? "");
    const setName =
      cleanTcSetTitle(r.set_name_tc as string | null) ??
      (r.set_name_primary as string | null) ??
      setCode;
    const cardNumber = String(r.card_number ?? "");
    const langCode = String(r.language);
    const rawPriceHKD = r.raw_nm_hkd != null ? Number(r.raw_nm_hkd) : null;
    const gradedPriceHKD = r.primary_graded_hkd != null ? Number(r.primary_graded_hkd) : null;
    const gradedLabel = (r.primary_graded_label as string | null) ?? (gradedPriceHKD != null ? "PSA 10" : null);
    return {
      cardId: cid,
      canonicalId: cid,
      setId: String(r.set_id),
      setCode,
      setLabel: setCode ? `${setCode} · ${setName}` : setName,
      gameCode: String(r.game_code),
      language: langCode,
      langCode,
      number: cardNumber,
      cardNumber,
      sortNumber: r.sort_number != null ? Number(r.sort_number) : null,
      name: pickLocalizedCardName(names, uiLang),
      ...names,
      namesByLocale: {
        "zh-HK": pickLocalizedCardName(names, "zh-HK"),
        en: pickLocalizedCardName(names, "en"),
        ja: pickLocalizedCardName(names, "ja"),
        "zh-CN": pickLocalizedCardName(names, "zh-CN"),
      },
      hkLegacyNames: [],
      rarity: (r.rarity as string | null) ?? null,
      cardType: (r.card_type as string | null) ?? null,
      illustrator: (r.illustrator as string | null) ?? null,
      releaseYear: r.release_year != null ? String(r.release_year) : null,
      imagePath: imgPath,
      imageUrl: buildV1ImageProxyUrl(imgPath),
      rawPriceHKD,
      gradedPriceHKD,
      gradedLabel,
      referencePriceHKD: r.reference_price_hkd != null ? Number(r.reference_price_hkd) : null,
      referenceCondition: rawPriceHKD != null ? "RAW" : gradedPriceHKD != null ? gradedLabel : null,
      freshnessStatus: (r.freshness_status as "fresh" | "stale" | null) ?? null,
      asOfDate: (r.as_of_date as string | null) ?? null,
      dataSourceMode: (r.data_source_mode as string | null) ?? null,
      provenanceLabel: (r.provenance_label as string | null) ?? null,
      catalogOrigin: "OFFICIAL_CATALOG",
      source: "postgresql",
      ...(params.includeAdminMeta ? { lockedFields: locksByCard.get(cid) ?? [] } : {}),
    };
  });

  return {
    dbAvailable: true,
    source: "postgresql",
    totalCount: Number(countRes.rows[0]?.cnt ?? 0),
    availableRarities: raritiesRes.rows.map((r) => r.rarity),
    cards,
  };
}

export async function queryV1Search(params: {
  q: string;
  brand?: string;
  lang?: string;
  uiLang?: UiLocale;
  limit?: number;
  raw?: boolean;
}) {
  const rawQuery = params.q.trim();
  const uiLang: UiLocale = params.uiLang ?? "zh-HK";
  const limit = Math.min(Math.max(params.limit ?? 24, 1), 60);

  if (!rawQuery) {
    return {
      dbAvailable: true,
      query: "",
      source: "postgresql",
      matchedAlias: null,
      didYouMean: null,
      didYouMeanConfidence: null as "high" | "medium" | "low" | null,
      didYouMeanCandidates: [] as Array<{ query: string; confidence: string; score: number }>,
      exactMatchCount: 0,
      autoCorrected: false,
      results: [] as V1CardItem[],
    };
  }

  const slangRes = params.raw
    ? { rows: [] as Array<{ slang_id: string; display_hint: string | null; canonical_name: string; slang_terms: string[]; canonical_ids: string[]; target_queries: string[] }> }
    : await dbQuery<{
        slang_id: string;
        display_hint: string | null;
        canonical_name: string;
        slang_terms: string[];
        canonical_ids: string[];
        target_queries: string[];
      }>(
        `
        SELECT slang_id, display_hint, canonical_name, slang_terms, canonical_ids, target_queries
        FROM catalog.community_slang_entries
        WHERE is_active = TRUE
          AND (
            EXISTS (SELECT 1 FROM unnest(slang_terms) t WHERE LOWER(t) = LOWER($1) OR t ILIKE $2)
            OR LOWER(COALESCE(display_hint, '')) = LOWER($1)
          )
        LIMIT 5
        `,
        [rawQuery, `%${rawQuery}%`],
      );

  let matchedAlias: string | null = null;
  const prioritizedCids: string[] = [];
  const expandedTerms: string[] = [rawQuery];

  for (const s of slangRes.rows) {
    if (!matchedAlias) {
      matchedAlias =
        s.slang_terms.find((t) => t.toLowerCase().includes(rawQuery.toLowerCase())) ??
        s.display_hint ??
        s.canonical_name;
    }
    for (const cid of s.canonical_ids ?? []) {
      if (cid && !prioritizedCids.includes(cid)) prioritizedCids.push(cid);
    }
    for (const tq of s.target_queries ?? []) {
      if (tq && !expandedTerms.includes(tq)) expandedTerms.push(tq);
    }
  }

  const filterClauses: string[] = [];
  const vals: unknown[] = [];
  const normBrand = normalizeGameCodeInput(params.brand);
  const normLang = normalizeLangCodeInput(params.lang);
  if (normBrand) {
    vals.push(normBrand);
    filterClauses.push(`c.game_code = $${vals.length}`);
  }
  if (normLang) {
    vals.push(normLang);
    filterClauses.push(`c.language = $${vals.length}`);
  }

  const orClauses: string[] = [];
  if (prioritizedCids.length > 0) {
    vals.push(prioritizedCids);
    orClauses.push(`c.canonical_id = ANY($${vals.length}::text[])`);
  }
  for (const term of expandedTerms.slice(0, 3)) {
    vals.push(`%${term}%`);
    const p = `$${vals.length}`;
    orClauses.push(
      `(c.canonical_id ILIKE ${p} OR c.card_number ILIKE ${p} OR COALESCE(c.name_tc,'') ILIKE ${p} OR COALESCE(c.name_sc,'') ILIKE ${p} OR COALESCE(c.name_jp,'') ILIKE ${p} OR COALESCE(c.name_en,'') ILIKE ${p})`,
    );
  }
  vals.push(rawQuery.toLowerCase());
  const normParam = `$${vals.length}`;
  orClauses.push(
    `EXISTS (SELECT 1 FROM catalog.search_aliases a WHERE a.canonical_id = c.canonical_id AND a.alias_norm LIKE '%' || ${normParam} || '%')`,
  );

  const whereParts = [`(${orClauses.join(" OR ")})`, ...filterClauses];
  vals.push(prioritizedCids);
  const prioParam = `$${vals.length}`;
  vals.push(limit);
  const limitParam = `$${vals.length}`;

  const res = await dbQuery<Record<string, unknown>>(
    `
    SELECT c.canonical_id, c.set_id, c.set_code, c.game_code, c.language,
           c.card_number, c.sort_number, c.name_jp, c.name_en, c.name_sc, c.name_tc,
           c.rarity, c.card_type, c.illustrator, c.image_path,
           s.set_name_primary, s.set_name_tc, s.release_year,
           cps.raw_nm_hkd, cps.primary_graded_hkd, cps.primary_graded_label,
           cps.reference_price_hkd, cps.freshness_status, cps.as_of_date::text AS as_of_date,
           cps.data_source_mode, cps.provenance_label
    FROM catalog.cards c
    LEFT JOIN catalog.sets s ON s.set_id = c.set_id
    LEFT JOIN price_engine.card_price_summary cps ON cps.canonical_id = c.canonical_id
    WHERE ${whereParts.join(" AND ")}
    ORDER BY
      CASE WHEN c.canonical_id = ANY(${prioParam}::text[]) THEN 0 ELSE 1 END ASC,
      cps.reference_price_hkd DESC NULLS LAST,
      c.language_priority_rank ASC,
      c.canonical_id ASC
    LIMIT ${limitParam}
    `,
    vals,
  );

  let didYouMean: string | null = null;
  let didYouMeanConfidence: "high" | "medium" | "low" | null = null;
  const didYouMeanCandidates: Array<{ query: string; confidence: string; score: number }> = [];
  if (res.rows.length === 0) {
    const fuzzyRes = await dbQuery<{ suggestion: string; sim: number }>(
      `
      SELECT alias_text AS suggestion, similarity(alias_norm, LOWER($1))::float AS sim
      FROM catalog.search_aliases
      WHERE similarity(alias_norm, LOWER($1)) > 0.32
      ORDER BY sim DESC
      LIMIT 3
      `,
      [rawQuery],
    ).catch(() => ({ rows: [] as Array<{ suggestion: string; sim: number }> }));
    for (const f of fuzzyRes.rows) {
      const conf = f.sim >= 0.7 ? "high" : f.sim >= 0.5 ? "medium" : "low";
      didYouMeanCandidates.push({
        query: f.suggestion,
        confidence: conf,
        score: Math.round(f.sim * 100) / 100,
      });
    }
    if (didYouMeanCandidates.length > 0) {
      didYouMean = didYouMeanCandidates[0].query;
      didYouMeanConfidence = didYouMeanCandidates[0].confidence as "high" | "medium" | "low";
    }
  }

  const results: V1CardItem[] = res.rows.map((r) => {
    const cid = String(r.canonical_id);
    const names = {
      nameTc: (r.name_tc as string | null) ?? null,
      nameSc: (r.name_sc as string | null) ?? null,
      nameEn: (r.name_en as string | null) ?? null,
      nameJp: (r.name_jp as string | null) ?? null,
    };
    const imgPath = (r.image_path as string | null) ?? null;
    const setCode = String(r.set_code ?? "");
    const setName =
      cleanTcSetTitle(r.set_name_tc as string | null) ??
      (r.set_name_primary as string | null) ??
      setCode;
    const cardNumber = String(r.card_number ?? "");
    const langCode = String(r.language);
    const rawPriceHKD = r.raw_nm_hkd != null ? Number(r.raw_nm_hkd) : null;
    const gradedPriceHKD = r.primary_graded_hkd != null ? Number(r.primary_graded_hkd) : null;
    const gradedLabel = (r.primary_graded_label as string | null) ?? (gradedPriceHKD != null ? "PSA 10" : null);
    return {
      cardId: cid,
      canonicalId: cid,
      setId: String(r.set_id),
      setCode,
      setLabel: setCode ? `${setCode} · ${setName}` : setName,
      gameCode: String(r.game_code),
      language: langCode,
      langCode,
      number: cardNumber,
      cardNumber,
      sortNumber: r.sort_number != null ? Number(r.sort_number) : null,
      name: pickLocalizedCardName(names, uiLang),
      ...names,
      namesByLocale: {
        "zh-HK": pickLocalizedCardName(names, "zh-HK"),
        en: pickLocalizedCardName(names, "en"),
        ja: pickLocalizedCardName(names, "ja"),
        "zh-CN": pickLocalizedCardName(names, "zh-CN"),
      },
      hkLegacyNames: [],
      rarity: (r.rarity as string | null) ?? null,
      cardType: (r.card_type as string | null) ?? null,
      illustrator: (r.illustrator as string | null) ?? null,
      releaseYear: r.release_year != null ? String(r.release_year) : null,
      imagePath: imgPath,
      imageUrl: buildV1ImageProxyUrl(imgPath),
      rawPriceHKD,
      gradedPriceHKD,
      gradedLabel,
      referencePriceHKD: r.reference_price_hkd != null ? Number(r.reference_price_hkd) : null,
      referenceCondition: rawPriceHKD != null ? "RAW" : gradedPriceHKD != null ? gradedLabel : null,
      freshnessStatus: (r.freshness_status as "fresh" | "stale" | null) ?? null,
      asOfDate: (r.as_of_date as string | null) ?? null,
      dataSourceMode: (r.data_source_mode as string | null) ?? null,
      provenanceLabel: (r.provenance_label as string | null) ?? null,
      matchedAlias,
      catalogOrigin: "OFFICIAL_CATALOG",
      source: "postgresql",
    };
  });

  return {
    dbAvailable: true,
    query: rawQuery,
    source: "postgresql",
    matchedAlias,
    didYouMean,
    didYouMeanConfidence,
    didYouMeanCandidates,
    exactMatchCount: results.length,
    autoCorrected: false,
    results,
  };
}

/**
 * Queries craft variants (`Master Ball`, `Poke Ball`, Parallel foils) strictly using
 * verified fresh `price_engine.daily_price_rollups` — ZERO `catalog.market_snapshots` fallback!
 */
export async function queryV1Variants(cardId: string) {
  const res = await dbQuery<Record<string, unknown>>(
    `
    SELECT v.variant_canonical_id, v.base_canonical_id, v.variant_label, v.variant_name,
           v.finish, v.print_edition, v.image_path, v.updated_at::text AS updated_at,
           r_latest.price_hkd, r_latest.raw_price, r_latest.currency_source,
           r_latest.condition_type, r_latest.price_date, r_latest.freshness_status
    FROM catalog.card_variants v
    LEFT JOIN LATERAL (
      SELECT
        ROUND(r.median_price * CASE UPPER(r.currency)
          WHEN 'HKD' THEN 1 WHEN 'JPY' THEN 0.052 WHEN 'TWD' THEN 0.24 WHEN 'CNY' THEN 1.08 ELSE 7.8 END, 2) AS price_hkd,
        r.median_price AS raw_price,
        UPPER(r.currency) AS currency_source,
        r.condition_type,
        r.price_date::text AS price_date,
        CASE WHEN r.price_date >= (CURRENT_DATE - INTERVAL '30 days')::date THEN 'fresh' ELSE 'stale' END AS freshness_status
      FROM price_engine.daily_price_rollups r
      WHERE r.canonical_id = v.base_canonical_id
        AND r.variant_id = v.variant_canonical_id
        AND r.median_price > 0
        AND (
          r.source_type IN ('artfct_platform', 'external_live', 'external_chart')
          OR (r.source_type = 'partner_store_index' AND COALESCE(r.contributing_stores_count, 0) >= 2)
        )
      ORDER BY
        CASE WHEN r.price_date >= (CURRENT_DATE - INTERVAL '30 days')::date THEN 0 ELSE 1 END ASC,
        r.price_date DESC,
        r.sales_volume DESC
      LIMIT 1
    ) r_latest ON TRUE
    WHERE v.base_canonical_id = $1
    ORDER BY v.variant_canonical_id ASC
    `,
    [cardId],
  );
  return {
    dbAvailable: true,
    cardId,
    variants: res.rows.map((r) => {
      const imgPath = (r.image_path as string | null) ?? null;
      const variantLabel = (r.variant_label as string | null) ?? "";
      const variantName = (r.variant_name as string | null) ?? null;
      const displayLabel = variantName || variantLabel || (r.finish as string | null) || String(r.variant_canonical_id);
      const isFresh = r.freshness_status === "fresh";
      return {
        variantId: String(r.variant_canonical_id),
        baseCardId: String(r.base_canonical_id),
        variantLabel,
        displayLabel,
        variantName,
        finish: (r.finish as string | null) ?? null,
        printEdition: (r.print_edition as string | null) ?? null,
        imagePath: imgPath,
        imageUrl: buildV1ImageProxyUrl(imgPath),
        priceHKD: isFresh && r.price_hkd != null ? Number(r.price_hkd) : null,
        stalePriceHKD: !isFresh && r.price_hkd != null ? Number(r.price_hkd) : null,
        freshnessStatus: (r.freshness_status as "fresh" | "stale" | null) ?? null,
        asOfDate: (r.price_date as string | null) ?? null,
        rawPrice: isFresh && r.raw_price != null ? Number(r.raw_price) : null,
        currencySource: (r.currency_source as string | null) ?? null,
        conditionType: (r.condition_type as string | null) ?? null,
        updatedAt: (r.updated_at as string | null) ?? null,
        source: "postgresql",
      };
    }),
  };
}

function formatOriginalAmount(amount: number | null, currency: string | null): string | null {
  if (amount == null || !Number.isFinite(amount)) return null;
  const cur = (currency ?? "USD").toUpperCase();
  if (cur === "JPY") return `¥${Math.round(amount).toLocaleString("en-US")}`;
  if (cur === "HKD") return `HK$${Math.round(amount).toLocaleString("en-US")}`;
  if (cur === "USD") return `US$${amount.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
  return `${cur} ${amount.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
}

export async function queryV1DevMarket(cardId: string, variantId?: string) {
  const cleanVariant = (variantId ?? "").trim();
  const [summaryRes, chartRes, salesRes, partnerRes, popRes, stdRes, tiersRes, variantsRes] = await Promise.all([
    dbQuery<Record<string, unknown>>(
      `SELECT * FROM price_engine.card_price_summary WHERE canonical_id = $1`,
      [cardId],
    ),
    dbQuery<{
      condition_type: string;
      grading_company: string | null;
      grade: string | null;
      price_date: string;
      price_hkd: string;
    }>(
      `
      SELECT condition_type, grading_company, grade, price_date::text AS price_date,
             ROUND(COALESCE(price_usd * 7.8, price_jpy * 0.052), 2) AS price_hkd
      FROM price_engine.owned_external_chart_history
      WHERE canonical_id = $1
        AND COALESCE(variant_id, '') = $2
        AND (price_usd > 0 OR price_jpy > 0)
      ORDER BY price_date ASC
      LIMIT 2500
      `,
      [cardId, cleanVariant],
    ),
    dbQuery<Record<string, unknown>>(
      `
      SELECT sale_id, source_platform, sold_at::text AS sold_at, price_original, currency,
             ROUND(price_usd * 7.8, 2) AS price_hkd, condition_type, raw_condition,
             grading_company, grade, region_code, is_outlier
      FROM price_engine.owned_external_sales
      WHERE canonical_id = $1
        AND COALESCE(variant_id, '') = $2
        AND is_outlier = FALSE
      ORDER BY sold_at DESC
      LIMIT 40
      `,
      [cardId, cleanVariant],
    ),
    dbQuery<{ median_hkd: string | null; sales_vol: string; store_cnt: string; latest_at: string | null }>(
      `
      SELECT
        PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY price_usd * 7.8)::numeric(14,2) AS median_hkd,
        COUNT(*) AS sales_vol,
        COUNT(DISTINCT partner_store_id) AS store_cnt,
        MAX(sold_at)::text AS latest_at
      FROM price_engine.partner_store_sales
      WHERE canonical_id = $1
        AND COALESCE(variant_id, '') = $2
        AND is_outlier = FALSE
        AND region_code = 'HK'
      `,
      [cardId, cleanVariant],
    ),
    dbQuery<Record<string, unknown>>(
      `
      SELECT DISTINCT ON (grading_company)
             snapshot_id, grading_company, pop_availability_status, total_graded,
             pop_grade_10_pristine, pop_grade_10_gem, pop_grade_9_5, pop_grade_9,
             pop_grade_8_and_below, gem_rate, snapshot_date::text AS snapshot_date,
             source_url, data_origin
      FROM grading_intel.card_population_snapshots
      WHERE canonical_id = $1
      ORDER BY grading_company, snapshot_date DESC, fetched_at DESC
      `,
      [cardId],
    ),
    dbQuery<Record<string, unknown>>(
      `
      SELECT grading_company, scale_system, grade_code, grade_label, numeric_rank,
             front_lr_max_ratio, back_centering_max_ratio, official_pop_public, rule_confidence
      FROM grading_intel.grading_agency_standards
      ORDER BY grading_company, numeric_rank DESC
      `,
    ),
    // Verified rollups ONLY — ZERO polluted `catalog.market_snapshots` fallback!
    dbQuery<Record<string, unknown>>(
      `
      SELECT DISTINCT ON (UPPER(r.condition_type), UPPER(COALESCE(r.grading_company, '')), UPPER(COALESCE(r.grade, '')))
             r.condition_type,
             r.grading_company AS grader,
             r.grade,
             r.source_type AS price_type,
             r.median_price AS amount,
             UPPER(r.currency) AS currency,
             r.region_code AS market_region,
             r.price_date::text AS as_of_date,
             CASE WHEN r.price_date >= (CURRENT_DATE - INTERVAL '30 days')::date THEN 'fresh' ELSE 'stale' END AS freshness_status,
             ROUND(r.median_price * CASE UPPER(r.currency)
               WHEN 'HKD' THEN 1 WHEN 'JPY' THEN 0.052 WHEN 'TWD' THEN 0.24 WHEN 'CNY' THEN 1.08 ELSE 7.8 END, 2) AS price_hkd
      FROM price_engine.daily_price_rollups r
      WHERE r.canonical_id = $1
        AND COALESCE(r.variant_id, '') = $2
        AND r.median_price > 0
        AND (
          r.source_type IN ('artfct_platform', 'external_live', 'external_chart')
          OR (r.source_type = 'partner_store_index' AND COALESCE(r.contributing_stores_count, 0) >= 2)
        )
      ORDER BY
        UPPER(r.condition_type),
        UPPER(COALESCE(r.grading_company, '')),
        UPPER(COALESCE(r.grade, '')),
        r.price_date DESC,
        r.sales_volume DESC
      LIMIT 60
      `,
      [cardId, cleanVariant],
    ),
    queryV1Variants(cardId),
  ]);

  const sum = !cleanVariant ? (summaryRes.rows[0] ?? null) : null;

  const seriesByCond: Record<string, ChartSeriesPoint[]> = {};
  for (const pt of chartRes.rows) {
    const condKey =
      pt.condition_type === "GRADED" && pt.grading_company
        ? `${pt.grading_company} ${pt.grade ?? ""}`.trim()
        : "RAW";
    const arr = seriesByCond[condKey] ?? [];
    arr.push({
      date: pt.price_date.slice(5),
      isoDate: pt.price_date,
      priceHKD: Number(pt.price_hkd),
    });
    seriesByCond[condKey] = arr;
  }

  const realSeriesByCondition: Record<string, Record<RealTimeframeKey, ChartSeriesPoint[]>> = {};
  const conditions: Array<{
    key: string;
    label: string;
    conditionType: "OVERALL" | "RAW" | "GRADED";
    grader: string | null;
    grade: string | null;
    medianHKD: number | null;
    minHKD: number | null;
    maxHKD: number | null;
    snapshotCount: number;
    asOfDate: string | null;
  }> = [];
  const conditionsMap: Record<string, (typeof conditions)[number]> = {};

  for (const [condKey, pts] of Object.entries(seriesByCond)) {
    realSeriesByCondition[condKey] = buildTimeframeWindows(pts);
    const prices = pts.map((p) => p.priceHKD).sort((a, b) => a - b);
    const median =
      prices.length > 0
        ? prices.length % 2 === 1
          ? prices[Math.floor(prices.length / 2)]
          : Math.round(((prices[prices.length / 2 - 1] + prices[prices.length / 2]) / 2) * 100) / 100
        : null;
    const isRaw = condKey === "RAW";
    const [grader, ...gradeRest] = isRaw ? [null] : condKey.split(" ");
    const entry = {
      key: condKey,
      label: isRaw ? "裸卡 Raw NM" : condKey,
      conditionType: (isRaw ? "RAW" : "GRADED") as "RAW" | "GRADED",
      grader: isRaw ? null : grader,
      grade: isRaw ? null : gradeRest.join(" ") || null,
      medianHKD: median,
      minHKD: prices[0] ?? null,
      maxHKD: prices[prices.length - 1] ?? null,
      snapshotCount: pts.length,
      asOfDate: pts[pts.length - 1]?.isoDate ?? null,
    };
    conditions.push(entry);
    conditionsMap[condKey] = entry;
  }

  const primaryKey = realSeriesByCondition["RAW"]
    ? "RAW"
    : realSeriesByCondition["PSA 10"]
      ? "PSA 10"
      : Object.keys(realSeriesByCondition)[0];
  const primaryWindows = primaryKey ? realSeriesByCondition[primaryKey] : null;

  const tiers = tiersRes.rows.map((t) => ({
    conditionType: String(t.condition_type ?? "RAW"),
    grader: (t.grader as string | null) ?? null,
    grade: (t.grade as string | null) ?? null,
    priceType: String(t.price_type ?? "market"),
    priceHKD: Number(t.price_hkd),
    rawPrice: Number(t.amount),
    currency: String(t.currency ?? "USD"),
    marketRegion: (t.market_region as string | null) ?? null,
    asOfDate: (t.as_of_date as string | null) ?? null,
    freshnessStatus: (t.freshness_status as "fresh" | "stale") ?? "fresh",
  }));
  const freshTiers = tiers.filter((t) => t.freshnessStatus === "fresh");
  const allFreshTierPrices = freshTiers
    .map((t) => t.priceHKD)
    .filter((n) => Number.isFinite(n) && n > 0)
    .sort((a, b) => a - b);

  const rawHkd =
    sum?.raw_nm_hkd != null
      ? Number(sum.raw_nm_hkd)
      : (freshTiers.find((t) => t.conditionType.toUpperCase() === "RAW")?.priceHKD ?? null);
  const psa10Hkd =
    sum?.psa10_hkd != null
      ? Number(sum.psa10_hkd)
      : (freshTiers.find((t) => t.grader?.toUpperCase() === "PSA" && t.grade === "10")?.priceHKD ?? null);
  const psa9Hkd =
    sum?.psa9_hkd != null
      ? Number(sum.psa9_hkd)
      : (freshTiers.find((t) => t.grader?.toUpperCase() === "PSA" && t.grade === "9")?.priceHKD ?? null);
  const freshnessStatus: "fresh" | "stale" | null =
    (sum?.freshness_status as "fresh" | "stale" | null) ??
    (freshTiers.length > 0 ? "fresh" : tiers.length > 0 ? "stale" : null);

  const refMedian =
    rawHkd ??
    (sum?.reference_price_hkd != null ? Number(sum.reference_price_hkd) : null) ??
    (allFreshTierPrices.length > 0 ? allFreshTierPrices[Math.floor(allFreshTierPrices.length / 2)] : null);

  const pRow = partnerRes.rows[0];
  const contributingStoresCount = Number(pRow?.store_cnt ?? 0);
  const partnerHkSummary =
    contributingStoresCount >= 2
      ? {
          available: true,
          medianHkd: pRow?.median_hkd != null ? Number(pRow.median_hkd) : null,
          salesVolume: Number(pRow?.sales_vol ?? 0),
          contributingStoresCount,
          asOfDate: pRow?.latest_at ?? null,
        }
      : {
          available: false,
          medianHkd: null,
          salesVolume: 0,
          contributingStoresCount,
          asOfDate: null,
        };

  const stdByAgency = new Map<
    string,
    {
      gradingCompany: GradingAgencyCode;
      scaleSystem: string;
      topGradeLabel: string;
      gem10GradeLabel: string;
      frontCenteringMax: string | null;
      backCenteringMax: string | null;
      officialPopPublic: boolean;
      ruleConfidence: "verified" | "estimated";
      summaryLine: string;
    }
  >();
  for (const ag of SEVEN_GRADING_AGENCIES) {
    const rows = stdRes.rows.filter((r) => String(r.grading_company).toUpperCase() === ag);
    const top = rows[0];
    const gem10 = rows.find((r) => String(r.grade_code ?? "").includes("10")) ?? top;
    const officialPopPublic = top ? Boolean(top.official_pop_public) : ag !== "GEA" && ag !== "ARS";
    const scaleSystem = top ? String(top.scale_system ?? "1-10") : "1-10";
    const topLabel = top ? String(top.grade_label ?? "10") : "10";
    const gemLabel = gem10 ? String(gem10.grade_label ?? topLabel) : topLabel;
    const fmtRatio = (val: unknown): string | null => {
      if (val == null) return null;
      const n = Number(val);
      if (!Number.isFinite(n) || n < 50 || n >= 100) return null;
      const minor = Math.round((100 - n) * 10) / 10;
      return `≤${n}/${minor}`;
    };
    const frontC = fmtRatio(gem10?.front_lr_max_ratio);
    const backC = fmtRatio(gem10?.back_centering_max_ratio);
    stdByAgency.set(ag, {
      gradingCompany: ag,
      scaleSystem,
      topGradeLabel: topLabel,
      gem10GradeLabel: gemLabel,
      frontCenteringMax: frontC,
      backCenteringMax: backC,
      officialPopPublic,
      ruleConfidence: top?.rule_confidence === "estimated" ? "estimated" : "verified",
      summaryLine: `${ag} · ${gemLabel}${frontC ? ` · 正面居中 ${frontC}` : ""}`,
    });
  }

  const popByAgencyMap = new Map(popRes.rows.map((r) => [String(r.grading_company).toUpperCase(), r]));
  const popByAgency = SEVEN_GRADING_AGENCIES.map((agency) => {
    const row = popByAgencyMap.get(agency);
    const std = stdByAgency.get(agency) ?? null;
    const isAvailable = Boolean(row && row.pop_availability_status === "available" && row.total_graded != null && Number(row.total_graded) > 0);
    if (!isAvailable) {
      const status =
        row?.pop_availability_status === "official_unreleased" || (std && !std.officialPopPublic)
          ? ("official_unreleased" as const)
          : ("pending" as const);
      const statusNote =
        status === "official_unreleased" ? "官方未公開 POP 查詢" : "待同步官方存量數據";
      const shortNote = status === "official_unreleased" ? "未公開" : "待同步";
      return {
        agency,
        popAvailabilityStatus: status,
        totalGraded: null,
        pop10Pristine: null,
        pop10Gem: null,
        pop95: null,
        pop9: null,
        pop8AndBelow: null,
        gemRatePct: null,
        snapshotDate: (row?.snapshot_date as string | null) ?? null,
        grading_company: agency,
        pop_availability_status: status,
        total_graded: null,
        pop_grade_10_pristine: null,
        pop_grade_10_gem: null,
        pop_grade_9_5: null,
        pop_grade_9: null,
        pop_grade_8_and_below: null,
        gem_rate_ratio: null,
        gem_rate_pct: null,
        snapshot_date: (row?.snapshot_date as string | null) ?? null,
        source_url: (row?.source_url as string | null) ?? null,
        status_note: statusNote,
        short_status_note: shortNote,
        grades: [] as Array<{ grade: string; count: number }>,
        standard_summary: std,
      };
    }

    const totalGraded = Number(row!.total_graded);
    const p10Pristine = row!.pop_grade_10_pristine != null ? Number(row!.pop_grade_10_pristine) : null;
    const p10Gem = row!.pop_grade_10_gem != null ? Number(row!.pop_grade_10_gem) : null;
    const p95 = row!.pop_grade_9_5 != null ? Number(row!.pop_grade_9_5) : null;
    const p9 = row!.pop_grade_9 != null ? Number(row!.pop_grade_9) : null;
    const p8 = row!.pop_grade_8_and_below != null ? Number(row!.pop_grade_8_and_below) : null;
    const rawGem = row!.gem_rate != null ? Number(row!.gem_rate) : null;
    const gemRatio =
      rawGem !== null ? (rawGem > 1 ? Math.round((rawGem / 100) * 10000) / 10000 : rawGem) : null;
    const gemPct = gemRatio !== null ? Math.round(gemRatio * 1000) / 10 : null;
    const grades: Array<{ grade: string; count: number }> = [];
    if (p10Pristine && p10Pristine > 0) grades.push({ grade: "10+", count: p10Pristine });
    if (p10Gem && p10Gem > 0) grades.push({ grade: "10", count: p10Gem });
    if (p95 && p95 > 0) grades.push({ grade: "9.5", count: p95 });
    if (p9 && p9 > 0) grades.push({ grade: "9", count: p9 });
    if (p8 && p8 > 0) grades.push({ grade: "≤8", count: p8 });

    return {
      agency,
      popAvailabilityStatus: "available" as const,
      totalGraded,
      pop10Pristine: p10Pristine,
      pop10Gem: p10Gem,
      pop95: p95,
      pop9: p9,
      pop8AndBelow: p8,
      gemRatePct: gemPct,
      snapshotDate: (row!.snapshot_date as string | null) ?? null,
      grading_company: agency,
      pop_availability_status: "available" as const,
      total_graded: totalGraded,
      pop_grade_10_pristine: p10Pristine,
      pop_grade_10_gem: p10Gem,
      pop_grade_9_5: p95,
      pop_grade_9: p9,
      pop_grade_8_and_below: p8,
      gem_rate_ratio: gemRatio,
      gem_rate_pct: gemPct,
      snapshot_date: (row!.snapshot_date as string | null) ?? null,
      source_url: (row!.source_url as string | null) ?? null,
      status_note: null,
      short_status_note: null,
      grades,
      standard_summary: std,
    };
  });

  const popReport = popByAgency
    .filter((p) => p.pop_availability_status === "available" && p.total_graded != null)
    .map((p) => ({
      grader: p.grading_company,
      totalPop: p.total_graded!,
      gemRate: p.gem_rate_pct,
      asOfDate: p.snapshot_date,
      grades: p.grades,
    }));

  const recentSales = salesRes.rows.map((r) => {
    const soldAt = String(r.sold_at);
    const regionRaw = String(r.region_code ?? "INTL").toUpperCase();
    const region: "HK" | "JP" | "INTL" = regionRaw === "HK" ? "HK" : regionRaw === "JP" ? "JP" : "INTL";
    const condType: "RAW" | "GRADED" = String(r.condition_type).toUpperCase() === "GRADED" ? "GRADED" : "RAW";
    const grader = (r.grading_company as string | null) ?? null;
    const grade = (r.grade as string | null) ?? null;
    const rawCondition = (r.raw_condition as string | null) ?? null;
    const conditionTag =
      condType === "GRADED" && grader
        ? `${grader} ${grade ?? ""}`.trim()
        : rawCondition
          ? `裸卡 ${rawCondition}`
          : "裸卡 Raw";
    const priceOriginal = r.price_original != null ? Number(r.price_original) : null;
    const currency = (r.currency as string | null) ?? null;
    return {
      id: String(r.sale_id),
      date: soldAt.slice(0, 10),
      soldAt,
      source: String(r.source_platform),
      region,
      regionCode: regionRaw,
      conditionType: condType,
      grader,
      grade,
      rawCondition,
      conditionTag,
      priceHKD: Number(r.price_hkd),
      priceOriginal,
      currency,
      originalFormatted: formatOriginalAmount(priceOriginal, currency),
      txRef: String(r.sale_id),
    };
  });

  const variantLadder = variantsRes.variants.map((v) => ({
    variantId: v.variantId,
    variantLabel: v.variantLabel,
    displayLabel: v.displayLabel,
    priceHKD: v.priceHKD,
    stalePriceHKD: v.stalePriceHKD,
    freshnessStatus: v.freshnessStatus,
    currencySource: v.currencySource,
    rawPrice: v.rawPrice,
  }));

  return {
    dbAvailable: true,
    cardId,
    variantId: cleanVariant || null,
    is_dev_mock: false,
    data_source_mode: (sum?.data_source_mode as string) ?? (freshTiers.length > 0 ? "real_owned" : "unavailable"),
    provenance_label: (sum?.provenance_label as string | null) ?? null,
    freshness_status: freshnessStatus,
    as_of_date: sum?.as_of_date ? String(sum.as_of_date).slice(0, 10) : (freshTiers[0]?.asOfDate ?? tiers[0]?.asOfDate ?? null),
    raw_hkd: rawHkd,
    psa10_hkd: psa10Hkd,
    psa9_hkd: psa9Hkd,
    stale_prices:
      freshnessStatus === "stale"
        ? {
            raw_hkd: sum?.stale_raw_nm_hkd != null ? Number(sum.stale_raw_nm_hkd) : null,
            psa10_hkd: sum?.stale_psa10_hkd != null ? Number(sum.stale_psa10_hkd) : null,
            psa9_hkd: sum?.stale_psa9_hkd != null ? Number(sum.stale_psa9_hkd) : null,
            as_of_date: sum?.stale_as_of_date ? String(sum.stale_as_of_date).slice(0, 10) : (tiers[0]?.asOfDate ?? null),
          }
        : null,
    price_series: primaryWindows ? primaryWindows.ALL : [],
    price_series_by_range: primaryWindows
      ? {
          "1M": primaryWindows["1M"],
          "3M": primaryWindows["3M"],
          "6M": primaryWindows["6M"],
          "1Y": primaryWindows["1Y"],
          ALL: primaryWindows.ALL,
        }
      : undefined,
    series_by_condition: seriesByCond,
    real_series_by_condition: realSeriesByCondition,
    recent_sales: recentSales,
    partner_hk_summary: partnerHkSummary,
    pop_by_agency: popByAgency,
    realReference: {
      available: refMedian !== null || freshTiers.length > 0,
      freshnessStatus,
      rawHKD: rawHkd,
      minHKD: allFreshTierPrices[0] ?? null,
      medianHKD: refMedian,
      maxHKD: allFreshTierPrices[allFreshTierPrices.length - 1] ?? null,
      snapshotCount: tiers.length + chartRes.rows.length,
      tiers,
      variantLadder,
    },
    conditions,
    conditionsMap,
    popAvailable: popReport.length > 0,
    popReport,
    devMockPriceHistory: [],
    devMockSoldTransactions: [],
    hasDevMockData: false,
    variantLadder,
  };
}

interface RelatedCardDbRow {
  canonical_id: string;
  set_id: string;
  set_code: string;
  game_code: string;
  language: string;
  card_number: string;
  sort_number: number | null;
  name_en: string | null;
  name_jp: string | null;
  name_tc: string | null;
  name_sc: string | null;
  rarity: string | null;
  card_type: string | null;
  illustrator: string | null;
  image_path: string | null;
  set_name_primary: string | null;
  set_name_tc: string | null;
  release_year: number | null;
  raw_nm_hkd: string | null;
  primary_graded_hkd: string | null;
  primary_graded_label: string | null;
  reference_price_hkd: string | null;
  freshness_status: string | null;
  as_of_date: string | null;
  data_source_mode: string | null;
  provenance_label: string | null;
}

function mapRelatedDbRowToV1Card(r: RelatedCardDbRow, uiLang: UiLocale): V1CardItem {
  const cid = String(r.canonical_id);
  const names = {
    nameTc: r.name_tc ?? null,
    nameSc: r.name_sc ?? null,
    nameEn: r.name_en ?? null,
    nameJp: r.name_jp ?? null,
  };
  const setCode = String(r.set_code ?? "");
  const setName = cleanTcSetTitle(r.set_name_tc) ?? r.set_name_primary ?? setCode;
  const cardNumber = String(r.card_number ?? "");
  const langCode = String(r.language);
  const rawPriceHKD = r.raw_nm_hkd != null ? Number(r.raw_nm_hkd) : null;
  const gradedPriceHKD = r.primary_graded_hkd != null ? Number(r.primary_graded_hkd) : null;
  const gradedLabel = r.primary_graded_label ?? (gradedPriceHKD != null ? "PSA 10" : null);
  return {
    cardId: cid,
    canonicalId: cid,
    setId: String(r.set_id),
    setCode,
    setLabel: setCode ? `${setCode} · ${setName}` : setName,
    gameCode: String(r.game_code),
    language: langCode,
    langCode,
    number: cardNumber,
    cardNumber,
    sortNumber: r.sort_number != null ? Number(r.sort_number) : null,
    name: pickLocalizedCardName(names, uiLang),
    ...names,
    namesByLocale: {
      "zh-HK": pickLocalizedCardName(names, "zh-HK"),
      en: pickLocalizedCardName(names, "en"),
      ja: pickLocalizedCardName(names, "ja"),
      "zh-CN": pickLocalizedCardName(names, "zh-CN"),
    },
    hkLegacyNames: [],
    rarity: r.rarity ?? null,
    cardType: r.card_type ?? null,
    illustrator: r.illustrator ?? null,
    releaseYear: r.release_year != null ? String(r.release_year) : null,
    imagePath: r.image_path ?? null,
    imageUrl: buildV1ImageProxyUrl(r.image_path),
    rawPriceHKD,
    gradedPriceHKD,
    gradedLabel,
    referencePriceHKD: r.reference_price_hkd != null ? Number(r.reference_price_hkd) : null,
    referenceCondition: rawPriceHKD != null ? "RAW" : gradedPriceHKD != null ? gradedLabel : null,
    freshnessStatus: (r.freshness_status as "fresh" | "stale" | null) ?? null,
    asOfDate: r.as_of_date ?? null,
    dataSourceMode: r.data_source_mode ?? null,
    provenanceLabel: r.provenance_label ?? null,
    catalogOrigin: "OFFICIAL_CATALOG",
    source: "postgresql",
  };
}

const RELATED_CARD_SELECT_SQL = `
  SELECT c.canonical_id, c.set_id, c.set_code, c.game_code, c.language,
         c.card_number, c.sort_number, c.name_en, c.name_jp, c.name_tc, c.name_sc,
         c.rarity, c.card_type, c.illustrator, c.image_path,
         s.set_name_primary, s.set_name_tc, s.release_year,
         p.raw_nm_hkd, p.primary_graded_hkd, p.primary_graded_label,
         p.reference_price_hkd, p.freshness_status, p.as_of_date::text AS as_of_date,
         p.data_source_mode, p.provenance_label
  FROM catalog.cards c
  LEFT JOIN catalog.sets s ON s.set_id = c.set_id
  LEFT JOIN price_engine.card_price_summary p ON p.canonical_id = c.canonical_id
`;

export async function queryV1Related(params: {
  cardId?: string;
  cardName?: string;
  cardNumber?: string;
  setId?: string;
  setCode?: string;
  setName?: string;
  language?: string;
  limit?: number;
  uiLang?: UiLocale;
}) {
  const limit = Math.min(Math.max(params.limit ?? 8, 1), 24);
  const uiLang: UiLocale = params.uiLang ?? "zh-HK";
  const cardIdHint = (params.cardId ?? "").trim();
  const cardNameHint = (params.cardName ?? "").trim();
  const cardNumberHint = (params.cardNumber ?? "").trim().replace(/^#/, "");
  const setIdHint = (params.setId ?? "").trim();
  const setCodeHint = (params.setCode ?? "").trim();
  const setNameHint = (params.setName ?? "").trim();
  const langHint = normalizeLanguageCodeHint(params.language);

  interface AnchorRow {
    canonical_id: string;
    game_code: string;
    language: string;
    set_id: string;
    set_code: string;
    set_name_primary: string | null;
    name_en: string | null;
    name_tc: string | null;
    name_jp: string | null;
    name_sc: string | null;
  }

  let anchorRow: AnchorRow | null = null;

  if (cardIdHint) {
    const cur = await dbQuery<AnchorRow>(
      `
      SELECT c.canonical_id, c.game_code, c.language, c.set_id, c.set_code,
             s.set_name_primary, c.name_en, c.name_tc, c.name_jp, c.name_sc
      FROM catalog.cards c
      LEFT JOIN catalog.sets s ON s.set_id = c.set_id
      WHERE LOWER(c.canonical_id) = LOWER($1)
      LIMIT 1
      `,
      [cardIdHint],
    );
    anchorRow = cur.rows[0] ?? null;
  }

  if (!anchorRow && (cardNameHint || setIdHint || setCodeHint || setNameHint)) {
    const bareNum = cardNumberHint
      ? cardNumberHint.split("/")[0]?.replace(/^0+(?=\w)/, "") || cardNumberHint
      : "";

    const tryAnchor = async (opts: {
      useSetCode: boolean;
      useSetName: boolean;
      useNumber: boolean;
      useName: boolean;
      useLang: boolean;
    }): Promise<AnchorRow | null> => {
      const where: string[] = [];
      const vals: unknown[] = [];
      if (opts.useSetCode) {
        if (setIdHint) {
          vals.push(setIdHint);
          where.push(`(LOWER(c.set_id) = LOWER($${vals.length}) OR LOWER(c.set_code) = LOWER($${vals.length}))`);
        } else if (setCodeHint) {
          vals.push(setCodeHint);
          where.push(`LOWER(c.set_code) = LOWER($${vals.length})`);
        }
      }
      if (opts.useSetName && setNameHint) {
        vals.push(`%${setNameHint}%`);
        where.push(
          `(LOWER(COALESCE(s.set_name_primary,'')) LIKE LOWER($${vals.length}) OR LOWER(COALESCE(s.set_name_en,'')) LIKE LOWER($${vals.length}) OR LOWER(COALESCE(s.set_name_tc,'')) LIKE LOWER($${vals.length}))`,
        );
      }
      if (opts.useNumber && cardNumberHint) {
        vals.push(cardNumberHint, bareNum, `${bareNum}/%`);
        const p1 = vals.length - 2;
        const p2 = vals.length - 1;
        const p3 = vals.length;
        where.push(
          `(LOWER(c.card_number) = LOWER($${p1}) OR LTRIM(c.card_number, '0') = $${p2} OR LTRIM(c.card_number, '0') LIKE $${p3})`,
        );
      }
      if (opts.useName && cardNameHint) {
        vals.push(`%${cardNameHint}%`);
        where.push(
          `(LOWER(COALESCE(c.name_en,'')) LIKE LOWER($${vals.length}) OR LOWER(COALESCE(c.name_jp,'')) LIKE LOWER($${vals.length}) OR LOWER(COALESCE(c.name_tc,'')) LIKE LOWER($${vals.length}) OR LOWER(COALESCE(c.name_sc,'')) LIKE LOWER($${vals.length}))`,
        );
      }
      if (opts.useLang && langHint) {
        vals.push(langHint);
        where.push(`UPPER(c.language) = $${vals.length}`);
      }
      if (where.length === 0) return null;
      const r = await dbQuery<AnchorRow>(
        `
        SELECT c.canonical_id, c.game_code, c.language, c.set_id, c.set_code,
               s.set_name_primary, c.name_en, c.name_tc, c.name_jp, c.name_sc
        FROM catalog.cards c
        LEFT JOIN catalog.sets s ON s.set_id = c.set_id
        WHERE ${where.join(" AND ")}
        ORDER BY c.language_priority_rank ASC, c.canonical_id ASC
        LIMIT 1
        `,
        vals,
      );
      return r.rows[0] ?? null;
    };

    const attempts: Array<Parameters<typeof tryAnchor>[0]> = [];
    if (setIdHint || setCodeHint) {
      attempts.push({ useSetCode: true, useSetName: false, useNumber: Boolean(cardNumberHint), useName: Boolean(cardNameHint), useLang: Boolean(langHint) });
    }
    if (setNameHint) {
      attempts.push({ useSetCode: false, useSetName: true, useNumber: Boolean(cardNumberHint), useName: Boolean(cardNameHint), useLang: Boolean(langHint) });
    }
    if (cardNameHint && cardNumberHint) {
      if (langHint) {
        attempts.push({ useSetCode: false, useSetName: false, useNumber: true, useName: true, useLang: true });
      }
      attempts.push({ useSetCode: false, useSetName: false, useNumber: true, useName: true, useLang: false });
    }
    if (cardNameHint) {
      attempts.push({ useSetCode: false, useSetName: false, useNumber: false, useName: true, useLang: Boolean(langHint) });
    }

    for (const opt of attempts) {
      anchorRow = await tryAnchor(opt);
      if (anchorRow) break;
    }
  }

  const anchorCardId: string | null = anchorRow?.canonical_id ?? (cardIdHint || null);
  const anchorGameCode: string | null = anchorRow?.game_code ?? null;
  const anchorLang: string | null = anchorRow?.language ?? langHint;
  let setId: string | null = anchorRow?.set_id ?? (setIdHint || null);
  let setLabel: string | null = anchorRow
    ? `${anchorRow.set_code} · ${anchorRow.set_name_primary ?? anchorRow.set_code}`
    : null;

  if (!setId && (setCodeHint || setNameHint)) {
    const setRes = await dbQuery<{ set_id: string; set_code: string; set_name_primary: string | null }>(
      `
      SELECT set_id, set_code, set_name_primary
      FROM catalog.sets
      WHERE ($1::text <> '' AND LOWER(set_code) = LOWER($1))
         OR ($2::text <> '' AND (LOWER(COALESCE(set_name_primary,'')) LIKE '%' || LOWER($2) || '%' OR LOWER(COALESCE(set_name_en,'')) LIKE '%' || LOWER($2) || '%'))
      ORDER BY
        CASE WHEN $3::text IS NOT NULL AND UPPER(language) = $3 THEN 0 ELSE 1 END,
        flagship_priority DESC, card_count DESC
      LIMIT 1
      `,
      [setCodeHint, setNameHint, anchorLang],
    );
    if (setRes.rows[0]) {
      setId = setRes.rows[0].set_id;
      setLabel = `${setRes.rows[0].set_code} · ${setRes.rows[0].set_name_primary ?? setRes.rows[0].set_code}`;
    }
  }

  const rawNameCandidates = [
    anchorRow?.name_en,
    anchorRow?.name_tc,
    anchorRow?.name_jp,
    anchorRow?.name_sc,
    cardNameHint,
  ].filter((v): v is string => Boolean(v && v.trim()));

  const extractedTerms = Array.from(
    new Set(
      rawNameCandidates
        .map((n) => extractCharacterBaseName(n))
        .filter((v) => v.length >= 2),
    ),
  );
  const characterName: string | null = extractedTerms[0] ?? null;

  const matchTerms = new Set<string>(extractedTerms);
  if (extractedTerms.length > 0 && (!anchorGameCode || anchorGameCode === "PTCG")) {
    const norms = extractedTerms.map((t) => t.toLowerCase());
    const speciesRes = await dbQuery<{ alias_text: string }>(
      `
      SELECT DISTINCT a2.alias_text
      FROM catalog.search_aliases a1
      JOIN catalog.search_aliases a2
        ON a2.national_dex = a1.national_dex
       AND a2.alias_type IN ('EN_SPECIES', 'OFFICIAL_TC_SPECIES')
      WHERE a1.national_dex IS NOT NULL
        AND a1.alias_type IN ('EN_SPECIES', 'OFFICIAL_TC_SPECIES', 'HK_LEGACY')
        AND a1.alias_norm = ANY($1::text[])
      LIMIT 12
      `,
      [norms],
    ).catch(() => ({ rows: [] as Array<{ alias_text: string }> }));

    for (const r of speciesRes.rows) {
      const t = r.alias_text.trim();
      if (t.length >= 2) matchTerms.add(t);
    }
  }

  const charTermList = Array.from(matchTerms);

  const [charRowsRes, setRowsRes] = await Promise.all([
    charTermList.length > 0
      ? (() => {
          const where: string[] = [];
          const vals: unknown[] = [];
          if (anchorCardId) {
            vals.push(anchorCardId);
            where.push(`c.canonical_id <> $${vals.length}`);
          }
          if (anchorGameCode) {
            vals.push(anchorGameCode);
            where.push(`c.game_code = $${vals.length}`);
          }
          const termOrs: string[] = [];
          for (const term of charTermList) {
            vals.push(`%${term}%`);
            const p = `$${vals.length}`;
            termOrs.push(
              `c.name_en ILIKE ${p} OR c.name_tc ILIKE ${p} OR c.name_jp ILIKE ${p} OR c.name_sc ILIKE ${p}`,
            );
          }
          where.push(`(${termOrs.join(" OR ")})`);

          return dbQuery<RelatedCardDbRow>(
            `
            ${RELATED_CARD_SELECT_SQL}
            WHERE ${where.join(" AND ")}
            ORDER BY
              COALESCE(p.reference_price_hkd, p.primary_graded_hkd, p.raw_nm_hkd) DESC NULLS LAST,
              CASE WHEN c.image_path IS NOT NULL AND c.image_path <> '' THEN 0 ELSE 1 END ASC,
              c.language_priority_rank ASC,
              c.canonical_id ASC
            LIMIT 200
            `,
            vals,
          );
        })()
      : Promise.resolve({ rows: [] as RelatedCardDbRow[] }),
    setId
      ? (() => {
          const where: string[] = ["c.set_id = $1"];
          const vals: unknown[] = [setId];
          if (anchorCardId) {
            vals.push(anchorCardId);
            where.push(`c.canonical_id <> $${vals.length}`);
          }
          return dbQuery<RelatedCardDbRow>(
            `
            ${RELATED_CARD_SELECT_SQL}
            WHERE ${where.join(" AND ")}
            ORDER BY
              COALESCE(p.reference_price_hkd, p.primary_graded_hkd, p.raw_nm_hkd) DESC NULLS LAST,
              CASE WHEN c.image_path IS NOT NULL AND c.image_path <> '' THEN 0 ELSE 1 END ASC,
              COALESCE(c.sort_number, 999999) ASC,
              c.canonical_id ASC
            LIMIT 220
            `,
            vals,
          );
        })()
      : Promise.resolve({ rows: [] as RelatedCardDbRow[] }),
  ]);

  const validCharRows = charRowsRes.rows.filter((row) => {
    const names = [row.name_en, row.name_tc, row.name_jp, row.name_sc].filter(
      (n): n is string => Boolean(n && n.trim()),
    );
    return names.some((n) => charTermList.some((term) => matchesCharacterBoundary(n, term)));
  });

  const mappedChar = validCharRows.map((r) => mapRelatedDbRowToV1Card(r, uiLang));
  const sameCharacter = rankAndDedupeRelatedCards(mappedChar, anchorLang, limit, true);

  const mappedSet = setRowsRes.rows.map((r) => mapRelatedDbRowToV1Card(r, uiLang));
  const sameSet = rankAndDedupeRelatedCards(mappedSet, anchorLang, limit, false);

  return {
    dbAvailable: true,
    source: "postgresql",
    anchorCardId,
    characterName,
    setId,
    setLabel,
    sameCharacter,
    sameSet,
    sameCharacterTotal: validCharRows.length,
    sameSetTotal: setRowsRes.rows.length,
    cards: sameSet,
  };
}

export async function queryV1GradingEv(params: {
  cardId: string;
  agency?: string;
  acquisitionCostHkd?: number | null;
}) {
  const selected = (
    SEVEN_GRADING_AGENCIES.includes((params.agency ?? "PSA").toUpperCase() as GradingAgencyCode)
      ? (params.agency ?? "PSA").toUpperCase()
      : "PSA"
  ) as GradingAgencyCode;

  const [sumRes, feesRes, popRes] = await Promise.all([
    dbQuery<{ raw_nm_hkd: string | null; psa10_hkd: string | null; psa9_hkd: string | null }>(
      `SELECT raw_nm_hkd, psa10_hkd, psa9_hkd FROM price_engine.card_price_summary WHERE canonical_id = $1`,
      [params.cardId],
    ),
    dbQuery<{
      grading_company: GradingAgencyCode;
      base_fee_hkd: string;
      shipping_insurance_hkd: string;
      partner_discount_hkd: string;
      turnaround_label: string;
      is_estimated: boolean;
    }>(`SELECT grading_company, base_fee_hkd, shipping_insurance_hkd, partner_discount_hkd, turnaround_label, is_estimated FROM grading_intel.agency_fee_schedules`),
    dbQuery<{ grading_company: GradingAgencyCode; total_graded: string | null; gem_rate: string | null }>(
      `
      SELECT DISTINCT ON (grading_company) grading_company, total_graded, gem_rate
      FROM grading_intel.card_population_snapshots
      WHERE canonical_id = $1 AND pop_availability_status = 'available'
      ORDER BY grading_company, snapshot_date DESC
      `,
      [params.cardId],
    ),
  ]);

  const sum = sumRes.rows[0];
  const rawNm = sum?.raw_nm_hkd != null ? Number(sum.raw_nm_hkd) : null;
  const g10 = sum?.psa10_hkd != null ? Number(sum.psa10_hkd) : null;
  const g9 = sum?.psa9_hkd != null ? Number(sum.psa9_hkd) : null;

  const feeMap = new Map(feesRes.rows.map((r) => [r.grading_company, r]));
  const popMap = new Map(popRes.rows.map((r) => [r.grading_company, r]));

  const byAgency: Record<string, GradingEvEvaluation> = {};
  for (const ag of SEVEN_GRADING_AGENCIES) {
    const fee = feeMap.get(ag);
    const pop = popMap.get(ag);
    const rawGem = pop?.gem_rate != null ? Number(pop.gem_rate) : null;
    const gemRatio = rawGem !== null ? (rawGem > 1 ? rawGem / 100 : rawGem) : null;
    byAgency[ag] = calculateAgencyGradingEv({
      agency: ag,
      rawNmHkd: rawNm,
      grade10Hkd: g10,
      grade9Hkd: g9,
      acquisitionCostHkd: params.acquisitionCostHkd ?? null,
      baseFeeHkd: fee ? Number(fee.base_fee_hkd) : 185,
      shippingInsuranceHkd: fee ? Number(fee.shipping_insurance_hkd) : 65,
      partnerDiscountHkd: fee ? Number(fee.partner_discount_hkd) : 0,
      turnaroundLabel: fee?.turnaround_label ?? "45–65 日",
      isEstimatedFee: fee?.is_estimated ?? ag === "GEA",
      gemRateRatio: gemRatio,
      popTotalGraded: pop?.total_graded != null ? Number(pop.total_graded) : null,
    });
  }

  return {
    canonical_id: params.cardId,
    advisory_only: true as const,
    selected_agency: selected,
    has_grounded_prices: rawNm !== null && g10 !== null,
    raw_nm_hkd: rawNm,
    evaluation: byAgency[selected],
    by_agency: byAgency,
  };
}

/**
 * Factory-Sealed Box & Special Gift Box Domain Query (`GET /api/v1/sealed`)
 * Supports JAN/UPC barcode exact match, brand/lang/category filtering, fuzzy alias search,
 * FX-converted HKD prices with 30-day freshness metadata, and linked promo card box contents.
 */
export async function queryV1Sealed(params: {
  sealedId?: string;
  barcode?: string;
  brand?: string;
  lang?: string;
  category?: string;
  setId?: string;
  setCode?: string;
  q?: string;
  uiLang?: UiLocale;
  includeContents?: boolean;
  includeAdminMeta?: boolean;
  limit?: number;
  offset?: number;
}) {
  const uiLang: UiLocale = params.uiLang ?? "zh-HK";
  const where: string[] = [];
  const values: unknown[] = [];

  if (params.sealedId?.trim()) {
    values.push(params.sealedId.trim());
    where.push(`sp.sealed_canonical_id = $${values.length}`);
  }
  if (params.barcode?.trim()) {
    const cleanBarcode = params.barcode.trim().replace(/[^0-9A-Za-z]/g, "");
    if (cleanBarcode) {
      values.push(cleanBarcode);
      where.push(
        `EXISTS (SELECT 1 FROM catalog.sealed_barcodes sb WHERE sb.sealed_canonical_id = sp.sealed_canonical_id AND sb.barcode = $${values.length})`,
      );
    }
  }
  const normBrand = normalizeGameCodeInput(params.brand);
  if (normBrand) {
    values.push(normBrand);
    where.push(`sp.game_code = $${values.length}`);
  }
  const normLang = normalizeLangCodeInput(params.lang);
  if (normLang) {
    values.push(normLang);
    where.push(`sp.language = $${values.length}`);
  }
  if (params.category?.trim()) {
    values.push(params.category.trim().toUpperCase());
    where.push(`sp.product_category = $${values.length}`);
  }
  if (params.setId?.trim()) {
    values.push(params.setId.trim());
    where.push(`(sp.set_id = $${values.length} OR LOWER(sp.set_code) = LOWER($${values.length}))`);
  } else if (params.setCode?.trim()) {
    values.push(params.setCode.trim());
    where.push(`LOWER(sp.set_code) = LOWER($${values.length})`);
  }
  if (params.q?.trim()) {
    const rawQ = params.q.trim();
    const normQ = rawQ.toLowerCase().replace(/\s+/g, "");
    const coreQ = rawQ
      .replace(
        /(?:強化拡張パック|拡張パック|ハイクラスパック|コンセプトパック|ブースターパック|エクストラブースター|プレミアムブースター|ポケモンカードゲーム|スカーレット[&＆]バイオレット|ソード[&＆]シールド|サン[&＆]ムーン|強化擴充包|强化扩充包|高級擴充包|高级扩充包|擴充包|扩充包|補充包|补充包|寶可夢集換式卡牌遊戲|宝可梦集换式卡牌游戏|原封卡盒|原封盒|原封|卡盒|盒裝|盒装)/gi,
        " ",
      )
      .replace(
        /\b(?:pok[eé]mon\s+tcg|one\s+piece\s+card\s+game|booster\s+display\s+box|booster\s+box|display\s+box|factory\s+sealed|sealed\s+box|shrink\s+wrapped|box)\b/gi,
        " ",
      )
      .replace(/[「」『』【】\[\]()（）·・/\\]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    const coreNorm = coreQ.toLowerCase().replace(/\s+/g, "");

    values.push(`%${rawQ}%`);
    const pLike = `$${values.length}`;
    values.push(normQ);
    const pNorm = `$${values.length}`;

    const qClauses: string[] = [
      `sp.sealed_canonical_id ILIKE ${pLike}`,
      `sp.set_code ILIKE ${pLike}`,
      `sp.name_tc ILIKE ${pLike}`,
      `sp.name_sc ILIKE ${pLike}`,
      `sp.name_en ILIKE ${pLike}`,
      `COALESCE(sp.name_jp, '') ILIKE ${pLike}`,
      `(LENGTH(COALESCE(sp.name_jp, '')) >= 4 AND ${pNorm} LIKE '%' || LOWER(REGEXP_REPLACE(sp.name_jp, '\\s+', '', 'g')) || '%')`,
      `EXISTS (
        SELECT 1 FROM catalog.sealed_product_aliases sa
        WHERE sa.sealed_canonical_id = sp.sealed_canonical_id
          AND (
            sa.alias_text ILIKE ${pLike}
            OR sa.alias_norm LIKE '%' || ${pNorm} || '%'
            OR (LENGTH(sa.alias_norm) >= 4 AND ${pNorm} LIKE '%' || sa.alias_norm || '%')
          )
      )`,
      `EXISTS (
        SELECT 1 FROM catalog.sealed_barcodes sb2
        WHERE sb2.sealed_canonical_id = sp.sealed_canonical_id
          AND sb2.barcode ILIKE ${pLike}
      )`,
    ];

    if (coreQ.length >= 2 && coreNorm !== normQ) {
      values.push(`%${coreQ}%`);
      const pCoreLike = `$${values.length}`;
      values.push(coreNorm);
      const pCoreNorm = `$${values.length}`;
      qClauses.push(
        `sp.set_code ILIKE ${pCoreLike}`,
        `sp.name_tc ILIKE ${pCoreLike}`,
        `sp.name_sc ILIKE ${pCoreLike}`,
        `sp.name_en ILIKE ${pCoreLike}`,
        `COALESCE(sp.name_jp, '') ILIKE ${pCoreLike}`,
        `EXISTS (
          SELECT 1 FROM catalog.sealed_product_aliases sa2
          WHERE sa2.sealed_canonical_id = sp.sealed_canonical_id
            AND (sa2.alias_text ILIKE ${pCoreLike} OR sa2.alias_norm LIKE '%' || ${pCoreNorm} || '%')
        )`,
      );
    }

    const coreTokens = coreQ
      .split(/\s+/)
      .map((t) => t.trim())
      .filter((t) => t.length >= 2)
      .slice(0, 4);
    if (coreTokens.length >= 2) {
      const tokenAnds: string[] = [];
      for (const tok of coreTokens) {
        values.push(`%${tok}%`);
        const pTok = `$${values.length}`;
        tokenAnds.push(
          `CONCAT_WS(' ', sp.set_code, sp.name_tc, sp.name_sc, sp.name_en, COALESCE(sp.name_jp, '')) ILIKE ${pTok}`,
        );
      }
      qClauses.push(`(${tokenAnds.join(" AND ")})`);
    }

    where.push(`(${qClauses.join(" OR ")})`);
  }

  const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
  const limit = Math.min(Math.max(params.limit ?? 120, 1), 300);
  const offset = Math.max(params.offset ?? 0, 0);

  const [countRes, rowsRes, catCountsRes] = await Promise.all([
    dbQuery<{ cnt: string }>(`SELECT COUNT(*) AS cnt FROM catalog.sealed_products sp ${whereSql}`, values),
    dbQuery<Record<string, unknown>>(
      `
      SELECT sp.sealed_canonical_id, sp.game_code, sp.language, sp.product_category,
             sp.set_id, sp.set_code, sp.series_era, sp.name_jp, sp.name_en, sp.name_sc, sp.name_tc,
             sp.release_date::text AS release_date, sp.release_year,
             sp.msrp_currency, sp.msrp_amount, sp.packs_count, sp.promo_cards_count,
             sp.shrink_wrap_standard, sp.image_path, sp.catalog_origin,
             mp.market_price_hkd, mp.low_30d_hkd, mp.high_30d_hkd,
             mp.price_date, mp.source_track, mp.freshness_status
      FROM catalog.sealed_products sp
      LEFT JOIN LATERAL (
        SELECT
          ROUND(p.market_price_usd * 7.8, 0) AS market_price_hkd,
          CASE WHEN p.low_30d_usd IS NOT NULL THEN ROUND(p.low_30d_usd * 7.8, 0) ELSE NULL END AS low_30d_hkd,
          CASE WHEN p.high_30d_usd IS NOT NULL THEN ROUND(p.high_30d_usd * 7.8, 0) ELSE NULL END AS high_30d_hkd,
          p.price_date::text AS price_date,
          p.source_track,
          CASE
            WHEN p.source_track = 'verified_market_snapshot'
                 AND p.price_date >= (CURRENT_DATE - INTERVAL '30 days')::date
            THEN 'fresh'
            ELSE 'stale'
          END AS freshness_status
        FROM price_engine.sealed_market_prices p
        WHERE p.sealed_canonical_id = sp.sealed_canonical_id
        ORDER BY
          CASE WHEN p.source_track = 'verified_market_snapshot' THEN 0 ELSE 1 END ASC,
          p.price_date DESC
        LIMIT 1
      ) mp ON TRUE
      ${whereSql}
      ORDER BY
        CASE WHEN sp.image_path IS NOT NULL AND sp.image_path <> '' THEN 0 ELSE 1 END ASC,
        CASE WHEN mp.source_track = 'verified_market_snapshot' THEN mp.market_price_hkd ELSE NULL END DESC NULLS LAST,
        sp.release_date DESC NULLS LAST,
        sp.release_year DESC,
        sp.sealed_canonical_id ASC
      LIMIT $${values.length + 1} OFFSET $${values.length + 2}
      `,
      [...values, limit, offset],
    ),
    dbQuery<{ product_category: string; cnt: string }>(
      `
      SELECT sp.product_category, COUNT(*)::text AS cnt
      FROM catalog.sealed_products sp
      ${whereSql}
      GROUP BY sp.product_category
      ORDER BY COUNT(*) DESC
      `,
      values,
    ),
  ]);

  const sealedIds = rowsRes.rows.map((r) => String(r.sealed_canonical_id));
  const barcodesByBox = new Map<string, string[]>();
  const contentsByBox = new Map<string, V1SealedBoxContentItem[]>();
  const locksByBox = new Map<string, string[]>();

  if (sealedIds.length > 0) {
    const [bcRes, ctRes, lockRes] = await Promise.all([
      dbQuery<{ sealed_canonical_id: string; barcode: string }>(
        `SELECT sealed_canonical_id, barcode FROM catalog.sealed_barcodes WHERE sealed_canonical_id = ANY($1::text[]) ORDER BY barcode ASC`,
        [sealedIds],
      ),
      params.includeContents !== false
        ? dbQuery<Record<string, unknown>>(
            `
            SELECT sc.content_id, sc.sealed_canonical_id, sc.slot_type, sc.card_canonical_id,
                   sc.card_number_hint, sc.item_label_tc, sc.item_label_sc, sc.item_label_en,
                   sc.item_label_jp, sc.quantity, c.image_path AS card_image_path
            FROM catalog.sealed_box_contents sc
            LEFT JOIN catalog.cards c ON c.canonical_id = sc.card_canonical_id
            WHERE sc.sealed_canonical_id = ANY($1::text[])
            ORDER BY
              CASE sc.slot_type
                WHEN 'PROMO_CARD' THEN 0
                WHEN 'DECK' THEN 1
                WHEN 'BOOSTER_PACK' THEN 2
                ELSE 3
              END ASC,
              sc.content_id ASC
            `,
            [sealedIds],
          )
        : Promise.resolve({ rows: [] as Array<Record<string, unknown>> }),
      params.includeAdminMeta
        ? dbQuery<{ record_pk: string; field_name: string }>(
            `SELECT record_pk, field_name FROM admin_ops.manual_overrides WHERE schema_name = 'catalog' AND table_name = 'sealed_products' AND record_pk = ANY($1::text[])`,
            [sealedIds],
          )
        : Promise.resolve({ rows: [] as Array<{ record_pk: string; field_name: string }> }),
    ]);

    for (const row of lockRes.rows) {
      const arr = locksByBox.get(row.record_pk) ?? [];
      arr.push(row.field_name);
      locksByBox.set(row.record_pk, arr);
    }

    for (const b of bcRes.rows) {
      const list = barcodesByBox.get(b.sealed_canonical_id) ?? [];
      list.push(b.barcode);
      barcodesByBox.set(b.sealed_canonical_id, list);
    }

    for (const c of ctRes.rows) {
      const boxId = String(c.sealed_canonical_id);
      const labelTc = String(c.item_label_tc ?? "");
      const labelSc = String(c.item_label_sc ?? labelTc);
      const labelEn = String(c.item_label_en ?? labelTc);
      const labelJp = (c.item_label_jp as string | null) ?? null;
      const localizedLabel =
        uiLang === "en"
          ? labelEn
          : uiLang === "zh-CN"
            ? labelSc
            : uiLang === "ja"
              ? (labelJp ?? labelEn)
              : labelTc;
      const list = contentsByBox.get(boxId) ?? [];
      list.push({
        contentId: String(c.content_id),
        slotType: String(c.slot_type) as V1SealedBoxContentItem["slotType"],
        cardCanonicalId: (c.card_canonical_id as string | null) ?? null,
        cardNumberHint: (c.card_number_hint as string | null) ?? null,
        label: localizedLabel,
        labelTc,
        labelSc,
        labelEn,
        labelJp,
        quantity: Number(c.quantity ?? 1),
        cardImageUrl: buildV1ImageProxyUrl((c.card_image_path as string | null) ?? null),
      });
      contentsByBox.set(boxId, list);
    }
  }

  const products: V1SealedProductItem[] = rowsRes.rows.map((r) => {
    const sid = String(r.sealed_canonical_id);
    const gameCode = String(r.game_code);
    const langCode = String(r.language);
    const nameTc = String(r.name_tc ?? "");
    const nameSc = String(r.name_sc ?? nameTc);
    const nameEn = String(r.name_en ?? nameTc);
    const nameJp = (r.name_jp as string | null) ?? null;
    const displayName = pickLocalizedCardName(
      { nameTc, nameSc, nameEn, nameJp },
      langCode === "EN" && uiLang === "en" ? "en" : uiLang,
    );
    const imgPath = (r.image_path as string | null) ?? null;
    const track = (r.source_track as "verified_market_snapshot" | "msrp_reference" | null) ?? null;
    const isVerifiedMarket = track === "verified_market_snapshot";
    return {
      sealedId: sid,
      sealedCanonicalId: sid,
      gameCode,
      brand: gameCodeToBrandLabel(gameCode),
      language: langCode,
      langCode,
      languageLabel: langCodeToDisplayLabel(langCode),
      productCategory: String(r.product_category) as V1SealedProductItem["productCategory"],
      setId: (r.set_id as string | null) ?? null,
      setCode: String(r.set_code),
      seriesEra: String(r.series_era),
      name: displayName,
      nameTc,
      nameSc,
      nameEn,
      nameJp,
      releaseDate: (r.release_date as string | null) ?? null,
      releaseYear: Number(r.release_year),
      msrpCurrency: (r.msrp_currency as string | null) ?? null,
      msrpAmount: r.msrp_amount != null ? Number(r.msrp_amount) : null,
      packsCount: r.packs_count != null ? Number(r.packs_count) : null,
      promoCardsCount: Number(r.promo_cards_count ?? 0),
      shrinkWrapStandard: String(r.shrink_wrap_standard ?? "FACTORY_SHRINK"),
      imagePath: imgPath,
      imageUrl: buildV1ImageProxyUrl(imgPath),
      marketPriceHKD: isVerifiedMarket && r.market_price_hkd != null ? Number(r.market_price_hkd) : null,
      low30dHKD: isVerifiedMarket && r.low_30d_hkd != null ? Number(r.low_30d_hkd) : null,
      high30dHKD: isVerifiedMarket && r.high_30d_hkd != null ? Number(r.high_30d_hkd) : null,
      priceDate: (r.price_date as string | null) ?? null,
      priceTrack: track,
      freshnessStatus: (r.freshness_status as "fresh" | "stale" | null) ?? null,
      barcodes: barcodesByBox.get(sid) ?? [],
      contents: contentsByBox.get(sid) ?? [],
      catalogOrigin: String(r.catalog_origin ?? "OFFICIAL_SEALED_CATALOG"),
      source: "postgresql",
      ...(params.includeAdminMeta ? { lockedFields: locksByBox.get(sid) ?? [] } : {}),
    };
  });

  const categories = catCountsRes.rows.map((r) => ({
    category: r.product_category,
    count: Number(r.cnt),
  }));

  return {
    dbAvailable: true,
    source: "postgresql",
    totalCount: Number(countRes.rows[0]?.cnt ?? 0),
    categories,
    products,
  };
}
