import { NextResponse } from "next/server";
import { z } from "zod";
import { getCurrentAdminSession } from "@/lib/auth";
import { recordAuditLog } from "@/lib/audit";
import { dbQuery, formatDbErrorMessage, withTransaction } from "@/lib/db";

export const runtime = "nodejs";

export async function GET() {
  const session = await getCurrentAdminSession();
  if (!session) return NextResponse.json({ ok: false, error: "未登录" }, { status: 401 });

  try {
    const res = await dbQuery<{
      raw_query: string;
      hits: string;
      zero_hits: string;
      reverted_hits: string;
      last_seen: string;
      promoted_to_slang_id: string | null;
    }>(`
      SELECT
        raw_query,
        COUNT(*) AS hits,
        COUNT(*) FILTER (WHERE is_zero_result = TRUE) AS zero_hits,
        COUNT(*) FILTER (WHERE action = 'reverted_to_raw') AS reverted_hits,
        MAX(created_at)::text AS last_seen,
        MAX(promoted_to_slang_id) AS promoted_to_slang_id
      FROM telemetry.search_correction_events
      GROUP BY raw_query
      ORDER BY COUNT(*) FILTER (WHERE is_zero_result = TRUE) DESC, COUNT(*) DESC, MAX(created_at) DESC
      LIMIT 80
    `);
    return NextResponse.json(
      {
        ok: true,
        items: res.rows.map((r) => ({
          rawQuery: r.raw_query,
          hits: Number(r.hits),
          zeroHits: Number(r.zero_hits),
          revertedHits: Number(r.reverted_hits),
          lastSeen: r.last_seen,
          promotedToSlangId: r.promoted_to_slang_id,
        })),
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return NextResponse.json({ ok: false, error: formatDbErrorMessage(error), items: [] }, { status: 500 });
  }
}

const PromoteSchema = z.object({
  rawQuery: z.string().min(1).max(160),
  slangId: z.string().min(2).max(128),
  gameCode: z.string().min(2).max(16),
  canonicalName: z.string().min(1).max(200),
  displayHint: z.string().max(120).optional(),
  canonicalIds: z.array(z.string()).default([]),
  targetSetCodes: z.array(z.string()).default([]),
});

export async function POST(request: Request) {
  const session = await getCurrentAdminSession();
  if (!session) return NextResponse.json({ ok: false, error: "未登录" }, { status: 401 });

  const parsed = PromoteSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { ok: false, error: parsed.error.issues[0]?.message ?? "参数无效" },
      { status: 400 },
    );
  }

  try {
    const d = parsed.data;
    const item = await withTransaction(async (client) => {
      const upsert = await client.query<Record<string, unknown>>(
        `
        INSERT INTO catalog.community_slang_entries (
          slang_id, game_code, category, canonical_name, display_hint,
          slang_terms, target_queries, target_set_codes, target_card_numbers,
          canonical_ids, is_active, source, updated_at
        )
        VALUES ($1, $2, 'card_slang', $3, $4, ARRAY[$5]::text[], ARRAY[$3]::text[], $6, '{}', $7, TRUE, 'telemetry_promoted', NOW())
        ON CONFLICT (slang_id) DO UPDATE SET
          slang_terms = (
            SELECT ARRAY(SELECT DISTINCT unnest(catalog.community_slang_entries.slang_terms || ARRAY[$5]::text[]))
          ),
          canonical_ids = (
            SELECT ARRAY(SELECT DISTINCT unnest(catalog.community_slang_entries.canonical_ids || $7::text[]))
          ),
          updated_at = NOW()
        RETURNING *
        `,
        [
          d.slangId.trim(),
          d.gameCode.trim().toUpperCase(),
          d.canonicalName.trim(),
          d.displayHint?.trim() || d.rawQuery.trim(),
          d.rawQuery.trim(),
          d.targetSetCodes,
          d.canonicalIds,
        ],
      );

      await client.query(
        `UPDATE telemetry.search_correction_events SET promoted_to_slang_id = $1 WHERE LOWER(raw_query) = LOWER($2)`,
        [d.slangId.trim(), d.rawQuery.trim()],
      );

      await recordAuditLog(client, {
        actor: session.sub,
        action: "slang_promote",
        schemaName: "catalog",
        tableName: "community_slang_entries",
        recordPk: d.slangId.trim(),
        beforeJson: null,
        afterJson: upsert.rows[0],
        changedFields: ["slang_terms", "canonical_ids"],
        note: `零结果/纠偏词「${d.rawQuery.trim()}」一键转入民间俗称`,
      });
      return upsert.rows[0];
    });

    return NextResponse.json({ ok: true, item }, { status: 200 });
  } catch (error) {
    return NextResponse.json({ ok: false, error: formatDbErrorMessage(error) }, { status: 400 });
  }
}
