export type UiSetCategory = "expansion" | "deck" | "promo";
export type UiLocale = "zh-HK" | "en" | "ja" | "zh-CN";
export type CatalogSortKey = "price_desc" | "price_asc" | "number";
export type GradingAgencyCode = "PSA" | "BGS" | "CGC" | "TAG" | "ACE" | "ARS" | "GEA";
export type CanonicalGameCode = "PTCG" | "OPCG" | "YGO" | "LOR" | "RFB" | "MTG" | "WS" | "UA";
export type RealTimeframeKey = "15D" | "1M" | "3M" | "6M" | "1Y" | "ALL";

export interface ChartSeriesPoint {
  date: string;
  isoDate: string;
  priceHKD: number;
}

export const ALL_EIGHT_GAME_CODES: readonly CanonicalGameCode[] = [
  "PTCG",
  "OPCG",
  "YGO",
  "LOR",
  "RFB",
  "MTG",
  "WS",
  "UA",
];

export const SEVEN_GRADING_AGENCIES: readonly GradingAgencyCode[] = [
  "PSA",
  "BGS",
  "CGC",
  "TAG",
  "ACE",
  "ARS",
  "GEA",
];

const PLACEHOLDER_TC_RE = /(?:寶可夢|宝可梦)系列\s*\(|官方構築牌組\s*\(/;

export function isPlaceholderTcTitle(value: string | null | undefined): boolean {
  if (!value) return false;
  return PLACEHOLDER_TC_RE.test(value);
}

export function normalizeGameCodeInput(raw: string | null | undefined): string {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return "";
  const lower = trimmed.toLowerCase();
  if (
    lower === "ptcg" ||
    lower === "pokemon" ||
    lower === "pokémon" ||
    trimmed.includes("寶可夢") ||
    trimmed.includes("宝可梦")
  ) {
    return "PTCG";
  }
  if (
    lower === "opcg" ||
    lower === "onepiece" ||
    lower === "one-piece" ||
    lower === "one piece" ||
    lower === "optcg" ||
    trimmed.includes("海賊") ||
    trimmed.includes("海贼") ||
    trimmed.includes("航海王")
  ) {
    return "OPCG";
  }
  if (
    lower === "ygo" ||
    lower === "yugioh" ||
    lower === "yu-gi-oh" ||
    lower === "yu-gi-oh!" ||
    trimmed.includes("遊戲王") ||
    trimmed.includes("游戏王")
  ) {
    return "YGO";
  }
  if (
    lower === "lor" ||
    lower === "lorcana" ||
    lower === "disney lorcana" ||
    trimmed.includes("洛卡納") ||
    trimmed.includes("洛卡纳")
  ) {
    return "LOR";
  }
  if (
    lower === "rfb" ||
    lower === "riftbound" ||
    trimmed.includes("符文戰場") ||
    trimmed.includes("符文战场")
  ) {
    return "RFB";
  }
  if (
    lower === "mtg" ||
    lower === "magic" ||
    lower === "magic: the gathering" ||
    trimmed.includes("魔法風雲會") ||
    trimmed.includes("魔法风云会") ||
    trimmed.includes("萬智牌") ||
    trimmed.includes("万智牌")
  ) {
    return "MTG";
  }
  if (
    lower === "ws" ||
    lower === "weiss" ||
    lower === "weiss schwarz" ||
    lower === "weiß schwarz" ||
    trimmed.includes("黑白雙翼") ||
    trimmed.includes("黑白双翼")
  ) {
    return "WS";
  }
  if (
    lower === "ua" ||
    lower === "union arena" ||
    lower === "union-arena" ||
    lower === "unionarena"
  ) {
    return "UA";
  }
  return trimmed.toUpperCase();
}

export function normalizeLangCodeInput(raw: string | null | undefined): string {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return "";
  const lower = trimmed.toLowerCase();
  if (lower === "jp" || lower === "ja" || lower === "japanese" || trimmed.includes("日")) return "JP";
  if (lower === "en" || lower === "english" || trimmed.includes("英")) return "EN";
  if (lower === "sc" || lower === "zh-cn" || lower === "zh-hans" || trimmed.includes("簡") || trimmed.includes("简")) return "SC";
  if (lower === "tc" || lower === "zh-tw" || lower === "zh-hk" || lower === "zh-hant" || trimmed.includes("繁")) return "TC";
  return trimmed.toUpperCase();
}

export function gameCodeToBrandLabel(gameCode: string): string {
  const upper = gameCode.trim().toUpperCase();
  if (upper === "PTCG") return "寶可夢";
  if (upper === "OPCG") return "海賊王";
  if (upper === "YGO") return "遊戲王";
  if (upper === "LOR") return "迪士尼洛卡納";
  if (upper === "RFB") return "符文戰場";
  if (upper === "MTG") return "魔法風雲會";
  if (upper === "WS") return "黑白雙翼";
  if (upper === "UA") return "Union Arena";
  return upper || "寶可夢";
}

export function langCodeToDisplayLabel(langCode: string): string {
  const upper = langCode.trim().toUpperCase();
  if (upper === "JP") return "日文";
  if (upper === "EN") return "英文";
  if (upper === "SC") return "簡體中文";
  if (upper === "TC") return "繁體中文";
  return upper || "日文";
}

function downsampleSeries(points: readonly ChartSeriesPoint[], maxPoints = 90): ChartSeriesPoint[] {
  if (points.length <= maxPoints) return [...points];
  const step = (points.length - 1) / (maxPoints - 1);
  const out: ChartSeriesPoint[] = [];
  for (let i = 0; i < maxPoints; i++) {
    out.push(points[Math.round(i * step)]);
  }
  return out;
}

export function buildTimeframeWindows(
  points: readonly ChartSeriesPoint[],
): Record<RealTimeframeKey, ChartSeriesPoint[]> {
  if (points.length === 0) {
    return { "15D": [], "1M": [], "3M": [], "6M": [], "1Y": [], ALL: [] };
  }
  const latestMs = Date.parse(points[points.length - 1].isoDate) || Date.now();
  const sliceDays = (days: number) => {
    const cutoff = latestMs - days * 86400_000;
    const filtered = points.filter((p) => {
      const ms = Date.parse(p.isoDate);
      return Number.isFinite(ms) ? ms >= cutoff : true;
    });
    return downsampleSeries(filtered.length > 0 ? filtered : points.slice(-Math.min(points.length, 6)));
  };
  return {
    "15D": sliceDays(15),
    "1M": sliceDays(31),
    "3M": sliceDays(92),
    "6M": sliceDays(183),
    "1Y": sliceDays(366),
    ALL: downsampleSeries(points, 120),
  };
}

const ALLOWED_MEDIA_ROOTS = new Set([
  "cards",
  "sets",
  "symbols",
  "sealed",
  "pack_covers",
  "_archive",
]);

export function sanitizeMediaRelativePath(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim().replace(/\\/g, "/").replace(/^\/+/, "");
  if (!trimmed || trimmed.includes("\0") || /^https?:\/\//i.test(trimmed)) return null;
  const parts = trimmed.split("/").filter(Boolean);
  if (parts.length < 2) return null;
  if (parts.some((p) => p === "." || p === "..")) return null;
  if (!ALLOWED_MEDIA_ROOTS.has(parts[0].toLowerCase())) return null;
  return parts.join("/");
}

export function buildV1ImageProxyUrl(relPath: string | null | undefined): string | null {
  const safe = sanitizeMediaRelativePath(relPath);
  if (!safe) return null;
  return `/api/v1/image?path=${encodeURIComponent(safe)}`;
}

/**
 * Aligns 4-value DB `release_group` (`expansion` | `deck` | `promo` | `special`)
 * to App v2 `CatalogBrowser` 3-category filter (`special` rolls into `expansion`).
 */
export function mapReleaseGroupToUiCategory(
  releaseGroup: string | null | undefined,
): UiSetCategory {
  const norm = (releaseGroup ?? "").trim().toLowerCase();
  if (norm === "deck") return "deck";
  if (norm === "promo") return "promo";
  return "expansion";
}

export interface RankableSet {
  id: string;
  code: string;
  setCategory: UiSetCategory;
  cardCount: number;
  localImageCount: number;
  pricedCardCount: number;
  coverImageUrl: string | null;
  flagshipPriority: number;
  releaseDate: string | null;
}

export function computeSetCoverageRank(s: RankableSet): number {
  if (s.cardCount === 0) return 0;
  const hasArt = s.localImageCount > 0 || Boolean(s.coverImageUrl);
  const hasPrice = s.pricedCardCount > 0;
  const isMainstream = s.setCategory === "expansion";
  if (isMainstream && hasArt && hasPrice) return 5;
  if (hasArt && hasPrice) return 4;
  if (isMainstream && hasArt) return 3;
  if (hasArt) return 2;
  if (hasPrice) return 1;
  return 0;
}

export function orderCatalogSets<T extends RankableSet>(sets: readonly T[]): T[] {
  return [...sets].sort((a, b) => {
    const aPop = a.cardCount > 0 ? 1 : 0;
    const bPop = b.cardCount > 0 ? 1 : 0;
    if (aPop !== bPop) return bPop - aPop;

    const rankDiff = computeSetCoverageRank(b) - computeSetCoverageRank(a);
    if (rankDiff !== 0) return rankDiff;

    if (a.flagshipPriority !== b.flagshipPriority) {
      return b.flagshipPriority - a.flagshipPriority;
    }

    const aDate = a.releaseDate ?? "";
    const bDate = b.releaseDate ?? "";
    if (aDate !== bDate) return bDate.localeCompare(aDate);

    return a.code.localeCompare(b.code);
  });
}

export function pickLocalizedCardName(
  names: {
    nameTc?: string | null;
    nameSc?: string | null;
    nameEn?: string | null;
    nameJp?: string | null;
  },
  uiLang: UiLocale,
): string {
  const clean = (v?: string | null) => {
    if (!v || !v.trim()) return null;
    const t = v.trim();
    if (isPlaceholderTcTitle(t)) return null;
    return t;
  };
  if (uiLang === "zh-HK") {
    return clean(names.nameTc) ?? clean(names.nameSc) ?? clean(names.nameJp) ?? clean(names.nameEn) ?? "未命名卡牌";
  }
  if (uiLang === "zh-CN") {
    return clean(names.nameSc) ?? clean(names.nameTc) ?? clean(names.nameJp) ?? clean(names.nameEn) ?? "未命名卡牌";
  }
  if (uiLang === "ja") {
    return clean(names.nameJp) ?? clean(names.nameEn) ?? clean(names.nameTc) ?? "未命名卡牌";
  }
  return clean(names.nameEn) ?? clean(names.nameJp) ?? clean(names.nameTc) ?? "Unnamed Card";
}

export interface GradingEvCalculationInput {
  agency: GradingAgencyCode;
  rawNmHkd: number | null;
  grade10Hkd: number | null;
  grade9Hkd: number | null;
  acquisitionCostHkd: number | null;
  baseFeeHkd: number;
  shippingInsuranceHkd: number;
  partnerDiscountHkd?: number;
  turnaroundLabel: string;
  isEstimatedFee: boolean;
  gemRateRatio: number | null; // 0..1
  popTotalGraded: number | null;
}

export interface GradingEvEvaluation {
  agency: GradingAgencyCode;
  decision: "RECOMMEND_GRADE" | "BORDERLINE_SHOP_CHECK" | "NOT_WORTH_GRADING" | "INSUFFICIENT_PRICE_DATA";
  decisionLabel: string;
  advisory_only: true;
  partner_shop_review_recommended: true;
  basisMode: "acquisition_cost" | "market_raw_nm";
  rawNmHkd: number | null;
  basisCostHkd: number | null;
  grade10Hkd: number | null;
  grade9Hkd: number | null;
  grade9Estimated: boolean;
  baseFeeHkd: number;
  shippingInsuranceHkd: number;
  declaredValueSurchargeHkd: number | null;
  totalGradingCostHkd: number;
  turnaroundLabel: string;
  isEstimatedFee: boolean;
  gemProbability: number | null;
  gemProbabilityPct: number | null;
  gemRateSource: "card_pop_snapshot" | "agency_baseline_prior" | "real_pop" | "conservative_prior" | null;
  popTotalGraded: number | null;
  expectedPostGradingHkd: number | null;
  netExpectedProfitHkd: number | null;
  netRoiPct: number | null;
  breakevenGemRatePct: number | null;
  breakevenAchievable: boolean | null;
  safetyMarginHkd: number | null;
}

export function calculateAgencyGradingEv(input: GradingEvCalculationInput): GradingEvEvaluation {
  const declaredValueSurchargeHkd =
    input.grade10Hkd !== null && input.grade10Hkd > 3900
      ? Math.round((input.grade10Hkd - 3900) * 0.015 * 100) / 100
      : 0;
  const totalFee = Math.max(
    0,
    Math.round(
      (input.baseFeeHkd +
        input.shippingInsuranceHkd +
        declaredValueSurchargeHkd -
        (input.partnerDiscountHkd ?? 0)) *
        100,
    ) / 100,
  );
  const basisMode =
    input.acquisitionCostHkd !== null && input.acquisitionCostHkd > 0
      ? "acquisition_cost"
      : "market_raw_nm";
  const basisCost = basisMode === "acquisition_cost" ? input.acquisitionCostHkd : input.rawNmHkd;

  if (basisCost === null || basisCost <= 0 || input.grade10Hkd === null || input.grade10Hkd <= 0) {
    return {
      agency: input.agency,
      decision: "INSUFFICIENT_PRICE_DATA",
      decisionLabel: "成交样本建置中",
      advisory_only: true,
      partner_shop_review_recommended: true,
      basisMode,
      rawNmHkd: input.rawNmHkd,
      basisCostHkd: basisCost,
      grade10Hkd: input.grade10Hkd,
      grade9Hkd: input.grade9Hkd,
      grade9Estimated: false,
      baseFeeHkd: input.baseFeeHkd,
      shippingInsuranceHkd: input.shippingInsuranceHkd,
      declaredValueSurchargeHkd: null,
      totalGradingCostHkd: totalFee,
      turnaroundLabel: input.turnaroundLabel,
      isEstimatedFee: input.isEstimatedFee,
      gemProbability: input.gemRateRatio,
      gemProbabilityPct: input.gemRateRatio !== null ? Math.round(input.gemRateRatio * 1000) / 10 : null,
      gemRateSource: input.gemRateRatio !== null ? "card_pop_snapshot" : null,
      popTotalGraded: input.popTotalGraded,
      expectedPostGradingHkd: null,
      netExpectedProfitHkd: null,
      netRoiPct: null,
      breakevenGemRatePct: null,
      breakevenAchievable: null,
      safetyMarginHkd: null,
    };
  }

  const grade9Estimated = input.grade9Hkd === null || input.grade9Hkd <= 0;
  const effectiveGrade9 = grade9Estimated
    ? Math.round((input.rawNmHkd ?? basisCost) * 1.1 * 100) / 100
    : input.grade9Hkd!;
  const hasRealGem =
    input.gemRateRatio !== null && Number.isFinite(input.gemRateRatio) && input.gemRateRatio > 0 && input.gemRateRatio <= 1;
  const gemProb = hasRealGem ? input.gemRateRatio! : 0.45;
  const gemRateSource = hasRealGem ? "card_pop_snapshot" : "agency_baseline_prior";

  const expectedValue = gemProb * input.grade10Hkd + (1 - gemProb) * effectiveGrade9;
  const totalOutlay = basisCost + totalFee;
  const netProfit = expectedValue - totalOutlay;
  const roiPct = totalOutlay > 0 ? (netProfit / totalOutlay) * 100 : 0;

  const spread = input.grade10Hkd - effectiveGrade9;
  let breakevenPct: number;
  let breakevenAchievable: boolean;
  if (spread > 0) {
    const rawPct = ((totalOutlay - effectiveGrade9) / spread) * 100;
    breakevenAchievable = rawPct <= 100;
    breakevenPct = Math.min(100, Math.max(0, Math.round(rawPct * 10) / 10));
  } else {
    breakevenPct = 100;
    breakevenAchievable = effectiveGrade9 >= totalOutlay;
  }

  let decision: GradingEvEvaluation["decision"];
  let decisionLabel: string;
  if (netProfit >= Math.max(120, totalOutlay * 0.15)) {
    decision = "RECOMMEND_GRADE";
    decisionLabel = "建议合作店复检送评";
  } else if (netProfit >= -50) {
    decision = "BORDERLINE_SHOP_CHECK";
    decisionLabel = "临界区间 · 建议先看实物";
  } else {
    decision = "NOT_WORTH_GRADING";
    decisionLabel = "不建议送评 · 维持裸卡";
  }

  return {
    agency: input.agency,
    decision,
    decisionLabel,
    advisory_only: true,
    partner_shop_review_recommended: true,
    basisMode,
    rawNmHkd: input.rawNmHkd,
    basisCostHkd: basisCost,
    grade10Hkd: input.grade10Hkd,
    grade9Hkd: effectiveGrade9,
    grade9Estimated,
    baseFeeHkd: input.baseFeeHkd,
    shippingInsuranceHkd: input.shippingInsuranceHkd,
    declaredValueSurchargeHkd,
    totalGradingCostHkd: totalFee,
    turnaroundLabel: input.turnaroundLabel,
    isEstimatedFee: input.isEstimatedFee,
    gemProbability: Math.round(gemProb * 10000) / 10000,
    gemProbabilityPct: Math.round(gemProb * 1000) / 10,
    gemRateSource,
    popTotalGraded: input.popTotalGraded,
    expectedPostGradingHkd: Math.round(expectedValue * 100) / 100,
    netExpectedProfitHkd: Math.round(netProfit * 100) / 100,
    netRoiPct: Math.round(roiPct * 10) / 10,
    breakevenGemRatePct: breakevenPct,
    breakevenAchievable,
    safetyMarginHkd: Math.round(netProfit * 100) / 100,
  };
}

const RELATED_CHARACTER_PREFIX_EN =
  /^(?:(?:team\s+)?[a-z]+['’]s|striking\s+back|great|mega|m|radiant|shining|dark|light|alolan|galarian|hisuian|paldean|flying|surfing|birthday|detective|origin\s+forme|bloodmoon|primal|ancient|armored|shadow\s+rider|ice\s+rider)\s+/i;

const RELATED_CHARACTER_PREFIX_CJK =
  /^(?:<[^>]+>|【[^】]+】|火箭[隊队]的|超[級级]|輝耀|辉耀|洗翠|帕底[亞亚]|阿[羅罗]拉|伽勒[爾尔]|ロケット団の|メガ|かがやく|ヒスイ|パルデア|アローラ|ガラル|M(?=[ァ-ヶー]))\s*/i;

const RELATED_CHARACTER_SUFFIX_EN =
  /(?:[\s-]+(?:v-?union|vmax|vstar|tag\s+team|prism\s+star|lv\.?\s*x|break|legend|prime|star|gx|ex|v|sp|fb|gl|e4|1st\s+edition|unlimited|holofoil|holo|reverse|full\s+art|promo|jumbo|δ|☆|★))+$/i;

const RELATED_CHARACTER_SUFFIX_CJK_GLUED =
  /(?:(?<=[\u3040-\u30ff\u4e00-\u9fff])(?:v-?union|vmax|vstar|gx|ex|v|δ|☆|★))+$/i;

export function extractCharacterBaseName(rawName: string | null | undefined): string {
  const input = (rawName ?? "").normalize("NFKC").trim();
  if (!input) return "";

  let cleaned = input
    .replace(/\s*\([^)]*\)/g, " ")
    .replace(/\s*\[[^\]]*\]/g, " ")
    .replace(/\s+with\s+.+$/i, "")
    .replace(/\s+[-–—]\s*\d.*$/i, "")
    .replace(/\s+/g, " ")
    .trim();

  if (/\s+&\s+/.test(cleaned)) {
    const first = cleaned.split(/\s+&\s+/)[0]?.trim();
    if (first && first.length >= 2) cleaned = first;
  }

  for (let i = 0; i < 4; i += 1) {
    const afterCjk = cleaned.replace(RELATED_CHARACTER_PREFIX_CJK, "").trim();
    const afterEn = afterCjk.replace(RELATED_CHARACTER_PREFIX_EN, "").trim();
    if (afterEn && afterEn.length >= 2 && afterEn !== cleaned) {
      cleaned = afterEn;
    } else {
      break;
    }
  }

  for (let i = 0; i < 5; i += 1) {
    let next = cleaned.replace(RELATED_CHARACTER_SUFFIX_EN, "").trim();
    next = next.replace(RELATED_CHARACTER_SUFFIX_CJK_GLUED, "").trim();
    if (next && next.length >= 2 && next !== cleaned) {
      cleaned = next;
    } else {
      break;
    }
  }

  cleaned = cleaned.replace(/[☆★δ]+$/g, "").trim();
  return cleaned.length >= 2 ? cleaned : "";
}

function escapeRegExpLiteral(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function matchesCharacterBoundary(
  cardName: string | null | undefined,
  characterName: string,
): boolean {
  const hay = (cardName ?? "").normalize("NFKC").trim();
  const needle = characterName.normalize("NFKC").trim();
  if (!hay || !needle) return false;

  const isLatin = /^[a-z0-9.\s'-]+$/i.test(needle);
  if (isLatin) {
    const re = new RegExp(`(^|[^a-z0-9])${escapeRegExpLiteral(needle)}($|[^a-z0-9])`, "i");
    return re.test(hay);
  }

  if (needle === "ミュウ") {
    return /ミュウ(?!ツ)/.test(hay);
  }
  return hay.toLowerCase().includes(needle.toLowerCase());
}

export function normalizeLanguageCodeHint(raw: string | null | undefined): string | null {
  const v = (raw ?? "").trim().toLowerCase();
  if (!v) return null;
  if (v === "jp" || v === "ja" || v === "japanese" || v.includes("日")) return "JP";
  if (v === "en" || v === "english" || v.includes("英")) return "EN";
  if (v === "tc" || v === "zh-hk" || v === "zh-tw" || v.includes("繁")) return "TC";
  if (v === "sc" || v === "zh-cn" || v.includes("简") || v.includes("簡")) return "SC";
  return null;
}

const RELATED_RARITY_WEIGHT: Record<string, number> = {
  SAR: 1,
  SIR: 1,
  UR: 2,
  HR: 2,
  MUR: 2,
  BWR: 2,
  SEC: 2,
  SP: 2,
  SR: 3,
  AR: 4,
  IR: 4,
  CSR: 4,
  CHR: 5,
  SSR: 5,
  RRR: 6,
  RR: 7,
  R: 8,
};

export interface RankableRelatedCard {
  canonicalId: string;
  setId: string;
  cardNumber: string;
  langCode: string;
  rarity: string | null;
  imageUrl: string | null;
  rawPriceHKD: number | null;
  gradedPriceHKD: number | null;
  referencePriceHKD: number | null;
}

export function rankAndDedupeRelatedCards<T extends RankableRelatedCard>(
  cards: T[],
  anchorLang: string | null,
  limit: number,
  dedupeBySetAndNumber: boolean,
): T[] {
  const priceOf = (c: T): number => {
    if (c.referencePriceHKD != null && Number.isFinite(c.referencePriceHKD) && c.referencePriceHKD > 0) {
      return c.referencePriceHKD;
    }
    return Math.max(c.gradedPriceHKD ?? 0, c.rawPriceHKD ?? 0);
  };
  const rarityRank = (c: T) =>
    RELATED_RARITY_WEIGHT[(c.rarity ?? "").trim().toUpperCase()] ?? 99;
  const langUpper = (anchorLang ?? "").trim().toUpperCase();

  const sorted = [...cards].sort((a, b) => {
    const valDiff = priceOf(b) - priceOf(a);
    if (valDiff !== 0) return valDiff;
    const imgDiff = Number(Boolean(b.imageUrl)) - Number(Boolean(a.imageUrl));
    if (imgDiff !== 0) return imgDiff;
    const rarDiff = rarityRank(a) - rarityRank(b);
    if (rarDiff !== 0) return rarDiff;
    if (langUpper) {
      const langDiff =
        Number(b.langCode.toUpperCase() === langUpper) -
        Number(a.langCode.toUpperCase() === langUpper);
      if (langDiff !== 0) return langDiff;
    }
    return a.cardNumber.localeCompare(b.cardNumber);
  });

  if (!dedupeBySetAndNumber) return sorted.slice(0, limit);

  const out: T[] = [];
  const seen = new Set<string>();
  for (const item of sorted) {
    const key = `${item.setId}|${item.cardNumber}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
    if (out.length >= limit) break;
  }
  return out;
}
