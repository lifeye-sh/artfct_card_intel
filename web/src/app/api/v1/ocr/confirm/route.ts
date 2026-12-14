import { NextResponse } from "next/server";
import { z } from "zod";
import { dbQuery, formatDbErrorMessage } from "@/lib/db";

export const runtime = "nodejs";

const ConfirmSchema = z.object({
  recognitionId: z.string().uuid(),
  confirmedCanonicalId: z.string().trim().min(1).max(64),
  userAction: z.enum(["confirmed", "corrected"]).optional().default("confirmed"),
  ocrRawText: z.string().trim().max(160).optional(),
});

export async function POST(request: Request) {
  const raw = await request.json().catch(() => null);
  const parsed = ConfirmSchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json(
      { ok: false, error: "参数无效：需提供合法的 recognitionId (UUID) 与 confirmedCanonicalId" },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  const { recognitionId, confirmedCanonicalId, userAction, ocrRawText } = parsed.data;

  try {
    const cardRes = await dbQuery<{ canonical_id: string }>(
      `SELECT canonical_id FROM catalog.cards WHERE canonical_id = $1`,
      [confirmedCanonicalId],
    );
    if (cardRes.rowCount === 0) {
      return NextResponse.json(
        { ok: false, error: `主卡库不存在 canonical_id=${confirmedCanonicalId}` },
        { status: 404, headers: { "Cache-Control": "no-store" } },
      );
    }

    const upd = await dbQuery<{ recognition_id: string; matched_canonical_id: string | null }>(
      `
      UPDATE ocr_ops.ocr_recognition_logs
      SET user_confirmed_id = $1,
          fallback_chain_used = CASE
            WHEN jsonb_typeof(fallback_chain_used) = 'object' THEN
              fallback_chain_used || jsonb_build_object(
                'userAction', $3::text,
                'userConfirmedAt', NOW()::text,
                'userFeedbackText', $4::text
              )
            ELSE fallback_chain_used
          END
      WHERE recognition_id = $2::uuid
      RETURNING recognition_id::text, matched_canonical_id
      `,
      [confirmedCanonicalId, recognitionId, userAction, ocrRawText ?? null],
    );

    if (upd.rowCount === 0) {
      return NextResponse.json(
        { ok: false, error: `未找到识别记录 recognitionId=${recognitionId}` },
        { status: 404, headers: { "Cache-Control": "no-store" } },
      );
    }

    return NextResponse.json(
      {
        ok: true,
        recognitionId: upd.rows[0].recognition_id,
        matchedCanonicalId: upd.rows[0].matched_canonical_id,
        userConfirmedId: confirmedCanonicalId,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: formatDbErrorMessage(err) },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}
