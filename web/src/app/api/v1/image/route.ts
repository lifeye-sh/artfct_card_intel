import fs from "node:fs/promises";
import path from "node:path";
import { NextResponse } from "next/server";
import { getCurrentAdminSession } from "@/lib/auth";
import { sanitizeMediaRelativePath } from "@/lib/catalog-v1-core";
import { dbQuery } from "@/lib/db";
import { getOrFetchCachedImage, guessImageContentType } from "@/lib/image-cache";
import { ensureIntegrationSettingsLoaded, getEffectiveSettingSync } from "@/lib/integration-settings";
import { buildOssPresignedGetUrl, getOssConfig } from "@/lib/oss";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  let relPath = sanitizeMediaRelativePath(searchParams.get("path"));
  const cardId = (searchParams.get("cardId") ?? "").trim();
  const sealedId = (searchParams.get("sealedId") ?? "").trim();
  const wantsRedirect = searchParams.get("redirect") === "1";
  const wantsRefresh = searchParams.get("refresh") === "1";

  if (!relPath && cardId) {
    const row = await dbQuery<{ image_path: string | null }>(
      `SELECT image_path FROM catalog.cards WHERE canonical_id = $1 LIMIT 1`,
      [cardId],
    ).catch(() => ({ rows: [] as Array<{ image_path: string | null }> }));
    relPath = sanitizeMediaRelativePath(row.rows[0]?.image_path);
  }
  if (!relPath && sealedId) {
    const row = await dbQuery<{ image_path: string | null }>(
      `SELECT image_path FROM catalog.sealed_products WHERE sealed_canonical_id = $1 LIMIT 1`,
      [sealedId],
    ).catch(() => ({ rows: [] as Array<{ image_path: string | null }> }));
    relPath = sanitizeMediaRelativePath(row.rows[0]?.image_path);
  }

  if (!relPath) {
    return NextResponse.json({ ok: false, error: "非法或缺失图片路径" }, { status: 400 });
  }

  await ensureIntegrationSettingsLoaded();
  const cfg = getOssConfig();
  const localRoot = getEffectiveSettingSync("CARD_INTEL_LOCAL_MEDIA_DIR");

  // Escape hatch if a caller explicitly wants a raw OSS 302 redirect
  if (wantsRedirect && cfg) {
    const signedUrl = buildOssPresignedGetUrl(cfg, relPath, 600);
    return NextResponse.redirect(signedUrl, {
      status: 302,
      headers: { "Cache-Control": "private, max-age=300" },
    });
  }

  const forceRefresh = wantsRefresh ? Boolean(await getCurrentAdminSession()) : false;
  const safePath = relPath;
  let ossTransientError = false;

  const cached = await getOrFetchCachedImage(
    safePath,
    async () => {
      // Origin 1 (Fast Local Origin): Check mounted `CARD_INTEL_LOCAL_MEDIA_DIR` FIRST (<2ms, zero network timeout!)
      if (localRoot) {
        const rootResolved = path.resolve(localRoot);
        const candidate = path.resolve(rootResolved, safePath);
        if (candidate.startsWith(rootResolved + path.sep)) {
          const buf = await fs.readFile(candidate).catch(() => null);
          if (buf && buf.byteLength > 0) {
            ossTransientError = false;
            return {
              buffer: buf,
              contentType: guessImageContentType(safePath),
            };
          }
        }
      }

      // Origin 2 (Cloud Origin Fallback): Aliyun OSS V4 signed fetch
      if (cfg) {
        for (let attempt = 0; attempt < 2; attempt++) {
          const signedUrl = buildOssPresignedGetUrl(cfg, safePath, 300);
          try {
            const ossRes = await fetch(signedUrl, {
              cache: "no-store",
              signal: AbortSignal.timeout(20000),
            });
            if (ossRes.ok) {
              const arrBuf = await ossRes.arrayBuffer();
              if (arrBuf.byteLength > 0) {
                ossTransientError = false;
                return {
                  buffer: Buffer.from(arrBuf),
                  contentType: ossRes.headers.get("content-type") ?? guessImageContentType(safePath),
                };
              }
            }
            if (ossRes.status === 404 || ossRes.status === 403) {
              ossTransientError = false;
              break;
            }
            ossTransientError = true;
          } catch {
            ossTransientError = true;
          }
        }
      }

      return null;
    },
    { forceRefresh },
  );

  if (!cached) {
    if (!cfg && !localRoot) {
      return NextResponse.json(
        { ok: false, error: "未配置本机媒体目录或阿里云 OSS 凭据" },
        { status: 503, headers: { "Cache-Control": "no-store" } },
      );
    }
    if (ossTransientError) {
      return NextResponse.json(
        { ok: false, error: "上游 OSS 拉取超时或暂时不可用，请重试" },
        { status: 502, headers: { "Cache-Control": "no-store" } },
      );
    }
    return NextResponse.json(
      { ok: false, error: "图片不存在或暂时无法获取" },
      { status: 404, headers: { "Cache-Control": "public, max-age=60" } },
    );
  }

  const cacheHeader =
    cached.layer === "memory-hit"
      ? "memory-hit"
      : cached.layer === "disk-hit"
        ? "disk-hit"
        : "origin-fetch";

  const ifNoneMatch = (request.headers.get("if-none-match") ?? "").trim();
  if (ifNoneMatch && ifNoneMatch === cached.entry.etag) {
    return new NextResponse(null, {
      status: 304,
      headers: {
        ETag: cached.entry.etag,
        "Cache-Control": "public, max-age=86400, stale-while-revalidate=604800",
        "X-ARTFCT-Image-Cache": `${cacheHeader};304`,
      },
    });
  }

  return new NextResponse(new Uint8Array(cached.entry.buffer), {
    status: 200,
    headers: {
      "Content-Type": cached.entry.contentType,
      "Content-Length": String(cached.entry.size),
      ETag: cached.entry.etag,
      "Cache-Control": "public, max-age=86400, stale-while-revalidate=604800",
      "X-ARTFCT-Image-Cache": cacheHeader,
    },
  });
}
