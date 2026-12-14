import { NextResponse } from "next/server";
import { queryV1GradingEv } from "@/lib/catalog-v1";
import { formatDbErrorMessage } from "@/lib/db";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const cardId = (searchParams.get("cardId") ?? searchParams.get("canonicalId") ?? "").trim();
  const agency = searchParams.get("agency") ?? "PSA";
  const acqRaw = searchParams.get("acquisitionCostHkd");
  const acquisitionCostHkd =
    acqRaw && acqRaw.trim() !== "" && Number.isFinite(Number(acqRaw)) ? Number(acqRaw) : null;

  if (!cardId) {
    return NextResponse.json(
      { canonical_id: "", advisory_only: true, error: "缺少 cardId" },
      { status: 400 },
    );
  }
  try {
    const result = await queryV1GradingEv({ cardId, agency, acquisitionCostHkd });
    return NextResponse.json(result, { status: 200, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json(
      { canonical_id: cardId, advisory_only: true, error: formatDbErrorMessage(error) },
      { status: 200 },
    );
  }
}
