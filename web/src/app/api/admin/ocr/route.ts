import { NextResponse } from "next/server";
import { getCurrentAdminSession } from "@/lib/auth";
import { recordAuditLog } from "@/lib/audit";
import { buildV1ImageProxyUrl } from "@/lib/catalog-v1-core";
import { dbQuery, formatDbErrorMessage, withTransaction } from "@/lib/db";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const session = await getCurrentAdminSession();
  if (!session) return NextResponse.json({ ok: false, error: "未登录" }, { status: 401 });
  const { searchParams } = new URL(request.url);
  const lowConfOnly = searchParams.get("lowConfOnly") === "1";
  const statusFilter = (searchParams.get("status") ?? "").trim();
  const predLimit = Math.min(Math.max(Number(searchParams.get("predLimit") ?? 30), 1), 200);
  const predOffset = Math.max(Number(searchParams.get("predOffset") ?? 0), 0);
  const runLimit = Math.min(Math.max(Number(searchParams.get("runLimit") ?? 20), 1), 200);
  const runOffset = Math.max(Number(searchParams.get("runOffset") ?? 0), 0);

  try {
    const conditions: string[] = [];
    const whereParams: unknown[] = [];

    if (lowConfOnly) {
      conditions.push("(COALESCE(l.confidence, 0) < 0.75 OR l.status IN ('uncertain', 'failed', 'fallback'))");
    }
    if (["matched", "uncertain", "failed", "fallback"].includes(statusFilter)) {
      whereParams.push(statusFilter);
      conditions.push(`l.status = $${whereParams.length}`);
    }
    const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";

    const [predCountRes, predsRes, runCountRes, runsRes] = await Promise.all([
      dbQuery<{ cnt: string }>(
        `SELECT COUNT(*) AS cnt FROM ocr_ops.ocr_recognition_logs l ${whereSql}`,
        whereParams,
      ),
      dbQuery<Record<string, unknown>>(
        `
        SELECT l.recognition_id::text AS prediction_id,
               COALESCE(l.provider_model, l.caller_service) AS engine_name,
               l.caller_service,
               l.status,
               COALESCE(l.matched_canonical_id, l.matched_sealed_id) AS predicted_canonical_id,
               CASE WHEN l.matched_sealed_id IS NOT NULL THEN 'sealed_box' ELSE 'single_card' END AS predicted_product_form,
               COALESCE(pc.name_tc, pc.name_jp, pc.name_en, pc.name_sc, psp.name_tc, psp.name_jp, psp.name_en, psp.name_sc) AS predicted_card_name,
               COALESCE(pc.card_number, psp.product_category) AS predicted_card_number,
               COALESCE(ps.set_code, psp.set_code) AS predicted_set_code,
               COALESCE(ps.set_name_tc, ps.set_name_en, ps.set_name_jp, ps.set_name_primary, psp.series_era) AS predicted_set_name,
               COALESCE(pc.language, psp.language) AS predicted_language,
               COALESCE(pc.rarity, psp.product_category) AS predicted_rarity,
               COALESCE(pc.image_path, psp.image_path) AS predicted_image_path,
               CASE WHEN pp.freshness_status = 'fresh' THEN pp.reference_price_hkd::float8 ELSE NULL END AS predicted_reference_price_hkd,
               CASE WHEN pp.freshness_status = 'fresh' THEN pp.raw_nm_hkd::float8 ELSE NULL END AS predicted_raw_nm_hkd,
               CASE WHEN pp.freshness_status = 'fresh' THEN pp.primary_graded_hkd::float8 ELSE NULL END AS predicted_graded_hkd,
               CASE WHEN pp.freshness_status = 'fresh' THEN pp.primary_graded_label ELSE NULL END AS predicted_graded_label,
               CASE WHEN pp.freshness_status = 'fresh' THEN pp.psa10_hkd::float8 ELSE NULL END AS predicted_psa10_hkd,
               CASE WHEN pp.freshness_status = 'fresh' THEN pp.psa9_hkd::float8 ELSE NULL END AS predicted_psa9_hkd,
               pp.as_of_date::text AS predicted_price_as_of,
               l.confidence,
               l.fallback_chain_used AS matched_signals_json,
               COALESCE(l.user_confirmed_id, l.user_confirmed_sealed_id) AS human_corrected_canonical_id,
               CASE WHEN l.user_confirmed_sealed_id IS NOT NULL THEN 'sealed_box' ELSE 'single_card' END AS corrected_product_form,
               COALESCE(cc.name_tc, cc.name_jp, cc.name_en, cc.name_sc, csp.name_tc, csp.name_jp, csp.name_en, csp.name_sc) AS corrected_card_name,
               COALESCE(cc.card_number, csp.product_category) AS corrected_card_number,
               COALESCE(cs.set_code, csp.set_code) AS corrected_set_code,
               COALESCE(cc.language, csp.language) AS corrected_language,
               COALESCE(cc.rarity, csp.product_category) AS corrected_rarity,
               COALESCE(cc.image_path, csp.image_path) AS corrected_image_path,
               l.latency_ms,
               l.created_at::text
        FROM ocr_ops.ocr_recognition_logs l
        LEFT JOIN catalog.cards pc ON pc.canonical_id = l.matched_canonical_id
        LEFT JOIN catalog.sets ps ON ps.set_id = pc.set_id
        LEFT JOIN catalog.sealed_products psp ON psp.sealed_canonical_id = l.matched_sealed_id
        LEFT JOIN price_engine.card_price_summary pp ON pp.canonical_id = l.matched_canonical_id
        LEFT JOIN catalog.cards cc ON cc.canonical_id = l.user_confirmed_id
        LEFT JOIN catalog.sets cs ON cs.set_id = cc.set_id
        LEFT JOIN catalog.sealed_products csp ON csp.sealed_canonical_id = l.user_confirmed_sealed_id
        ${whereSql}
        ORDER BY l.created_at DESC
        LIMIT $${whereParams.length + 1} OFFSET $${whereParams.length + 2}
        `,
        [...whereParams, predLimit, predOffset],
      ),
      dbQuery<{ cnt: string }>(`SELECT COUNT(*) AS cnt FROM ocr_ops.ingest_runs`),
      dbQuery(
        `
        SELECT run_id::text, job_type, status, records_read, records_written,
               started_at::text, finished_at::text
        FROM ocr_ops.ingest_runs
        ORDER BY started_at DESC
        LIMIT $1 OFFSET $2
        `,
        [runLimit, runOffset],
      ),
    ]);

    const predictions = predsRes.rows.map((row) => {
      const id = String(row.prediction_id ?? "");
      const payload =
        row.matched_signals_json && typeof row.matched_signals_json === "object"
          ? (row.matched_signals_json as Record<string, unknown>)
          : null;
      const inputImages =
        payload?.inputImages && typeof payload.inputImages === "object"
          ? (payload.inputImages as Record<string, unknown>)
          : null;
      const hasFront = Boolean(
        inputImages?.front &&
          typeof inputImages.front === "object" &&
          (inputImages.front as Record<string, unknown>).relativePath,
      );
      const hasBack = Boolean(
        inputImages?.back &&
          typeof inputImages.back === "object" &&
          (inputImages.back as Record<string, unknown>).relativePath,
      );

      return {
        ...row,
        predicted_image_url: buildV1ImageProxyUrl(
          typeof row.predicted_image_path === "string" ? row.predicted_image_path : null,
        ),
        corrected_image_url: buildV1ImageProxyUrl(
          typeof row.corrected_image_path === "string" ? row.corrected_image_path : null,
        ),
        front_image_url: hasFront
          ? `/api/admin/ocr/image?id=${encodeURIComponent(id)}&side=front`
          : null,
        back_image_url: hasBack
          ? `/api/admin/ocr/image?id=${encodeURIComponent(id)}&side=back`
          : null,
      };
    });

    return NextResponse.json(
      {
        ok: true,
        predTotal: Number(predCountRes.rows[0]?.cnt ?? 0),
        runTotal: Number(runCountRes.rows[0]?.cnt ?? 0),
        predictions,
        ingestRuns: runsRes.rows,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return NextResponse.json(
      {
        ok: false,
        error: formatDbErrorMessage(error),
        predTotal: 0,
        runTotal: 0,
        predictions: [],
        ingestRuns: [],
      },
      { status: 500 },
    );
  }
}

export async function PATCH(request: Request) {
  const session = await getCurrentAdminSession();
  if (!session) return NextResponse.json({ ok: false, error: "未登录" }, { status: 401 });

  const body = (await request.json().catch(() => null)) as {
    predictionId?: string;
    correctedCanonicalId?: string;
    addAliasText?: string;
  } | null;

  if (!body?.predictionId || !body.correctedCanonicalId?.trim()) {
    return NextResponse.json(
      { ok: false, error: "缺少 predictionId 或 correctedCanonicalId" },
      { status: 400 },
    );
  }

  const predictionId = body.predictionId;
  const correctedCid = body.correctedCanonicalId.trim();
  const aliasText = body.addAliasText?.trim() ?? "";

  try {
    await withTransaction(async (client) => {
      if (correctedCid.startsWith("ARTFCT-SLD-")) {
        const sealedRes = await client.query<{ game_code: string; language: string }>(
          `SELECT game_code, language FROM catalog.sealed_products WHERE sealed_canonical_id = $1`,
          [correctedCid],
        );
        if (sealedRes.rowCount === 0) {
          throw new Error(`原封卡盒专库不存在 sealed_canonical_id=${correctedCid}`);
        }
        const updRes = await client.query(
          `UPDATE ocr_ops.ocr_recognition_logs
           SET user_confirmed_sealed_id = $1, user_confirmed_id = NULL
           WHERE recognition_id = $2::uuid`,
          [correctedCid, predictionId],
        );
        if (updRes.rowCount === 0) {
          throw new Error(`未找到 OCR 识别记录 recognition_id=${predictionId}`);
        }

        if (aliasText) {
          const aliasId = `ARTFCT-SALS-OCR-${Date.now().toString(36).toUpperCase()}`;
          const aliasNorm = aliasText.toLowerCase().replace(/\s+/g, "");
          await client.query(
            `
            INSERT INTO catalog.sealed_product_aliases (
              alias_id, sealed_canonical_id, game_code, language,
              alias_type, alias_text, alias_norm
            )
            VALUES ($1, $2, $3, $4, 'OCR_SURFACE', $5, $6)
            `,
            [
              aliasId,
              correctedCid,
              sealedRes.rows[0].game_code,
              sealedRes.rows[0].language,
              aliasText,
              aliasNorm,
            ],
          );
          await recordAuditLog(client, {
            actor: session.sub,
            action: "create",
            schemaName: "catalog",
            tableName: "sealed_product_aliases",
            recordPk: aliasId,
            beforeJson: null,
            afterJson: {
              alias_id: aliasId,
              sealed_canonical_id: correctedCid,
              alias_text: aliasText,
              alias_type: "OCR_SURFACE",
            },
            changedFields: ["alias_text", "sealed_canonical_id"],
            note: `OCR 原封卡盒人工纠偏回流别名 (${predictionId})`,
          });
        }
        return;
      }

      const cardRes = await client.query<{ game_code: string }>(
        `SELECT game_code FROM catalog.cards WHERE canonical_id = $1`,
        [correctedCid],
      );
      if (cardRes.rowCount === 0) {
        throw new Error(`主卡库不存在 canonical_id=${correctedCid}`);
      }
      const updRes = await client.query(
        `UPDATE ocr_ops.ocr_recognition_logs
         SET user_confirmed_id = $1, user_confirmed_sealed_id = NULL
         WHERE recognition_id = $2::uuid`,
        [correctedCid, predictionId],
      );
      if (updRes.rowCount === 0) {
        throw new Error(`未找到 OCR 识别记录 recognition_id=${predictionId}`);
      }

      if (aliasText) {
        const aliasId = `OCR-${Date.now().toString(36).toUpperCase()}`;
        await client.query(
          `
          INSERT INTO catalog.search_aliases (
            alias_id, game_code, target_type, canonical_id, national_dex,
            alias_text, alias_norm, alias_type, language
          )
          VALUES ($1, $2, 'CARD', $3, NULL, $4, $5, 'OCR_FEEDBACK', NULL)
          `,
          [aliasId, cardRes.rows[0].game_code, correctedCid, aliasText, aliasText.toLowerCase()],
        );
        await recordAuditLog(client, {
          actor: session.sub,
          action: "create",
          schemaName: "catalog",
          tableName: "search_aliases",
          recordPk: aliasId,
          beforeJson: null,
          afterJson: { alias_id: aliasId, canonical_id: correctedCid, alias_text: aliasText },
          changedFields: ["alias_text", "canonical_id"],
          note: `OCR 人工纠偏回流别名 (${predictionId})`,
        });
      }
    });
    return NextResponse.json({ ok: true });
  } catch (error) {
    return NextResponse.json({ ok: false, error: formatDbErrorMessage(error) }, { status: 400 });
  }
}
