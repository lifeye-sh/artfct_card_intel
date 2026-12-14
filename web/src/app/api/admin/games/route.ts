import { NextResponse } from "next/server";
import { getCurrentAdminSession } from "@/lib/auth";
import { auditedUpdateRecord } from "@/lib/audit";
import { dbQuery, formatDbErrorMessage } from "@/lib/db";

export const runtime = "nodejs";

export async function GET() {
  const session = await getCurrentAdminSession();
  if (!session) return NextResponse.json({ ok: false, error: "未登录" }, { status: 401 });
  try {
    const [games, rarities, eras, variants] = await Promise.all([
      dbQuery(`SELECT game_code, game_name, is_active, created_at::text FROM catalog.games ORDER BY game_code`),
      dbQuery(`SELECT rarity_id, game_code, rarity_code, rarity_name_tc, rarity_name_en, display_order FROM catalog.rarities ORDER BY game_code, display_order ASC`),
      dbQuery(`SELECT game_code, era_key, display_en, display_tc, display_order FROM catalog.taxonomy_series_eras ORDER BY game_code, display_order ASC`),
      dbQuery(`SELECT label_en, label_tc, display_order FROM catalog.taxonomy_variant_labels ORDER BY display_order ASC, label_en ASC`),
    ]);
    return NextResponse.json(
      {
        ok: true,
        games: games.rows,
        rarities: rarities.rows,
        seriesEras: eras.rows,
        variantLabels: variants.rows,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return NextResponse.json({ ok: false, error: formatDbErrorMessage(error) }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  const session = await getCurrentAdminSession();
  if (!session) return NextResponse.json({ ok: false, error: "未登录" }, { status: 401 });

  const body = (await request.json().catch(() => null)) as {
    entity?: "game" | "rarity" | "era" | "variant_label";
    pk?: string;
    gameCode?: string;
    patch?: Record<string, unknown>;
  } | null;

  if (!body?.entity || !body.patch) {
    return NextResponse.json({ ok: false, error: "缺少 entity 或 patch" }, { status: 400 });
  }

  try {
    if (body.entity === "game" && body.pk) {
      const res = await auditedUpdateRecord({
        actor: session.sub,
        schemaName: "catalog",
        tableName: "games",
        pkValue: body.pk,
        patch: body.patch,
      });
      return NextResponse.json({ ok: true, ...res });
    }
    if (body.entity === "rarity" && body.pk) {
      const res = await auditedUpdateRecord({
        actor: session.sub,
        schemaName: "catalog",
        tableName: "rarities",
        pkValue: body.pk,
        patch: body.patch,
      });
      return NextResponse.json({ ok: true, ...res });
    }
    if (body.entity === "era" && body.gameCode && body.pk) {
      await dbQuery(
        `
        UPDATE catalog.taxonomy_series_eras
        SET display_en = COALESCE($3, display_en),
            display_tc = COALESCE($4, display_tc),
            display_order = COALESCE($5, display_order)
        WHERE game_code = $1 AND era_key = $2
        `,
        [
          body.gameCode,
          body.pk,
          body.patch.display_en ?? null,
          body.patch.display_tc ?? null,
          body.patch.display_order ?? null,
        ],
      );
      return NextResponse.json({ ok: true });
    }
    if (body.entity === "variant_label" && body.pk) {
      await dbQuery(
        `
        UPDATE catalog.taxonomy_variant_labels
        SET label_tc = COALESCE($2, label_tc),
            display_order = COALESCE($3, display_order)
        WHERE label_en = $1
        `,
        [body.pk, body.patch.label_tc ?? null, body.patch.display_order ?? null],
      );
      return NextResponse.json({ ok: true });
    }
    return NextResponse.json({ ok: false, error: "不支持的字典更新目标" }, { status: 400 });
  } catch (error) {
    return NextResponse.json({ ok: false, error: formatDbErrorMessage(error) }, { status: 400 });
  }
}
