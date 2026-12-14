import { NextResponse } from "next/server";
import { z } from "zod";
import { dbQuery, formatDbErrorMessage } from "@/lib/db";

export const runtime = "nodejs";

const TelemetrySchema = z.object({
  rawQuery: z.string().min(1).max(160),
  suggestedQuery: z.string().max(160).nullable().optional(),
  confidence: z.enum(["high", "medium", "low", "unknown"]).default("unknown"),
  action: z.enum(["auto_routed", "clicked_result_after_suggestion", "reverted_to_raw", "manual_retype"]),
  correctedQuery: z.string().max(160).nullable().optional(),
  selectedTargetId: z.string().max(128).nullable().optional(),
  isZeroResult: z.boolean().optional().default(false),
  uiLang: z.string().max(16).nullable().optional(),
});

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const limitRaw = Number.parseInt(searchParams.get("limit") ?? "100", 10);
  const limit = Math.min(Math.max(Number.isFinite(limitRaw) ? limitRaw : 100, 1), 200);
  try {
    const res = await dbQuery<Record<string, unknown>>(
      `
      SELECT event_id, raw_query, suggested_query, confidence, action,
             corrected_query, selected_target_id, is_zero_result, ui_lang, created_at::text AS created_at
      FROM telemetry.search_correction_events
      ORDER BY created_at DESC
      LIMIT $1
      `,
      [limit],
    );
    return NextResponse.json(
      { ok: true, count: res.rows.length, events: res.rows },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return NextResponse.json(
      { ok: false, count: 0, events: [], error: formatDbErrorMessage(error) },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  }
}

export async function POST(request: Request) {
  const raw = await request.json().catch(() => null);
  const parsed = TelemetrySchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json({ ok: false, error: "无效的搜索纠偏遥测格式" }, { status: 400 });
  }
  try {
    const d = parsed.data;
    await dbQuery(
      `
      INSERT INTO telemetry.search_correction_events (
        raw_query, suggested_query, confidence, action,
        corrected_query, selected_target_id, is_zero_result, ui_lang
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
      `,
      [
        d.rawQuery.trim(),
        d.suggestedQuery ?? null,
        d.confidence,
        d.action,
        d.correctedQuery ?? null,
        d.selectedTargetId ?? null,
        d.isZeroResult,
        d.uiLang ?? null,
      ],
    );
    return NextResponse.json({ ok: true }, { status: 200 });
  } catch (error) {
    return NextResponse.json({ ok: false, error: formatDbErrorMessage(error) }, { status: 500 });
  }
}
