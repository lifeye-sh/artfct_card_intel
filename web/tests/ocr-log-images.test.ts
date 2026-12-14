import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { readOcrLogImage, saveOcrLogImages } from "../src/lib/ocr-log-images";

describe("ocr log input images archive", () => {
  let tmpDir = "";
  let prevDir: string | undefined;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "card-intel-ocr-imgs-"));
    prevDir = process.env.CARD_INTEL_OCR_IMAGES_DIR;
    process.env.CARD_INTEL_OCR_IMAGES_DIR = tmpDir;
  });

  afterEach(async () => {
    if (prevDir === undefined) delete process.env.CARD_INTEL_OCR_IMAGES_DIR;
    else process.env.CARD_INTEL_OCR_IMAGES_DIR = prevDir;
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it("compresses front and back images to WebP, persists them, and reads them safely", async () => {
    const pngBuf = await sharp({
      create: { width: 1200, height: 1600, channels: 3, background: { r: 185, g: 138, b: 47 } },
    })
      .png()
      .toBuffer();
    const b64 = pngBuf.toString("base64");
    const recId = crypto.randomUUID();

    const saved = await saveOcrLogImages(
      recId,
      { mimeType: "image/png", data: b64, raw: `data:image/png;base64,${b64}` },
      { mimeType: "image/png", data: b64, raw: `data:image/png;base64,${b64}` },
    );

    expect(saved?.front).toBeTruthy();
    expect(saved?.back).toBeTruthy();
    expect(saved?.front?.mimeType).toBe("image/webp");
    // Resized inside 960x960
    expect(saved?.front?.height).toBe(960);
    expect(saved?.front?.width).toBe(720);

    const loadedFront = await readOcrLogImage(saved!.front!.relativePath);
    expect(loadedFront?.mimeType).toBe("image/webp");
    expect(loadedFront?.buffer.byteLength).toBeGreaterThan(100);

    const loadedBack = await readOcrLogImage(saved!.back!.relativePath);
    expect(loadedBack?.mimeType).toBe("image/webp");
    expect(loadedBack?.buffer.byteLength).toBeGreaterThan(100);
  });

  it("blocks path traversal and malformed relative paths", async () => {
    expect(await readOcrLogImage("../.env.local")).toBeNull();
    expect(await readOcrLogImage("2026-12/../../secret.txt")).toBeNull();
    expect(await readOcrLogImage("2026-12/not-a-uuid-front.webp")).toBeNull();
  });
});
