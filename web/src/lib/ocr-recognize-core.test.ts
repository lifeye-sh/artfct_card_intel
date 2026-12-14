import { describe, expect, it } from "vitest";
import {
  buildCardNumberSearchVariants,
  buildOcrMarketPriceSnapshot,
  buildOcrPaginationMeta,
  buildOllamaEndpointUrl,
  extractLeadingCardSortNumber,
  extractSetCodeCandidate,
  normalizeCardNumberForSet,
  normalizeOcrPagination,
  normalizePrimaryProvider,
  parseFallbackModelList,
  parseImageDataUrl,
  parseMetadataLookupHints,
  parseStructuredModelJson,
  renderOcrSystemPrompt,
  resolveOcrProviderOrder,
  resolvePromoSetOverride,
  sanitizeSingleLanguageCardName,
  scoreCardNameSimilarity,
  scoreCatalogAlignmentCandidate,
  scoreSetNameSimilarity,
  shouldAcceptP1SetMatch,
  stripSetNameGenericSuffixes,
} from "./ocr-recognize-core";

describe("ocr-recognize-core", () => {
  it("parses valid base64 data URLs and rejects invalid payloads", () => {
    const sample = `data:image/jpeg;base64,${"A".repeat(64)}`;
    const parsed = parseImageDataUrl(sample);
    expect(parsed).not.toBeNull();
    expect(parsed?.mimeType).toBe("image/jpeg");
    expect(parseImageDataUrl("https://example.com/a.jpg")).toBeNull();
    expect(parseImageDataUrl("data:image/jpeg;base64,abc")).toBeNull();
  });

  it("sanitizes stacked multilingual card names to the card's single language", () => {
    expect(sanitizeSingleLanguageCardName("夢幻 / Mew ex / ミュウex", "日文")).toBe("ミュウex");
    expect(sanitizeSingleLanguageCardName("Mew ex (ミュウex)", "英文")).toBe("Mew ex");
    expect(sanitizeSingleLanguageCardName("皮卡丘 / Pikachu", "繁體中文")).toBe("皮卡丘");
  });

  it("protects Van Gogh Pikachu and SV-P promos from base-set denominator mis-mapping", () => {
    const promo = resolvePromoSetOverride({
      cardName: "Pikachu with Grey Felt Hat",
      cardSet: "SVP Black Star Promo",
      cardNumber: "085",
      language: "英文",
    });
    expect(promo?.setCode).toBe("SVP");
    expect(promo?.preserveBarePromoNumber).toBe(true);
    expect(normalizeCardNumberForSet("085/198", 198, "SVP", true)).toBe("085");
  });

  it("extracts and normalizes set codes and card number search variants", () => {
    expect(extractSetCodeCandidate("2023 POKEMON JAPANESE SV2a-POKEMON 151")).toBe("SV2A");
    expect(extractSetCodeCandidate("OP5 Awakening of the New Era")).toBe("OP-05");
    expect(normalizeCardNumberForSet("205", 165, "SV2a")).toBe("205/165");
    expect(buildCardNumberSearchVariants("085/165", "SV2a")).toContain("85/165");
    expect(buildCardNumberSearchVariants("OP05-119", "OP-05")).toContain("OP05-119");
  });

  it("parses fenced JSON model output and downgrades status on labelCardMismatch", () => {
    const raw = `\`\`\`json
    {
      "status": "matched",
      "confidence": 0.92,
      "labelCardMismatch": true,
      "mismatchNote": "Slab label says Charizard but card is Blastoise",
      "identity": {
        "productType": "graded",
        "cardCategory": "Pokemon",
        "cardName": "Blastoise ex (カメックスex)",
        "cardSet": "SV2a",
        "language": "ja",
        "cardNumber": "202/165",
        "year": "2023",
        "gradingOrg": "PSA",
        "gradingScore": "10",
        "certNumber": "79758554"
      },
      "candidates": [],
      "uncertainFields": ["cardName"]
    }
    \`\`\``;
    const res = parseStructuredModelJson(raw);
    expect(res.status).toBe("uncertain");
    expect(res.labelCardMismatch).toBe(true);
    expect(res.identity.cardCategory).toBe("寶可夢");
    expect(res.identity.language).toBe("日文");
    expect(res.identity.cardName).toBe("カメックスex");
  });

  it("renders custom system prompts with {{hints}}, extra rules, and fallback model lists", () => {
    const rendered = renderOcrSystemPrompt({
      systemTemplate: "CUSTOM OCR RULE.{{hints}}",
      extraRules: "6. Prefer SV9a for Hot Wind Arena.",
      hints: { cardSet: "SV9a", cardNumber: "087/063" },
    });
    expect(rendered).toContain("CUSTOM OCR RULE.");
    expect(rendered).toContain('cardSet="SV9a"');
    expect(rendered).toContain("Additional operational rules:");
    expect(rendered).toContain("Prefer SV9a");

    const appended = renderOcrSystemPrompt({
      systemTemplate: "NO PLACEHOLDER PROMPT",
      hints: { cardSet: "OP-05" },
    });
    expect(appended).toContain('cardSet="OP-05"');

    expect(normalizePrimaryProvider("gemini_first")).toBe("gemini_first");
    expect(normalizePrimaryProvider("ollama_first")).toBe("ollama_first");
    expect(normalizePrimaryProvider("ollama_only")).toBe("ollama_only");
    expect(normalizePrimaryProvider("invalid")).toBe("openrouter_first");
    expect(resolveOcrProviderOrder("ollama_first")).toEqual(["ollama", "openrouter", "gemini"]);
    expect(resolveOcrProviderOrder("ollama_only")).toEqual(["ollama"]);
    expect(buildOllamaEndpointUrl("http://127.0.0.1:11434/", "/api/chat")).toBe("http://127.0.0.1:11434/api/chat");
    expect(buildOllamaEndpointUrl("http://192.168.1.20:11434/api/chat", "/api/tags")).toBe("http://192.168.1.20:11434/api/tags");
    expect(buildOllamaEndpointUrl("http://127.0.0.1:11434/v1/chat/completions", "/api/chat")).toBe("http://127.0.0.1:11434/api/chat");
    expect(parseFallbackModelList("openai/gpt-4o-mini\nopenai/gpt-6-luna, qwen/qwen2.5-vl-72b-instruct")).toEqual([
      "openai/gpt-4o-mini",
      "qwen/qwen2.5-vl-72b-instruct",
    ]);
  });

  it("parses imageless metadata hints for set+number, number-only, set-only, and combined strings", () => {
    expect(parseMetadataLookupHints({ cardSet: "SV2a", cardNumber: "205/165" })).toEqual({
      cardSet: "SV2a",
      cardNumber: "205/165",
      gameCode: null,
      langCode: null,
      mode: "set_and_number",
    });

    expect(parseMetadataLookupHints({ cardSet: "m2a 246" })).toEqual({
      cardSet: "m2a",
      cardNumber: "246",
      gameCode: null,
      langCode: null,
      mode: "set_and_number",
    });

    expect(parseMetadataLookupHints({ cardNumber: "OP05-119" })).toEqual({
      cardSet: "OP-05",
      cardNumber: "OP05-119",
      gameCode: "OPCG",
      langCode: null,
      mode: "set_and_number",
    });

    expect(parseMetadataLookupHints({ cardNumber: "205/165" }).mode).toBe("number_only");
    expect(parseMetadataLookupHints({ cardSet: "SV2a" }).mode).toBe("set_only");
    expect(extractLeadingCardSortNumber("085/165")).toBe(85);
    expect(extractLeadingCardSortNumber("OP05-119")).toBe(119);
  });

  it("normalizes OCR pagination with default pageSize=10 and builds pagination metadata", () => {
    expect(normalizeOcrPagination()).toEqual({ page: 1, pageSize: 10, offset: 0 });
    expect(normalizeOcrPagination(3, 10)).toEqual({ page: 3, pageSize: 10, offset: 20 });
    expect(normalizeOcrPagination(0, 200)).toEqual({ page: 1, pageSize: 50, offset: 0 });
    expect(buildOcrPaginationMeta(25, 2, 10)).toEqual({
      page: 2,
      pageSize: 10,
      total: 25,
      totalPages: 3,
      hasMore: true,
    });
    expect(buildOcrPaginationMeta(25, 3, 10).hasMore).toBe(false);
  });

  it("rejects weak denominator-only set locks on unrelated cards and ranks cross-language exact card higher", () => {
    // Regression: CGC English slab label for JP m2a #237/193 Team Rocket's Mewtwo ex
    // must NOT falsely match EN PAL #237/193 Bellibolt ex via shared "ex" suffix or denominator 193.
    expect(scoreCardNameSimilarity("Team Rocket's Mewtwo ex", ["Bellibolt ex"])).toBe(0);
    expect(scoreCardNameSimilarity("Team Rocket's Mewtwo ex", ["Team Rocket's Mewtwo ex"])).toBe(100);
    expect(stripSetNameGenericSuffixes("Mega Dream ex")).toBe("Mega Dream");
    expect(scoreSetNameSimilarity("Mega Dream ex", ["Mega Dream"], "m2a")).toBe(95);
    expect(shouldAcceptP1SetMatch("set_denominator_unique:PAL", "Team Rocket's Mewtwo ex", 0)).toBe(false);
    expect(shouldAcceptP1SetMatch("set_code_exact:m2a", "Team Rocket's Mewtwo ex", 0)).toBe(true);

    const palBellibolt = scoreCatalogAlignmentCandidate({
      queryCardName: "Team Rocket's Mewtwo ex",
      queryCardSet: "Mega Dream ex",
      queryYear: "2025",
      queryLangCode: "EN",
      numberVariantsUpper: ["237/193"],
      candidate: {
        cardNumber: "237/193",
        language: "EN",
        setCode: "PAL",
        releaseYear: 2023,
        cardNames: ["Bellibolt ex"],
        setNames: ["SV02: Paldea Evolved"],
      },
    });
    const m2aMewtwo = scoreCatalogAlignmentCandidate({
      queryCardName: "Team Rocket's Mewtwo ex",
      queryCardSet: "Mega Dream ex",
      queryYear: "2025",
      queryLangCode: "EN",
      numberVariantsUpper: ["237/193"],
      candidate: {
        cardNumber: "237/193",
        language: "JP",
        setCode: "m2a",
        releaseYear: 2025,
        cardNames: ["Team Rocket's Mewtwo ex"],
        setNames: ["Mega Dream"],
      },
    });

    expect(m2aMewtwo.nameScore).toBe(100);
    expect(m2aMewtwo.setScore).toBe(95);
    expect(palBellibolt.nameScore).toBe(0);
    expect(m2aMewtwo.totalScore).toBeGreaterThan(palBellibolt.totalScore + 100);
  });
});

describe("buildOcrMarketPriceSnapshot", () => {
  const sampleRow = {
    raw_nm_hkd: "1280.50",
    psa10_hkd: "3650.00",
    psa9_hkd: "1620.00",
    primary_graded_label: "PSA 10",
    primary_graded_hkd: "3650.00",
    reference_price_hkd: "3650.00",
    data_source_mode: "real_owned",
    provenance_label: "SNKRDUNK + eBay",
    as_of_date: "2026-12-10",
    updated_at: "2026-12-10T10:00:00Z",
  };

  it("picks raw price for raw card context while exposing all reference tiers", () => {
    const snap = buildOcrMarketPriceSnapshot(sampleRow, { productType: "raw" });
    expect(snap).not.toBeNull();
    expect(snap?.currency).toBe("HKD");
    expect(snap?.referencePriceHKD).toBe(3650);
    expect(snap?.rawPriceHKD).toBe(1280.5);
    expect(snap?.psa10PriceHKD).toBe(3650);
    expect(snap?.psa9PriceHKD).toBe(1620);
    expect(snap?.matchedPriceHKD).toBe(1280.5);
    expect(snap?.matchedPriceLabel).toBe("RAW");
    expect(snap?.asOfDate).toBe("2026-12-10");
  });

  it("picks PSA 10 or PSA 9 price when grading context matches", () => {
    const psa10 = buildOcrMarketPriceSnapshot(sampleRow, {
      productType: "graded",
      gradingOrg: "PSA",
      gradingScore: "10",
    });
    expect(psa10?.matchedPriceHKD).toBe(3650);
    expect(psa10?.matchedPriceLabel).toBe("PSA 10");

    const psa9 = buildOcrMarketPriceSnapshot(sampleRow, {
      productType: "graded",
      gradingOrg: "PSA",
      gradingScore: "9",
    });
    expect(psa9?.matchedPriceHKD).toBe(1620);
    expect(psa9?.matchedPriceLabel).toBe("PSA 9");

    const cgc9 = buildOcrMarketPriceSnapshot(sampleRow, {
      productType: "graded",
      gradingOrg: "CGC",
      gradingScore: "9",
    });
    expect(cgc9?.matchedPriceHKD).toBe(3650);
    expect(cgc9?.matchedPriceLabel).toBe("PSA 10");
  });

  it("returns null when no positive price data exists", () => {
    expect(buildOcrMarketPriceSnapshot(null)).toBeNull();
    expect(
      buildOcrMarketPriceSnapshot({
        raw_nm_hkd: null,
        psa10_hkd: "0",
        psa9_hkd: null,
        reference_price_hkd: null,
      }),
    ).toBeNull();
  });
});
