import { NextResponse } from "next/server";
import { getCurrentAdminSession } from "@/lib/auth";
import { buildV1ImageProxyUrl } from "@/lib/catalog-v1-core";
import { dbQuery, formatDbErrorMessage } from "@/lib/db";
import { getOssConfig } from "@/lib/oss";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const session = await getCurrentAdminSession();
  if (!session) return NextResponse.json({ ok: false, error: "未登录" }, { status: 401 });

  const { searchParams } = new URL(request.url);
  const queue = (searchParams.get("queue") ?? "missing_set_covers").trim();
  const game = (searchParams.get("game") ?? "").trim().toUpperCase();
  const lang = (searchParams.get("lang") ?? "").trim().toUpperCase();
  const limit = Math.min(Math.max(Number(searchParams.get("limit") ?? 30), 1), 200);
  const offset = Math.max(Number(searchParams.get("offset") ?? 0), 0);

  try {
    const ossConfigured = Boolean(getOssConfig());
    const where: string[] = [];
    const vals: unknown[] = [];
    if (game) {
      vals.push(game);
      where.push(`game_code = $${vals.length}`);
    }
    if (lang) {
      vals.push(lang);
      where.push(`language = $${vals.length}`);
    }

    if (queue === "missing_card_images") {
      where.push(`(image_path IS NULL OR image_path = '')`);
      const whereSql = `WHERE ${where.join(" AND ")}`;
      const [countRes, res] = await Promise.all([
        dbQuery<{ cnt: string }>(`SELECT COUNT(*) AS cnt FROM catalog.cards ${whereSql}`, vals),
        dbQuery<Record<string, unknown>>(
          `
          SELECT canonical_id, game_code, language, set_id, set_code, card_number,
                 COALESCE(name_tc, name_jp, name_en) AS display_name, rarity
          FROM catalog.cards
          ${whereSql}
          ORDER BY set_code ASC, sort_number ASC NULLS LAST
          LIMIT $${vals.length + 1} OFFSET $${vals.length + 2}
          `,
          [...vals, limit, offset],
        ),
      ]);
      return NextResponse.json({
        ok: true,
        ossConfigured,
        queue,
        total: Number(countRes.rows[0]?.cnt ?? 0),
        items: res.rows,
      });
    }

    if (queue === "upgrade_card_art") {
      where.push(`cover_type = 'card-art'`);
      const whereSql = `WHERE ${where.join(" AND ")}`;
      const [countRes, res] = await Promise.all([
        dbQuery<{ cnt: string }>(`SELECT COUNT(*) AS cnt FROM catalog.sets ${whereSql}`, vals),
        dbQuery<Record<string, unknown>>(
          `
          SELECT set_id, game_code, language, set_code, series_era,
                 COALESCE(set_name_tc, set_name_primary, set_code) AS display_name,
                 card_count, cover_image_path, cover_type
          FROM catalog.sets
          ${whereSql}
          ORDER BY flagship_priority DESC, card_count DESC
          LIMIT $${vals.length + 1} OFFSET $${vals.length + 2}
          `,
          [...vals, limit, offset],
        ),
      ]);
      return NextResponse.json({
        ok: true,
        ossConfigured,
        queue,
        total: Number(countRes.rows[0]?.cnt ?? 0),
        items: res.rows.map((r) => ({
          ...r,
          cover_url: buildV1ImageProxyUrl(r.cover_image_path as string | null),
        })),
      });
    }

    if (queue === "missing_sealed_covers") {
      where.push(`(image_path IS NULL OR image_path = '')`);
      const whereSql = `WHERE ${where.join(" AND ")}`;
      const [countRes, res] = await Promise.all([
        dbQuery<{ cnt: string }>(`SELECT COUNT(*) AS cnt FROM catalog.sealed_products ${whereSql}`, vals),
        dbQuery<Record<string, unknown>>(
          `
          SELECT sealed_canonical_id, game_code, language, set_code, product_category,
                 COALESCE(name_tc, name_en, name_jp) AS display_name,
                 packs_count, release_year
          FROM catalog.sealed_products
          ${whereSql}
          ORDER BY release_year DESC, set_code ASC, sealed_canonical_id ASC
          LIMIT $${vals.length + 1} OFFSET $${vals.length + 2}
          `,
          [...vals, limit, offset],
        ),
      ]);
      return NextResponse.json({
        ok: true,
        ossConfigured,
        queue,
        total: Number(countRes.rows[0]?.cnt ?? 0),
        items: res.rows,
      });
    }

    // Default: missing_set_covers
    where.push(`(cover_image_path IS NULL OR cover_image_path = '')`);
    const whereSql = `WHERE ${where.join(" AND ")}`;
    const [countRes, res] = await Promise.all([
      dbQuery<{ cnt: string }>(`SELECT COUNT(*) AS cnt FROM catalog.sets ${whereSql}`, vals),
      dbQuery<Record<string, unknown>>(
        `
        SELECT set_id, game_code, language, set_code, series_era,
               COALESCE(set_name_tc, set_name_primary, set_code) AS display_name,
               card_count, release_year
        FROM catalog.sets
        ${whereSql}
        ORDER BY card_count DESC, release_year DESC NULLS LAST, set_code ASC
        LIMIT $${vals.length + 1} OFFSET $${vals.length + 2}
        `,
        [...vals, limit, offset],
      ),
    ]);
    return NextResponse.json({
      ok: true,
      ossConfigured,
      queue: "missing_set_covers",
      total: Number(countRes.rows[0]?.cnt ?? 0),
      items: res.rows,
    });
  } catch (error) {
    return NextResponse.json(
      { ok: false, ossConfigured: Boolean(getOssConfig()), error: formatDbErrorMessage(error), total: 0, items: [] },
      { status: 500 },
    );
  }
}
