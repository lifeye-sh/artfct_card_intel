import { NextResponse } from "next/server";
import { queryV1DevMarket } from "@/lib/catalog-v1";
import { formatDbErrorMessage } from "@/lib/db";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const cardId = (searchParams.get("cardId") ?? "").trim();
  if (!cardId) {
    return NextResponse.json({ dbAvailable: false, cardId: "" }, { status: 400 });
  }
  try {
    const result = await queryV1DevMarket(cardId);
    return NextResponse.json(result, { status: 200, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json(
      { dbAvailable: false, cardId, error: formatDbErrorMessage(error) },
      { status: 200 },
    );
  }
}
