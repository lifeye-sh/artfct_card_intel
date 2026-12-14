import { NextResponse } from "next/server";
import { z } from "zod";
import { getCurrentAdminSession } from "@/lib/auth";
import { auditedUpdateRecord, recordAuditLog } from "@/lib/audit";
import { dbQuery, formatDbErrorMessage, withTransaction } from "@/lib/db";

export const runtime = "nodejs";

const SlangUpsertSchema = z.object({
  slangId: z.string().min(2).max(128),
  gameCode: z.string().min(2).max(16),
  category: z.enum(["card_slang", "hk_tw_synonym", "character_slang", "set_slang"]).default("card_slang"),
  canonicalName: z.string().min(1).max(200),
  displayHint: z.string().max(120).nullable().optional(),
  slangTerms: z.array(z.string().min(1)).min(1),
  targetQueries: z.array(z.string()).default([]),
  targetSetCodes: z.array(z.string()).default([]),
  targetCardNumbers: z.array(z.string()).default([]),
  canonicalIds: z.array(z.string()).default([]),
  isActive: z.boolean().default(true),
});

export async function GET(request: Request) {
  const session = await getCurrentAdminSession();
  if (!session) return NextResponse.json({ ok: false, error: "未登录" }, { status: 401 });

  const { searchParams } = new URL(request.url);
  const q = (searchParams.get("q") ?? "").trim();
  const game = (searchParams.get("game") ?? "").trim().toUpperCase();
  const exportMode = (searchParams.get("export") ?? "").trim().toLowerCase();

  try {
    const where: string[] = [];
    const vals: unknown[] = [];
    if (game) {
      vals.push(game);
      where.push(`game_code = $${vals.length}`);
    }
    if (q) {
      vals.push(`%${q}%`);
      const p = `$${vals.length}`;
      where.push(
        `(slang_id ILIKE ${p} OR canonical_name ILIKE ${p} OR COALESCE(display_hint,'') ILIKE ${p} OR EXISTS (SELECT 1 FROM unnest(slang_terms) t WHERE t ILIKE ${p}))`,
      );
    }
    const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
    const res = await dbQuery<Record<string, unknown>>(
      `
      SELECT slang_id, game_code, category, canonical_name, display_hint,
             slang_terms, target_queries, target_set_codes, target_card_numbers,
             canonical_ids, is_active, source, updated_at::text AS updated_at
      FROM catalog.community_slang_entries
      ${whereSql}
      ORDER BY updated_at DESC, slang_id ASC
      LIMIT 500
      `,
      vals,
    );

    if (exportMode === "json") {
      const payload = {
        version: "2.2.0",
        exportedAt: new Date().toISOString(),
        entries: res.rows
          .filter((r) => Boolean(r.is_active))
          .map((r) => ({
            id: r.slang_id,
            game: r.game_code,
            category: r.category,
            canonicalName: r.canonical_name,
            displayHint: r.display_hint,
            slang: r.slang_terms,
            targetQueries: r.target_queries,
            targetSetCodes: r.target_set_codes,
            targetCardNumbers: r.target_card_numbers,
            canonicalIds: r.canonical_ids,
          })),
      };
      return new NextResponse(JSON.stringify(payload, null, 2), {
        status: 200,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Content-Disposition": 'attachment; filename="community_slang.export.json"',
        },
      });
    }

    if (exportMode === "meilisearch") {
      const synonyms: Record<string, string[]> = {};
      for (const r of res.rows) {
        if (!r.is_active) continue;
        const terms = (r.slang_terms as string[]) ?? [];
        const targets = [
          String(r.canonical_name),
          ...((r.target_queries as string[]) ?? []),
        ].filter(Boolean);
        for (const t of terms) {
          synonyms[t] = Array.from(new Set([...(synonyms[t] ?? []), ...targets]));
        }
      }
      return new NextResponse(JSON.stringify(synonyms, null, 2), {
        status: 200,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Content-Disposition": 'attachment; filename="meilisearch_synonyms.json"',
        },
      });
    }

    return NextResponse.json(
      { ok: true, items: res.rows, total: res.rows.length },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return NextResponse.json({ ok: false, error: formatDbErrorMessage(error), items: [] }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const session = await getCurrentAdminSession();
  if (!session) return NextResponse.json({ ok: false, error: "未登录" }, { status: 401 });

  const parsed = SlangUpsertSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { ok: false, error: parsed.error.issues[0]?.message ?? "俗称词条参数无效" },
      { status: 400 },
    );
  }

  try {
    const d = parsed.data;
    const saved = await withTransaction(async (client) => {
      const res = await client.query<Record<string, unknown>>(
        `
        INSERT INTO catalog.community_slang_entries (
          slang_id, game_code, category, canonical_name, display_hint,
          slang_terms, target_queries, target_set_codes, target_card_numbers,
          canonical_ids, is_active, source, updated_at
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'admin_console', NOW())
        RETURNING *
        `,
        [
          d.slangId.trim(),
          d.gameCode.trim().toUpperCase(),
          d.category,
          d.canonicalName.trim(),
          d.displayHint ?? null,
          d.slangTerms,
          d.targetQueries,
          d.targetSetCodes,
          d.targetCardNumbers,
          d.canonicalIds,
          d.isActive,
        ],
      );
      await recordAuditLog(client, {
        actor: session.sub,
        action: "create",
        schemaName: "catalog",
        tableName: "community_slang_entries",
        recordPk: d.slangId.trim(),
        beforeJson: null,
        afterJson: res.rows[0],
        changedFields: ["slang_terms", "canonical_ids"],
        note: "新增民间俗称词条",
      });
      return res.rows[0];
    });
    return NextResponse.json({ ok: true, item: saved }, { status: 201 });
  } catch (error) {
    return NextResponse.json({ ok: false, error: formatDbErrorMessage(error) }, { status: 400 });
  }
}

export async function PATCH(request: Request) {
  const session = await getCurrentAdminSession();
  if (!session) return NextResponse.json({ ok: false, error: "未登录" }, { status: 401 });
  const body = (await request.json().catch(() => null)) as {
    slangId?: string;
    patch?: Record<string, unknown>;
  } | null;
  if (!body?.slangId || !body.patch) {
    return NextResponse.json({ ok: false, error: "缺少 slangId 或 patch" }, { status: 400 });
  }
  try {
    const res = await auditedUpdateRecord({
      actor: session.sub,
      schemaName: "catalog",
      tableName: "community_slang_entries",
      pkValue: body.slangId,
      patch: body.patch,
      lockFields: false,
    });
    return NextResponse.json({ ok: true, ...res }, { status: 200 });
  } catch (error) {
    return NextResponse.json({ ok: false, error: formatDbErrorMessage(error) }, { status: 400 });
  }
}

export async function DELETE(request: Request) {
  const session = await getCurrentAdminSession();
  if (!session) return NextResponse.json({ ok: false, error: "未登录" }, { status: 401 });
  const { searchParams } = new URL(request.url);
  const slangId = (searchParams.get("slangId") ?? "").trim();
  if (!slangId) return NextResponse.json({ ok: false, error: "缺少 slangId" }, { status: 400 });

  try {
    await withTransaction(async (client) => {
      const del = await client.query<Record<string, unknown>>(
        `DELETE FROM catalog.community_slang_entries WHERE slang_id = $1 RETURNING *`,
        [slangId],
      );
      if (del.rowCount === 0) throw new Error("未找到对应俗称词条");
      await recordAuditLog(client, {
        actor: session.sub,
        action: "delete",
        schemaName: "catalog",
        tableName: "community_slang_entries",
        recordPk: slangId,
        beforeJson: del.rows[0],
        afterJson: null,
        changedFields: [],
        note: "删除民间俗称词条",
      });
    });
    return NextResponse.json({ ok: true }, { status: 200 });
  } catch (error) {
    return NextResponse.json({ ok: false, error: formatDbErrorMessage(error) }, { status: 400 });
  }
}
