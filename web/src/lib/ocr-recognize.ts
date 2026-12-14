import "server-only";
import crypto from "node:crypto";
import { queryV1Sealed, queryV1Search } from "./catalog-v1";
import {
  buildV1ImageProxyUrl,
  gameCodeToBrandLabel,
  langCodeToDisplayLabel,
  type CanonicalGameCode,
} from "./catalog-v1-core";
import { dbQuery } from "./db";
import { ensureIntegrationSettingsLoaded, getEffectiveSettingSync } from "./integration-settings";
import { saveOcrLogImages } from "./ocr-log-images";
import sealedVisualIndexJson from "./sealedVisualIndex.generated.json";
import {
  buildCardNumberSearchVariants,
  buildOcrMarketPriceSnapshot,
  buildOcrPaginationMeta,
  buildOllamaEndpointUrl,
  categoryLabelToGameCode,
  DEFAULT_OCR_USER_PROMPT,
  DEFAULT_OLLAMA_BASE_URL,
  DEFAULT_OLLAMA_KEEP_ALIVE,
  DEFAULT_OPENROUTER_BASE_URL,
  DEFAULT_OPENROUTER_VISION_MODELS,
  extractLeadingCardSortNumber,
  extractSetCodeCandidate,
  GEMINI_OCR_RESPONSE_SCHEMA,
  isRetiredVisionModelSlug,
  languageLabelToLangCode,
  matchSealedVisualFingerprintEntries,
  normalizeCardNumberForSet,
  normalizeCategory,
  normalizeLanguage,
  normalizeOcrPagination,
  normalizePrimaryProvider,
  parseFallbackModelList,
  parseImageDataUrl,
  parseMetadataLookupHints,
  parseStructuredModelJson,
  renderOcrSystemPrompt,
  resolveOcrProviderOrder,
  resolvePromoSetOverride,
  scoreCardNameSimilarity,
  scoreCatalogAlignmentCandidate,
  shouldAcceptP1SetMatch,
  shouldCircuitBreakCloudStatus,
  stripSetNameGenericSuffixes,
  type OcrMarketPriceSnapshot,
  type OcrPaginationMeta,
  type OcrPrimaryProvider,
  type ParsedImageDataUrl,
  type ParsedMetadataLookupHints,
  type ParsedModelRecognition,
  type RawCardPriceSummaryInput,
  type RecognitionCandidate,
  type RecognizeCardRequestBody,
  type RecognizedIdentityPayload,
  type SealedVisualFingerprintEntry,
} from "./ocr-recognize-core";

const SEALED_VISUAL_INDEX: readonly SealedVisualFingerprintEntry[] = Array.isArray(sealedVisualIndexJson)
  ? (sealedVisualIndexJson as SealedVisualFingerprintEntry[])
  : [];

export interface CatalogMatchSummary {
  canonicalId: string;
  setId: string;
  setCode: string;
  setLabel: string;
  cardNumber: string;
  cardName: string;
  rarity: string | null;
  imageUrl: string | null;
  matchReason: string;
  referencePriceHKD?: number | null;
  rawPriceHKD?: number | null;
  gradedPriceHKD?: number | null;
  gradedLabel?: string | null;
  psa10PriceHKD?: number | null;
  psa9PriceHKD?: number | null;
  marketPrice?: OcrMarketPriceSnapshot | null;
}

export interface OcrRecognizeResult {
  recognitionId: string | null;
  status: "matched" | "uncertain" | "failed" | "fallback";
  source: "gemini-vision" | "ollama-vision" | "catalog-hint-lookup" | "fallback-fixture";
  tier: 1 | 2 | 3;
  model: string;
  confidence: number;
  canonicalId: string | null;
  rarity?: string | null;
  swappedFrontBack: boolean;
  identity?: RecognizedIdentityPayload;
  candidates?: RecognitionCandidate[];
  pagination?: OcrPaginationMeta;
  catalogMatch?: CatalogMatchSummary | null;
  marketPrice?: OcrMarketPriceSnapshot | null;
  uncertainFields?: string[];
  labelCardMismatch?: boolean;
  mismatchNote?: string;
  debugReason?: string;
  latencyMs: number;
  promptPreview?: string;
}

export interface OcrRuntimeOverrides {
  primaryProvider?: OcrPrimaryProvider;
  openRouterBaseUrl?: string;
  openRouterModel?: string;
  openRouterFallbackModels?: string;
  geminiModel?: string;
  ollamaBaseUrl?: string;
  ollamaModel?: string;
  ollamaKeepAlive?: string;
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
  minCatalogConfidence?: number;
  systemPrompt?: string;
  extraRules?: string;
  userPrompt?: string;
  includePromptPreview?: boolean;
}

interface CloudCircuitState {
  keyHash: string;
  blockedUntil: number;
  reason: string;
}

const globalForOcr = globalThis as unknown as {
  __cardIntelOpenRouterCircuit?: CloudCircuitState | null;
  __cardIntelGeminiCircuit?: CloudCircuitState | null;
  __cardIntelOllamaCircuit?: CloudCircuitState | null;
};

export function resetOcrCircuitBreakers(): void {
  globalForOcr.__cardIntelOpenRouterCircuit = null;
  globalForOcr.__cardIntelGeminiCircuit = null;
  globalForOcr.__cardIntelOllamaCircuit = null;
}

export function getOcrCircuitStatus(): {
  openrouter: { open: boolean; blockedUntil: string | null; reason: string | null };
  gemini: { open: boolean; blockedUntil: string | null; reason: string | null };
  ollama: { open: boolean; blockedUntil: string | null; reason: string | null };
} {
  const now = Date.now();
  const fmt = (c: CloudCircuitState | null | undefined) => {
    if (!c || now >= c.blockedUntil) {
      return { open: false, blockedUntil: null, reason: null };
    }
    return {
      open: true,
      blockedUntil: new Date(c.blockedUntil).toISOString(),
      reason: c.reason,
    };
  };
  return {
    openrouter: fmt(globalForOcr.__cardIntelOpenRouterCircuit),
    gemini: fmt(globalForOcr.__cardIntelGeminiCircuit),
    ollama: fmt(globalForOcr.__cardIntelOllamaCircuit),
  };
}

export interface OllamaInstalledModel {
  name: string;
  sizeMb: number;
  parameterSize: string | null;
  family: string | null;
}

export async function listOllamaInstalledModels(baseUrlOverride?: string): Promise<{
  ok: boolean;
  baseUrl: string;
  models: OllamaInstalledModel[];
  error?: string;
}> {
  await ensureIntegrationSettingsLoaded();
  const baseUrl =
    (baseUrlOverride ?? "").trim() ||
    getEffectiveSettingSync("OLLAMA_BASE_URL") ||
    DEFAULT_OLLAMA_BASE_URL;
  const apiKey = getEffectiveSettingSync("OLLAMA_API_KEY");
  const tagsUrl = buildOllamaEndpointUrl(baseUrl, "/api/tags");

  try {
    const headers: Record<string, string> = { Accept: "application/json" };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    const res = await fetch(tagsUrl, {
      method: "GET",
      headers,
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) {
      return {
        ok: false,
        baseUrl,
        models: [],
        error: `Ollama /api/tags 返回 HTTP ${res.status}`,
      };
    }
    const payload = (await res.json()) as {
      models?: Array<{
        name?: string;
        size?: number;
        details?: { parameter_size?: string; family?: string };
      }>;
    };
    const models: OllamaInstalledModel[] = (payload.models ?? [])
      .filter((m) => typeof m.name === "string" && m.name.trim().length > 0)
      .map((m) => ({
        name: m.name!.trim(),
        sizeMb: typeof m.size === "number" ? Math.round(m.size / (1024 * 1024)) : 0,
        parameterSize: m.details?.parameter_size ?? null,
        family: m.details?.family ?? null,
      }));
    return { ok: true, baseUrl, models };
  } catch (err) {
    return {
      ok: false,
      baseUrl,
      models: [],
      error: `无法连接 Ollama (${tagsUrl}): ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

function hashKey(secret: string): string {
  return crypto.createHash("sha256").update(secret).digest("hex").slice(0, 16);
}

function isCircuitOpen(circuit: CloudCircuitState | null | undefined, currentKey: string): string | null {
  if (!circuit || !currentKey) return null;
  if (circuit.keyHash !== hashKey(currentKey)) return null;
  if (Date.now() < circuit.blockedUntil) return circuit.reason;
  return null;
}

function parseClampedFloat(raw: string | undefined, fallback: number, min: number, max: number): number {
  const n = Number.parseFloat((raw ?? "").trim());
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function parseClampedInt(raw: string | undefined, fallback: number, min: number, max: number): number {
  const n = Number.parseInt((raw ?? "").trim(), 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

interface SetMatchRow {
  set_id: string;
  game_code: string;
  language: string;
  set_code: string;
  set_name_primary: string;
  set_name_en: string | null;
  set_name_jp: string | null;
  set_name_tc: string | null;
  set_name_sc: string | null;
  printed_total: number | null;
  release_year: number | null;
}

interface CardMatchRow {
  canonical_id: string;
  set_id: string;
  set_code: string;
  set_name_primary: string;
  set_name_tc: string | null;
  set_name_en: string | null;
  set_name_jp: string | null;
  printed_total: number | null;
  game_code: string;
  language: string;
  card_number: string;
  card_name_primary: string;
  card_name_en: string | null;
  card_name_jp: string | null;
  card_name_tc: string | null;
  card_name_sc: string | null;
  rarity: string | null;
  release_year: number | null;
  image_path: string | null;
}

function formatSetLabel(row: {
  set_code: string;
  set_name_primary: string;
  set_name_tc?: string | null;
  set_name_en?: string | null;
  set_name_jp?: string | null;
}): string {
  const display = row.set_name_tc || row.set_name_en || row.set_name_jp || row.set_name_primary;
  if (!display) return row.set_code;
  if (display.toUpperCase().startsWith(row.set_code.toUpperCase())) return display;
  return `${row.set_code} ${display}`;
}

function pickCardNameForLanguage(row: CardMatchRow, language: RecognizedIdentityPayload["language"]): string {
  if (language === "英文") return row.card_name_en || row.card_name_primary;
  if (language === "日文") return row.card_name_jp || row.card_name_primary;
  if (language === "繁體中文") return row.card_name_tc || row.card_name_primary;
  if (language === "簡體中文") return row.card_name_sc || row.card_name_tc || row.card_name_primary;
  return row.card_name_primary;
}

function scoreNameSimilarity(queryName: string, row: CardMatchRow): number {
  return scoreCardNameSimilarity(queryName, [
    row.card_name_primary,
    row.card_name_en,
    row.card_name_jp,
    row.card_name_tc,
    row.card_name_sc,
  ]);
}

function scoreRowForAlignment(
  identity: RecognizedIdentityPayload,
  row: CardMatchRow,
  langCode: string | null,
  numberVariantsUpper: string[],
) {
  return scoreCatalogAlignmentCandidate({
    queryCardName: identity.cardName,
    queryCardSet: identity.cardSet,
    queryYear: identity.year,
    queryLangCode: langCode,
    numberVariantsUpper,
    candidate: {
      cardNumber: row.card_number,
      language: row.language,
      setCode: row.set_code,
      releaseYear: row.release_year,
      cardNames: [
        row.card_name_primary,
        row.card_name_en,
        row.card_name_jp,
        row.card_name_tc,
        row.card_name_sc,
      ],
      setNames: [
        row.set_name_primary,
        row.set_name_en,
        row.set_name_jp,
        row.set_name_tc,
      ],
    },
  });
}

async function resolveSetInCatalog(identity: RecognizedIdentityPayload): Promise<{
  set: SetMatchRow | null;
  preserveBarePromoNumber: boolean;
  signal: string | null;
}> {
  const gameCode = categoryLabelToGameCode(identity.cardCategory);
  const langCode = languageLabelToLangCode(identity.language);
  const promoOverride = resolvePromoSetOverride(identity);
  const denomMatch = /\/\s*(\d{2,3})\b/.exec(identity.cardNumber);
  const denomNum = denomMatch ? Number.parseInt(denomMatch[1], 10) : null;
  const safeDenom = denomNum && Number.isFinite(denomNum) && denomNum > 0 ? denomNum : null;
  const parsedYear = Number.parseInt((identity.year ?? "").trim(), 10);
  const safeYear = Number.isFinite(parsedYear) && parsedYear >= 1995 && parsedYear <= 2035 ? parsedYear : null;

  const codeCandidate = promoOverride?.setCode ?? extractSetCodeCandidate(identity.cardSet, identity.cardNumber);
  if (codeCandidate) {
    const compact = codeCandidate.replace(/[^A-Z0-9]/gi, "").toUpperCase();
    for (const tryLang of langCode ? [langCode, null] : [null]) {
      const res = await dbQuery<SetMatchRow>(
        `
        SELECT set_id, game_code, language, set_code, set_name_primary,
               set_name_en, set_name_jp, set_name_tc, set_name_sc, printed_total, release_year
        FROM catalog.sets
        WHERE game_code = $1
          AND ($2::text IS NULL OR language = $2)
          AND (
            UPPER(set_code) = UPPER($3)
            OR UPPER(REGEXP_REPLACE(set_code, '[^A-Za-z0-9]', '', 'g')) = $4
          )
        ORDER BY
          CASE WHEN $5::int IS NOT NULL AND printed_total = $5 THEN 0 ELSE 1 END,
          CASE WHEN $6::int IS NOT NULL AND release_year = $6 THEN 0 ELSE 1 END,
          CASE WHEN UPPER(set_code) = UPPER($3) THEN 0 ELSE 1 END,
          flagship_priority DESC, card_count DESC
        LIMIT 3
        `,
        [gameCode, tryLang, codeCandidate, compact, safeDenom, safeYear],
      );
      if (res.rows[0]) {
        const crossSuffix = tryLang === null && langCode ? `(${res.rows[0].language})` : "";
        return {
          set: res.rows[0],
          preserveBarePromoNumber: Boolean(promoOverride?.preserveBarePromoNumber),
          signal: promoOverride
            ? `promo_override:${res.rows[0].set_code}${crossSuffix}`
            : tryLang === null && langCode
              ? `set_code_cross_lang:${res.rows[0].set_code}${crossSuffix}`
              : `set_code_exact:${res.rows[0].set_code}`,
        };
      }
    }
  }

  const rawSet = identity.cardSet.trim();
  const strippedSet = stripSetNameGenericSuffixes(rawSet);
  if (rawSet.length >= 3) {
    // Try same language first, then cross-language (graded slabs often have English labels for JP/TC cards)
    for (const tryLang of langCode ? [langCode, null] : [null]) {
      const res = await dbQuery<SetMatchRow>(
        `
        SELECT set_id, game_code, language, set_code, set_name_primary,
               set_name_en, set_name_jp, set_name_tc, set_name_sc, printed_total, release_year
        FROM catalog.sets
        WHERE game_code = $1
          AND ($2::text IS NULL OR language = $2)
          AND (
            LOWER(set_name_primary) LIKE '%' || LOWER($3) || '%'
            OR LOWER(COALESCE(set_name_en, '')) LIKE '%' || LOWER($3) || '%'
            OR LOWER(COALESCE(set_name_jp, '')) LIKE '%' || LOWER($3) || '%'
            OR LOWER(COALESCE(set_name_tc, '')) LIKE '%' || LOWER($3) || '%'
            OR LOWER(COALESCE(set_name_sc, '')) LIKE '%' || LOWER($3) || '%'
            OR (LENGTH($4) >= 4 AND (
              LOWER(set_name_primary) LIKE '%' || LOWER($4) || '%'
              OR LOWER(COALESCE(set_name_en, '')) LIKE '%' || LOWER($4) || '%'
              OR (LENGTH(COALESCE(set_name_en, '')) >= 4 AND LOWER($3) LIKE '%' || LOWER(set_name_en) || '%')
              OR (LENGTH(set_name_primary) >= 4 AND LOWER($3) LIKE '%' || LOWER(set_name_primary) || '%')
            ))
          )
        ORDER BY
          CASE WHEN $5::int IS NOT NULL AND printed_total = $5 THEN 0 ELSE 1 END,
          CASE WHEN $6::int IS NOT NULL AND release_year = $6 THEN 0 ELSE 1 END,
          flagship_priority DESC, card_count DESC
        LIMIT 1
        `,
        [gameCode, tryLang, rawSet, strippedSet, safeDenom, safeYear],
      );
      if (res.rows[0]) {
        return {
          set: res.rows[0],
          preserveBarePromoNumber: Boolean(promoOverride?.preserveBarePromoNumber),
          signal:
            tryLang === null && langCode
              ? `set_name_cross_lang:${res.rows[0].set_code}(${res.rows[0].language})`
              : `set_name_match:${res.rows[0].set_code}`,
        };
      }
    }
  }

  if (safeDenom && !promoOverride) {
    const res = await dbQuery<SetMatchRow>(
      `
      SELECT set_id, game_code, language, set_code, set_name_primary,
             set_name_en, set_name_jp, set_name_tc, set_name_sc, printed_total, release_year
      FROM catalog.sets
      WHERE game_code = $1
        AND ($2::text IS NULL OR language = $2)
        AND printed_total = $3
      ORDER BY flagship_priority DESC, card_count DESC
      LIMIT 2
      `,
      [gameCode, langCode, safeDenom],
    );
    if (res.rows.length === 1) {
      return {
        set: res.rows[0],
        preserveBarePromoNumber: false,
        signal: `set_denominator_unique:${res.rows[0].set_code}`,
      };
    }
  }

  return {
    set: null,
    preserveBarePromoNumber: Boolean(promoOverride?.preserveBarePromoNumber),
    signal: null,
  };
}

function rowToCandidate(row: CardMatchRow, base: RecognizedIdentityPayload): RecognitionCandidate {
  const category = normalizeCategory(gameCodeToBrandLabel(row.game_code));
  const language = normalizeLanguage(langCodeToDisplayLabel(row.language));
  return {
    canonicalId: row.canonical_id,
    rarity: row.rarity,
    imageUrl: buildV1ImageProxyUrl(row.image_path),
    cardName: pickCardNameForLanguage(row, language),
    cardSet: formatSetLabel(row),
    cardNumber: row.card_number,
    year: row.release_year ? String(row.release_year) : base.year,
    language,
    productType: base.productType,
    cardCategory: category,
    gradingOrg: base.gradingOrg,
    gradingScore: base.gradingScore,
    certNumber: base.certNumber,
  };
}

interface CardPriceSummaryDbRow extends RawCardPriceSummaryInput {
  canonical_id: string;
}

async function fetchMarketPriceSummaryMap(
  canonicalIds: Array<string | null | undefined>,
): Promise<Map<string, CardPriceSummaryDbRow>> {
  const uniqueIds = Array.from(
    new Set(
      canonicalIds
        .map((id) => (typeof id === "string" ? id.trim() : ""))
        .filter((id) => id.length > 0),
    ),
  );
  const map = new Map<string, CardPriceSummaryDbRow>();
  if (uniqueIds.length === 0) return map;

  try {
    const res = await dbQuery<CardPriceSummaryDbRow>(
      `
      SELECT canonical_id,
             raw_nm_hkd,
             psa10_hkd,
             psa9_hkd,
             primary_graded_label,
             primary_graded_hkd,
             reference_price_hkd,
             freshness_status,
             data_source_mode,
             provenance_label,
             as_of_date::text AS as_of_date,
             updated_at::text AS updated_at
      FROM price_engine.card_price_summary
      WHERE canonical_id = ANY($1::text[])
      `,
      [uniqueIds],
    );
    for (const row of res.rows) {
      map.set(row.canonical_id, row);
    }
  } catch {
    // Non-blocking: OCR recognition should still succeed even if price summary is unavailable
  }
  return map;
}

async function fetchExactGradedRollupPriceHkd(
  canonicalId: string,
  gradingOrg?: string,
  gradingScore?: string,
): Promise<number | null> {
  const org = (gradingOrg ?? "").trim().toUpperCase();
  const scoreMatch = /^(10\+|10(?:\.0)?|9\.5|9(?:\.0)?|8\.5|8(?:\.0)?|[1-7](?:\.5|\.0)?)\b/i.exec(
    (gradingScore ?? "").trim(),
  );
  const gradeNorm = scoreMatch ? scoreMatch[1].replace(/\.0$/, "").toUpperCase() : "";
  if (!canonicalId || !org || !gradeNorm) return null;
  if (org === "PSA" && (gradeNorm === "10" || gradeNorm === "9")) return null;
  try {
    const res = await dbQuery<{ price_hkd: string }>(
      `
      SELECT ROUND(r.median_price * CASE UPPER(r.currency)
               WHEN 'HKD' THEN 1 WHEN 'JPY' THEN 0.052 WHEN 'TWD' THEN 0.24 WHEN 'CNY' THEN 1.08 ELSE 7.8 END, 2) AS price_hkd
      FROM price_engine.daily_price_rollups r
      WHERE r.canonical_id = $1
        AND COALESCE(r.variant_id, '') = ''
        AND UPPER(r.condition_type) = 'GRADED'
        AND UPPER(COALESCE(r.grading_company, '')) = $2
        AND UPPER(COALESCE(r.grade, '')) = $3
        AND r.median_price > 0
        AND r.price_date >= (CURRENT_DATE - INTERVAL '30 days')::date
        AND (
          r.source_type IN ('artfct_platform', 'external_live', 'external_chart')
          OR (r.source_type = 'partner_store_index' AND COALESCE(r.contributing_stores_count, 0) >= 2)
        )
      ORDER BY r.price_date DESC, r.sales_volume DESC
      LIMIT 1
      `,
      [canonicalId, org, gradeNorm],
    );
    const n = res.rows[0]?.price_hkd != null ? Number(res.rows[0].price_hkd) : NaN;
    return Number.isFinite(n) && n > 0 ? n : null;
  } catch {
    return null;
  }
}

async function enrichOcrOutputWithMarketPrices(
  catalogMatch: CatalogMatchSummary | null,
  candidates: RecognitionCandidate[],
  identityContext?: {
    productType?: "graded" | "raw";
    gradingOrg?: string;
    gradingScore?: string;
    recognitionStatus?: "matched" | "uncertain" | "failed" | "fallback";
  },
): Promise<{
  catalogMatch: CatalogMatchSummary | null;
  candidates: RecognitionCandidate[];
  marketPrice: OcrMarketPriceSnapshot | null;
}> {
  const priceMap = await fetchMarketPriceSummaryMap([
    catalogMatch?.canonicalId,
    ...candidates.map((c) => c.canonicalId),
  ]);
  const exactPrimaryTierPrice =
    catalogMatch && identityContext?.productType === "graded"
      ? await fetchExactGradedRollupPriceHkd(
          catalogMatch.canonicalId,
          identityContext.gradingOrg,
          identityContext.gradingScore,
        )
      : null;

  const recStatus = identityContext?.recognitionStatus ?? "matched";
  const enrichedCandidates = candidates.map((cand, idx) => {
    const row = cand.canonicalId ? priceMap.get(cand.canonicalId) : undefined;
    const snap = buildOcrMarketPriceSnapshot(row, {
      productType: cand.productType,
      gradingOrg: cand.gradingOrg,
      gradingScore: cand.gradingScore,
      recognitionStatus: idx === 0 && cand.canonicalId === catalogMatch?.canonicalId ? recStatus : "uncertain",
      exactTierPriceHKD:
        idx === 0 && cand.canonicalId === catalogMatch?.canonicalId ? exactPrimaryTierPrice : null,
    });
    return {
      ...cand,
      referencePriceHKD: snap?.referencePriceHKD ?? null,
      rawPriceHKD: snap?.rawPriceHKD ?? null,
      gradedPriceHKD: snap?.gradedPriceHKD ?? null,
      gradedLabel: snap?.gradedLabel ?? null,
      psa10PriceHKD: snap?.psa10PriceHKD ?? null,
      psa9PriceHKD: snap?.psa9PriceHKD ?? null,
      marketPrice: snap,
    };
  });

  if (!catalogMatch) {
    return {
      catalogMatch: null,
      candidates: enrichedCandidates,
      marketPrice: null,
    };
  }

  const primaryRow = priceMap.get(catalogMatch.canonicalId);
  const primarySnap = buildOcrMarketPriceSnapshot(primaryRow, {
    ...identityContext,
    recognitionStatus: recStatus,
    exactTierPriceHKD: exactPrimaryTierPrice,
  });
  const enrichedCatalogMatch: CatalogMatchSummary = {
    ...catalogMatch,
    referencePriceHKD: primarySnap?.referencePriceHKD ?? null,
    rawPriceHKD: primarySnap?.rawPriceHKD ?? null,
    gradedPriceHKD: primarySnap?.gradedPriceHKD ?? null,
    gradedLabel: primarySnap?.gradedLabel ?? null,
    psa10PriceHKD: primarySnap?.psa10PriceHKD ?? null,
    psa9PriceHKD: primarySnap?.psa9PriceHKD ?? null,
    marketPrice: primarySnap,
  };

  return {
    catalogMatch: enrichedCatalogMatch,
    candidates: enrichedCandidates,
    marketPrice: primarySnap,
  };
}

export async function matchRecognizedIdentityInCatalog(
  identity: RecognizedIdentityPayload,
  modelCandidates: RecognitionCandidate[],
  confidence: number,
  minCatalogConfidence = 0.45,
  pagination?: { page: number; pageSize: number; offset: number },
  recognitionStatus: "matched" | "uncertain" | "failed" = "matched",
  sealedIdOverride?: string,
): Promise<{
  identity: RecognizedIdentityPayload;
  candidates: RecognitionCandidate[];
  pagination: OcrPaginationMeta;
  catalogMatch: CatalogMatchSummary | null;
  marketPrice: OcrMarketPriceSnapshot | null;
  matchedSignals: string[];
}> {
  const pageCfg = pagination ?? normalizeOcrPagination();
  const signals: string[] = [];
  const gameCode = categoryLabelToGameCode(identity.cardCategory);
  const langCode = languageLabelToLangCode(identity.language);

  // Factory-Sealed Box Alignment Track (visual fingerprint, barcode, or productForm === 'sealed_box')
  if (sealedIdOverride || identity.productForm === "sealed_box" || identity.barcode) {
    const sealedRes = await queryV1Sealed({
      sealedId: sealedIdOverride,
      barcode: !sealedIdOverride ? identity.barcode : undefined,
      q: !sealedIdOverride && !identity.barcode ? (identity.cardName || identity.cardSet || undefined) : undefined,
      brand: sealedIdOverride ? undefined : gameCode,
      lang: sealedIdOverride ? undefined : (langCode ?? undefined),
      limit: pageCfg.pageSize,
      offset: pageCfg.offset,
    }).catch(() => null);
    if (sealedRes && sealedRes.products.length > 0) {
      const topBox = sealedRes.products[0];
      signals.push(`sealed_box_match:${topBox.sealedCanonicalId}`);
      const isFreshSealed = topBox.freshnessStatus === "fresh" && topBox.marketPriceHKD != null;
      const sealedSnap: OcrMarketPriceSnapshot | null =
        topBox.marketPriceHKD != null
          ? {
              currency: "HKD",
              referencePriceHKD: isFreshSealed ? topBox.marketPriceHKD : null,
              rawPriceHKD: isFreshSealed ? topBox.marketPriceHKD : null,
              gradedPriceHKD: null,
              gradedLabel: null,
              psa10PriceHKD: null,
              psa9PriceHKD: null,
              matchedPriceHKD:
                recognitionStatus === "matched" && isFreshSealed ? topBox.marketPriceHKD : null,
              matchedPriceLabel:
                recognitionStatus === "matched" && isFreshSealed ? "SEALED_BOX" : null,
              freshnessStatus: topBox.freshnessStatus,
              verifiedFreshToday: recognitionStatus === "matched" && isFreshSealed,
              dataSourceMode: topBox.priceTrack ?? "sealed_catalog",
              provenanceLabel: "ARTFCT Sealed Box Catalog",
              asOfDate: topBox.priceDate,
              updatedAt: topBox.priceDate,
            }
          : null;
      const alignedBoxIdentity: RecognizedIdentityPayload = {
        ...identity,
        productType: "raw",
        productForm: "sealed_box",
        cardCategory: normalizeCategory(topBox.brand),
        language: normalizeLanguage(topBox.languageLabel),
        cardName: topBox.name,
        cardSet: `${topBox.setCode} · ${topBox.seriesEra}`,
        cardNumber: topBox.productCategory,
        year: String(topBox.releaseYear),
        barcode: topBox.barcodes[0] ?? identity.barcode,
      };
      const sealedCandidates: RecognitionCandidate[] = sealedRes.products.map((box, idx) => ({
        canonicalId: box.sealedCanonicalId,
        sealedCanonicalId: box.sealedCanonicalId,
        rarity: box.productCategory,
        imageUrl: box.imageUrl,
        cardName: box.name,
        cardSet: `${box.setCode} · ${box.seriesEra}`,
        cardNumber: box.productCategory,
        year: String(box.releaseYear),
        language: normalizeLanguage(box.languageLabel),
        productType: "raw",
        productForm: "sealed_box",
        cardCategory: normalizeCategory(box.brand),
        gradingOrg: "",
        gradingScore: "",
        certNumber: "",
        referencePriceHKD: box.freshnessStatus === "fresh" ? box.marketPriceHKD : null,
        rawPriceHKD: box.freshnessStatus === "fresh" ? box.marketPriceHKD : null,
        marketPrice: idx === 0 ? sealedSnap : null,
      }));
      return {
        identity: alignedBoxIdentity,
        candidates: sealedCandidates,
        pagination: buildOcrPaginationMeta(sealedRes.totalCount, pageCfg.page, pageCfg.pageSize),
        catalogMatch: {
          canonicalId: topBox.sealedCanonicalId,
          setId: topBox.setId ?? topBox.setCode,
          setCode: topBox.setCode,
          setLabel: `${topBox.setCode} · ${topBox.seriesEra}`,
          cardNumber: topBox.productCategory,
          cardName: topBox.name,
          rarity: topBox.productCategory,
          imageUrl: topBox.imageUrl,
          matchReason: sealedIdOverride
            ? "sealed_visual_fingerprint"
            : identity.barcode
              ? "sealed_barcode_exact"
              : "sealed_catalog_aligned",
          referencePriceHKD: sealedSnap?.referencePriceHKD ?? null,
          rawPriceHKD: sealedSnap?.rawPriceHKD ?? null,
          marketPrice: sealedSnap,
        },
        marketPrice: sealedSnap,
        matchedSignals: signals,
      };
    }
  }
  const promoOverride = resolvePromoSetOverride(identity);

  const { set: matchedSet, preserveBarePromoNumber, signal: setSignal } = await resolveSetInCatalog(identity);
  if (setSignal) signals.push(setSignal);

  const normalizedNumber = normalizeCardNumberForSet(
    identity.cardNumber,
    matchedSet?.printed_total ?? null,
    matchedSet?.set_code ?? promoOverride?.setCode ?? null,
    preserveBarePromoNumber,
  );
  const numberVariants = buildCardNumberSearchVariants(normalizedNumber, matchedSet?.set_code ?? promoOverride?.setCode);
  const numberVariantsUpper = numberVariants.map((v) => v.toUpperCase());

  let primaryCard: CardMatchRow | null = null;
  let matchReason = "";
  let effectiveSet: SetMatchRow | null = matchedSet;
  const matchedPool: CardMatchRow[] = [];

  // P1: Exact set_id + card_number variants (with name-conflict guard for weak denominator-only set guesses)
  if (matchedSet && numberVariantsUpper.length > 0) {
    const res = await dbQuery<CardMatchRow>(
      `
      SELECT c.canonical_id, c.set_id, s.set_code, s.set_name_primary, s.set_name_tc,
             s.set_name_en, s.set_name_jp, s.printed_total, c.game_code, c.language,
             c.card_number,
             COALESCE(c.name_tc, c.name_jp, c.name_en, c.name_sc, '') AS card_name_primary,
             c.name_en AS card_name_en, c.name_jp AS card_name_jp,
             c.name_tc AS card_name_tc, c.name_sc AS card_name_sc,
             c.rarity, s.release_year,
             c.image_path
      FROM catalog.cards c
      JOIN catalog.sets s ON s.set_id = c.set_id
      WHERE c.set_id = $1
        AND UPPER(c.card_number) = ANY($2::text[])
      LIMIT 8
      `,
      [matchedSet.set_id, numberVariantsUpper],
    );
    if (res.rows.length > 0) {
      const scored = res.rows
        .map((row) => ({
          row,
          score: scoreRowForAlignment(identity, row, langCode, numberVariantsUpper),
        }))
        .sort((a, b) => b.score.totalScore - a.score.totalScore);
      const top = scored[0];
      if (shouldAcceptP1SetMatch(setSignal, identity.cardName, top.score.nameScore)) {
        primaryCard = top.row;
        matchedPool.push(...scored.map((s) => s.row));
        matchReason = setSignal?.includes("cross_lang")
          ? "set_and_number_cross_lang"
          : "set_and_number_exact";
        signals.push(`card_exact:${primaryCard.canonical_id}(name=${top.score.nameScore})`);
      } else {
        effectiveSet = null;
        signals.push(
          `p1_rejected_weak_set:${matchedSet.set_code}:${top.row.canonical_id}(name=${top.score.nameScore})`,
        );
      }
    }
  }

  // P2: Global card_number match across languages (ranks by card name + set name + year + language tiebreaker)
  if (!primaryCard && numberVariantsUpper.length > 0 && (normalizedNumber.includes("/") || /^[A-Z]{1,3}\d{2}-\d{3}$/i.test(normalizedNumber))) {
    const res = await dbQuery<CardMatchRow>(
      `
      SELECT c.canonical_id, c.set_id, s.set_code, s.set_name_primary, s.set_name_tc,
             s.set_name_en, s.set_name_jp, s.printed_total, c.game_code, c.language,
             c.card_number,
             COALESCE(c.name_tc, c.name_jp, c.name_en, c.name_sc, '') AS card_name_primary,
             c.name_en AS card_name_en, c.name_jp AS card_name_jp,
             c.name_tc AS card_name_tc, c.name_sc AS card_name_sc,
             c.rarity, s.release_year,
             c.image_path
      FROM catalog.cards c
      JOIN catalog.sets s ON s.set_id = c.set_id
      WHERE c.game_code = $1
        AND UPPER(c.card_number) = ANY($2::text[])
      LIMIT 25
      `,
      [gameCode, numberVariantsUpper],
    );
    if (res.rows.length > 0) {
      const scored = res.rows
        .map((row) => ({
          row,
          score: scoreRowForAlignment(identity, row, langCode, numberVariantsUpper),
        }))
        .sort((a, b) => b.score.totalScore - a.score.totalScore);
      const top = scored[0];
      const hasQueryName = identity.cardName.trim().length > 0;
      const accepted =
        top.score.nameScore >= 40 ||
        (top.score.setScore >= 60 && (!hasQueryName || top.score.nameScore >= 20)) ||
        (scored.length === 1 && !hasQueryName);
      if (accepted) {
        primaryCard = top.row;
        matchedPool.push(...scored.slice(0, 6).map((s) => s.row));
        matchReason =
          langCode && top.row.language !== langCode
            ? "number_and_name_cross_lang"
            : "number_and_name_match";
        signals.push(
          `card_number_match:${primaryCard.canonical_id}(name=${top.score.nameScore},set=${top.score.setScore},total=${top.score.totalScore})`,
        );
      } else {
        signals.push(
          `p2_no_confident_name_match:top=${top.row.canonical_id}(name=${top.score.nameScore},set=${top.score.setScore})`,
        );
      }
    }
  }

  // P3: OCR_FEEDBACK & search_aliases direct lookup (same-lang first, then cross-lang fallback)
  if (!primaryCard && identity.cardName.trim()) {
    const aliasNorm = identity.cardName.trim().toLowerCase();
    for (const tryLang of langCode ? [langCode, null] : [null]) {
      const res = await dbQuery<CardMatchRow & { alias_type: string }>(
        `
        SELECT c.canonical_id, c.set_id, s.set_code, s.set_name_primary, s.set_name_tc,
               s.set_name_en, s.set_name_jp, s.printed_total, c.game_code, c.language,
               c.card_number,
               COALESCE(c.name_tc, c.name_jp, c.name_en, c.name_sc, '') AS card_name_primary,
               c.name_en AS card_name_en, c.name_jp AS card_name_jp,
               c.name_tc AS card_name_tc, c.name_sc AS card_name_sc,
               c.rarity, s.release_year,
               c.image_path, a.alias_type
        FROM catalog.search_aliases a
        JOIN catalog.cards c ON c.canonical_id = a.canonical_id
        JOIN catalog.sets s ON s.set_id = c.set_id
        WHERE a.alias_norm = $1
          AND c.game_code = $2
          AND ($3::text IS NULL OR c.language = $3)
          AND ($4::text IS NULL OR c.set_id = $4)
        ORDER BY CASE WHEN a.alias_type = 'OCR_FEEDBACK' THEN 0 ELSE 1 END,
                 s.flagship_priority DESC
        LIMIT 4
        `,
        [aliasNorm, gameCode, tryLang, tryLang === langCode ? (effectiveSet?.set_id ?? null) : null],
      );
      if (res.rows[0]) {
        primaryCard = res.rows[0];
        matchedPool.push(...res.rows);
        matchReason = `alias_${res.rows[0].alias_type.toLowerCase()}`;
        signals.push(`alias_hit:${res.rows[0].alias_type}:${primaryCard.canonical_id}`);
        break;
      }
    }
  }

  // P4: Live catalog search enrichment (skip slow full-catalog padding when P1/P2 already locked a high-confidence exact card)
  const targetPoolSize = Math.max(6, Math.min(pageCfg.offset + pageCfg.pageSize, 50));
  const primaryExactHighConf =
    Boolean(primaryCard) &&
    (matchReason === "set_and_number_exact" ||
      matchReason === "set_and_number_cross_lang" ||
      matchReason === "number_and_name_match" ||
      matchReason === "number_and_name_cross_lang") &&
    (!identity.cardName.trim() || scoreNameSimilarity(identity.cardName, primaryCard!) >= 70);

  if (
    !primaryExactHighConf &&
    (!primaryCard || matchedPool.length < targetPoolSize) &&
    confidence >= minCatalogConfidence &&
    (identity.cardName.trim() || normalizedNumber)
  ) {
    const queryParts = [
      primaryCard?.set_code ?? effectiveSet?.set_code ?? "",
      normalizedNumber,
      identity.cardName.trim(),
    ].filter(Boolean);
    const searchQuery = queryParts.join(" ").trim();
    if (searchQuery) {
      const searchLang = primaryCard ? primaryCard.language : (langCode ?? undefined);
      let searchRes = await queryV1Search({
        q: searchQuery,
        brand: gameCode,
        lang: searchLang,
        uiLang: identity.language === "英文" ? "en" : identity.language === "日文" ? "ja" : identity.language === "簡體中文" ? "zh-CN" : "zh-HK",
        limit: targetPoolSize,
      }).catch(() => null);

      if ((!searchRes || searchRes.results.length === 0) && !primaryCard && searchLang) {
        searchRes = await queryV1Search({
          q: searchQuery,
          brand: gameCode,
          lang: undefined,
          uiLang: "en",
          limit: targetPoolSize,
        }).catch(() => null);
      }

      if (searchRes && searchRes.results.length > 0) {
        if (!primaryCard) {
          const top = searchRes.results[0];
          const topNameScore = scoreCardNameSimilarity(identity.cardName, [
            top.name,
            top.nameEn,
            top.nameJp,
            top.nameTc,
            top.nameSc,
          ]);
          const numMatched =
            numberVariants.length > 0 &&
            numberVariants.some((v) => v.toUpperCase() === top.cardNumber.toUpperCase());
          const setMatched = effectiveSet ? top.setId === effectiveSet.set_id : false;
          const nameOk = !identity.cardName.trim() || topNameScore >= 40;
          if (nameOk && (numMatched || setMatched || searchRes.results.length === 1)) {
            primaryCard = {
              canonical_id: top.canonicalId,
              set_id: top.setId,
              set_code: top.setCode,
              set_name_primary: top.setLabel,
              set_name_tc: null,
              set_name_en: null,
              set_name_jp: null,
              printed_total: null,
              game_code: top.gameCode,
              language: top.langCode,
              card_number: top.cardNumber,
              card_name_primary: top.name,
              card_name_en: top.nameEn,
              card_name_jp: top.nameJp,
              card_name_tc: top.nameTc,
              card_name_sc: top.nameSc,
              rarity: top.rarity,
              release_year: top.releaseYear ? Number.parseInt(top.releaseYear, 10) || null : null,
              image_path: top.imagePath,
            };
            matchReason = "v1_search_aligned";
            signals.push(`v1_search_hit:${top.canonicalId}`);
          }
        }

        for (const item of searchRes.results) {
          if (matchedPool.some((c) => c.canonical_id === item.canonicalId)) continue;
          matchedPool.push({
            canonical_id: item.canonicalId,
            set_id: item.setId,
            set_code: item.setCode,
            set_name_primary: item.setLabel,
            set_name_tc: null,
            set_name_en: null,
            set_name_jp: null,
            printed_total: null,
            game_code: item.gameCode,
            language: item.langCode,
            card_number: item.cardNumber,
            card_name_primary: item.name,
            card_name_en: item.nameEn,
            card_name_jp: item.nameJp,
            card_name_tc: item.nameTc,
            card_name_sc: item.nameSc,
            rarity: item.rarity,
            release_year: item.releaseYear ? Number.parseInt(item.releaseYear, 10) || null : null,
            image_path: item.imagePath,
          });
        }
      }
    }
  }

  const finalIdentity: RecognizedIdentityPayload = primaryCard
    ? {
        ...identity,
        cardCategory: normalizeCategory(gameCodeToBrandLabel(primaryCard.game_code)),
        language: normalizeLanguage(langCodeToDisplayLabel(primaryCard.language)),
        cardName: pickCardNameForLanguage(primaryCard, normalizeLanguage(langCodeToDisplayLabel(primaryCard.language))),
        cardSet: formatSetLabel(primaryCard),
        cardNumber: primaryCard.card_number,
        year: primaryCard.release_year ? String(primaryCard.release_year) : identity.year,
        rarity: primaryCard.rarity ?? undefined,
      }
    : {
        ...identity,
        cardSet: effectiveSet ? formatSetLabel(effectiveSet) : promoOverride?.setLabelFallback ?? identity.cardSet,
        cardNumber: normalizedNumber || identity.cardNumber,
      };

  const dedupeKey = (c: Pick<RecognitionCandidate, "canonicalId" | "cardName" | "cardSet" | "cardNumber">) =>
    c.canonicalId
      ? `cid:${c.canonicalId}`
      : `${c.cardName.toLowerCase()}|${c.cardSet.toLowerCase()}|${c.cardNumber.toLowerCase()}`;

  const seen = new Set<string>();
  const finalCandidates: RecognitionCandidate[] = [];
  const pushUnique = (cand: RecognitionCandidate) => {
    if (!cand.cardName) return;
    const k = dedupeKey(cand);
    if (seen.has(k)) return;
    seen.add(k);
    finalCandidates.push(cand);
  };

  if (primaryCard) {
    pushUnique(rowToCandidate(primaryCard, finalIdentity));
  } else if (finalIdentity.cardName) {
    pushUnique({ ...finalIdentity, canonicalId: null });
  }

  const maxPool = Math.max(pageCfg.offset + pageCfg.pageSize, pageCfg.pageSize);
  for (const row of matchedPool) {
    if (finalCandidates.length >= maxPool) break;
    pushUnique(rowToCandidate(row, finalIdentity));
  }
  for (const cand of modelCandidates) {
    if (finalCandidates.length >= maxPool) break;
    // Skip appending a raw unaligned duplicate of the card we already matched in PG18
    if (
      primaryCard &&
      !cand.canonicalId &&
      cand.cardNumber &&
      cand.cardNumber.trim().toUpperCase() === primaryCard.card_number.trim().toUpperCase() &&
      scoreNameSimilarity(cand.cardName, primaryCard) >= 70
    ) {
      continue;
    }
    pushUnique({ ...cand, canonicalId: cand.canonicalId ?? null });
  }

  const pageCandidates = finalCandidates.slice(pageCfg.offset, pageCfg.offset + pageCfg.pageSize);
  const paginationMeta = buildOcrPaginationMeta(finalCandidates.length, pageCfg.page, pageCfg.pageSize);

  const baseCatalogMatch: CatalogMatchSummary | null = primaryCard
    ? {
        canonicalId: primaryCard.canonical_id,
        setId: primaryCard.set_id,
        setCode: primaryCard.set_code,
        setLabel: formatSetLabel(primaryCard),
        cardNumber: primaryCard.card_number,
        cardName: finalIdentity.cardName,
        rarity: primaryCard.rarity,
        imageUrl: buildV1ImageProxyUrl(primaryCard.image_path),
        matchReason: matchReason || "catalog_aligned",
      }
    : null;

  const priced = await enrichOcrOutputWithMarketPrices(
    baseCatalogMatch,
    pageCandidates,
    { ...finalIdentity, recognitionStatus },
  );

  return {
    identity: finalIdentity,
    candidates: priced.candidates,
    pagination: paginationMeta,
    catalogMatch: priced.catalogMatch,
    marketPrice: priced.marketPrice,
    matchedSignals: signals,
  };
}

async function callOpenRouterSingleModel(params: {
  apiKey: string;
  baseUrl: string;
  model: string;
  systemPrompt: string;
  userPrompt: string;
  temperature: number;
  maxTokens: number;
  frontPart: ParsedImageDataUrl | null;
  backPart: ParsedImageDataUrl | null;
  timeoutMs: number;
}): Promise<{
  data: ParsedModelRecognition | null;
  rawText?: string;
  httpStatus?: number;
  debugReason?: string;
}> {
  const userContent: Array<Record<string, unknown>> = [
    { type: "text", text: params.userPrompt },
  ];
  if (params.frontPart) {
    userContent.push({ type: "image_url", image_url: { url: params.frontPart.raw } });
  }
  if (params.backPart) {
    userContent.push({ type: "image_url", image_url: { url: params.backPart.raw } });
  }

  const response = await fetch(params.baseUrl, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${params.apiKey}`,
      "Content-Type": "application/json",
      "HTTP-Referer": "https://artfct.local/card-intel",
      "X-Title": "ARTFCT Card-Intel OCR",
    },
    body: JSON.stringify({
      model: params.model,
      temperature: params.temperature,
      max_tokens: params.maxTokens,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: params.systemPrompt },
        { role: "user", content: userContent },
      ],
    }),
    signal: AbortSignal.timeout(params.timeoutMs),
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => "");
    const shortReason = errText.slice(0, 160).replace(/\s+/g, " ").trim();
    return {
      data: null,
      httpStatus: response.status,
      debugReason: `OpenRouter (${params.model}) HTTP ${response.status}${shortReason ? `: ${shortReason}` : ""}`,
    };
  }

  const payload = (await response.json()) as {
    choices?: Array<{
      message?: { content?: string | Array<{ type?: string; text?: string }> };
    }>;
  };
  const content = payload.choices?.[0]?.message?.content;
  const rawText =
    typeof content === "string"
      ? content
      : Array.isArray(content)
        ? content.map((part) => part.text ?? "").join("")
        : "";
  if (!rawText) {
    return { data: null, debugReason: `OpenRouter (${params.model}) returned empty content` };
  }
  try {
    return { data: parseStructuredModelJson(rawText), rawText };
  } catch (err) {
    return {
      data: null,
      rawText,
      debugReason: `OpenRouter (${params.model}) JSON parse failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

async function recognizeViaOpenRouter(params: {
  apiKey: string;
  baseUrl: string;
  preferredModel?: string;
  fallbackModels: string[];
  systemPrompt: string;
  userPrompt: string;
  temperature: number;
  maxTokens: number;
  cooldownMs: number;
  frontPart: ParsedImageDataUrl | null;
  backPart: ParsedImageDataUrl | null;
  timeoutMs: number;
}): Promise<{
  data: ParsedModelRecognition | null;
  model?: string;
  rawText?: string;
  debugReason?: string;
}> {
  const safePreferred =
    params.preferredModel && !isRetiredVisionModelSlug(params.preferredModel)
      ? params.preferredModel.trim()
      : undefined;
  const modelChain = Array.from(
    new Set([safePreferred, ...params.fallbackModels].filter((m): m is string => Boolean(m))),
  );

  const attemptReasons: string[] = [];
  let lastModel: string | undefined;
  let lastRawText: string | undefined;
  for (const model of modelChain) {
    lastModel = model;
    const attempt = await callOpenRouterSingleModel({
      apiKey: params.apiKey,
      baseUrl: params.baseUrl,
      model,
      systemPrompt: params.systemPrompt,
      userPrompt: params.userPrompt,
      temperature: params.temperature,
      maxTokens: params.maxTokens,
      frontPart: params.frontPart,
      backPart: params.backPart,
      timeoutMs: params.timeoutMs,
    });
    if (attempt.rawText) lastRawText = attempt.rawText;
    if (attempt.data) {
      return { data: attempt.data, model, rawText: attempt.rawText };
    }
    if (attempt.debugReason) attemptReasons.push(attempt.debugReason);
    if (shouldCircuitBreakCloudStatus(attempt.httpStatus)) {
      globalForOcr.__cardIntelOpenRouterCircuit = {
        keyHash: hashKey(params.apiKey),
        blockedUntil: Date.now() + params.cooldownMs,
        reason: attempt.debugReason ?? `OpenRouter HTTP ${attempt.httpStatus}`,
      };
      break;
    }
  }
  return {
    data: null,
    model: lastModel,
    rawText: lastRawText,
    debugReason: attemptReasons.join(" | ") || "OpenRouter returned no match",
  };
}

async function recognizeViaGeminiDirect(params: {
  apiKey: string;
  model: string;
  systemPrompt: string;
  userPrompt: string;
  temperature: number;
  maxTokens: number;
  cooldownMs: number;
  frontPart: ParsedImageDataUrl | null;
  backPart: ParsedImageDataUrl | null;
  timeoutMs: number;
}): Promise<{
  data: ParsedModelRecognition | null;
  model: string;
  rawText?: string;
  debugReason?: string;
}> {
  const model = params.model.trim() || "gemini-2.5-flash";
  const combinedPrompt = `${params.systemPrompt}\n\n${params.userPrompt}`;
  const parts: Array<Record<string, unknown>> = [{ text: combinedPrompt }];
  if (params.frontPart) {
    parts.push({ inline_data: { mime_type: params.frontPart.mimeType, data: params.frontPart.data } });
  }
  if (params.backPart) {
    parts.push({ inline_data: { mime_type: params.backPart.mimeType, data: params.backPart.data } });
  }

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(params.apiKey)}`;
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ role: "user", parts }],
      generationConfig: {
        temperature: params.temperature,
        maxOutputTokens: params.maxTokens,
        responseMimeType: "application/json",
        responseSchema: GEMINI_OCR_RESPONSE_SCHEMA,
      },
    }),
    signal: AbortSignal.timeout(params.timeoutMs),
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => "");
    const shortReason = errText.slice(0, 160).replace(/\s+/g, " ").trim();
    const debugReason = `Gemini (${model}) HTTP ${response.status}${shortReason ? `: ${shortReason}` : ""}`;
    if (shouldCircuitBreakCloudStatus(response.status)) {
      globalForOcr.__cardIntelGeminiCircuit = {
        keyHash: hashKey(params.apiKey),
        blockedUntil: Date.now() + params.cooldownMs,
        reason: debugReason,
      };
    }
    return { data: null, model, debugReason };
  }

  const payload = (await response.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  const rawText = payload.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!rawText) {
    return { data: null, model, debugReason: `Gemini (${model}) returned empty content` };
  }
  try {
    return { data: parseStructuredModelJson(rawText), model, rawText };
  } catch (err) {
    return {
      data: null,
      model,
      rawText,
      debugReason: `Gemini (${model}) JSON parse failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

async function recognizeViaOllama(params: {
  baseUrl: string;
  model: string;
  apiKey?: string;
  keepAlive: string;
  systemPrompt: string;
  userPrompt: string;
  temperature: number;
  maxTokens: number;
  cooldownMs: number;
  frontPart: ParsedImageDataUrl | null;
  backPart: ParsedImageDataUrl | null;
  timeoutMs: number;
}): Promise<{
  data: ParsedModelRecognition | null;
  model: string;
  rawText?: string;
  debugReason?: string;
}> {
  const model = params.model.trim();
  const endpoint = buildOllamaEndpointUrl(params.baseUrl, "/api/chat");
  const circuitFingerprint = `${endpoint}|${model}|${params.apiKey ?? ""}`;
  const images: string[] = [];
  if (params.frontPart) images.push(params.frontPart.data);
  if (params.backPart) images.push(params.backPart.data);

  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (params.apiKey?.trim()) {
    headers.Authorization = `Bearer ${params.apiKey.trim()}`;
  }

  const effectiveTimeout = Math.max(params.timeoutMs, 25_000);
  const effectiveNumPredict = Math.max(params.maxTokens, 768);

  const sendOllamaChat = async (includeThinkFalse: boolean, numPredict: number) => {
    const bodyObj: Record<string, unknown> = {
      model,
      stream: false,
      format: "json",
      keep_alive: params.keepAlive || DEFAULT_OLLAMA_KEEP_ALIVE,
      options: {
        temperature: params.temperature,
        num_predict: numPredict,
      },
      messages: [
        { role: "system", content: params.systemPrompt },
        {
          role: "user",
          content: params.userPrompt,
          images,
        },
      ],
    };
    if (includeThinkFalse) {
      bodyObj.think = false;
    }
    return fetch(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify(bodyObj),
      signal: AbortSignal.timeout(effectiveTimeout),
    });
  };

  let response = await sendOllamaChat(true, effectiveNumPredict);
  if (!response.ok && response.status === 400) {
    const firstErr = await response.text().catch(() => "");
    if (/think/i.test(firstErr)) {
      // Fallback for non-thinking models or older Ollama servers that reject the `think` parameter
      response = await sendOllamaChat(false, Math.max(effectiveNumPredict, 1024));
    } else {
      const shortReason = firstErr.slice(0, 160).replace(/\s+/g, " ").trim();
      const debugReason = `Ollama (${model}) HTTP 400${shortReason ? `: ${shortReason}` : ""}`;
      globalForOcr.__cardIntelOllamaCircuit = {
        keyHash: hashKey(circuitFingerprint),
        blockedUntil: Date.now() + params.cooldownMs,
        reason: debugReason,
      };
      return { data: null, model: `ollama/${model}`, debugReason };
    }
  }

  if (!response.ok) {
    const errText = await response.text().catch(() => "");
    const shortReason = errText.slice(0, 160).replace(/\s+/g, " ").trim();
    const debugReason = `Ollama (${model}) HTTP ${response.status}${shortReason ? `: ${shortReason}` : ""}`;
    if (shouldCircuitBreakCloudStatus(response.status)) {
      globalForOcr.__cardIntelOllamaCircuit = {
        keyHash: hashKey(circuitFingerprint),
        blockedUntil: Date.now() + params.cooldownMs,
        reason: debugReason,
      };
    }
    return { data: null, model: `ollama/${model}`, debugReason };
  }

  const payload = (await response.json()) as {
    message?: { content?: string; thinking?: string };
    response?: string;
    done_reason?: string;
    eval_count?: number;
    error?: string;
  };
  if (payload.error) {
    return {
      data: null,
      model: `ollama/${model}`,
      debugReason: `Ollama (${model}) error: ${payload.error}`,
    };
  }
  const rawText = (payload.message?.content ?? payload.response ?? "").trim();
  if (!rawText) {
    const thinkingLen = (payload.message?.thinking ?? "").trim().length;
    const doneReason = payload.done_reason ?? "unknown";
    const extraInfo =
      thinkingLen > 0
        ? ` (done_reason=${doneReason}, eval_count=${payload.eval_count ?? "?"}, thinking=${thinkingLen} chars exhausted token budget)`
        : ` (done_reason=${doneReason})`;
    return {
      data: null,
      model: `ollama/${model}`,
      debugReason: `Ollama (${model}) returned empty content${extraInfo}`,
    };
  }
  try {
    return { data: parseStructuredModelJson(rawText), model: `ollama/${model}`, rawText };
  } catch (err) {
    return {
      data: null,
      model: `ollama/${model}`,
      rawText,
      debugReason: `Ollama (${model}) JSON parse failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function truncateAiRawText(raw?: string | null, maxLen = 16000): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.length <= maxLen) return trimmed;
  return `${trimmed.slice(0, maxLen)}\n... [truncated ${trimmed.length - maxLen} chars]`;
}

function summarizeCandidatesForLog(candidates?: RecognitionCandidate[] | null) {
  if (!Array.isArray(candidates) || candidates.length === 0) return [];
  return candidates.slice(0, 20).map((c) => ({
    canonicalId: c.canonicalId ?? null,
    cardName: c.cardName,
    cardSet: c.cardSet,
    cardNumber: c.cardNumber,
    year: c.year,
    language: c.language,
    rarity: c.rarity ?? null,
    imageUrl: c.imageUrl ?? null,
    productType: c.productType,
    cardCategory: c.cardCategory,
    gradingOrg: c.gradingOrg,
    gradingScore: c.gradingScore,
    certNumber: c.certNumber,
    referencePriceHKD: c.referencePriceHKD ?? null,
    rawPriceHKD: c.rawPriceHKD ?? null,
    gradedPriceHKD: c.gradedPriceHKD ?? null,
    gradedLabel: c.gradedLabel ?? null,
    psa10PriceHKD: c.psa10PriceHKD ?? null,
    psa9PriceHKD: c.psa9PriceHKD ?? null,
    marketPrice: c.marketPrice ?? null,
  }));
}

async function persistOcrRecognitionLog(params: {
  recognitionId?: string;
  callerService: string;
  userIdHash?: string | null;
  batchJobId?: string | null;
  providerModel: string;
  status: "matched" | "uncertain" | "failed" | "fallback";
  confidence: number | null;
  matchedCanonicalId: string | null;
  latencyMs: number;
  fallbackChain: Record<string, unknown>;
}): Promise<string | null> {
  const recognitionId =
    params.recognitionId && UUID_RE.test(params.recognitionId)
      ? params.recognitionId
      : crypto.randomUUID();
  const safeBatchId = params.batchJobId && UUID_RE.test(params.batchJobId) ? params.batchJobId : null;
  const safeCaller = params.callerService.trim().slice(0, 32) || "app-client";
  const safeUserHash = params.userIdHash ? params.userIdHash.trim().slice(0, 64) : null;
  const safeConf =
    params.confidence !== null && Number.isFinite(params.confidence)
      ? Math.max(0, Math.min(1, Number(params.confidence.toFixed(3))))
      : null;

  const rawMatched = params.matchedCanonicalId?.trim() || null;
  const isSealedId = Boolean(rawMatched && rawMatched.startsWith("ARTFCT-SLD-"));
  const cardCanonicalId = rawMatched && !isSealedId ? rawMatched : null;
  const sealedCanonicalId = rawMatched && isSealedId ? rawMatched : null;

  try {
    await dbQuery(
      `
      INSERT INTO ocr_ops.ocr_recognition_logs (
        recognition_id, caller_service, user_id_hash, batch_job_id,
        provider_model, fallback_chain_used, status, confidence,
        matched_canonical_id, matched_sealed_id, latency_ms
      )
      VALUES ($1::uuid, $2, $3, $4::uuid, $5, $6::jsonb, $7, $8, $9, $10, $11)
      `,
      [
        recognitionId,
        safeCaller,
        safeUserHash,
        safeBatchId,
        params.providerModel.slice(0, 128),
        JSON.stringify(params.fallbackChain),
        params.status,
        safeConf,
        cardCanonicalId,
        sealedCanonicalId,
        Math.max(0, Math.round(params.latencyMs)),
      ],
    );
    return recognitionId;
  } catch (err) {
    try {
      await dbQuery(
        `
        INSERT INTO ocr_ops.ocr_recognition_logs (
          recognition_id, caller_service, user_id_hash, batch_job_id,
          provider_model, fallback_chain_used, status, confidence,
          matched_canonical_id, latency_ms
        )
        VALUES ($1::uuid, $2, $3, $4::uuid, $5, $6::jsonb, $7, $8, $9, $10)
        `,
        [
          recognitionId,
          safeCaller,
          safeUserHash,
          safeBatchId,
          params.providerModel.slice(0, 128),
          JSON.stringify(params.fallbackChain),
          params.status,
          safeConf,
          cardCanonicalId,
          Math.max(0, Math.round(params.latencyMs)),
        ],
      );
      return recognitionId;
    } catch (fallbackErr) {
      console.warn("[card-intel/ocr] failed to persist ocr_recognition_logs:", fallbackErr ?? err);
      return null;
    }
  }
}

async function resolveCandidateSetsForLookup(
  rawSet: string,
  gameCode: CanonicalGameCode | null,
  langCode: "EN" | "JP" | "TC" | "SC" | null,
): Promise<SetMatchRow[]> {
  const trimmed = rawSet.trim();
  if (!trimmed) return [];
  const compact = trimmed.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
  const codeCandidate = extractSetCodeCandidate(trimmed) ?? trimmed;
  const codeCompact = codeCandidate.replace(/[^A-Za-z0-9]/g, "").toUpperCase();

  // 1. Exact or normalized set_code match
  const byCode = await dbQuery<SetMatchRow>(
    `
    SELECT set_id, game_code, language, set_code, set_name_primary,
           set_name_en, set_name_jp, set_name_tc, set_name_sc, printed_total, release_year
    FROM catalog.sets
    WHERE ($1::text IS NULL OR game_code = $1)
      AND ($2::text IS NULL OR language = $2)
      AND (
        UPPER(set_code) = UPPER($3)
        OR UPPER(set_code) = UPPER($4)
        OR ($5 <> '' AND UPPER(REGEXP_REPLACE(set_code, '[^A-Za-z0-9]', '', 'g')) IN ($5, $6))
      )
    ORDER BY
      CASE WHEN UPPER(set_code) = UPPER($3) THEN 0 WHEN UPPER(set_code) = UPPER($4) THEN 1 ELSE 2 END,
      flagship_priority DESC,
      card_count DESC
    LIMIT 6
    `,
    [gameCode, langCode, trimmed, codeCandidate, compact, codeCompact],
  );
  if (byCode.rows.length > 0) return byCode.rows;

  // 2. Fallback to set name search (multi-language)
  if (trimmed.length >= 2) {
    const byName = await dbQuery<SetMatchRow>(
      `
      SELECT set_id, game_code, language, set_code, set_name_primary,
             set_name_en, set_name_jp, set_name_tc, set_name_sc, printed_total, release_year
      FROM catalog.sets
      WHERE ($1::text IS NULL OR game_code = $1)
        AND ($2::text IS NULL OR language = $2)
        AND (
          LOWER(COALESCE(set_name_primary, '')) LIKE '%' || LOWER($3) || '%'
          OR LOWER(COALESCE(set_name_en, '')) LIKE '%' || LOWER($3) || '%'
          OR LOWER(COALESCE(set_name_jp, '')) LIKE '%' || LOWER($3) || '%'
          OR LOWER(COALESCE(set_name_tc, '')) LIKE '%' || LOWER($3) || '%'
          OR LOWER(COALESCE(set_name_sc, '')) LIKE '%' || LOWER($3) || '%'
          OR LOWER(set_code) LIKE '%' || LOWER($3) || '%'
        )
      ORDER BY flagship_priority DESC, card_count DESC
      LIMIT 6
      `,
      [gameCode, langCode, trimmed],
    );
    return byName.rows;
  }

  return [];
}

async function recognizeCardByMetadataHints(params: {
  parsedHints: ParsedMetadataLookupHints;
  rawHints: RecognizeCardRequestBody["hints"];
  requestId?: string;
  callerService: string;
  userIdHash?: string;
  batchJobId?: string;
  pagination: { page: number; pageSize: number; offset: number };
  startedAt: number;
}): Promise<OcrRecognizeResult> {
  const { parsedHints, callerService, pagination, startedAt } = params;
  const { cardSet, cardNumber, gameCode, langCode, mode } = parsedHints;
  const signals: string[] = [`imageless_mode:${mode}`, `page:${pagination.page}`, `pageSize:${pagination.pageSize}`];
  type PagedCardMatchRow = CardMatchRow & { total_count: number };
  let rows: PagedCardMatchRow[] = [];
  let totalCount = 0;
  let matchReason = "";
  let matchedSetLabel = "";

  if (mode === "sealed_lookup") {
    let fpMatchedId: string | undefined;
    let fpTopSimilarity = 0;
    if (!parsedHints.barcode && parsedHints.visualFingerprint) {
      const fpHits = matchSealedVisualFingerprintEntries(
        SEALED_VISUAL_INDEX,
        parsedHints.visualFingerprint.dhash,
        parsedHints.visualFingerprint.rgb,
        5,
      );
      if (fpHits.length > 0 && fpHits[0].similarity >= 0.76) {
        fpMatchedId = fpHits[0].id;
        fpTopSimilarity = fpHits[0].similarity;
        signals.push(
          `sealed_visual_fp:${fpMatchedId}(sim=${fpHits[0].similarity.toFixed(3)},ham=${fpHits[0].hamming})`,
        );
      }
    }
    const sealedQuery = parsedHints.sealedQueryText || cardSet;
    const preSealedStatus: "matched" | "uncertain" =
      parsedHints.barcode || fpMatchedId ? "matched" : "uncertain";
    const alignedSealed = await matchRecognizedIdentityInCatalog(
      {
        productType: "raw",
        productForm: "sealed_box",
        cardCategory: gameCode ? normalizeCategory(gameCodeToBrandLabel(gameCode)) : "寶可夢",
        cardName: sealedQuery,
        cardSet: sealedQuery,
        language: langCode ? normalizeLanguage(langCodeToDisplayLabel(langCode)) : "日文",
        cardNumber,
        year: "",
        barcode: parsedHints.barcode,
        gradingOrg: "",
        gradingScore: "",
        certNumber: "",
      },
      [],
      fpMatchedId ? Math.max(0.88, Number(fpTopSimilarity.toFixed(3))) : 0.98,
      0.45,
      pagination,
      preSealedStatus,
      fpMatchedId,
    );
    const latencyMs = Date.now() - startedAt;
    let hit = alignedSealed.catalogMatch;
    let sealedMarketPrice = alignedSealed.marketPrice;
    const sealedStatus: "matched" | "uncertain" | "failed" = hit
      ? parsedHints.barcode || fpMatchedId || alignedSealed.pagination.total === 1
        ? "matched"
        : "uncertain"
      : "failed";
    if (
      sealedStatus === "matched" &&
      preSealedStatus === "uncertain" &&
      sealedMarketPrice &&
      sealedMarketPrice.freshnessStatus === "fresh" &&
      sealedMarketPrice.rawPriceHKD != null
    ) {
      sealedMarketPrice = {
        ...sealedMarketPrice,
        matchedPriceHKD: sealedMarketPrice.rawPriceHKD,
        matchedPriceLabel: "SEALED_BOX",
        referencePriceHKD: sealedMarketPrice.rawPriceHKD,
        verifiedFreshToday: true,
      };
      if (hit) {
        hit = { ...hit, referencePriceHKD: sealedMarketPrice.rawPriceHKD, marketPrice: sealedMarketPrice };
      }
    }
    const sealedModelName = fpMatchedId ? "layer1-sealed-fingerprint" : "sealed-direct-lookup";
    const sealedConf = hit
      ? sealedStatus === "matched"
        ? fpMatchedId
          ? Math.max(0.88, Number(fpTopSimilarity.toFixed(3)))
          : 0.98
        : 0.82
      : 0;
    const allSealedSignals = [...signals, ...alignedSealed.matchedSignals];
    const recognitionId =
      pagination.page === 1
        ? await persistOcrRecognitionLog({
            callerService,
            userIdHash: params.userIdHash,
            batchJobId: params.batchJobId,
            providerModel: sealedModelName,
            status: sealedStatus,
            confidence: sealedConf,
            matchedCanonicalId: hit?.canonicalId ?? null,
            latencyMs,
            fallbackChain: {
              requestId: params.requestId ?? null,
              mode: "sealed_lookup",
              inputImages: null,
              parsedHints,
              hints: params.rawHints ?? null,
              aiResponse: null,
              catalogResult: {
                mode: "sealed_lookup",
                matchReason: hit?.matchReason ?? null,
                matchedSignals: allSealedSignals,
                catalogMatch: hit,
                marketPrice: sealedMarketPrice,
                alignedIdentity: alignedSealed.identity,
                pagination: alignedSealed.pagination,
                candidates: summarizeCandidatesForLog(alignedSealed.candidates),
              },
              matchReason: hit?.matchReason ?? null,
              matchedSignals: allSealedSignals,
              alignedIdentity: alignedSealed.identity,
              diagnostics: hit ? [] : ["原封卡盒專庫未命中對應條碼或視覺特徵"],
            },
          })
        : null;
    return {
      recognitionId,
      status: sealedStatus,
      source: "catalog-hint-lookup",
      tier: 1,
      model: sealedModelName,
      confidence: sealedConf,
      canonicalId: hit?.canonicalId ?? null,
      rarity: hit?.rarity ?? null,
      swappedFrontBack: false,
      identity: alignedSealed.identity,
      candidates: alignedSealed.candidates,
      pagination: alignedSealed.pagination,
      catalogMatch: hit,
      marketPrice: sealedMarketPrice,
      latencyMs,
    };
  } else if (mode === "set_and_number") {
    const sets = await resolveCandidateSetsForLookup(cardSet, gameCode, langCode);
    if (sets.length > 0) {
      matchedSetLabel = formatSetLabel(sets[0]);
      signals.push(`sets_matched:${sets.map((s) => `${s.set_code}(${s.language})`).join(",")}`);
      const setIds = sets.map((s) => s.set_id);
      const variantSet = new Set<string>(buildCardNumberSearchVariants(cardNumber, sets[0].set_code));
      for (const s of sets) {
        const normForSet = normalizeCardNumberForSet(cardNumber, s.printed_total, s.set_code);
        for (const v of buildCardNumberSearchVariants(normForSet, s.set_code)) {
          variantSet.add(v);
        }
      }
      const variantsUpper = Array.from(variantSet).map((v) => v.toUpperCase());
      const sortNum = extractLeadingCardSortNumber(cardNumber);
      const hasSlash = cardNumber.includes("/");

      const res = await dbQuery<PagedCardMatchRow>(
        `
        SELECT c.canonical_id, c.set_id, s.set_code, s.set_name_primary, s.set_name_tc,
               s.set_name_en, s.set_name_jp, s.printed_total, c.game_code, c.language,
               c.card_number,
               COALESCE(c.name_tc, c.name_jp, c.name_en, c.name_sc, '') AS card_name_primary,
               c.name_en AS card_name_en, c.name_jp AS card_name_jp,
               c.name_tc AS card_name_tc, c.name_sc AS card_name_sc,
               c.rarity, s.release_year,
               c.image_path,
               COUNT(*) OVER()::int AS total_count
        FROM catalog.cards c
        JOIN catalog.sets s ON s.set_id = c.set_id
        LEFT JOIN price_engine.card_price_summary p ON p.canonical_id = c.canonical_id
        WHERE c.set_id = ANY($1::text[])
          AND (
            UPPER(c.card_number) = ANY($2::text[])
            OR ($3::boolean = FALSE AND $4::int IS NOT NULL AND c.sort_number = $4)
          )
        ORDER BY
          CASE WHEN UPPER(c.card_number) = ANY($2::text[]) THEN 0 ELSE 1 END,
          s.flagship_priority DESC,
          COALESCE(p.psa10_hkd, p.raw_nm_hkd, 0) DESC,
          c.language_priority_rank ASC,
          c.canonical_id ASC
        LIMIT $5 OFFSET $6
        `,
        [setIds, variantsUpper, hasSlash, sortNum, pagination.pageSize, pagination.offset],
      );
      rows = res.rows;
      totalCount = Number(rows[0]?.total_count ?? 0);
      matchReason = totalCount === 1 ? "hint_set_and_number_exact" : "hint_set_and_number_multi";
    }
  } else if (mode === "number_only") {
    const variantsUpper = buildCardNumberSearchVariants(cardNumber).map((v) => v.toUpperCase());
    const sortNum = extractLeadingCardSortNumber(cardNumber);
    const hasSlash = cardNumber.includes("/");

    const res = await dbQuery<PagedCardMatchRow>(
      `
      SELECT c.canonical_id, c.set_id, s.set_code, s.set_name_primary, s.set_name_tc,
             s.set_name_en, s.set_name_jp, s.printed_total, c.game_code, c.language,
             c.card_number,
             COALESCE(c.name_tc, c.name_jp, c.name_en, c.name_sc, '') AS card_name_primary,
             c.name_en AS card_name_en, c.name_jp AS card_name_jp,
             c.name_tc AS card_name_tc, c.name_sc AS card_name_sc,
             c.rarity, s.release_year,
             c.image_path,
             COUNT(*) OVER()::int AS total_count
      FROM catalog.cards c
      JOIN catalog.sets s ON s.set_id = c.set_id
      LEFT JOIN price_engine.card_price_summary p ON p.canonical_id = c.canonical_id
      WHERE ($1::text IS NULL OR c.game_code = $1)
        AND ($2::text IS NULL OR c.language = $2)
        AND (
          UPPER(c.card_number) = ANY($3::text[])
          OR ($4::boolean = FALSE AND $5::int IS NOT NULL AND c.sort_number = $5)
        )
      ORDER BY
        CASE WHEN UPPER(c.card_number) = ANY($3::text[]) THEN 0 ELSE 1 END,
        COALESCE(p.psa10_hkd, p.raw_nm_hkd, 0) DESC,
        s.flagship_priority DESC,
        c.language_priority_rank ASC,
        c.canonical_id ASC
      LIMIT $6 OFFSET $7
      `,
      [gameCode, langCode, variantsUpper, hasSlash, sortNum, pagination.pageSize, pagination.offset],
    );
    rows = res.rows;
    totalCount = Number(rows[0]?.total_count ?? 0);
    matchReason = totalCount === 1 ? "hint_number_unique" : "hint_number_multi_candidates";
  } else if (mode === "set_only") {
    const sets = await resolveCandidateSetsForLookup(cardSet, gameCode, langCode);
    if (sets.length > 0) {
      matchedSetLabel = formatSetLabel(sets[0]);
      signals.push(`sets_matched:${sets.map((s) => `${s.set_code}(${s.language})`).join(",")}`);
      const primarySetId = sets[0].set_id;
      const res = await dbQuery<PagedCardMatchRow>(
        `
        SELECT c.canonical_id, c.set_id, s.set_code, s.set_name_primary, s.set_name_tc,
               s.set_name_en, s.set_name_jp, s.printed_total, c.game_code, c.language,
               c.card_number,
               COALESCE(c.name_tc, c.name_jp, c.name_en, c.name_sc, '') AS card_name_primary,
               c.name_en AS card_name_en, c.name_jp AS card_name_jp,
               c.name_tc AS card_name_tc, c.name_sc AS card_name_sc,
               c.rarity, s.release_year,
               c.image_path,
               COUNT(*) OVER()::int AS total_count
        FROM catalog.cards c
        JOIN catalog.sets s ON s.set_id = c.set_id
        LEFT JOIN price_engine.card_price_summary p ON p.canonical_id = c.canonical_id
        WHERE c.set_id = $1
        ORDER BY
          COALESCE(p.psa10_hkd, p.raw_nm_hkd, 0) DESC,
          c.sort_number ASC NULLS LAST,
          c.card_number ASC,
          c.canonical_id ASC
        LIMIT $2 OFFSET $3
        `,
        [primarySetId, pagination.pageSize, pagination.offset],
      );
      rows = res.rows;
      totalCount = Number(rows[0]?.total_count ?? 0);
      matchReason = "hint_set_only_browse";
    }
  }

  const latencyMs = Date.now() - startedAt;
  const paginationMeta = buildOcrPaginationMeta(totalCount, pagination.page, pagination.pageSize);

  if (rows.length === 0) {
    const debugReason =
      pagination.page > 1
        ? `第 ${pagination.page} 页无更多匹配记录`
        : mode === "set_and_number"
          ? `无图直查未命中：未找到系列「${cardSet}」与编号「${cardNumber}」对应的主卡库记录`
          : mode === "number_only"
            ? `无图直查未命中：主卡库未找到编号「${cardNumber}」`
            : `无图直查未命中：主卡库未找到系列「${cardSet}」`;

    const recognitionId =
      pagination.page === 1
        ? await persistOcrRecognitionLog({
            callerService,
            userIdHash: params.userIdHash,
            batchJobId: params.batchJobId,
            providerModel: "catalog-direct-lookup",
            status: "failed",
            confidence: 0,
            matchedCanonicalId: null,
            latencyMs,
            fallbackChain: {
              requestId: params.requestId ?? null,
              mode: "imageless_lookup",
              inputImages: null,
              parsedHints,
              hints: params.rawHints ?? null,
              aiResponse: null,
              catalogResult: {
                mode: "imageless_lookup",
                matchReason: null,
                matchedSignals: signals,
                catalogMatch: null,
                alignedIdentity: null,
                pagination: paginationMeta,
                candidates: [],
              },
              matchedSignals: signals,
              diagnostics: [debugReason],
            },
          })
        : null;

    return {
      recognitionId,
      status: "failed",
      source: "catalog-hint-lookup",
      tier: 3,
      model: "catalog-direct-lookup",
      confidence: 0,
      canonicalId: null,
      swappedFrontBack: false,
      identity: {
        productType: "raw",
        cardCategory: gameCode ? normalizeCategory(gameCodeToBrandLabel(gameCode)) : "寶可夢",
        cardName: "",
        cardSet: matchedSetLabel || cardSet,
        language: langCode ? normalizeLanguage(langCodeToDisplayLabel(langCode)) : "日文",
        cardNumber,
        year: "",
        gradingOrg: "",
        gradingScore: "",
        certNumber: "",
      },
      candidates: [],
      pagination: paginationMeta,
      catalogMatch: null,
      uncertainFields: mode === "set_only" ? ["cardNumber", "cardName"] : ["cardSet", "cardNumber"],
      debugReason,
      latencyMs,
    };
  }

  const top = rows[0];
  const topLang = normalizeLanguage(langCodeToDisplayLabel(top.language));
  const topCategory = normalizeCategory(gameCodeToBrandLabel(top.game_code));
  const hasLayer1Slab = Boolean(parsedHints.gradingOrg);
  const baseIdentity: RecognizedIdentityPayload = {
    productType: hasLayer1Slab ? "graded" : "raw",
    cardCategory: topCategory,
    cardName: pickCardNameForLanguage(top, topLang),
    cardSet: formatSetLabel(top),
    language: topLang,
    cardNumber: top.card_number,
    year: top.release_year ? String(top.release_year) : "",
    rarity: top.rarity ?? undefined,
    gradingOrg: parsedHints.gradingOrg ?? "",
    gradingScore: parsedHints.gradingScore ?? "",
    certNumber: parsedHints.certNumber ?? "",
  };

  const candidates = rows.map((r) => rowToCandidate(r, baseIdentity));
  const isUniqueExact = mode !== "set_only" && totalCount === 1;
  const status: "matched" | "uncertain" = isUniqueExact ? "matched" : "uncertain";
  const confidence =
    mode === "set_and_number"
      ? isUniqueExact
        ? 0.98
        : 0.85
      : mode === "number_only"
        ? isUniqueExact
          ? 0.95
          : 0.78
        : 0.65;

  const uncertainFields =
    mode === "set_only"
      ? ["cardNumber", "cardName"]
      : totalCount > 1
        ? [mode === "number_only" ? "cardSet" : "language"]
        : [];

  const baseCatalogMatch: CatalogMatchSummary = {
    canonicalId: top.canonical_id,
    setId: top.set_id,
    setCode: top.set_code,
    setLabel: formatSetLabel(top),
    cardNumber: top.card_number,
    cardName: baseIdentity.cardName,
    rarity: top.rarity,
    imageUrl: buildV1ImageProxyUrl(top.image_path),
    matchReason,
  };

  const priced = await enrichOcrOutputWithMarketPrices(
    baseCatalogMatch,
    candidates,
    { ...baseIdentity, recognitionStatus: status },
  );
  const catalogMatch = priced.catalogMatch ?? baseCatalogMatch;
  const enrichedCandidates = priced.candidates;

  signals.push(`total:${totalCount}`, `page_hits:${rows.length}`, `top:${top.canonical_id}`);

  // Persist audit log only on page 1 so paging through candidates doesn't flood ocr_recognition_logs
  const recognitionId =
    pagination.page === 1
      ? await persistOcrRecognitionLog({
          callerService,
          userIdHash: params.userIdHash,
          batchJobId: params.batchJobId,
          providerModel: "catalog-direct-lookup",
          status,
          confidence,
          matchedCanonicalId: top.canonical_id,
          latencyMs,
          fallbackChain: {
            requestId: params.requestId ?? null,
            mode: "imageless_lookup",
            inputImages: null,
            parsedHints,
            hints: params.rawHints ?? null,
            aiResponse: null,
            catalogResult: {
              mode: "imageless_lookup",
              matchReason,
              matchedSignals: signals,
              catalogMatch,
              marketPrice: priced.marketPrice,
              alignedIdentity: baseIdentity,
              pagination: paginationMeta,
              candidates: summarizeCandidatesForLog(enrichedCandidates),
            },
            matchReason,
            matchedSignals: signals,
            alignedIdentity: baseIdentity,
            diagnostics: [],
          },
        })
      : null;

  return {
    recognitionId,
    status,
    source: "catalog-hint-lookup",
    tier: 3,
    model: "catalog-direct-lookup",
    confidence,
    canonicalId: top.canonical_id,
    rarity: top.rarity,
    swappedFrontBack: false,
    identity: baseIdentity,
    candidates: enrichedCandidates,
    pagination: paginationMeta,
    catalogMatch,
    marketPrice: priced.marketPrice,
    uncertainFields,
    labelCardMismatch: false,
    mismatchNote: "",
    debugReason:
      mode === "set_only"
        ? `已定位系列「${catalogMatch.setLabel}」（共 ${totalCount} 张，第 ${paginationMeta.page}/${paginationMeta.totalPages} 页，本页 ${rows.length} 张），补充编号可精确锁定单卡`
        : totalCount > 1
          ? `无图查询共命中 ${totalCount} 张候选卡（第 ${paginationMeta.page}/${paginationMeta.totalPages} 页，本页 ${rows.length} 张），请在候选列表中选择目标版本`
          : undefined,
    latencyMs,
  };
}

export async function recognizeCardFromCatalogService(
  body: RecognizeCardRequestBody,
  overrides?: OcrRuntimeOverrides,
): Promise<OcrRecognizeResult> {
  const startedAt = Date.now();
  await ensureIntegrationSettingsLoaded();

  const primaryProvider = normalizePrimaryProvider(
    overrides?.primaryProvider ?? getEffectiveSettingSync("OCR_PRIMARY_PROVIDER"),
  );
  const openRouterKey = getEffectiveSettingSync("OPENROUTER_API_KEY");
  const openRouterBaseUrl =
    (overrides?.openRouterBaseUrl ?? getEffectiveSettingSync("OPENROUTER_BASE_URL")).trim() ||
    DEFAULT_OPENROUTER_BASE_URL;
  const openRouterModel =
    (overrides?.openRouterModel ?? getEffectiveSettingSync("OPENROUTER_VISION_MODEL")).trim() ||
    (process.env.OPENROUTER_MODEL ?? "").trim() ||
    DEFAULT_OPENROUTER_VISION_MODELS[0];
  const openRouterFallbackModels = parseFallbackModelList(
    overrides?.openRouterFallbackModels ?? getEffectiveSettingSync("OPENROUTER_FALLBACK_MODELS"),
  );
  const geminiKey = getEffectiveSettingSync("GEMINI_API_KEY");
  const geminiModel =
    (overrides?.geminiModel ?? getEffectiveSettingSync("GEMINI_VISION_MODEL")).trim() ||
    "gemini-2.5-flash";
  const ollamaBaseUrl =
    (overrides?.ollamaBaseUrl ?? getEffectiveSettingSync("OLLAMA_BASE_URL")).trim() ||
    DEFAULT_OLLAMA_BASE_URL;
  const ollamaModel = (overrides?.ollamaModel ?? getEffectiveSettingSync("OLLAMA_VISION_MODEL")).trim();
  const ollamaApiKey = getEffectiveSettingSync("OLLAMA_API_KEY");
  const ollamaKeepAlive =
    (overrides?.ollamaKeepAlive ?? getEffectiveSettingSync("OLLAMA_KEEP_ALIVE")).trim() ||
    DEFAULT_OLLAMA_KEEP_ALIVE;

  const temperature =
    overrides?.temperature !== undefined
      ? Math.max(0, Math.min(1, overrides.temperature))
      : parseClampedFloat(getEffectiveSettingSync("OCR_TEMPERATURE"), 0.1, 0, 1);
  const maxTokens =
    overrides?.maxTokens !== undefined
      ? Math.max(128, Math.min(2048, Math.round(overrides.maxTokens)))
      : parseClampedInt(getEffectiveSettingSync("OCR_MAX_TOKENS"), 768, 128, 2048);
  const timeoutMs =
    overrides?.timeoutMs !== undefined
      ? Math.max(3000, Math.min(120000, Math.round(overrides.timeoutMs)))
      : parseClampedInt(
          getEffectiveSettingSync("OCR_TIMEOUT_MS") || process.env.CARD_INTEL_OCR_TIMEOUT_MS,
          12000,
          3000,
          120000,
        );
  const cooldownMinutes = parseClampedInt(getEffectiveSettingSync("OCR_COOLDOWN_MINUTES"), 10, 1, 60);
  const cooldownMs = cooldownMinutes * 60 * 1000;
  const minCatalogConfidence =
    overrides?.minCatalogConfidence !== undefined
      ? Math.max(0, Math.min(1, overrides.minCatalogConfidence))
      : parseClampedFloat(getEffectiveSettingSync("OCR_MIN_CATALOG_CONFIDENCE"), 0.45, 0, 1);

  const customSystemTemplate =
    overrides?.systemPrompt !== undefined
      ? overrides.systemPrompt
      : getEffectiveSettingSync("OCR_SYSTEM_PROMPT");
  const extraRules =
    overrides?.extraRules !== undefined
      ? overrides.extraRules
      : getEffectiveSettingSync("OCR_EXTRA_RULES");
  const userPrompt =
    (overrides?.userPrompt !== undefined
      ? overrides.userPrompt
      : getEffectiveSettingSync("OCR_USER_PROMPT")
    ).trim() || DEFAULT_OCR_USER_PROMPT;

  const systemPrompt = renderOcrSystemPrompt({
    systemTemplate: customSystemTemplate,
    extraRules,
    hints: body.hints,
  });
  const promptCustomized = Boolean(customSystemTemplate.trim() || extraRules.trim());

  const callerService = (body.callerService ?? "app-client").trim() || "app-client";
  const pagination = normalizeOcrPagination(body.page, body.pageSize);
  const frontPart = parseImageDataUrl(body.frontImage);
  const backPart = parseImageDataUrl(body.backImage);

  if (!frontPart && !backPart) {
    const parsedHints = parseMetadataLookupHints(body.hints);
    if (parsedHints.mode !== "empty") {
      return recognizeCardByMetadataHints({
        parsedHints,
        rawHints: body.hints,
        requestId: body.requestId,
        callerService,
        userIdHash: body.userIdHash,
        batchJobId: body.batchJobId,
        pagination,
        startedAt,
      });
    }

    const latencyMs = Date.now() - startedAt;
    const debugReason = "请上传卡图，或至少提供系列 / 编号进行无图查询";
    const recognitionId = await persistOcrRecognitionLog({
      callerService,
      userIdHash: body.userIdHash,
      batchJobId: body.batchJobId,
      providerModel: "card-intel-validator",
      status: "fallback",
      confidence: 0,
      matchedCanonicalId: null,
      latencyMs,
      fallbackChain: {
        requestId: body.requestId ?? null,
        hints: body.hints ?? null,
        diagnostics: [debugReason],
      },
    });
    return {
      recognitionId,
      status: "fallback",
      source: "fallback-fixture",
      tier: 3,
      model: "none",
      confidence: 0,
      canonicalId: null,
      swappedFrontBack: false,
      debugReason,
      latencyMs,
      promptPreview: overrides?.includePromptPreview ? systemPrompt : undefined,
    };
  }

  const diagnostics: string[] = [];
  const aiAttempts: Array<{
    provider: string;
    model: string;
    status: string;
    rawText?: string | null;
    error?: string | null;
  }> = [];
  let modelHit: {
    data: ParsedModelRecognition;
    tier: 1 | 2 | 3;
    source: "gemini-vision" | "ollama-vision";
    model: string;
    rawText?: string;
  } | null = null;

  const providerOrder = resolveOcrProviderOrder(primaryProvider);

  for (const provider of providerOrder) {
    if (modelHit) break;
    if (provider === "openrouter") {
      if (!openRouterKey) {
        diagnostics.push("OpenRouter not configured");
        continue;
      }
      const blocked = isCircuitOpen(globalForOcr.__cardIntelOpenRouterCircuit, openRouterKey);
      if (blocked) {
        diagnostics.push(`OpenRouter skipped (cooldown: ${blocked})`);
        continue;
      }
      try {
        const res = await recognizeViaOpenRouter({
          apiKey: openRouterKey,
          baseUrl: openRouterBaseUrl,
          preferredModel: openRouterModel,
          fallbackModels: openRouterFallbackModels,
          systemPrompt,
          userPrompt,
          temperature,
          maxTokens,
          cooldownMs,
          frontPart,
          backPart,
          timeoutMs,
        });
        if (res.data && res.data.status !== "failed") {
          modelHit = {
            data: res.data,
            tier: 1,
            source: "gemini-vision",
            model: res.model ?? openRouterModel,
            rawText: res.rawText,
          };
        } else {
          const reason = res.debugReason ?? "status=failed";
          diagnostics.push(`OpenRouter: ${reason}`);
          aiAttempts.push({
            provider: "openrouter",
            model: res.model ?? openRouterModel,
            status: res.data?.status ?? "failed",
            rawText: truncateAiRawText(res.rawText, 4000),
            error: reason,
          });
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        diagnostics.push(`OpenRouter exception: ${msg}`);
        aiAttempts.push({
          provider: "openrouter",
          model: openRouterModel,
          status: "exception",
          error: msg,
        });
        globalForOcr.__cardIntelOpenRouterCircuit = {
          keyHash: hashKey(openRouterKey),
          blockedUntil: Date.now() + cooldownMs,
          reason: msg,
        };
      }
    } else if (provider === "gemini") {
      if (!geminiKey) {
        diagnostics.push("Gemini Direct not configured");
        continue;
      }
      const blocked = isCircuitOpen(globalForOcr.__cardIntelGeminiCircuit, geminiKey);
      if (blocked) {
        diagnostics.push(`Gemini skipped (cooldown: ${blocked})`);
        continue;
      }
      try {
        const res = await recognizeViaGeminiDirect({
          apiKey: geminiKey,
          model: geminiModel,
          systemPrompt,
          userPrompt,
          temperature,
          maxTokens,
          cooldownMs,
          frontPart,
          backPart,
          timeoutMs,
        });
        if (res.data && res.data.status !== "failed") {
          modelHit = {
            data: res.data,
            tier: 2,
            source: "gemini-vision",
            model: res.model,
            rawText: res.rawText,
          };
        } else {
          const reason = res.debugReason ?? "status=failed";
          diagnostics.push(`Gemini: ${reason}`);
          aiAttempts.push({
            provider: "gemini",
            model: res.model,
            status: res.data?.status ?? "failed",
            rawText: truncateAiRawText(res.rawText, 4000),
            error: reason,
          });
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        diagnostics.push(`Gemini exception: ${msg}`);
        aiAttempts.push({
          provider: "gemini",
          model: geminiModel,
          status: "exception",
          error: msg,
        });
        globalForOcr.__cardIntelGeminiCircuit = {
          keyHash: hashKey(geminiKey),
          blockedUntil: Date.now() + cooldownMs,
          reason: msg,
        };
      }
    } else {
      if (!ollamaModel) {
        diagnostics.push("Ollama vision model not configured");
        continue;
      }
      const ollamaFingerprint = `${buildOllamaEndpointUrl(ollamaBaseUrl, "/api/chat")}|${ollamaModel}|${ollamaApiKey}`;
      const blocked = isCircuitOpen(globalForOcr.__cardIntelOllamaCircuit, ollamaFingerprint);
      if (blocked) {
        diagnostics.push(`Ollama skipped (cooldown: ${blocked})`);
        continue;
      }
      try {
        const res = await recognizeViaOllama({
          baseUrl: ollamaBaseUrl,
          model: ollamaModel,
          apiKey: ollamaApiKey,
          keepAlive: ollamaKeepAlive,
          systemPrompt,
          userPrompt,
          temperature,
          maxTokens,
          cooldownMs,
          frontPart,
          backPart,
          timeoutMs,
        });
        if (res.data && res.data.status !== "failed") {
          modelHit = {
            data: res.data,
            tier: 3,
            source: "ollama-vision",
            model: res.model,
            rawText: res.rawText,
          };
        } else {
          const reason = res.debugReason ?? "status=failed";
          diagnostics.push(`Ollama: ${reason}`);
          aiAttempts.push({
            provider: "ollama",
            model: res.model,
            status: res.data?.status ?? "failed",
            rawText: truncateAiRawText(res.rawText, 4000),
            error: reason,
          });
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        diagnostics.push(`Ollama exception: ${msg}`);
        aiAttempts.push({
          provider: "ollama",
          model: `ollama/${ollamaModel}`,
          status: "exception",
          error: msg,
        });
        globalForOcr.__cardIntelOllamaCircuit = {
          keyHash: hashKey(ollamaFingerprint),
          blockedUntil: Date.now() + cooldownMs,
          reason: msg,
        };
      }
    }
  }

  if (modelHit) {
    const rawIdentity = modelHit.data.identity;
    const finalStatus = modelHit.data.status;
    const aligned = await matchRecognizedIdentityInCatalog(
      rawIdentity,
      modelHit.data.candidates,
      modelHit.data.confidence,
      minCatalogConfidence,
      pagination,
      finalStatus,
    );
    const latencyMs = Date.now() - startedAt;
    const matchedCanonicalId = aligned.catalogMatch?.canonicalId ?? null;
    const preGeneratedId = crypto.randomUUID();
    const inputImages = await saveOcrLogImages(preGeneratedId, frontPart, backPart);

    const recognitionId = await persistOcrRecognitionLog({
      recognitionId: preGeneratedId,
      callerService,
      userIdHash: body.userIdHash,
      batchJobId: body.batchJobId,
      providerModel: modelHit.model,
      status: finalStatus,
      confidence: modelHit.data.confidence,
      matchedCanonicalId,
      latencyMs,
      fallbackChain: {
        requestId: body.requestId ?? null,
        mode: "vlm_catalog_align",
        inputImages,
        providerOrder,
        promptCustomized,
        tier: modelHit.tier,
        model: modelHit.model,
        rawIdentity,
        alignedIdentity: aligned.identity,
        aiResponse: {
          provider: modelHit.source,
          tier: modelHit.tier,
          model: modelHit.model,
          status: modelHit.data.status,
          confidence: modelHit.data.confidence,
          identity: rawIdentity,
          candidates: summarizeCandidatesForLog(modelHit.data.candidates),
          uncertainFields: modelHit.data.uncertainFields,
          labelCardMismatch: modelHit.data.labelCardMismatch,
          mismatchNote: modelHit.data.mismatchNote,
          rawText: truncateAiRawText(modelHit.rawText),
        },
        aiAttempts,
        catalogResult: {
          mode: "vlm_catalog_align",
          matchReason: aligned.catalogMatch?.matchReason ?? null,
          matchedSignals: aligned.matchedSignals,
          catalogMatch: aligned.catalogMatch,
          marketPrice: aligned.marketPrice,
          alignedIdentity: aligned.identity,
          pagination: aligned.pagination,
          candidates: summarizeCandidatesForLog(aligned.candidates),
        },
        matchReason: aligned.catalogMatch?.matchReason ?? null,
        matchedSignals: aligned.matchedSignals,
        hints: body.hints ?? null,
        labelCardMismatch: modelHit.data.labelCardMismatch,
        mismatchNote: modelHit.data.mismatchNote,
        diagnostics,
      },
    });

    return {
      recognitionId,
      status: finalStatus,
      source: modelHit.source,
      tier: modelHit.tier,
      model: modelHit.model,
      confidence: modelHit.data.confidence,
      canonicalId: matchedCanonicalId,
      rarity: aligned.catalogMatch?.rarity ?? aligned.identity.rarity ?? null,
      swappedFrontBack: false,
      identity: aligned.identity,
      candidates: aligned.candidates,
      pagination: aligned.pagination,
      catalogMatch: aligned.catalogMatch,
      marketPrice: aligned.marketPrice,
      uncertainFields: modelHit.data.uncertainFields,
      labelCardMismatch: modelHit.data.labelCardMismatch,
      mismatchNote: modelHit.data.mismatchNote,
      debugReason: diagnostics.length > 0 ? diagnostics.join(" | ") : undefined,
      latencyMs,
      promptPreview: overrides?.includePromptPreview ? systemPrompt : undefined,
    };
  }

  const latencyMs = Date.now() - startedAt;
  const noKeyConfigured =
    (providerOrder.includes("openrouter") ? !openRouterKey : true) &&
    (providerOrder.includes("gemini") ? !geminiKey : true) &&
    (providerOrder.includes("ollama") ? !ollamaModel : true);
  const debugReason = noKeyConfigured
    ? "卡库系统尚未配置 AI 视觉模型（请在 /ai-ocr 配置 OpenRouter / Gemini 密钥或 Ollama 视觉模型）"
    : diagnostics.join(" | ") || "Vision OCR returned no match";

  const fallbackId = crypto.randomUUID();
  const fallbackInputImages = await saveOcrLogImages(fallbackId, frontPart, backPart);

  const recognitionId = await persistOcrRecognitionLog({
    recognitionId: fallbackId,
    callerService,
    userIdHash: body.userIdHash,
    batchJobId: body.batchJobId,
    providerModel: noKeyConfigured ? "unconfigured" : "vision-fallback",
    status: "fallback",
    confidence: 0,
    matchedCanonicalId: null,
    latencyMs,
    fallbackChain: {
      requestId: body.requestId ?? null,
      mode: "vlm_fallback",
      inputImages: fallbackInputImages,
      providerOrder,
      promptCustomized,
      hints: body.hints ?? null,
      aiResponse: null,
      aiAttempts,
      catalogResult: null,
      diagnostics,
    },
  });

  return {
    recognitionId,
    status: "fallback",
    source: "fallback-fixture",
    tier: 3,
    model: noKeyConfigured ? "unconfigured" : "vision-fallback",
    confidence: 0,
    canonicalId: null,
    swappedFrontBack: false,
    debugReason,
    latencyMs,
    promptPreview: overrides?.includePromptPreview ? systemPrompt : undefined,
  };
}
