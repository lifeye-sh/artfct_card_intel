export interface RecognizeCardHints {
  cardSet?: string;
  cardNumber?: string;
  cardCategory?: string;
  language?: string;
}

export interface RecognizeCardRequestBody {
  requestId?: string;
  callerService?: string;
  userIdHash?: string;
  batchJobId?: string;
  frontImage?: string;
  backImage?: string;
  hints?: RecognizeCardHints;
  page?: number;
  pageSize?: number;
}

export interface OcrPaginationMeta {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  hasMore: boolean;
}

export const DEFAULT_OCR_PAGE_SIZE = 10;
export const MAX_OCR_PAGE_SIZE = 50;

export function normalizeOcrPagination(
  rawPage?: number,
  rawPageSize?: number,
): { page: number; pageSize: number; offset: number } {
  const pageNum = typeof rawPage === "number" && Number.isFinite(rawPage) ? Math.floor(rawPage) : 1;
  const page = Math.max(1, Math.min(1000, pageNum));
  const sizeNum =
    typeof rawPageSize === "number" && Number.isFinite(rawPageSize)
      ? Math.floor(rawPageSize)
      : DEFAULT_OCR_PAGE_SIZE;
  const pageSize = Math.max(1, Math.min(MAX_OCR_PAGE_SIZE, sizeNum));
  return { page, pageSize, offset: (page - 1) * pageSize };
}

export function buildOcrPaginationMeta(total: number, page: number, pageSize: number): OcrPaginationMeta {
  const safeTotal = Math.max(0, Math.floor(total));
  const totalPages = Math.max(1, Math.ceil(safeTotal / pageSize));
  return {
    page,
    pageSize,
    total: safeTotal,
    totalPages,
    hasMore: page < totalPages,
  };
}

export type CardCategoryLabel = "寶可夢" | "海賊王" | "遊戲王";
export type CardLanguageLabel = "英文" | "日文" | "繁體中文" | "簡體中文" | "其他";
export type GradingOrgLabel = "PSA" | "BGS" | "CGC" | "TAG" | "ACE" | "ARS" | "GEA" | "其他" | "";

export interface RecognizedIdentityPayload {
  productType: "graded" | "raw";
  cardCategory: CardCategoryLabel;
  cardName: string;
  cardSet: string;
  language: CardLanguageLabel;
  cardNumber: string;
  year: string;
  rarity?: string;
  gradingOrg: GradingOrgLabel;
  gradingScore: string;
  certNumber: string;
}

export interface OcrMarketPriceSnapshot {
  currency: "HKD";
  referencePriceHKD: number | null;
  rawPriceHKD: number | null;
  gradedPriceHKD: number | null;
  gradedLabel: string | null;
  psa10PriceHKD: number | null;
  psa9PriceHKD: number | null;
  matchedPriceHKD: number | null;
  matchedPriceLabel: string | null;
  dataSourceMode: string | null;
  provenanceLabel: string | null;
  asOfDate: string | null;
  updatedAt: string | null;
}

export interface RecognitionCandidate {
  canonicalId?: string | null;
  rarity?: string | null;
  imageUrl?: string | null;
  cardName: string;
  cardSet: string;
  cardNumber: string;
  year: string;
  language: CardLanguageLabel;
  productType: "graded" | "raw";
  cardCategory: CardCategoryLabel;
  gradingOrg: GradingOrgLabel;
  gradingScore: string;
  certNumber: string;
  referencePriceHKD?: number | null;
  rawPriceHKD?: number | null;
  gradedPriceHKD?: number | null;
  gradedLabel?: string | null;
  psa10PriceHKD?: number | null;
  psa9PriceHKD?: number | null;
  marketPrice?: OcrMarketPriceSnapshot | null;
}

export interface ParsedModelRecognition {
  status: "matched" | "uncertain" | "failed";
  source: "gemini-vision";
  confidence: number;
  identity: RecognizedIdentityPayload;
  candidates: RecognitionCandidate[];
  uncertainFields: string[];
  labelCardMismatch: boolean;
  mismatchNote: string;
}

export interface ParsedImageDataUrl {
  mimeType: string;
  data: string;
  raw: string;
}

const VALID_CATEGORIES = new Set<string>(["寶可夢", "海賊王", "遊戲王"]);
const VALID_LANGUAGES = new Set<string>(["英文", "日文", "繁體中文", "簡體中文", "其他"]);
const VALID_GRADING_ORGS = new Set<string>(["PSA", "BGS", "CGC", "TAG", "ACE", "ARS", "GEA", "其他", ""]);

const HAS_KANA = /[\u3040-\u30ff]/;
const HAS_HAN = /[\u4e00-\u9fff]/;
const HAS_LATIN = /[A-Za-z]/;

export type OcrPrimaryProvider =
  | "openrouter_first"
  | "gemini_first"
  | "ollama_first"
  | "openrouter_only"
  | "gemini_only"
  | "ollama_only";

export type OcrProviderKey = "openrouter" | "gemini" | "ollama";

export const DEFAULT_OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1/chat/completions";
export const DEFAULT_OLLAMA_BASE_URL = "http://127.0.0.1:11434";
export const DEFAULT_OLLAMA_KEEP_ALIVE = "5m";

export const DEFAULT_OPENROUTER_VISION_MODELS = [
  "qwen/qwen3-vl-30b-a3b-instruct",
  "mistralai/mistral-small-3.2-24b-instruct",
  "qwen/qwen2.5-vl-72b-instruct",
  "openai/gpt-4o-mini",
] as const;

export const DEFAULT_OCR_USER_PROMPT =
  "Analyze the trading card image(s) and return the strict JSON object.";

export const DEFAULT_OCR_SYSTEM_PROMPT = `TCG OCR for Pokemon/One Piece/Yu-Gi-Oh. Extract ONLY card identity & grading slab label.
Rules:
1. Graded slab (PSA/BGS/CGC/ARS/TAG/ACE/GEA): productType="graded"; read gradingOrg, gradingScore (e.g. "10 — GEM-MT"), certNumber, year(4 digits), set, cardNumber AND verify against actual physical card inside. If label character != physical card, set labelCardMismatch=true, mismatchNote, status="uncertain", cardName=physical card.
2. Raw card: productType="raw", gradingOrg/gradingScore/certNumber="". Read cardName, set code (e.g. SV2a, OP-05), exact cardNumber (e.g. 205/165; keep promos like SVP 085 without base denominator).
3. Anti-hallucination: NEVER guess famous cards on blurry/back/blank images. If only card back or unreadable, return status="failed", confidence=0, empty fields.
4. cardCategory: "寶可夢"|"海賊王"|"遊戲王". language: "英文"|"日文"|"繁體中文"|"簡體中文"|"其他" (for graded slabs, judge language from the physical card text inside, NOT the English PSA/CGC/BGS label header). cardName in ONE language only (no "/" stacking).
5. Output strict JSON ONLY: {"status":"matched|uncertain|failed","confidence":0.95,"labelCardMismatch":false,"mismatchNote":"","identity":{"productType":"graded|raw","cardCategory":"寶可夢","cardName":"","cardSet":"","language":"日文","cardNumber":"","year":"","gradingOrg":"","gradingScore":"","certNumber":""},"candidates":[{"cardName":"","cardSet":"","cardNumber":"","year":""}],"uncertainFields":[]}.{{hints}}`;

export function normalizePrimaryProvider(raw: string | null | undefined): OcrPrimaryProvider {
  const v = (raw ?? "").trim().toLowerCase();
  if (
    v === "gemini_first" ||
    v === "ollama_first" ||
    v === "openrouter_only" ||
    v === "gemini_only" ||
    v === "ollama_only"
  ) {
    return v;
  }
  return "openrouter_first";
}

export function resolveOcrProviderOrder(strategy: OcrPrimaryProvider): OcrProviderKey[] {
  if (strategy === "gemini_first") return ["gemini", "openrouter", "ollama"];
  if (strategy === "ollama_first") return ["ollama", "openrouter", "gemini"];
  if (strategy === "openrouter_only") return ["openrouter"];
  if (strategy === "gemini_only") return ["gemini"];
  if (strategy === "ollama_only") return ["ollama"];
  return ["openrouter", "gemini", "ollama"];
}

export function buildOllamaEndpointUrl(baseUrl: string | null | undefined, apiPath: "/api/chat" | "/api/tags"): string {
  const cleaned = (baseUrl ?? "").trim().replace(/\/+$/, "") || DEFAULT_OLLAMA_BASE_URL;
  const root = cleaned.replace(/\/api\/(chat|tags|generate)$/i, "").replace(/\/v1(\/chat\/completions)?$/i, "");
  return `${root}${apiPath}`;
}

export function parseFallbackModelList(raw: string | null | undefined): string[] {
  if (!raw || !raw.trim()) return [...DEFAULT_OPENROUTER_VISION_MODELS];
  const parsed = raw
    .split(/[\r\n,]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && !isRetiredVisionModelSlug(s));
  return parsed.length > 0 ? Array.from(new Set(parsed)) : [...DEFAULT_OPENROUTER_VISION_MODELS];
}

export function formatOcrHintsLine(hints?: RecognizeCardHints): string {
  const hintParts: string[] = [];
  if (hints?.cardSet?.trim()) hintParts.push(`cardSet="${hints.cardSet.trim()}"`);
  if (hints?.cardNumber?.trim()) hintParts.push(`cardNumber="${hints.cardNumber.trim()}"`);
  if (hints?.cardCategory?.trim()) hintParts.push(`cardCategory="${hints.cardCategory.trim()}"`);
  if (hints?.language?.trim()) hintParts.push(`language="${hints.language.trim()}"`);
  if (hintParts.length === 0) return "";
  return `\nUser-provided hints (verify against the image, do not blindly trust if contradicting the card): ${hintParts.join(", ")}.`;
}

export function renderOcrSystemPrompt(options?: {
  systemTemplate?: string | null;
  extraRules?: string | null;
  hints?: RecognizeCardHints;
}): string {
  const base = options?.systemTemplate?.trim() ? options.systemTemplate.trim() : DEFAULT_OCR_SYSTEM_PROMPT;
  const hintsLine = formatOcrHintsLine(options?.hints);
  let rendered = base.includes("{{hints}}")
    ? base.replace(/\{\{hints\}\}/g, hintsLine)
    : `${base}${hintsLine}`;

  const extra = options?.extraRules?.trim() ?? "";
  if (extra) {
    rendered = `${rendered}\n\nAdditional operational rules:\n${extra}`;
  }
  return rendered;
}

const RETIRED_PLACEHOLDER_VISION_MODELS = new Set<string>([
  "mistralai/pixtral-large-2502",
  "google/gemini-3.8-flash",
  "openai/gpt-6-luna",
]);

export function isRetiredVisionModelSlug(slug: string): boolean {
  const trimmed = slug.trim();
  if (!trimmed) return true;
  return RETIRED_PLACEHOLDER_VISION_MODELS.has(trimmed) || /^qwen\/qwen3\.\d+-flash$/i.test(trimmed);
}

export function shouldCircuitBreakCloudStatus(status: number | undefined): boolean {
  if (!status) return false;
  return (
    status === 400 ||
    status === 401 ||
    status === 402 ||
    status === 403 ||
    status === 404 ||
    status === 429 ||
    status >= 500
  );
}

export function parseImageDataUrl(input: string | undefined): ParsedImageDataUrl | null {
  if (!input || typeof input !== "string") return null;
  const trimmed = input.trim();
  const match = /^data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/.exec(trimmed);
  if (!match) return null;
  const mimeType = match[1].toLowerCase();
  const data = match[2].replace(/\s+/g, "");
  if (data.length < 32) return null;
  return {
    mimeType,
    data,
    raw: `data:${mimeType};base64,${data}`,
  };
}

export function normalizeGradingOrg(raw: unknown): GradingOrgLabel {
  if (typeof raw !== "string") return "";
  const upper = raw.trim().toUpperCase();
  if (!upper) return "";
  if (VALID_GRADING_ORGS.has(upper)) return upper as GradingOrgLabel;
  if (upper.includes("BECKETT")) return "BGS";
  if (upper.includes("PSA")) return "PSA";
  if (upper.includes("CGC")) return "CGC";
  if (upper.includes("TAG")) return "TAG";
  if (upper.includes("ACE")) return "ACE";
  if (upper.includes("ARS")) return "ARS";
  if (upper.includes("GEA")) return "GEA";
  return "其他";
}

export function normalizeCategory(raw: unknown): CardCategoryLabel {
  if (typeof raw !== "string") return "寶可夢";
  const trimmed = raw.trim();
  if (VALID_CATEGORIES.has(trimmed)) return trimmed as CardCategoryLabel;
  const lower = trimmed.toLowerCase();
  if (lower.includes("one piece") || lower.includes("opcg") || lower.includes("optcg") || lower.includes("海賊") || lower.includes("海贼")) {
    return "海賊王";
  }
  if (lower.includes("yu-gi-oh") || lower.includes("yugioh") || lower.includes("ygo") || lower.includes("遊戲王") || lower.includes("游戏王")) {
    return "遊戲王";
  }
  return "寶可夢";
}

export function categoryLabelToGameCode(label: CardCategoryLabel): "PTCG" | "OPCG" | "YGO" {
  if (label === "海賊王") return "OPCG";
  if (label === "遊戲王") return "YGO";
  return "PTCG";
}

export function normalizeLanguage(raw: unknown): CardLanguageLabel {
  if (typeof raw !== "string") return "日文";
  const trimmed = raw.trim();
  if (VALID_LANGUAGES.has(trimmed)) return trimmed as CardLanguageLabel;
  const lower = trimmed.toLowerCase();
  if (lower === "en" || lower.includes("english") || lower.includes("英")) return "英文";
  if (lower === "jp" || lower === "ja" || lower.includes("japanese") || lower.includes("日")) return "日文";
  if (lower === "tc" || lower.includes("繁") || lower.includes("zh-tw") || lower.includes("zh-hk") || lower.includes("zh-hant")) {
    return "繁體中文";
  }
  if (lower === "sc" || lower.includes("簡") || lower.includes("简") || lower.includes("zh-cn") || lower.includes("zh-hans")) {
    return "簡體中文";
  }
  return "其他";
}

export function languageLabelToLangCode(label: CardLanguageLabel): "EN" | "JP" | "TC" | "SC" | null {
  if (label === "英文") return "EN";
  if (label === "日文") return "JP";
  if (label === "繁體中文") return "TC";
  if (label === "簡體中文") return "SC";
  return null;
}

/**
 * Ensures OCR `cardName` outputs ONE clean primary language rather than stacked
 * multilingual strings like "皮卡丘 / Pikachu / ピカチュウ" or "Mew ex (ミュウex)".
 */
export function sanitizeSingleLanguageCardName(
  rawName: string,
  language: CardLanguageLabel,
): string {
  const trimmed = rawName.trim();
  if (!trimmed) return "";

  const parenMatch = /^(.+?)\s*[（(]([^()（）]+)[)）]\s*$/.exec(trimmed);
  let candidate = trimmed;
  if (parenMatch) {
    const outer = parenMatch[1].trim();
    const inner = parenMatch[2].trim();
    const outerIsCjk = HAS_HAN.test(outer) || HAS_KANA.test(outer);
    const innerIsCjk = HAS_HAN.test(inner) || HAS_KANA.test(inner);
    const outerIsLatin = HAS_LATIN.test(outer) && !outerIsCjk;
    const innerIsLatin = HAS_LATIN.test(inner) && !innerIsCjk;
    if ((outerIsCjk && innerIsLatin) || (outerIsLatin && innerIsCjk)) {
      if (language === "英文") candidate = outerIsLatin ? outer : inner;
      else if (language === "日文") candidate = HAS_KANA.test(inner) ? inner : HAS_KANA.test(outer) ? outer : outer;
      else candidate = outerIsCjk ? outer : inner;
    }
  }

  const parts = candidate
    .split(/\s*(?:\/|｜|\|)\s*/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length <= 1) return candidate;

  const scored = parts.map((part) => {
    const hasKana = HAS_KANA.test(part);
    const hasHan = HAS_HAN.test(part);
    const hasLatin = HAS_LATIN.test(part);
    let score = 0;
    if (language === "英文") {
      if (hasLatin && !hasHan && !hasKana) score = 3;
      else if (hasLatin) score = 1;
    } else if (language === "日文") {
      if (hasKana) score = 3;
      else if (hasLatin && !hasHan) score = 2;
      else if (hasHan) score = 1;
    } else if (language === "繁體中文" || language === "簡體中文") {
      if (hasHan && !hasKana) score = 3;
      else if (hasLatin && !hasKana) score = 1;
    } else {
      score = 1;
    }
    return { part, score };
  });
  scored.sort((a, b) => b.score - a.score);
  return scored[0]?.part ?? parts[0];
}

export function normalizeIdentity(raw: Record<string, unknown>): RecognizedIdentityPayload {
  const productType = raw.productType === "graded" ? "graded" : "raw";
  const gradingOrg = productType === "graded" ? normalizeGradingOrg(raw.gradingOrg) : "";
  const cleanStr = (value: unknown) => (typeof value === "string" ? value.trim() : "");
  const language = normalizeLanguage(raw.language);

  return {
    productType,
    cardCategory: normalizeCategory(raw.cardCategory),
    cardName: sanitizeSingleLanguageCardName(cleanStr(raw.cardName), language),
    cardSet: cleanStr(raw.cardSet),
    language,
    cardNumber: cleanStr(raw.cardNumber),
    year: /^\d{4}$/.test(cleanStr(raw.year)) ? cleanStr(raw.year) : "",
    gradingOrg,
    gradingScore: productType === "graded" ? cleanStr(raw.gradingScore) : "",
    certNumber: productType === "graded" ? cleanStr(raw.certNumber).replace(/[^\dA-Z-]/gi, "") : "",
  };
}

export const SET_CODE_PATTERN =
  /\b(WCS2\d|SV\d{1,2}(?:\.\d)?[A-Z]?|S\d{1,2}[A-Z]?|SM\d{1,2}[A-Z+]?|XY\d{1,2}[A-Z]?|BW\d{1,2}[A-Z]?|M\d[A-Z]?|SV-?P|S-?P|SM-?P|XY-?P|SWSHP|SVP|SWSH\d{1,2}(?:\.\d)?|MEW|OP-?\d{1,2}|EB-?\d{1,2}|PRB-?\d{1,2}|ST-?\d{1,2})\b/i;

export function normalizeSetCodeToken(code: string): string {
  return code
    .trim()
    .toUpperCase()
    .replace(/^(OP|EB|PRB|ST)-?(\d{1,2})$/, (_m, prefix: string, digits: string) =>
      `${prefix}-${digits.padStart(2, "0")}`,
    );
}

export function extractSetCodeCandidate(cardSet: string, cardNumber = ""): string | null {
  const combined = `${cardSet} ${cardNumber}`.trim();
  if (!combined) return null;
  const m = SET_CODE_PATTERN.exec(combined);
  if (!m) return null;
  return normalizeSetCodeToken(m[1]);
}

export function resolvePromoSetOverride(identity: {
  cardName?: string;
  cardSet?: string;
  cardNumber?: string;
  language?: string;
}): { setCode: string; setLabelFallback: string; preserveBarePromoNumber: boolean } | null {
  const combined = `${identity.cardName ?? ""} ${identity.cardSet ?? ""} ${identity.cardNumber ?? ""}`.trim();
  const numClean = (identity.cardNumber ?? "").trim().replace(/^#/, "");
  const isBareThreeDigit = /^\d{3}$/.test(numClean);

  const isVanGoghPikachu =
    /grey\s*felt\s*hat|van\s*gogh|梵高|灰氈帽|灰毡帽/i.test(combined) ||
    (/pikachu/i.test(identity.cardName ?? "") && numClean === "085" && /svp|promo|black star|2023/i.test(combined));

  if (isVanGoghPikachu) {
    return {
      setCode: "SVP",
      setLabelFallback: "SVP SV: Scarlet & Violet Promo Cards",
      preserveBarePromoNumber: true,
    };
  }

  const hasJpSvPromo =
    /\bSV-P\b/i.test(combined) ||
    (/promo|特典/i.test(combined) && identity.language === "日文" && /sv|scarlet|violet|朱|紫/i.test(combined));
  if (hasJpSvPromo) {
    return {
      setCode: "SV-P",
      setLabelFallback: "SV-P 朱・紫特典卡",
      preserveBarePromoNumber: true,
    };
  }

  const hasEnSvPromo =
    /\bSVP\b/i.test(combined) ||
    (/\b(black\s*star\s*promo|promo)\b/i.test(combined) &&
      (identity.language === "英文" || /scarlet|violet|svp/i.test(combined))) ||
    (isBareThreeDigit && /\bpromo\b|特典/i.test(identity.cardSet ?? ""));
  if (hasEnSvPromo) {
    return {
      setCode: "SVP",
      setLabelFallback: "SVP SV: Scarlet & Violet Promo Cards",
      preserveBarePromoNumber: true,
    };
  }

  const hasOpPromo =
    /\bP-\d{3}\b/i.test(numClean) || (/\bpromo\b|特典/i.test(combined) && /^P-?\d+/i.test(numClean));
  if (hasOpPromo) {
    return {
      setCode: "P",
      setLabelFallback: "P 航海王特典卡 Promo",
      preserveBarePromoNumber: true,
    };
  }

  return null;
}

export function normalizeCardNumberForSet(
  cardNumber: string,
  printedTotal: number | null,
  setCode: string | null,
  preserveBarePromoNumber = false,
): string {
  const trimmed = cardNumber.trim().replace(/^#/, "");
  if (!trimmed) return "";

  const opMatch = /^(OP|EB|PRB|ST)-?(\d{1,2})-?(\d{1,3})$/i.exec(trimmed);
  if (opMatch) {
    return `${opMatch[1].toUpperCase()}${opMatch[2].padStart(2, "0")}-${opMatch[3].padStart(3, "0")}`;
  }

  const pair = /^(\d{1,3})\s*\/\s*(\d{1,3})$/.exec(trimmed);
  const lone = /^(?:No\.?\s*)?(\d{1,3})$/i.exec(trimmed);
  const isDenominatorlessPromo =
    preserveBarePromoNumber ||
    Boolean(setCode && /^(SVP|SWSHP|SMP|XYP|BWP|SV-P|S-P|SM-P|P)$/i.test(setCode));

  if (isDenominatorlessPromo) {
    if (pair) return pair[1].padStart(3, "0");
    if (lone) return lone[1].padStart(3, "0");
    return trimmed;
  }

  if (pair) {
    return `${pair[1].padStart(pair[2].length, "0")}/${pair[2]}`;
  }

  if (lone && printedTotal && printedTotal > 0 && (!setCode || !/^(OP|EB|PRB|ST)-?/i.test(setCode))) {
    const denom = String(printedTotal).padStart(3, "0");
    return `${lone[1].padStart(denom.length, "0")}/${denom}`;
  }

  return trimmed;
}

export function buildCardNumberSearchVariants(cardNumber: string, setCode?: string | null): string[] {
  const trimmed = cardNumber.trim().replace(/^#/, "");
  if (!trimmed) return [];
  const variants = new Set<string>([trimmed, trimmed.toUpperCase()]);

  const pair = /^0*(\d{1,4})\s*\/\s*0*(\d{1,4})$/.exec(trimmed);
  if (pair) {
    const num = pair[1];
    const den = pair[2];
    variants.add(`${num}/${den}`);
    variants.add(`${num.padStart(3, "0")}/${den.padStart(3, "0")}`);
    variants.add(`${num.padStart(den.length, "0")}/${den}`);
    variants.add(num);
    variants.add(num.padStart(3, "0"));
  }

  const lone = /^0*(\d{1,4})$/.exec(trimmed);
  if (lone) {
    const num = lone[1];
    variants.add(num);
    variants.add(num.padStart(2, "0"));
    variants.add(num.padStart(3, "0"));
    if (setCode && /^(SV-P|S-P|SM-P|XY-P)$/i.test(setCode)) {
      variants.add(`${num.padStart(3, "0")}/${setCode.toUpperCase()}`);
    }
    if (setCode && /^(OP|EB|PRB|ST)-?(\d{1,2})$/i.test(setCode)) {
      const compact = setCode.toUpperCase().replace("-", "");
      variants.add(`${compact}-${num.padStart(3, "0")}`);
    }
  }

  const op = /^(OP|EB|PRB|ST)-?(\d{1,2})-?(\d{1,3})$/i.exec(trimmed);
  if (op) {
    const prefix = `${op[1].toUpperCase()}${op[2].padStart(2, "0")}`;
    const num = op[3].padStart(3, "0");
    variants.add(`${prefix}-${num}`);
    variants.add(`${op[1].toUpperCase()}-${op[2].padStart(2, "0")}-${num}`);
    variants.add(num);
  }

  return Array.from(variants);
}

export function parseStructuredModelJson(rawText: string): ParsedModelRecognition {
  const cleaned = rawText
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();

  let jsonSlice = cleaned;
  const firstBrace = cleaned.indexOf("{");
  const lastBrace = cleaned.lastIndexOf("}");
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    jsonSlice = cleaned.slice(firstBrace, lastBrace + 1);
  }

  const parsed = JSON.parse(jsonSlice) as {
    status?: string;
    confidence?: number;
    identity?: Record<string, unknown>;
    candidates?: Array<Record<string, unknown>>;
    uncertainFields?: unknown;
    labelCardMismatch?: unknown;
    mismatchNote?: unknown;
  };

  const labelCardMismatch = Boolean(parsed.labelCardMismatch);
  const mismatchNote = typeof parsed.mismatchNote === "string" ? parsed.mismatchNote.trim() : "";
  const identity = normalizeIdentity(parsed.identity ?? {});
  const uncertainFields = Array.isArray(parsed.uncertainFields)
    ? parsed.uncertainFields.filter((field): field is string => typeof field === "string")
    : [];
  const confidence =
    typeof parsed.confidence === "number" && Number.isFinite(parsed.confidence)
      ? Math.max(0, Math.min(1, parsed.confidence))
      : 0;
  const hasRealGradeOnly =
    identity.productType === "graded" && Boolean(identity.gradingOrg || identity.gradingScore);

  const status: "matched" | "uncertain" | "failed" =
    parsed.status === "matched" && identity.cardName && !labelCardMismatch
      ? "matched"
      : parsed.status === "failed" && !identity.cardName && !hasRealGradeOnly
        ? "failed"
        : identity.cardName || hasRealGradeOnly
          ? "uncertain"
          : "failed";

  const candidates = Array.isArray(parsed.candidates)
    ? parsed.candidates.slice(0, 3).map((item) => normalizeIdentity({ ...identity, ...item }))
    : [];

  return {
    status,
    source: "gemini-vision",
    confidence,
    identity,
    candidates,
    uncertainFields,
    labelCardMismatch,
    mismatchNote,
  };
}

export const GEMINI_OCR_RESPONSE_SCHEMA = {
  type: "OBJECT",
  properties: {
    status: { type: "STRING", enum: ["matched", "uncertain", "failed"] },
    confidence: { type: "NUMBER" },
    identity: {
      type: "OBJECT",
      properties: {
        productType: { type: "STRING", enum: ["graded", "raw"] },
        cardCategory: { type: "STRING", enum: ["寶可夢", "海賊王", "遊戲王"] },
        cardName: { type: "STRING" },
        cardSet: { type: "STRING" },
        language: { type: "STRING", enum: ["英文", "日文", "繁體中文", "簡體中文", "其他"] },
        cardNumber: { type: "STRING" },
        year: { type: "STRING" },
        gradingOrg: {
          type: "STRING",
          enum: ["PSA", "BGS", "CGC", "TAG", "ACE", "ARS", "GEA", "其他", ""],
        },
        gradingScore: { type: "STRING" },
        certNumber: { type: "STRING" },
      },
      required: [
        "productType",
        "cardCategory",
        "cardName",
        "cardSet",
        "language",
        "cardNumber",
        "year",
        "gradingOrg",
        "gradingScore",
        "certNumber",
      ],
    },
    candidates: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          cardName: { type: "STRING" },
          cardSet: { type: "STRING" },
          cardNumber: { type: "STRING" },
          year: { type: "STRING" },
        },
      },
    },
    uncertainFields: {
      type: "ARRAY",
      items: { type: "STRING" },
    },
    labelCardMismatch: { type: "BOOLEAN" },
    mismatchNote: { type: "STRING" },
  },
  required: ["status", "confidence", "identity", "uncertainFields", "labelCardMismatch"],
};

export interface ParsedMetadataLookupHints {
  cardSet: string;
  cardNumber: string;
  gameCode: "PTCG" | "OPCG" | "YGO" | null;
  langCode: "EN" | "JP" | "TC" | "SC" | null;
  mode: "set_and_number" | "number_only" | "set_only" | "empty";
}

/**
 * Parses metadata-only lookup hints (without images), including splitting combined inputs
 * such as `cardSet="SV2a 205/165"` or `cardNumber="OP05-119"` / `"227/S-P"`.
 */
export function parseMetadataLookupHints(hints?: RecognizeCardHints): ParsedMetadataLookupHints {
  let cardSet = (hints?.cardSet ?? "").trim();
  let cardNumber = (hints?.cardNumber ?? "").trim().replace(/^#/, "");

  // If user typed "SV2a 205/165" or "m2a 246" into cardSet while leaving cardNumber empty
  if (cardSet && !cardNumber) {
    const splitMatch = /^([A-Za-z][A-Za-z0-9.-]{1,12})\s+#?(\d{1,4}(?:\s*\/\s*(?:\d{1,4}|[A-Za-z-]+))?)$/.exec(cardSet);
    if (splitMatch) {
      cardSet = splitMatch[1].trim();
      cardNumber = splitMatch[2].replace(/\s+/g, "");
    }
  }

  // If cardNumber carries an embedded One Piece set prefix like "OP05-119" / "ST-01-012"
  if (!cardSet && cardNumber) {
    const opEmbed = /^(OP|EB|PRB|ST)-?(\d{1,2})-(\d{1,3})$/i.exec(cardNumber);
    if (opEmbed) {
      cardSet = `${opEmbed[1].toUpperCase()}-${opEmbed[2].padStart(2, "0")}`;
      cardNumber = `${opEmbed[1].toUpperCase()}${opEmbed[2].padStart(2, "0")}-${opEmbed[3].padStart(3, "0")}`;
    } else {
      const jpPromoEmbed = /^(\d{1,4})\s*\/\s*(SV-P|S-P|SM-P|XY-P)$/i.exec(cardNumber);
      if (jpPromoEmbed) {
        cardSet = jpPromoEmbed[2].toUpperCase();
        cardNumber = `${jpPromoEmbed[1].padStart(3, "0")}/${jpPromoEmbed[2].toUpperCase()}`;
      }
    }
  }

  const rawCat = (hints?.cardCategory ?? "").trim();
  let gameCode: "PTCG" | "OPCG" | "YGO" | null = null;
  if (rawCat) {
    gameCode = categoryLabelToGameCode(normalizeCategory(rawCat));
  } else if (/^(OP|EB|PRB|ST)-?\d/i.test(cardSet) || /^(OP|EB|PRB|ST)-?\d/i.test(cardNumber)) {
    gameCode = "OPCG";
  }

  const rawLang = (hints?.language ?? "").trim();
  const langCode = rawLang ? languageLabelToLangCode(normalizeLanguage(rawLang)) : null;

  const mode: ParsedMetadataLookupHints["mode"] =
    cardSet && cardNumber
      ? "set_and_number"
      : cardNumber
        ? "number_only"
        : cardSet
          ? "set_only"
          : "empty";

  return { cardSet, cardNumber, gameCode, langCode, mode };
}

export function extractLeadingCardSortNumber(cardNumber: string): number | null {
  const cleaned = cardNumber.trim().replace(/^#/, "");
  if (!cleaned) return null;
  const op = /^(?:OP|EB|PRB|ST)-?\d{1,2}-0*(\d{1,4})$/i.exec(cleaned);
  if (op) {
    const n = Number.parseInt(op[1], 10);
    return Number.isFinite(n) ? n : null;
  }
  const m = /^0*(\d{1,4})(?:\s*\/.*)?$/.exec(cleaned);
  if (!m) return null;
  const n = Number.parseInt(m[1], 10);
  return Number.isFinite(n) ? n : null;
}

export function buildOcrPromptText(hints?: RecognizeCardHints): string {
  return renderOcrSystemPrompt({ hints });
}

const GENERIC_CARD_NAME_TOKENS = new Set([
  "ex",
  "gx",
  "v",
  "vmax",
  "vstar",
  "vunion",
  "lv",
  "lvx",
  "break",
  "prism",
  "star",
  "tag",
  "team",
  "mega",
  "radiant",
  "shining",
  "holo",
  "holofoil",
  "reverse",
  "unlimited",
  "edition",
  "1st",
  "full",
  "art",
  "alt",
  "promo",
  "card",
  "the",
  "of",
  "and",
]);

function normalizeAlphaNumSpaces(raw: string): string {
  return raw
    .normalize("NFKC")
    .toLowerCase()
    .replace(/['’`]/g, "")
    .replace(/[^a-z0-9\u3040-\u30ff\u4e00-\u9fff]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function stripSetNameGenericSuffixes(raw: string): string {
  const cleaned = raw
    .normalize("NFKC")
    .replace(/^[A-Z]{1,4}\d{1,2}[a-z]?\s*[:\-]\s*/i, "")
    .replace(/\b(?:ex|gx|v|vmax|vstar|set|expansion|booster|pack|high\s+class\s+pack)\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.length >= 3 ? cleaned : raw.trim();
}

export function extractMeaningfulCardTokens(raw: string): string[] {
  const norm = normalizeAlphaNumSpaces(raw);
  if (!norm) return [];
  return norm
    .split(" ")
    .filter((tok) => {
      if (!tok) return false;
      if (GENERIC_CARD_NAME_TOKENS.has(tok)) return false;
      // Keep any CJK/Kana token >=1 char or Latin/digit token >=2 chars
      if (/[\u3040-\u30ff\u4e00-\u9fff]/.test(tok)) return true;
      return tok.length >= 2;
    });
}

/**
 * Scores card name similarity (0..100) while ignoring generic TCG suffixes (ex/V/GX/holo)
 * so unrelated cards like "Team Rocket's Mewtwo ex" vs "Bellibolt ex" score 0 instead of
 * falsely matching on "ex".
 */
export function scoreCardNameSimilarity(
  queryName: string,
  candidateNames: Array<string | null | undefined>,
): number {
  const qNorm = normalizeAlphaNumSpaces(queryName);
  if (!qNorm) return 0;
  const qTokens = extractMeaningfulCardTokens(queryName);

  let best = 0;
  for (const rawCand of candidateNames) {
    if (!rawCand || !rawCand.trim()) continue;
    const cNorm = normalizeAlphaNumSpaces(rawCand);
    if (!cNorm) continue;

    if (cNorm === qNorm) return 100;

    const cTokens = extractMeaningfulCardTokens(rawCand);
    const qCore = qTokens.join(" ");
    const cCore = cTokens.join(" ");

    if (qCore && cCore && qCore === cCore) {
      best = Math.max(best, 96);
      continue;
    }

    if (qCore.length >= 3 && cCore.length >= 3 && (cCore.includes(qCore) || qCore.includes(cCore))) {
      best = Math.max(best, 84);
      continue;
    }

    if (qTokens.length > 0 && cTokens.length > 0) {
      const cSet = new Set(cTokens);
      let hits = 0;
      for (const t of qTokens) {
        if (cSet.has(t) || cTokens.some((ct) => ct.length >= 3 && t.length >= 3 && (ct.includes(t) || t.includes(ct)))) {
          hits += 1;
        }
      }
      if (hits > 0) {
        const recall = hits / qTokens.length;
        const precision = hits / cTokens.length;
        const f1 = (2 * recall * precision) / (recall + precision);
        best = Math.max(best, Math.round(f1 * 78));
      }
    }
  }
  return best;
}

/**
 * Scores bidirectional set name/code similarity (0..100), handling suffix variations
 * such as "Mega Dream ex" matching DB set "Mega Dream".
 */
export function scoreSetNameSimilarity(
  querySet: string,
  candidateSetNames: Array<string | null | undefined>,
  candidateSetCode?: string | null,
): number {
  const qRaw = querySet.trim();
  if (!qRaw) return 0;
  const qCompact = qRaw.replace(/[^a-z0-9]/gi, "").toUpperCase();
  const codeCompact = (candidateSetCode ?? "").replace(/[^a-z0-9]/gi, "").toUpperCase();
  if (qCompact && codeCompact && qCompact === codeCompact) return 100;

  const qNorm = normalizeAlphaNumSpaces(qRaw);
  const qStripped = normalizeAlphaNumSpaces(stripSetNameGenericSuffixes(qRaw));

  let best = 0;
  for (const rawCand of candidateSetNames) {
    if (!rawCand || !rawCand.trim()) continue;
    const cNorm = normalizeAlphaNumSpaces(rawCand);
    const cStripped = normalizeAlphaNumSpaces(stripSetNameGenericSuffixes(rawCand));
    if (!cNorm) continue;

    if (cNorm === qNorm || (qStripped && cStripped && cStripped === qStripped)) {
      return 95;
    }
    if (
      (qStripped.length >= 4 && cNorm.includes(qStripped)) ||
      (cStripped.length >= 4 && qNorm.includes(cStripped))
    ) {
      best = Math.max(best, 80);
      continue;
    }
    const qToks = qStripped.split(" ").filter((t) => t.length >= 2);
    const cToks = cStripped.split(" ").filter((t) => t.length >= 2);
    if (qToks.length > 0 && cToks.length > 0) {
      const cSet = new Set(cToks);
      const hits = qToks.filter((t) => cSet.has(t)).length;
      if (hits > 0) {
        best = Math.max(best, Math.round((hits / Math.max(qToks.length, cToks.length)) * 65));
      }
    }
  }
  return best;
}

/**
 * Guards weak P1 set matches (such as denominator-only set guesses) against locking onto
 * a completely unrelated card when the AI already extracted a meaningful card name.
 */
export function shouldAcceptP1SetMatch(
  setSignal: string | null,
  queryCardName: string,
  topNameScore: number,
): boolean {
  if (!setSignal || !setSignal.startsWith("set_denominator_unique:")) {
    return true;
  }
  const hasMeaningfulName = extractMeaningfulCardTokens(queryCardName).length > 0;
  if (!hasMeaningfulName) return true;
  return topNameScore >= 40;
}

export interface CatalogCandidateScoreInput {
  queryCardName: string;
  queryCardSet: string;
  queryYear?: string;
  queryLangCode?: string | null;
  numberVariantsUpper: string[];
  candidate: {
    cardNumber: string;
    language: string;
    setCode: string;
    releaseYear: number | null;
    cardNames: Array<string | null | undefined>;
    setNames: Array<string | null | undefined>;
  };
}

export function scoreCatalogAlignmentCandidate(input: CatalogCandidateScoreInput): {
  totalScore: number;
  nameScore: number;
  setScore: number;
  numberExact: boolean;
} {
  const { candidate } = input;
  const nameScore = scoreCardNameSimilarity(input.queryCardName, candidate.cardNames);
  const setScore = scoreSetNameSimilarity(input.queryCardSet, candidate.setNames, candidate.setCode);
  const numberExact = input.numberVariantsUpper.includes(candidate.cardNumber.trim().toUpperCase());

  let totalScore = nameScore;
  if (numberExact) totalScore += 20;
  if (setScore >= 80) totalScore += 35;
  else if (setScore >= 50) totalScore += 18;

  const qYear = Number.parseInt((input.queryYear ?? "").trim(), 10);
  if (Number.isFinite(qYear) && qYear >= 1995 && qYear <= 2035 && candidate.releaseYear) {
    const diff = Math.abs(qYear - candidate.releaseYear);
    if (diff === 0) totalScore += 12;
    else if (diff >= 2) totalScore -= 8;
  }

  if (input.queryLangCode && candidate.language.toUpperCase() === input.queryLangCode.toUpperCase()) {
    totalScore += 10;
  }

  return { totalScore, nameScore, setScore, numberExact };
}

export interface RawCardPriceSummaryInput {
  raw_nm_hkd?: string | number | null;
  psa10_hkd?: string | number | null;
  psa9_hkd?: string | number | null;
  primary_graded_label?: string | null;
  primary_graded_hkd?: string | number | null;
  reference_price_hkd?: string | number | null;
  data_source_mode?: string | null;
  provenance_label?: string | null;
  as_of_date?: string | null;
  updated_at?: string | null;
}

function toFinitePositivePrice(value: string | number | null | undefined): number | null {
  if (value == null || value === "") return null;
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.round(n * 100) / 100;
}

export function buildOcrMarketPriceSnapshot(
  row: RawCardPriceSummaryInput | null | undefined,
  context?: {
    productType?: "graded" | "raw" | string | null;
    gradingOrg?: string | null;
    gradingScore?: string | null;
  },
): OcrMarketPriceSnapshot | null {
  if (!row) return null;
  const rawPriceHKD = toFinitePositivePrice(row.raw_nm_hkd);
  const psa10PriceHKD = toFinitePositivePrice(row.psa10_hkd);
  const psa9PriceHKD = toFinitePositivePrice(row.psa9_hkd);
  const gradedPriceHKD = toFinitePositivePrice(row.primary_graded_hkd) ?? psa10PriceHKD ?? psa9PriceHKD;
  const gradedLabel =
    gradedPriceHKD != null
      ? (row.primary_graded_label?.trim() || (psa10PriceHKD != null ? "PSA 10" : psa9PriceHKD != null ? "PSA 9" : "GRADED"))
      : null;
  const referencePriceHKD =
    toFinitePositivePrice(row.reference_price_hkd) ?? gradedPriceHKD ?? rawPriceHKD;

  if (
    referencePriceHKD == null &&
    rawPriceHKD == null &&
    gradedPriceHKD == null &&
    psa10PriceHKD == null &&
    psa9PriceHKD == null
  ) {
    return null;
  }

  const productType = (context?.productType ?? "").toLowerCase();
  const org = (context?.gradingOrg ?? "").trim().toUpperCase();
  const score = (context?.gradingScore ?? "").trim();

  let matchedPriceHKD: number | null = null;
  let matchedPriceLabel: string | null = null;

  if (productType === "graded" || org) {
    if (org === "PSA" && /^10(?:\.0)?$/.test(score) && psa10PriceHKD != null) {
      matchedPriceHKD = psa10PriceHKD;
      matchedPriceLabel = "PSA 10";
    } else if (org === "PSA" && /^9(?:\.0)?$/.test(score) && psa9PriceHKD != null) {
      matchedPriceHKD = psa9PriceHKD;
      matchedPriceLabel = "PSA 9";
    } else if (gradedPriceHKD != null) {
      matchedPriceHKD = gradedPriceHKD;
      matchedPriceLabel = gradedLabel ?? "GRADED";
    } else if (rawPriceHKD != null) {
      matchedPriceHKD = rawPriceHKD;
      matchedPriceLabel = "RAW";
    } else {
      matchedPriceHKD = referencePriceHKD;
      matchedPriceLabel = "REF";
    }
  } else if (rawPriceHKD != null) {
    matchedPriceHKD = rawPriceHKD;
    matchedPriceLabel = "RAW";
  } else if (gradedPriceHKD != null) {
    matchedPriceHKD = gradedPriceHKD;
    matchedPriceLabel = gradedLabel ?? "GRADED";
  } else {
    matchedPriceHKD = referencePriceHKD;
    matchedPriceLabel = "REF";
  }

  return {
    currency: "HKD",
    referencePriceHKD,
    rawPriceHKD,
    gradedPriceHKD,
    gradedLabel,
    psa10PriceHKD,
    psa9PriceHKD,
    matchedPriceHKD,
    matchedPriceLabel,
    dataSourceMode: row.data_source_mode ?? null,
    provenanceLabel: row.provenance_label ?? null,
    asOfDate: row.as_of_date ? String(row.as_of_date).slice(0, 10) : null,
    updatedAt: row.updated_at ? String(row.updated_at) : null,
  };
}
