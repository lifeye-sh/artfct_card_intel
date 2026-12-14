import { NextResponse } from "next/server";
import { getCurrentAdminSession } from "@/lib/auth";
import { queryV1Cards } from "@/lib/catalog-v1";
import type { CatalogSortKey, UiLocale } from "@/lib/catalog-v1-core";
import { formatDbErrorMessage } from "@/lib/db";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const setId = searchParams.get("set") ?? searchParams.get("setId") ?? undefined;
  const cardId = searchParams.get("cardId") ?? undefined;
  const brand = searchParams.get("brand") ?? undefined;
  const lang = searchParams.get("lang") ?? undefined;
  const number = searchParams.get("number") ?? undefined;
  const q = searchParams.get("q") ?? undefined;
  const rarityRaw = searchParams.get("rarity") ?? "";
  const rarities = rarityRaw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const sortRaw = searchParams.get("sort") ?? "price_desc";
  const sort: CatalogSortKey =
    sortRaw === "price_asc" || sortRaw === "number" ? sortRaw : "price_desc";
  const uiLangRaw = searchParams.get("uiLang") ?? "zh-HK";
  const uiLang: UiLocale =
    uiLangRaw === "en" || uiLangRaw === "ja" || uiLangRaw === "zh-CN" ? uiLangRaw : "zh-HK";
  const limit = Number(searchParams.get("limit") ?? 120);
  const offset = Number(searchParams.get("offset") ?? 0);
  const wantsAdmin =
    searchParams.get("includeAdminMeta") === "1" || searchParams.get("missingImageOnly") === "1";

  let isAdmin = false;
  if (wantsAdmin) {
    isAdmin = Boolean(await getCurrentAdminSession());
  }

  try {
    const result = await queryV1Cards({
      setId,
      cardId,
      brand,
      lang,
      number,
      rarities,
      q,
      missingImageOnly: isAdmin && searchParams.get("missingImageOnly") === "1",
      sort,
      uiLang,
      limit: Number.isFinite(limit) ? limit : 120,
      offset: Number.isFinite(offset) ? offset : 0,
      includeAdminMeta: isAdmin && searchParams.get("includeAdminMeta") === "1",
    });
    return NextResponse.json(result, {
      status: 200,
      headers: { "Cache-Control": isAdmin ? "no-store" : "public, max-age=30" },
    });
  } catch (error) {
    return NextResponse.json(
      {
        dbAvailable: false,
        source: "unavailable",
        totalCount: 0,
        availableRarities: [],
        cards: [],
        error: formatDbErrorMessage(error),
      },
      { status: 200 },
    );
  }
}
