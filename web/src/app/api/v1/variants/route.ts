import { NextResponse } from "next/server";
import { queryV1Variants } from "@/lib/catalog-v1";
import { formatDbErrorMessage } from "@/lib/db";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const cardId = (searchParams.get("cardId") ?? "").trim();
  if (!cardId) {
    return NextResponse.json({ dbAvailable: true, cardId: "", variants: [] }, { status: 200 });
  }
  try {
    const result = await queryV1Variants(cardId);
    return NextResponse.json(result, { status: 200, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json(
      { dbAvailable: false, cardId, variants: [], error: formatDbErrorMessage(error) },
      { status: 200 },
    );
  }
}
