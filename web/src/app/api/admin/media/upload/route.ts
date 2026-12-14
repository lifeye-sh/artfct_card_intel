import { NextResponse } from "next/server";
import { getCurrentAdminSession } from "@/lib/auth";
import { auditedUpdateRecord } from "@/lib/audit";
import { buildV1ImageProxyUrl } from "@/lib/catalog-v1-core";
import { dbQuery, formatDbErrorMessage } from "@/lib/db";
import { ensureIntegrationSettingsLoaded } from "@/lib/integration-settings";
import { uploadWebpToOssWithArchive } from "@/lib/oss";

export const runtime = "nodejs";

const MAX_UPLOAD_BYTES = 15 * 1024 * 1024; // 15 MB raw input before WebP conversion

export async function POST(request: Request) {
  const session = await getCurrentAdminSession();
  if (!session) return NextResponse.json({ ok: false, error: "未登录" }, { status: 401 });

  try {
    await ensureIntegrationSettingsLoaded();
    const form = await request.formData();
    const file = form.get("file");
    const targetType = String(form.get("targetType") ?? "").trim(); // "set_cover" | "set_symbol" | "card" | "variant"
    const targetId = String(form.get("targetId") ?? "").trim();

    if (!(file instanceof File)) {
      return NextResponse.json({ ok: false, error: "缺少上传文件 file" }, { status: 400 });
    }
    if (file.size === 0 || file.size > MAX_UPLOAD_BYTES) {
      return NextResponse.json({ ok: false, error: "图片大小必须在 1B 至 15MB 之间" }, { status: 400 });
    }
    if (!targetId) {
      return NextResponse.json({ ok: false, error: "缺少 targetId" }, { status: 400 });
    }

    const inputBuffer = Buffer.from(await file.arrayBuffer());

    if (targetType === "set_cover" || targetType === "set_symbol") {
      const setRes = await dbQuery<{ game_code: string; language: string; set_code: string }>(
        `SELECT game_code, language, set_code FROM catalog.sets WHERE set_id = $1`,
        [targetId],
      );
      const setRow = setRes.rows[0];
      if (!setRow) {
        return NextResponse.json({ ok: false, error: `未找到系列 ${targetId}` }, { status: 404 });
      }
      const slug = setRow.set_code.trim().toLowerCase().replace(/[^a-z0-9_-]/g, "");
      const folder = targetType === "set_cover" ? "sets" : "symbols";
      const relPath = `${folder}/${setRow.game_code.toLowerCase()}/${setRow.language.toLowerCase()}/${slug}.webp`;

      const uploaded = await uploadWebpToOssWithArchive({
        relativePath: relPath,
        inputBuffer,
        targetKind: targetType,
      });

      const patch =
        targetType === "set_cover"
          ? { cover_image_path: uploaded.relativePath, cover_type: "pack" }
          : { symbol_image_path: uploaded.relativePath };

      const audit = await auditedUpdateRecord({
        actor: session.sub,
        schemaName: "catalog",
        tableName: "sets",
        pkValue: targetId,
        patch,
        action: "media_upload",
        lockFields: true,
        lockReason: `oss_${targetType}_upload`,
        note: uploaded.archivedPath ? `旧图已归档至 ${uploaded.archivedPath}` : "首次上传 OSS WebP",
      });

      return NextResponse.json({
        ok: true,
        ...uploaded,
        imageUrl: buildV1ImageProxyUrl(uploaded.relativePath),
        auditLogId: audit.auditLogId,
      });
    }

    if (targetType === "card") {
      const cardRes = await dbQuery<{ game_code: string; language: string; set_code: string | null }>(
        `SELECT game_code, language, set_code FROM catalog.cards WHERE canonical_id = $1`,
        [targetId],
      );
      const cardRow = cardRes.rows[0];
      if (!cardRow) {
        return NextResponse.json({ ok: false, error: `未找到卡牌 ${targetId}` }, { status: 404 });
      }
      const setFolder = (cardRow.set_code || "misc").trim().replace(/[^a-zA-Z0-9_-]/g, "");
      const relPath = `cards/${cardRow.game_code.toLowerCase()}/${cardRow.language.toLowerCase()}/${setFolder}/${targetId}.webp`;

      const uploaded = await uploadWebpToOssWithArchive({
        relativePath: relPath,
        inputBuffer,
        targetKind: "card",
      });

      const audit = await auditedUpdateRecord({
        actor: session.sub,
        schemaName: "catalog",
        tableName: "cards",
        pkValue: targetId,
        patch: { image_path: uploaded.relativePath },
        action: "media_upload",
        lockFields: true,
        lockReason: "oss_card_image_upload",
        note: uploaded.archivedPath ? `旧卡图已归档至 ${uploaded.archivedPath}` : "上传新卡图 WebP",
      });

      return NextResponse.json({
        ok: true,
        ...uploaded,
        imageUrl: buildV1ImageProxyUrl(uploaded.relativePath),
        auditLogId: audit.auditLogId,
      });
    }

    if (targetType === "variant") {
      const vRes = await dbQuery<{ game_code: string; language: string; set_code: string | null }>(
        `
        SELECT c.game_code, c.language, c.set_code
        FROM catalog.card_variants v
        JOIN catalog.cards c ON c.canonical_id = v.base_canonical_id
        WHERE v.variant_canonical_id = $1
        `,
        [targetId],
      );
      const row = vRes.rows[0];
      if (!row) {
        return NextResponse.json({ ok: false, error: `未找到变体 ${targetId}` }, { status: 404 });
      }
      const setFolder = (row.set_code || "misc").trim().replace(/[^a-zA-Z0-9_-]/g, "");
      const relPath = `cards/${row.game_code.toLowerCase()}/${row.language.toLowerCase()}/${setFolder}/${targetId}.webp`;

      const uploaded = await uploadWebpToOssWithArchive({
        relativePath: relPath,
        inputBuffer,
        targetKind: "card",
      });

      const audit = await auditedUpdateRecord({
        actor: session.sub,
        schemaName: "catalog",
        tableName: "card_variants",
        pkValue: targetId,
        patch: { image_path: uploaded.relativePath },
        action: "media_upload",
        lockFields: true,
        lockReason: "oss_variant_image_upload",
        note: uploaded.archivedPath ? `旧变体图已归档至 ${uploaded.archivedPath}` : "上传变体图 WebP",
      });

      return NextResponse.json({
        ok: true,
        ...uploaded,
        imageUrl: buildV1ImageProxyUrl(uploaded.relativePath),
        auditLogId: audit.auditLogId,
      });
    }

    if (targetType === "sealed_cover") {
      const sRes = await dbQuery<{ game_code: string; language: string }>(
        `SELECT game_code, language FROM catalog.sealed_products WHERE sealed_canonical_id = $1`,
        [targetId],
      );
      const sRow = sRes.rows[0];
      if (!sRow) {
        return NextResponse.json({ ok: false, error: `未找到原封卡盒 ${targetId}` }, { status: 404 });
      }
      const slug = targetId.trim().toLowerCase().replace(/[^a-z0-9_-]/g, "");
      const relPath = `sealed/${sRow.game_code.toLowerCase()}/${sRow.language.toLowerCase()}/${slug}.webp`;

      const uploaded = await uploadWebpToOssWithArchive({
        relativePath: relPath,
        inputBuffer,
        targetKind: "set_cover",
      });

      const audit = await auditedUpdateRecord({
        actor: session.sub,
        schemaName: "catalog",
        tableName: "sealed_products",
        pkValue: targetId,
        patch: { image_path: uploaded.relativePath },
        action: "media_upload",
        lockFields: true,
        lockReason: "oss_sealed_cover_upload",
        note: uploaded.archivedPath ? `旧盒图已归档至 ${uploaded.archivedPath}` : "上传原封卡盒外盒图 WebP",
      });

      return NextResponse.json({
        ok: true,
        ...uploaded,
        imageUrl: buildV1ImageProxyUrl(uploaded.relativePath),
        auditLogId: audit.auditLogId,
      });
    }

    return NextResponse.json({ ok: false, error: "不支持的 targetType" }, { status: 400 });
  } catch (error) {
    return NextResponse.json({ ok: false, error: formatDbErrorMessage(error) }, { status: 400 });
  }
}
