import sharp from "sharp";
import { describe, expect, it } from "vitest";
import {
  ALL_EIGHT_GAME_CODES,
  buildV1ImageProxyUrl,
  calculateAgencyGradingEv,
  extractCharacterBaseName,
  gameCodeToBrandLabel,
  mapReleaseGroupToUiCategory,
  matchesCharacterBoundary,
  normalizeGameCodeInput,
  orderCatalogSets,
  pickLocalizedCardName,
  rankAndDedupeRelatedCards,
  sanitizeMediaRelativePath,
} from "@/lib/catalog-v1-core";

describe("Phase 3 catalog-v1-core rules", () => {
  it("supports all 8 canonical TCG brands in normalization and display labels", () => {
    expect(ALL_EIGHT_GAME_CODES).toEqual(["PTCG", "OPCG", "YGO", "LOR", "RFB", "MTG", "WS", "UA"]);
    expect(normalizeGameCodeInput("Disney Lorcana")).toBe("LOR");
    expect(normalizeGameCodeInput("符文戰場")).toBe("RFB");
    expect(normalizeGameCodeInput("Magic: The Gathering")).toBe("MTG");
    expect(normalizeGameCodeInput("黑白雙翼")).toBe("WS");
    expect(normalizeGameCodeInput("Union Arena")).toBe("UA");
    expect(gameCodeToBrandLabel("LOR")).toBe("迪士尼洛卡納");
    expect(gameCodeToBrandLabel("RFB")).toBe("符文戰場");
    expect(gameCodeToBrandLabel("MTG")).toBe("魔法風雲會");
    expect(gameCodeToBrandLabel("WS")).toBe("黑白雙翼");
    expect(gameCodeToBrandLabel("UA")).toBe("Union Arena");
  });

  it("maps 4-value DB release_group into App v2 3-category UI taxonomy", () => {
    expect(mapReleaseGroupToUiCategory("expansion")).toBe("expansion");
    expect(mapReleaseGroupToUiCategory("special")).toBe("expansion");
    expect(mapReleaseGroupToUiCategory("deck")).toBe("deck");
    expect(mapReleaseGroupToUiCategory("promo")).toBe("promo");
    expect(mapReleaseGroupToUiCategory(null)).toBe("expansion");
  });

  it("orders sets by populated, coverage rank, flagshipPriority, then releaseDate", () => {
    const ordered = orderCatalogSets([
      {
        id: "EMPTY",
        code: "EMPTY",
        setCategory: "expansion",
        cardCount: 0,
        localImageCount: 0,
        pricedCardCount: 0,
        coverImageUrl: null,
        flagshipPriority: 999,
        releaseDate: "2026-12-01",
      },
      {
        id: "REG",
        code: "SV1S",
        setCategory: "expansion",
        cardCount: 100,
        localImageCount: 100,
        pricedCardCount: 80,
        coverImageUrl: "/api/v1/image?path=sets%2Fptcg%2Fjp%2Fsv1s.webp",
        flagshipPriority: 0,
        releaseDate: "2025-01-01",
      },
      {
        id: "FLAG",
        code: "SV2a",
        setCategory: "expansion",
        cardCount: 165,
        localImageCount: 165,
        pricedCardCount: 160,
        coverImageUrl: "/api/v1/image?path=sets%2Fptcg%2Fjp%2Fsv2a.webp",
        flagshipPriority: 100,
        releaseDate: "2023-06-16",
      },
    ]);
    expect(ordered.map((s) => s.id)).toEqual(["FLAG", "REG", "EMPTY"]);
  });

  it("sanitizes OSS and local relative media paths strictly (including sealed & pack_covers)", () => {
    expect(sanitizeMediaRelativePath("sets/ptcg/jp/sv2a.webp")).toBe("sets/ptcg/jp/sv2a.webp");
    expect(sanitizeMediaRelativePath("sealed/ptcg/jp/ARTFCT-SLD-PTCG-JP-STAMP-BOX.webp")).toBe(
      "sealed/ptcg/jp/ARTFCT-SLD-PTCG-JP-STAMP-BOX.webp",
    );
    expect(sanitizeMediaRelativePath("pack_covers/ptcg/jp/sv2a.webp")).toBe("pack_covers/ptcg/jp/sv2a.webp");
    expect(sanitizeMediaRelativePath("/cards/opcg/en/OP05/CID.webp")).toBe("cards/opcg/en/OP05/CID.webp");
    expect(buildV1ImageProxyUrl("sets/ptcg/jp/sv2a.webp")).toBe(
      "/api/v1/image?path=sets%2Fptcg%2Fjp%2Fsv2a.webp",
    );

    expect(sanitizeMediaRelativePath("https://evil.com/x.webp")).toBeNull();
    expect(sanitizeMediaRelativePath("sets/../../etc/passwd")).toBeNull();
    expect(sanitizeMediaRelativePath("public/secret.png")).toBeNull();
  });

  it("picks localized display names cleanly per preview locale and blocks placeholder TC titles", () => {
    const names = {
      nameTc: "皮卡丘",
      nameSc: "皮卡丘SC",
      nameJp: "ピカチュウ",
      nameEn: "Pikachu",
    };
    expect(pickLocalizedCardName(names, "zh-HK")).toBe("皮卡丘");
    expect(pickLocalizedCardName(names, "zh-CN")).toBe("皮卡丘SC");
    expect(pickLocalizedCardName(names, "ja")).toBe("ピカチュウ");
    expect(pickLocalizedCardName(names, "en")).toBe("Pikachu");
    expect(
      pickLocalizedCardName(
        { nameTc: "寶可夢系列 (ADV1) 擴充包原盒", nameJp: "第1弾 拡張パック", nameEn: "ADV Expansion Pack" },
        "zh-HK",
      ),
    ).toBe("第1弾 拡張パック");
  });

  it("computes HK grading EV with advisory_only strictly locked to true", () => {
    const good = calculateAgencyGradingEv({
      agency: "PSA",
      rawNmHkd: 400,
      grade10Hkd: 1800,
      grade9Hkd: 500,
      acquisitionCostHkd: null,
      baseFeeHkd: 185,
      shippingInsuranceHkd: 65,
      turnaroundLabel: "45–65 日",
      isEstimatedFee: false,
      gemRateRatio: 0.72,
      popTotalGraded: 1200,
    });
    expect(good.advisory_only).toBe(true);
    expect(good.partner_shop_review_recommended).toBe(true);
    expect(good.decision).toBe("RECOMMEND_GRADE");
    expect(good.netExpectedProfitHkd).toBeGreaterThan(500);

    const missing = calculateAgencyGradingEv({
      agency: "GEA",
      rawNmHkd: null,
      grade10Hkd: null,
      grade9Hkd: null,
      acquisitionCostHkd: null,
      baseFeeHkd: 110,
      shippingInsuranceHkd: 50,
      turnaroundLabel: "20–35 日",
      isEstimatedFee: true,
      gemRateRatio: null,
      popTotalGraded: null,
    });
    expect(missing.advisory_only).toBe(true);
    expect(missing.decision).toBe("INSUFFICIENT_PRICE_DATA");
  });

  it("extracts character base names across EN/TC/JP and enforces word boundaries for related cards", () => {
    expect(extractCharacterBaseName("Team Rocket's Mewtwo ex")).toBe("Mewtwo");
    expect(extractCharacterBaseName("Mewtwo-EX (Battle Carnival 2013 Spring)")).toBe("Mewtwo");
    expect(extractCharacterBaseName("Mewtwo ex 1st Edition Holofoil")).toBe("Mewtwo");
    expect(extractCharacterBaseName("<火箭隊的>超夢ex")).toBe("超夢");
    expect(extractCharacterBaseName("Charizard & Braixen GX")).toBe("Charizard");
    expect(extractCharacterBaseName("Pikachu VMAX")).toBe("Pikachu");
    expect(extractCharacterBaseName("ロケット団のミュウツーex")).toBe("ミュウツー");

    expect(matchesCharacterBoundary("Mew ex", "Mew")).toBe(true);
    expect(matchesCharacterBoundary("Team Rocket's Mewtwo ex", "Mew")).toBe(false);
    expect(matchesCharacterBoundary("Team Rocket's Mewtwo ex", "Mewtwo")).toBe(true);
    expect(matchesCharacterBoundary("ミュウツーex", "ミュウ")).toBe(false);
    expect(matchesCharacterBoundary("ミュウex", "ミュウ")).toBe(true);

    const ranked = rankAndDedupeRelatedCards(
      [
        {
          canonicalId: "NO_IMG_HIGH",
          setId: "S1",
          cardNumber: "001",
          langCode: "JP",
          rarity: "SAR",
          imageUrl: null,
          rawPriceHKD: 5000,
          gradedPriceHKD: 9000,
          referencePriceHKD: 5000,
        },
        {
          canonicalId: "IMG_DUP_LOW",
          setId: "S2",
          cardNumber: "025",
          langCode: "EN",
          rarity: "R",
          imageUrl: "/api/v1/image?path=cards/a.webp",
          rawPriceHKD: 100,
          gradedPriceHKD: 300,
          referencePriceHKD: 100,
        },
        {
          canonicalId: "IMG_DUP_HIGH",
          setId: "S2",
          cardNumber: "025",
          langCode: "JP",
          rarity: "SAR",
          imageUrl: "/api/v1/image?path=cards/b.webp",
          rawPriceHKD: 800,
          gradedPriceHKD: 2400,
          referencePriceHKD: 800,
        },
      ],
      "JP",
      8,
      true,
    );
    expect(ranked.map((r) => r.canonicalId)).toEqual(["NO_IMG_HIGH", "IMG_DUP_HIGH"]);
  });

  it("converts a PNG buffer to WebP cleanly via sharp native runtime", async () => {
    const pngBuf = await sharp({
      create: { width: 32, height: 48, channels: 4, background: { r: 185, g: 138, b: 47, alpha: 1 } },
    })
      .png()
      .toBuffer();

    const webp = await sharp(pngBuf).webp({ quality: 86 }).toBuffer({ resolveWithObject: true });
    expect(webp.info.format).toBe("webp");
    expect(webp.info.width).toBe(32);
    expect(webp.info.height).toBe(48);
    expect(webp.data.length).toBeGreaterThan(0);
  });
});
