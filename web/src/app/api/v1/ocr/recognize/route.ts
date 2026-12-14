import { NextResponse } from "next/server";
import { recognizeCardFromCatalogService } from "@/lib/ocr-recognize";
import type { RecognizeCardRequestBody } from "@/lib/ocr-recognize-core";

export const runtime = "nodejs";

export async function POST(request: Request) {
  let body: RecognizeCardRequestBody;
  try {
    body = (await request.json()) as RecognizeCardRequestBody;
  } catch {
    return NextResponse.json(
      {
        status: "failed",
        source: "fallback-fixture",
        error: "Invalid JSON body",
      },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  try {
    const result = await recognizeCardFromCatalogService(body ?? {});
    return NextResponse.json(result, {
      status: 200,
      headers: {
        "Cache-Control": "no-store",
        "X-ARTFCT-OCR-Engine": "card-intel-v1",
      },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "OCR recognition error";
    return NextResponse.json(
      {
        status: "fallback",
        source: "fallback-fixture",
        tier: 3,
        model: "error",
        confidence: 0,
        canonicalId: null,
        swappedFrontBack: false,
        debugReason: message,
        error: message,
      },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}
