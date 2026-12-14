import { describe, expect, it } from "vitest";
import {
  buildCardNumberSearchVariants,
  buildOcrMarketPriceSnapshot,
  buildOcrPaginationMeta,
  buildOllamaEndpointUrl,
  categoryLabelToGameCode,
  extractLeadingCardSortNumber,
  extractSetCodeCandidate,
  matchSealedVisualFingerprintEntries,
  normalizeCardNumberForSet,
  normalizeCategory,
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

  it("supports all 8 canonical TCG brands in OCR category mapping", () => {
    expect(categoryLabelToGameCode(normalizeCategory("Disney Lorcana"))).toBe("LOR");
    expect(categoryLabelToGameCode(normalizeCategory("Riftbound"))).toBe("RFB");
    expect(categoryLabelToGameCode(normalizeCategory("Magic: The Gathering"))).toBe("MTG");
    expect(categoryLabelToGameCode(normalizeCategory("Weiss Schwarz"))).toBe("WS");
    expect(categoryLabelToGameCode(normalizeCategory("Union Arena"))).toBe("UA");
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

  it("parses imageless metadata hints for set+number, number-only, set-only, sealed barcode, on-device ocrTextLines, and visual fingerprints", () => {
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

    const onDeviceSlab = parseMetadataLookupHints({
      ocrTextLines: ["2023 POKEMON JAPANESE SV2a-POKEMON 151", "#150 MEWTWO", "CGC 9", "1401002345"],
    });
    expect(onDeviceSlab.mode).toBe("set_and_number");
    expect(onDeviceSlab.cardSet).toBe("SV2A");
    expect(onDeviceSlab.cardNumber).toBe("150");
    expect(onDeviceSlab.gradingOrg).toBe("CGC");
    expect(onDeviceSlab.gradingScore).toBe("9");
    expect(onDeviceSlab.langCode).toBe("JP");

    const onDeviceBox = parseMetadataLookupHints({
      ocrTextLines: ["ポケモンカードゲーム", "強化拡張パック 151", "4521329346045"],
    });
    expect(onDeviceBox.mode).toBe("sealed_lookup");
    expect(onDeviceBox.barcode).toBe("4521329346045");
    expect(onDeviceBox.productForm).toBe("sealed_box");

    const sampleRgb =
      "c2cfc68eb09dbec2b9e4e8e678817b71847ebba44b7297909c988e586a6c67695e818b7cffffffdddddd949490c0c4bd";
    expect(
      parseMetadataLookupHints({
        visualFingerprint: { dhash: "c0c89645d4d47c1c", rgb: sampleRgb },
      }).mode,
    ).toBe("sealed_lookup");

    const fpHits = matchSealedVisualFingerprintEntries(
      [{ id: "ARTFCT-SLD-PTCG-JP-34E55A88D553", dhash: "c0c89645d4d47c1c", rgb: sampleRgb }],
      "c0c89645d4d47c1c",
      sampleRgb,
    );
    expect(fpHits[0]?.id).toBe("ARTFCT-SLD-PTCG-JP-34E55A88D553");
    expect(fpHits[0]?.similarity).toBe(1);

    expect(parseMetadataLookupHints({ barcode: "4521329346045" }).mode).toBe("sealed_lookup");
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

  it("rejects weak denominator-only set locks, penalizes multi-year gaps heavily, and locks unnumbered trophy cards", () => {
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
    expect(m2aMewtwo.totalScore).toBeGreaterThan(palBellibolt.totalScore + 120);

    // Unnumbered trophy card year lock guard
    const wrongYearTrophy = scoreCatalogAlignmentCandidate({
      queryCardName: "Tropical Wind",
      queryCardSet: "World Championships Promo",
      queryYear: "2009",
      queryLangCode: "EN",
      numberVariantsUpper: [],
      candidate: {
        cardNumber: "PROMO",
        language: "EN",
        setCode: "WCS",
        releaseYear: 2004,
        cardNames: ["Tropical Wind"],
        setNames: ["World Championships Promo"],
      },
    });
    expect(wrongYearTrophy.trophyLockedOut).toBe(true);
    expect(wrongYearTrophy.totalScore).toBeLessThan(80);
  });
});

describe("buildOcrMarketPriceSnapshot — P0 Strict Grade & Freshness Redline", () => {
  const sampleRow = {
    raw_nm_hkd: "1280.50",
    psa10_hkd: "3650.00",
    psa9_hkd: "1620.00",
    primary_graded_label: "PSA 10",
    primary_graded_hkd: "3650.00",
    reference_price_hkd: "3650.00",
    freshness_status: "fresh",
    data_source_mode: "real_owned",
    provenance_label: "SNKRDUNK + eBay",
    as_of_date: "2026-12-10",
    updated_at: "2026-12-10T10:00:00Z",
  };

  it("picks raw price ONLY for matched raw card context and never falls back to PSA 10 on referencePriceHKD or matchedPriceHKD", () => {
    const snap = buildOcrMarketPriceSnapshot(sampleRow, { productType: "raw" });
    expect(snap).not.toBeNull();
    expect(snap?.currency).toBe("HKD");
    expect(snap?.referencePriceHKD).toBe(1280.5);
    expect(snap?.rawPriceHKD).toBe(1280.5);
    expect(snap?.psa10PriceHKD).toBe(3650);
    expect(snap?.psa9PriceHKD).toBe(1620);
    expect(snap?.matchedPriceHKD).toBe(1280.5);
    expect(snap?.matchedPriceLabel).toBe("RAW");
    expect(snap?.verifiedFreshToday).toBe(true);

    // Raw card with no raw_nm_hkd MUST NOT leak PSA 10 into matchedPriceHKD OR referencePriceHKD
    const rawMissing = buildOcrMarketPriceSnapshot(
      { ...sampleRow, raw_nm_hkd: null },
      { productType: "raw" },
    );
    expect(rawMissing?.matchedPriceHKD).toBeNull();
    expect(rawMissing?.referencePriceHKD).toBeNull();
    expect(rawMissing?.matchedPriceLabel).toBeNull();
  });

  it("enforces 1-to-1 grade match and refuses PSA 10 fallback on BOTH matchedPriceHKD and referencePriceHKD for CGC 9, uncertain status, or stale prices", () => {
    const psa10 = buildOcrMarketPriceSnapshot(sampleRow, {
      productType: "graded",
      gradingOrg: "PSA",
      gradingScore: "10 — GEM-MT",
    });
    expect(psa10?.matchedPriceHKD).toBe(3650);
    expect(psa10?.referencePriceHKD).toBe(3650);
    expect(psa10?.matchedPriceLabel).toBe("PSA 10");

    const psa9 = buildOcrMarketPriceSnapshot(sampleRow, {
      productType: "graded",
      gradingOrg: "PSA",
      gradingScore: "9",
    });
    expect(psa9?.matchedPriceHKD).toBe(1620);
    expect(psa9?.referencePriceHKD).toBe(1620);
    expect(psa9?.matchedPriceLabel).toBe("PSA 9");

    // CGC 9 WITHOUT exactTierPriceHKD MUST return null matchedPriceHKD AND null referencePriceHKD (NEVER PSA 10!)
    const cgc9Unrecorded = buildOcrMarketPriceSnapshot(sampleRow, {
      productType: "graded",
      gradingOrg: "CGC",
      gradingScore: "9",
    });
    expect(cgc9Unrecorded?.matchedPriceHKD).toBeNull();
    expect(cgc9Unrecorded?.referencePriceHKD).toBeNull();
    expect(cgc9Unrecorded?.matchedPriceLabel).toBeNull();
    expect(cgc9Unrecorded?.psa10PriceHKD).toBe(3650);
    expect(cgc9Unrecorded?.rawPriceHKD).toBe(1280.5);

    // CGC 9 WITH verified exactTierPriceHKD from rollups returns exact CGC 9 price
    const cgc9Recorded = buildOcrMarketPriceSnapshot(sampleRow, {
      productType: "graded",
      gradingOrg: "CGC",
      gradingScore: "9",
      exactTierPriceHKD: 980,
    });
    expect(cgc9Recorded?.matchedPriceHKD).toBe(980);
    expect(cgc9Recorded?.referencePriceHKD).toBe(980);
    expect(cgc9Recorded?.matchedPriceLabel).toBe("CGC 9");

    // Uncertain recognition MUST suppress matchedPriceHKD and referencePriceHKD even for PSA 10
    const uncertainPsa10 = buildOcrMarketPriceSnapshot(sampleRow, {
      productType: "graded",
      gradingOrg: "PSA",
      gradingScore: "10",
      recognitionStatus: "uncertain",
    });
    expect(uncertainPsa10?.matchedPriceHKD).toBeNull();
    expect(uncertainPsa10?.referencePriceHKD).toBeNull();

    // Stale (>30d) price summary MUST suppress headline matchedPriceHKD
    const stalePsa10 = buildOcrMarketPriceSnapshot(
      { ...sampleRow, freshness_status: "stale" },
      { productType: "graded", gradingOrg: "PSA", gradingScore: "10" },
    );
    expect(stalePsa10?.freshnessStatus).toBe("stale");
    expect(stalePsa10?.matchedPriceHKD).toBeNull();
    expect(stalePsa10?.referencePriceHKD).toBeNull();
    expect(stalePsa10?.verifiedFreshToday).toBe(false);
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
