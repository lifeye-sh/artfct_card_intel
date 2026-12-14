import { NextResponse } from "next/server";
import { z } from "zod";
import { getCurrentAdminSession } from "@/lib/auth";
import { recordAuditLog } from "@/lib/audit";
import { dbQuery, formatDbErrorMessage, withTransaction } from "@/lib/db";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const session = await getCurrentAdminSession();
  if (!session) return NextResponse.json({ ok: false, error: "未登录" }, { status: 401 });

  const { searchParams } = new URL(request.url);
  const q = (searchParams.get("q") ?? "").trim();
  const canonicalId = (searchParams.get("canonicalId") ?? "").trim();
  const limit = Math.min(Math.max(Number(searchParams.get("limit") ?? 30), 1), 200);
  const offset = Math.max(Number(searchParams.get("offset") ?? 0), 0);

  try {
    const where: string[] = [];
    const vals: unknown[] = [];
    if (canonicalId) {
      vals.push(canonicalId);
      where.push(`canonical_id = $${vals.length}`);
    }
    if (q) {
      vals.push(`%${q}%`);
      const p = `$${vals.length}`;
      where.push(`(alias_text ILIKE ${p} OR alias_norm ILIKE ${p} OR COALESCE(canonical_id,'') ILIKE ${p})`);
    }
    const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
    const [countRes, res] = await Promise.all([
      dbQuery<{ cnt: string }>(`SELECT COUNT(*) AS cnt FROM catalog.search_aliases ${whereSql}`, vals),
      dbQuery(
        `
        SELECT alias_id, game_code, target_type, canonical_id, national_dex,
               alias_text, alias_norm, alias_type, language
        FROM catalog.search_aliases
        ${whereSql}
        ORDER BY alias_id DESC
        LIMIT $${vals.length + 1} OFFSET $${vals.length + 2}
        `,
        [...vals, limit, offset],
      ),
    ]);
    return NextResponse.json(
      { ok: true, total: Number(countRes.rows[0]?.cnt ?? 0), items: res.rows },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return NextResponse.json({ ok: false, error: formatDbErrorMessage(error), total: 0, items: [] }, { status: 500 });
  }
}

const AddAliasSchema = z.object({
  gameCode: z.string().min(2).max(16),
  canonicalId: z.string().min(1).max(64).nullable().optional(),
  aliasText: z.string().min(1).max(160),
  aliasType: z.string().min(1).max(32).default("ADMIN_CUSTOM"),
  targetType: z.enum(["CARD", "SPECIES_HK_LEGACY", "TRAINER_ALIAS"]).default("CARD"),
  language: z.string().max(8).nullable().optional(),
});

export async function POST(request: Request) {
  const session = await getCurrentAdminSession();
  if (!session) return NextResponse.json({ ok: false, error: "未登录" }, { status: 401 });

  const parsed = AddAliasSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ ok: false, error: parsed.error.issues[0]?.message ?? "参数无效" }, { status: 400 });
  }

  try {
    const d = parsed.data;
    const aliasId = `ADM-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
    const aliasNorm = d.aliasText.trim().toLowerCase().replace(/\s+/g, " ");
    const row = await withTransaction(async (client) => {
      const ins = await client.query<Record<string, unknown>>(
        `
        INSERT INTO catalog.search_aliases (
          alias_id, game_code, target_type, canonical_id, national_dex,
          alias_text, alias_norm, alias_type, language
        )
        VALUES ($1, $2, $3, $4, NULL, $5, $6, $7, $8)
        RETURNING *
        `,
        [
          aliasId,
          d.gameCode.trim().toUpperCase(),
          d.targetType,
          d.canonicalId ?? null,
          d.aliasText.trim(),
          aliasNorm,
          d.aliasType,
          d.language ?? null,
        ],
      );
      await recordAuditLog(client, {
        actor: session.sub,
        action: "create",
        schemaName: "catalog",
        tableName: "search_aliases",
        recordPk: aliasId,
        beforeJson: null,
        afterJson: ins.rows[0],
        changedFields: ["alias_text", "canonical_id"],
        note: "新增搜索别名",
      });
      return ins.rows[0];
    });
    return NextResponse.json({ ok: true, item: row }, { status: 201 });
  } catch (error) {
    return NextResponse.json({ ok: false, error: formatDbErrorMessage(error) }, { status: 400 });
  }
}

export async function DELETE(request: Request) {
  const session = await getCurrentAdminSession();
  if (!session) return NextResponse.json({ ok: false, error: "未登录" }, { status: 401 });
  const { searchParams } = new URL(request.url);
  const aliasId = (searchParams.get("aliasId") ?? "").trim();
  if (!aliasId) return NextResponse.json({ ok: false, error: "缺少 aliasId" }, { status: 400 });

  try {
    await withTransaction(async (client) => {
      const del = await client.query<Record<string, unknown>>(
        `DELETE FROM catalog.search_aliases WHERE alias_id = $1 RETURNING *`,
        [aliasId],
      );
      if (del.rowCount === 0) throw new Error("未找到别名记录");
      await recordAuditLog(client, {
        actor: session.sub,
        action: "delete",
        schemaName: "catalog",
        tableName: "search_aliases",
        recordPk: aliasId,
        beforeJson: del.rows[0],
        afterJson: null,
        changedFields: [],
        note: "删除搜索别名",
      });
    });
    return NextResponse.json({ ok: true }, { status: 200 });
  } catch (error) {
    return NextResponse.json({ ok: false, error: formatDbErrorMessage(error) }, { status: 400 });
  }
}
