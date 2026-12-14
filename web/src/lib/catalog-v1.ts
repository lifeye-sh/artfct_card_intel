import "server-only";
import { dbQuery } from "./db";
import {
  buildTimeframeWindows,
  buildV1ImageProxyUrl,
  calculateAgencyGradingEv,
  extractCharacterBaseName,
  gameCodeToBrandLabel,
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
  dataSourceMode: string | null;
  provenanceLabel: string | null;
  matchedAlias?: string | null;
  catalogOrigin: "OFFICIAL_CATALOG";
  source: "postgresql";
  lockedFields?: string[];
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
    const namePrimary =
      (r.set_name_primary as string | null) ??
      (r.set_name_en as string | null) ??
      (r.set_name_jp as string | null) ??
      String(r.set_code);
    const coverPath = (r.cover_image_path as string | null) ?? null;
    const symbolPath = (r.symbol_image_path as string | null) ?? null;
    const gameCode = String(r.game_code);
    const langCode = String(r.language);
    const seriesEra = (r.series_era as string | null) ?? null;
    return {
      id: setId,
      code: String(r.set_code),
      label: `${String(r.set_code)} · ${namePrimary}`,
      name: namePrimary,
      nameTc: (r.set_name_tc as string | null) ?? null,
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

  // Build era summaries aligned with taxonomy order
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
             s.set_name_primary, s.release_year,
             cps.raw_nm_hkd, cps.primary_graded_hkd, cps.primary_graded_label,
             cps.reference_price_hkd, cps.data_source_mode, cps.provenance_label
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
    const setName = (r.set_name_primary as string | null) ?? setCode;
    const cardNumber = String(r.card_number ?? "");
    const langCode = String(r.language);
    const rawPriceHKD = r.raw_nm_hkd != null ? Number(r.raw_nm_hkd) : null;
    const gradedPriceHKD = r.primary_graded_hkd != null ? Number(r.primary_graded_hkd) : null;
    const gradedLabel = (r.primary_graded_label as string | null) ?? "PSA 10";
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

  // 1. Check community_slang_entries first (unless raw=true)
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
           s.set_name_primary, s.release_year,
           cps.raw_nm_hkd, cps.primary_graded_hkd, cps.primary_graded_label,
           cps.reference_price_hkd, cps.data_source_mode, cps.provenance_label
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
    const setName = (r.set_name_primary as string | null) ?? setCode;
    const cardNumber = String(r.card_number ?? "");
    const langCode = String(r.language);
    const rawPriceHKD = r.raw_nm_hkd != null ? Number(r.raw_nm_hkd) : null;
    const gradedPriceHKD = r.primary_graded_hkd != null ? Number(r.primary_graded_hkd) : null;
    const gradedLabel = (r.primary_graded_label as string | null) ?? "PSA 10";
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

export async function queryV1Variants(cardId: string) {
  const res = await dbQuery<Record<string, unknown>>(
    `
    SELECT v.variant_canonical_id, v.base_canonical_id, v.variant_label, v.variant_name,
           v.finish, v.print_edition, v.image_path, v.updated_at::text AS updated_at,
           m_latest.price_hkd, m_latest.raw_price, m_latest.currency_source, m_latest.condition_type
    FROM catalog.card_variants v
    LEFT JOIN LATERAL (
      SELECT
        ROUND(m.amount * CASE UPPER(m.currency)
          WHEN 'HKD' THEN 1 WHEN 'JPY' THEN 0.052 WHEN 'TWD' THEN 0.24 WHEN 'CNY' THEN 1.08 ELSE 7.8 END, 2) AS price_hkd,
        m.amount AS raw_price,
        UPPER(m.currency) AS currency_source,
        m.condition_type
      FROM catalog.market_snapshots m
      WHERE m.variant_canonical_id = v.variant_canonical_id AND m.amount > 0
      ORDER BY m.as_of_date DESC NULLS LAST
      LIMIT 1
    ) m_latest ON TRUE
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
        priceHKD: r.price_hkd != null ? Number(r.price_hkd) : null,
        rawPrice: r.raw_price != null ? Number(r.raw_price) : null,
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

export async function queryV1DevMarket(cardId: string) {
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
      WHERE canonical_id = $1 AND (price_usd > 0 OR price_jpy > 0)
      ORDER BY price_date ASC
      LIMIT 2500
      `,
      [cardId],
    ),
    dbQuery<Record<string, unknown>>(
      `
      SELECT sale_id, source_platform, sold_at::text AS sold_at, price_original, currency,
             ROUND(price_usd * 7.8, 2) AS price_hkd, condition_type, raw_condition,
             grading_company, grade, region_code, is_outlier
      FROM price_engine.owned_external_sales
      WHERE canonical_id = $1 AND is_outlier = FALSE
      ORDER BY sold_at DESC
      LIMIT 40
      `,
      [cardId],
    ),
    // Enforces min_contributing_stores >= 2 anonymity threshold!
    dbQuery<{ median_hkd: string | null; sales_vol: string; store_cnt: string; latest_at: string | null }>(
      `
      SELECT
        PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY price_usd * 7.8)::numeric(14,2) AS median_hkd,
        COUNT(*) AS sales_vol,
        COUNT(DISTINCT partner_store_id) AS store_cnt,
        MAX(sold_at)::text AS latest_at
      FROM price_engine.partner_store_sales
      WHERE canonical_id = $1 AND is_outlier = FALSE AND region_code = 'HK'
      `,
      [cardId],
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
    dbQuery<Record<string, unknown>>(
      `
      SELECT condition_type, grader, grade, price_type, amount, UPPER(currency) AS currency,
             market_region, as_of_date::text AS as_of_date,
             ROUND(amount * CASE UPPER(currency)
               WHEN 'HKD' THEN 1 WHEN 'JPY' THEN 0.052 WHEN 'TWD' THEN 0.24 WHEN 'CNY' THEN 1.08 ELSE 7.8 END, 2) AS price_hkd
      FROM catalog.market_snapshots
      WHERE canonical_id = $1 AND amount > 0
      ORDER BY as_of_date DESC NULLS LAST
      LIMIT 60
      `,
      [cardId],
    ),
    queryV1Variants(cardId),
  ]);

  const sum = summaryRes.rows[0] ?? null;

  // Group chart points by condition key (`RAW`, `PSA 10`, etc.)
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

  // Default series for price_series / price_series_by_range
  const primaryKey = realSeriesByCondition["RAW"]
    ? "RAW"
    : realSeriesByCondition["PSA 10"]
      ? "PSA 10"
      : Object.keys(realSeriesByCondition)[0];
  const primaryWindows = primaryKey ? realSeriesByCondition[primaryKey] : null;

  // Build realReference from summary + catalog.market_snapshots tiers + variants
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
  }));
  const allTierPrices = tiers.map((t) => t.priceHKD).filter((n) => Number.isFinite(n) && n > 0).sort((a, b) => a - b);
  const rawHkd = sum?.raw_nm_hkd != null ? Number(sum.raw_nm_hkd) : null;
  const psa10Hkd = sum?.psa10_hkd != null ? Number(sum.psa10_hkd) : null;
  const psa9Hkd = sum?.psa9_hkd != null ? Number(sum.psa9_hkd) : null;
  const refMedian =
    rawHkd ??
    (sum?.reference_price_hkd != null ? Number(sum.reference_price_hkd) : null) ??
    (allTierPrices.length > 0 ? allTierPrices[Math.floor(allTierPrices.length / 2)] : null);

  // Partner HK anonymity guard: strictly >= 2 distinct partner stores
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

  // Build standard summary map per agency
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

  // 7-agency POP normalized matrix (anti-zero strictly preserved, dual camelCase + snake_case!)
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
        // Admin console camelCase fields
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
        // App v2 NormalizedAgencyPopEntry snake_case fields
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
    currencySource: v.currencySource,
    rawPrice: v.rawPrice,
  }));

  return {
    dbAvailable: true,
    cardId,
    is_dev_mock: false,
    data_source_mode: (sum?.data_source_mode as string) ?? (tiers.length > 0 ? "hybrid" : "unavailable"),
    provenance_label: (sum?.provenance_label as string | null) ?? null,
    raw_hkd: rawHkd,
    psa10_hkd: psa10Hkd,
    psa9_hkd: psa9Hkd,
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
      available: refMedian !== null || tiers.length > 0 || conditions.length > 0,
      rawHKD: rawHkd,
      minHKD: allTierPrices[0] ?? (conditions[0]?.minHKD ?? null),
      medianHKD: refMedian,
      maxHKD: allTierPrices[allTierPrices.length - 1] ?? (conditions[0]?.maxHKD ?? null),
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
  release_year: number | null;
  raw_nm_hkd: string | null;
  primary_graded_hkd: string | null;
  primary_graded_label: string | null;
  reference_price_hkd: string | null;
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
  const setName = r.set_name_primary ?? setCode;
  const cardNumber = String(r.card_number ?? "");
  const langCode = String(r.language);
  const rawPriceHKD = r.raw_nm_hkd != null ? Number(r.raw_nm_hkd) : null;
  const gradedPriceHKD = r.primary_graded_hkd != null ? Number(r.primary_graded_hkd) : null;
  const gradedLabel = r.primary_graded_label ?? "PSA 10";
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
         s.set_name_primary, s.release_year,
         p.raw_nm_hkd, p.primary_graded_hkd, p.primary_graded_label,
         p.reference_price_hkd, p.data_source_mode, p.provenance_label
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

  // 1. Exact canonical_id lookup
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

  // 2. Multi-step fallback anchor lookup when cardId is empty or unmapped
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

  // Resolve setId from setCode or setName if anchorRow was not found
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

  // 3. Extract core character name(s) from cardName (plus cross-language species alias expansion if available)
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

  // 4. Query same-character & same-set candidates in parallel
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

  // Apply strict character word-boundary verification on cardName fields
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
