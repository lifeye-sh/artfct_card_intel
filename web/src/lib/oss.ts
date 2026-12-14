import "server-only";
import crypto from "node:crypto";
import sharp from "sharp";
import { sanitizeMediaRelativePath } from "./catalog-v1-core";
import { putCachedImage } from "./image-cache";
import { getEffectiveSettingSync } from "./integration-settings";

export interface OssConfig {
  bucket: string;
  region: string;
  endpoint: string;
  keyPrefix: string;
  accessKeyId: string;
  accessKeySecret: string;
}

export function getOssConfig(): OssConfig | null {
  const bucket = getEffectiveSettingSync("ALIYUN_OSS_BUCKET");
  const region = getEffectiveSettingSync("ALIYUN_OSS_REGION").replace(/^oss-/i, "");
  const endpoint = getEffectiveSettingSync("ALIYUN_OSS_ENDPOINT")
    .replace(/^https?:\/\//i, "")
    .replace(/\/+$/, "");
  const keyPrefix = (getEffectiveSettingSync("ALIYUN_OSS_KEY_PREFIX") || "media_cache")
    .replace(/^\/+|\/+$/g, "");
  const accessKeyId = getEffectiveSettingSync("ALIYUN_OSS_ACCESS_KEY_ID");
  const accessKeySecret = getEffectiveSettingSync("ALIYUN_OSS_ACCESS_KEY_SECRET");
  if (!bucket || !region || !endpoint || !accessKeyId || !accessKeySecret) {
    return null;
  }
  return { bucket, region, endpoint, keyPrefix, accessKeyId, accessKeySecret };
}

function hmacSha256(key: Buffer | string, msg: string): Buffer {
  return crypto.createHmac("sha256", key).update(msg, "utf8").digest();
}

function sha256Hex(payload: Buffer | string): string {
  return crypto.createHash("sha256").update(payload).digest("hex");
}

function rfc3986Encode(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function encodeOssPath(objectKey: string): string {
  return objectKey
    .split("/")
    .map((seg) => rfc3986Encode(seg))
    .join("/");
}

export function buildFullOssObjectKey(cfg: OssConfig, relativePath: string): string {
  const safe = sanitizeMediaRelativePath(relativePath);
  if (!safe) {
    throw new Error("非法的相对媒体路径");
  }
  return cfg.keyPrefix ? `${cfg.keyPrefix}/${safe}` : safe;
}

function buildOssV4SignedHeaders(params: {
  cfg: OssConfig;
  method: "GET" | "HEAD" | "PUT";
  objectKey: string;
  extraHeaders?: Record<string, string>;
  now?: Date;
}): { url: string; headers: Record<string, string> } {
  const now = params.now ?? new Date();
  const isoDate = now.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  const dateStamp = isoDate.slice(0, 8);
  const host = `${params.cfg.bucket}.${params.cfg.endpoint}`;
  const encodedKey = encodeOssPath(params.objectKey);

  const lowerHeaders: Record<string, string> = {
    host,
    "x-oss-content-sha256": "UNSIGNED-PAYLOAD",
    "x-oss-date": isoDate,
  };
  for (const [k, v] of Object.entries(params.extraHeaders ?? {})) {
    lowerHeaders[k.toLowerCase()] = v.trim();
  }

  const sortedKeys = Object.keys(lowerHeaders).sort();
  const canonicalHeaders = sortedKeys.map((k) => `${k}:${lowerHeaders[k]}\n`).join("");
  const additionalKeys = sortedKeys.filter(
    (k) => !k.startsWith("x-oss-") && k !== "content-type" && k !== "content-md5",
  );
  const additionalHeaders = additionalKeys.join(";");
  const canonicalUri = `/${rfc3986Encode(params.cfg.bucket)}/${encodedKey}`;
  const canonicalRequest = [
    params.method,
    canonicalUri,
    "",
    canonicalHeaders,
    additionalHeaders,
    "UNSIGNED-PAYLOAD",
  ].join("\n");

  const scope = `${dateStamp}/${params.cfg.region}/oss/aliyun_v4_request`;
  const stringToSign = [
    "OSS4-HMAC-SHA256",
    isoDate,
    scope,
    sha256Hex(canonicalRequest),
  ].join("\n");

  const kDate = hmacSha256(`aliyun_v4${params.cfg.accessKeySecret}`, dateStamp);
  const kRegion = hmacSha256(kDate, params.cfg.region);
  const kService = hmacSha256(kRegion, "oss");
  const kSigning = hmacSha256(kService, "aliyun_v4_request");
  const signature = hmacSha256(kSigning, stringToSign).toString("hex");

  const authorization = additionalHeaders
    ? `OSS4-HMAC-SHA256 Credential=${params.cfg.accessKeyId}/${scope}, AdditionalHeaders=${additionalHeaders}, Signature=${signature}`
    : `OSS4-HMAC-SHA256 Credential=${params.cfg.accessKeyId}/${scope}, Signature=${signature}`;

  const outHeaders: Record<string, string> = {
    Authorization: authorization,
    "x-oss-content-sha256": "UNSIGNED-PAYLOAD",
    "x-oss-date": isoDate,
  };
  for (const [k, v] of Object.entries(params.extraHeaders ?? {})) {
    outHeaders[k] = v;
  }

  return {
    url: `https://${host}/${encodedKey}`,
    headers: outHeaders,
  };
}

export function buildOssPresignedGetUrl(
  cfg: OssConfig,
  relativePath: string,
  expiresSec = 600,
): string {
  const objectKey = buildFullOssObjectKey(cfg, relativePath);
  const now = new Date();
  const isoDate = now.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  const dateStamp = isoDate.slice(0, 8);
  const host = `${cfg.bucket}.${cfg.endpoint}`;
  const encodedKey = encodeOssPath(objectKey);
  const scope = `${dateStamp}/${cfg.region}/oss/aliyun_v4_request`;

  const queryParams: Record<string, string> = {
    "x-oss-additional-headers": "host",
    "x-oss-credential": `${cfg.accessKeyId}/${scope}`,
    "x-oss-date": isoDate,
    "x-oss-expires": String(expiresSec),
    "x-oss-signature-version": "OSS4-HMAC-SHA256",
  };
  const canonicalQuery = Object.keys(queryParams)
    .sort()
    .map((k) => `${rfc3986Encode(k)}=${rfc3986Encode(queryParams[k])}`)
    .join("&");

  const canonicalRequest = [
    "GET",
    `/${rfc3986Encode(cfg.bucket)}/${encodedKey}`,
    canonicalQuery,
    `host:${host}\n`,
    "host",
    "UNSIGNED-PAYLOAD",
  ].join("\n");

  const stringToSign = [
    "OSS4-HMAC-SHA256",
    isoDate,
    scope,
    sha256Hex(canonicalRequest),
  ].join("\n");

  const kDate = hmacSha256(`aliyun_v4${cfg.accessKeySecret}`, dateStamp);
  const kRegion = hmacSha256(kDate, cfg.region);
  const kService = hmacSha256(kRegion, "oss");
  const kSigning = hmacSha256(kService, "aliyun_v4_request");
  const signature = hmacSha256(kSigning, stringToSign).toString("hex");

  return `https://${host}/${encodedKey}?${canonicalQuery}&x-oss-signature=${signature}`;
}

export async function convertImageToCanonicalWebp(
  inputBuffer: Buffer,
  targetKind: "card" | "set_cover" | "set_symbol",
): Promise<{ buffer: Buffer; width: number; height: number; bytes: number }> {
  const maxDim = targetKind === "set_symbol" ? 512 : targetKind === "set_cover" ? 1200 : 1400;
  const transformed = await sharp(inputBuffer)
    .rotate()
    .resize({ width: maxDim, height: maxDim, fit: "inside", withoutEnlargement: true })
    .webp({ quality: 86, effort: 4 })
    .toBuffer({ resolveWithObject: true });

  return {
    buffer: transformed.data,
    width: transformed.info.width,
    height: transformed.info.height,
    bytes: transformed.info.size,
  };
}

export async function uploadWebpToOssWithArchive(params: {
  relativePath: string;
  inputBuffer: Buffer;
  targetKind: "card" | "set_cover" | "set_symbol";
  archiveExisting?: boolean;
}): Promise<{
  relativePath: string;
  archivedPath: string | null;
  width: number;
  height: number;
  bytes: number;
}> {
  const cfg = getOssConfig();
  if (!cfg) {
    throw new Error("未配置阿里云 OSS 环境变量（ALIYUN_OSS_*），无法上传图片");
  }
  const safeRel = sanitizeMediaRelativePath(params.relativePath);
  if (!safeRel) {
    throw new Error("目标 OSS 路径不合法");
  }
  const fullKey = buildFullOssObjectKey(cfg, safeRel);
  const webp = await convertImageToCanonicalWebp(params.inputBuffer, params.targetKind);

  let archivedPath: string | null = null;
  if (params.archiveExisting !== false) {
    const headReq = buildOssV4SignedHeaders({ cfg, method: "HEAD", objectKey: fullKey });
    const headRes = await fetch(headReq.url, { method: "HEAD", headers: headReq.headers }).catch(() => null);
    if (headRes && headRes.ok) {
      const ts = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
      const archiveRel = `_archive/${ts}/${safeRel}`;
      const archiveKey = buildFullOssObjectKey(cfg, archiveRel);
      const copyReq = buildOssV4SignedHeaders({
        cfg,
        method: "PUT",
        objectKey: archiveKey,
        extraHeaders: {
          "x-oss-copy-source": `/${cfg.bucket}/${encodeOssPath(fullKey)}`,
        },
      });
      const copyRes = await fetch(copyReq.url, { method: "PUT", headers: copyReq.headers });
      if (copyRes.ok) {
        archivedPath = archiveRel;
      }
    }
  }

  const putReq = buildOssV4SignedHeaders({
    cfg,
    method: "PUT",
    objectKey: fullKey,
    extraHeaders: {
      "Content-Type": "image/webp",
      "Cache-Control": "public, max-age=86400",
    },
  });
  const putRes = await fetch(putReq.url, {
    method: "PUT",
    headers: putReq.headers,
    body: new Uint8Array(webp.buffer),
  });
  if (!putRes.ok) {
    const errText = await putRes.text().catch(() => "");
    throw new Error(`阿里云 OSS 上传失败 (HTTP ${putRes.status}): ${errText.slice(0, 180)}`);
  }

  // Immediately warm RAM + disk cache with the newly uploaded WebP for instant WYSIWYG display
  await putCachedImage(safeRel, webp.buffer, "image/webp");

  return {
    relativePath: safeRel,
    archivedPath,
    width: webp.width,
    height: webp.height,
    bytes: webp.bytes,
  };
}
