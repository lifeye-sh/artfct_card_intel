import "server-only";
import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import type { ParsedImageDataUrl } from "./ocr-recognize-core";

export interface OcrLogImageMeta {
  relativePath: string;
  mimeType: string;
  width: number | null;
  height: number | null;
  sizeBytes: number;
  originalMimeType: string;
}

export interface OcrLogInputImages {
  front?: OcrLogImageMeta;
  back?: OcrLogImageMeta;
}

const SAFE_REL_PATH_RE =
  /^\d{4}-\d{2}\/[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}-(front|back)\.(webp|png|jpe?g)$/i;

export function getOcrLogImagesRootDir(): string {
  const envDir = (process.env.CARD_INTEL_OCR_IMAGES_DIR ?? "").trim();
  if (envDir) return path.resolve(/*turbopackIgnore: true*/ envDir);
  return path.resolve(/*turbopackIgnore: true*/ process.cwd(), "..", ".ocr-log-images");
}

function resolveSafeImagePath(relativePath: string): string | null {
  const normalized = relativePath.replace(/\\/g, "/").trim();
  if (!SAFE_REL_PATH_RE.test(normalized)) return null;
  const root = getOcrLogImagesRootDir();
  const full = path.resolve(root, normalized);
  if (!full.startsWith(root + path.sep)) return null;
  return full;
}

function guessMimeFromExt(relPath: string): string {
  const ext = path.extname(relPath).toLowerCase();
  if (ext === ".webp") return "image/webp";
  if (ext === ".png") return "image/png";
  if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg";
  return "application/octet-stream";
}

function extFromMime(mimeType: string): string {
  const lower = mimeType.toLowerCase();
  if (lower.includes("png")) return "png";
  if (lower.includes("webp")) return "webp";
  return "jpg";
}

async function saveSingleSide(
  recognitionId: string,
  side: "front" | "back",
  part: ParsedImageDataUrl,
  ymFolder: string,
): Promise<OcrLogImageMeta | null> {
  try {
    const rawBuf = Buffer.from(part.data, "base64");
    if (rawBuf.byteLength === 0) return null;

    const root = getOcrLogImagesRootDir();
    const targetDir = path.resolve(root, ymFolder);
    await fs.mkdir(targetDir, { recursive: true });

    try {
      const converted = await sharp(rawBuf, { failOn: "none" })
        .rotate()
        .resize(960, 960, { fit: "inside", withoutEnlargement: true })
        .webp({ quality: 82 })
        .toBuffer({ resolveWithObject: true });

      const relPath = `${ymFolder}/${recognitionId}-${side}.webp`;
      const absPath = resolveSafeImagePath(relPath);
      if (!absPath) return null;
      await fs.writeFile(absPath, converted.data);
      return {
        relativePath: relPath,
        mimeType: "image/webp",
        width: converted.info.width ?? null,
        height: converted.info.height ?? null,
        sizeBytes: converted.data.byteLength,
        originalMimeType: part.mimeType,
      };
    } catch {
      // Fallback: persist original bytes if sharp fails to decode an unusual image header
      const ext = extFromMime(part.mimeType);
      const relPath = `${ymFolder}/${recognitionId}-${side}.${ext}`;
      const absPath = resolveSafeImagePath(relPath);
      if (!absPath) return null;
      await fs.writeFile(absPath, rawBuf);
      return {
        relativePath: relPath,
        mimeType: guessMimeFromExt(relPath),
        width: null,
        height: null,
        sizeBytes: rawBuf.byteLength,
        originalMimeType: part.mimeType,
      };
    }
  } catch (err) {
    console.warn(`[card-intel/ocr] failed to archive ${side} image for ${recognitionId}:`, err);
    return null;
  }
}

export async function saveOcrLogImages(
  recognitionId: string,
  frontPart: ParsedImageDataUrl | null,
  backPart: ParsedImageDataUrl | null,
): Promise<OcrLogInputImages | null> {
  if (!frontPart && !backPart) return null;
  const now = new Date();
  const ymFolder = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;

  const [front, back] = await Promise.all([
    frontPart ? saveSingleSide(recognitionId, "front", frontPart, ymFolder) : Promise.resolve(null),
    backPart ? saveSingleSide(recognitionId, "back", backPart, ymFolder) : Promise.resolve(null),
  ]);

  if (!front && !back) return null;
  const result: OcrLogInputImages = {};
  if (front) result.front = front;
  if (back) result.back = back;
  return result;
}

export async function readOcrLogImage(
  relativePath: string,
): Promise<{ buffer: Buffer; mimeType: string } | null> {
  const absPath = resolveSafeImagePath(relativePath);
  if (!absPath) return null;
  try {
    const buffer = await fs.readFile(absPath);
    return { buffer, mimeType: guessMimeFromExt(absPath) };
  } catch {
    return null;
  }
}
