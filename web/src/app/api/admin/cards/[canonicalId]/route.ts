import { NextResponse } from "next/server";
import { getCurrentAdminSession } from "@/lib/auth";
import { auditedUpdateRecord } from "@/lib/audit";
import { queryV1Cards } from "@/lib/catalog-v1";
import { dbQuery, formatDbErrorMessage } from "@/lib/db";

export const runtime = "nodejs";

export async function GET(
  _request: Request,
  context: { params: Promise<{ canonicalId: string }> },
) {
  const session = await getCurrentAdminSession();
  if (!session) {
    return NextResponse.json({ ok: false, error: "未登录" }, { status: 401 });
  }
  const { canonicalId } = await context.params;
  const cid = decodeURIComponent(canonicalId);

  try {
    const [cardRes, notesRes, aliasesRes, slangRes] = await Promise.all([
      queryV1Cards({ cardId: cid, includeAdminMeta: true, limit: 1 }),
      dbQuery<{ note_text: string; updated_by: string | null; updated_at: string }>(
        `SELECT note_text, updated_by, updated_at::text FROM catalog.card_editorial_notes WHERE canonical_id = $1`,
        [cid],
      ).catch(() => ({ rows: [] as Array<{ note_text: string; updated_by: string | null; updated_at: string }> })),
      dbQuery<{ alias_id: string; alias_text: string; alias_type: string; language: string | null }>(
        `SELECT alias_id, alias_text, alias_type, language FROM catalog.search_aliases WHERE canonical_id = $1 ORDER BY alias_id ASC LIMIT 80`,
        [cid],
      ),
      dbQuery<{ slang_id: string; category: string; display_hint: string | null; slang_terms: string[]; is_active: boolean }>(
        `SELECT slang_id, category, display_hint, slang_terms, is_active FROM catalog.community_slang_entries WHERE $1 = ANY(canonical_ids) ORDER BY slang_id ASC`,
        [cid],
      ),
    ]);

    const card = cardRes.cards[0] ?? null;
    if (!card) {
      return NextResponse.json({ ok: false, error: "未找到该卡牌" }, { status: 404 });
    }
    return NextResponse.json(
      {
        ok: true,
        card,
        editorialNote: notesRes.rows[0]?.note_text ?? "",
        aliases: aliasesRes.rows,
        slangEntries: slangRes.rows,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return NextResponse.json({ ok: false, error: formatDbErrorMessage(error) }, { status: 500 });
  }
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ canonicalId: string }> },
) {
  const session = await getCurrentAdminSession();
  if (!session) {
    return NextResponse.json({ ok: false, error: "未登录" }, { status: 401 });
  }
  const { canonicalId } = await context.params;
  const cid = decodeURIComponent(canonicalId);
  const body = (await request.json().catch(() => null)) as {
    patch?: Record<string, unknown>;
    editorialNote?: string;
    note?: string;
    lockFields?: boolean;
  } | null;

  try {
    let updateResult: Awaited<ReturnType<typeof auditedUpdateRecord>> | null = null;
    if (body?.patch && Object.keys(body.patch).length > 0) {
      updateResult = await auditedUpdateRecord({
        actor: session.sub,
        schemaName: "catalog",
        tableName: "cards",
        pkValue: cid,
        patch: body.patch,
        lockFields: body.lockFields !== false,
        lockReason: "catalog_wysiwyg_card_edit",
        note: body.note,
      });
    }

    if (typeof body?.editorialNote === "string") {
      await dbQuery(
        `
        INSERT INTO catalog.card_editorial_notes (canonical_id, note_text, updated_by, updated_at)
        VALUES ($1, $2, $3, NOW())
        ON CONFLICT (canonical_id) DO UPDATE SET
          note_text = EXCLUDED.note_text,
          updated_by = EXCLUDED.updated_by,
          updated_at = NOW()
        `,
        [cid, body.editorialNote.trim(), session.sub],
      );
    }

    return NextResponse.json(
      { ok: true, ...(updateResult ?? { changedFields: [], auditLogId: null, lockedCount: 0 }) },
      { status: 200 },
    );
  } catch (error) {
    return NextResponse.json({ ok: false, error: formatDbErrorMessage(error) }, { status: 400 });
  }
}
