import { NextResponse } from "next/server";
import { queryV1Search } from "@/lib/catalog-v1";
import type { UiLocale } from "@/lib/catalog-v1-core";
import { formatDbErrorMessage } from "@/lib/db";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const q = searchParams.get("q") ?? "";
  const brand = searchParams.get("brand") ?? undefined;
  const lang = searchParams.get("lang") ?? undefined;
  const uiLangRaw = searchParams.get("uiLang") ?? "zh-HK";
  const uiLang: UiLocale =
    uiLangRaw === "en" || uiLangRaw === "ja" || uiLangRaw === "zh-CN" ? uiLangRaw : "zh-HK";
  const limit = Number(searchParams.get("limit") ?? 24);
  const raw = searchParams.get("raw") === "1";

  try {
    const result = await queryV1Search({
      q,
      brand,
      lang,
      uiLang,
      limit: Number.isFinite(limit) ? limit : 24,
      raw,
    });
    return NextResponse.json(result, {
      status: 200,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    return NextResponse.json(
      {
        dbAvailable: false,
        query: q,
        source: "unavailable",
        matchedAlias: null,
        didYouMean: null,
        autoCorrected: false,
        results: [],
        error: formatDbErrorMessage(error),
      },
      { status: 200 },
    );
  }
}
