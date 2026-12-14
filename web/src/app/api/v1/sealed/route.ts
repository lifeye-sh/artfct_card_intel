import { NextResponse } from "next/server";
import { queryV1Sealed } from "@/lib/catalog-v1";
import type { UiLocale } from "@/lib/catalog-v1-core";
import { formatDbErrorMessage } from "@/lib/db";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const sealedId = searchParams.get("sealedId") ?? searchParams.get("id") ?? undefined;
  const barcode = searchParams.get("barcode") ?? undefined;
  const brand = searchParams.get("brand") ?? searchParams.get("game") ?? undefined;
  const lang = searchParams.get("lang") ?? searchParams.get("language") ?? undefined;
  const category = searchParams.get("category") ?? undefined;
  const setId = searchParams.get("setId") ?? undefined;
  const setCode = searchParams.get("setCode") ?? searchParams.get("set") ?? undefined;
  const q = searchParams.get("q") ?? searchParams.get("query") ?? undefined;
  const uiLang = (searchParams.get("uiLang") as UiLocale | null) ?? "zh-HK";
  const includeContents = searchParams.get("includeContents") !== "false";
  const includeAdminMeta = searchParams.get("includeAdminMeta") === "1" || searchParams.get("includeAdminMeta") === "true";
  const limitRaw = Number.parseInt(searchParams.get("limit") ?? "120", 10);
  const offsetRaw = Number.parseInt(searchParams.get("offset") ?? "0", 10);

  try {
    const payload = await queryV1Sealed({
      sealedId,
      barcode,
      brand,
      lang,
      category,
      setId,
      setCode,
      q,
      uiLang,
      includeContents,
      includeAdminMeta,
      limit: Number.isFinite(limitRaw) ? limitRaw : 120,
      offset: Number.isFinite(offsetRaw) ? offsetRaw : 0,
    });
    return NextResponse.json(payload, {
      status: 200,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    return NextResponse.json(
      {
        dbAvailable: false,
        source: "unavailable",
        totalCount: 0,
        products: [],
        error: formatDbErrorMessage(error),
      },
      { status: 200 },
    );
  }
}
