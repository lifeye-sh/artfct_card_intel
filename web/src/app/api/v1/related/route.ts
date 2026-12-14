import { NextResponse } from "next/server";
import { queryV1Related } from "@/lib/catalog-v1";
import { formatDbErrorMessage } from "@/lib/db";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const cardId = (searchParams.get("cardId") ?? "").trim();
  const cardName = (searchParams.get("cardName") ?? "").trim();
  const cardNumber = (searchParams.get("cardNumber") ?? "").trim();
  const setId = (searchParams.get("setId") ?? "").trim();
  const setCode = (searchParams.get("setCode") ?? "").trim();
  const setName = (searchParams.get("setName") ?? "").trim();
  const language = (searchParams.get("language") ?? "").trim();
  const uiLangRaw = (searchParams.get("uiLang") ?? "").trim();
  const uiLang =
    uiLangRaw === "en" || uiLangRaw === "ja" || uiLangRaw === "zh-CN" || uiLangRaw === "zh-HK"
      ? uiLangRaw
      : "zh-HK";
  const limitRaw = Number.parseInt(searchParams.get("limit") ?? "8", 10);
  const limit = Number.isFinite(limitRaw) ? limitRaw : 8;

  if (!cardId && !setId && !setCode && !setName && !cardName) {
    return NextResponse.json(
      {
        dbAvailable: true,
        source: "postgresql",
        anchorCardId: null,
        characterName: null,
        setId: null,
        setLabel: null,
        sameCharacter: [],
        sameSet: [],
        sameCharacterTotal: 0,
        sameSetTotal: 0,
        cards: [],
      },
      { status: 200 },
    );
  }
  try {
    const result = await queryV1Related({
      cardId,
      cardName,
      cardNumber,
      setId,
      setCode,
      setName,
      language,
      limit,
      uiLang,
    });
    return NextResponse.json(result, {
      status: 200,
      headers: { "Cache-Control": "public, max-age=60" },
    });
  } catch (error) {
    return NextResponse.json(
      {
        dbAvailable: false,
        source: "fallback-empty",
        anchorCardId: null,
        characterName: null,
        setId: null,
        setLabel: null,
        sameCharacter: [],
        sameSet: [],
        sameCharacterTotal: 0,
        sameSetTotal: 0,
        cards: [],
        error: formatDbErrorMessage(error),
      },
      { status: 200 },
    );
  }
}
