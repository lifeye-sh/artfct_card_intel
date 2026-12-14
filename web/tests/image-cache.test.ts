import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  getImageCacheStats,
  getOrFetchCachedImage,
  invalidateCachedImage,
  putCachedImage,
} from "../src/lib/image-cache";

describe("card-intel multi-tier image cache", () => {
  let tmpDir = "";
  let prevDir: string | undefined;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "card-intel-img-cache-"));
    prevDir = process.env.CARD_INTEL_MEDIA_CACHE_DIR;
    process.env.CARD_INTEL_MEDIA_CACHE_DIR = tmpDir;
  });

  afterEach(async () => {
    if (prevDir === undefined) delete process.env.CARD_INTEL_MEDIA_CACHE_DIR;
    else process.env.CARD_INTEL_MEDIA_CACHE_DIR = prevDir;
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it("caches origin -> RAM LRU -> disk hit and invalidates cleanly on overwrite", async () => {
    const key = "cards/ptcg/jp/test/card-001.webp";
    const v1 = Buffer.from("RIFF....WEBPVP8 v1-data");
    const v2 = Buffer.from("RIFF....WEBPVP8 v2-updated-data");
    let fetches = 0;

    // 1. Concurrent cold fetch deduplicates to 1 origin call
    const [a, b] = await Promise.all([
      getOrFetchCachedImage(key, async () => {
        fetches += 1;
        await new Promise((r) => setTimeout(r, 20));
        return { buffer: v1, contentType: "image/webp" };
      }),
      getOrFetchCachedImage(key, async () => {
        fetches += 1;
        return { buffer: v1, contentType: "image/webp" };
      }),
    ]);
    expect(fetches).toBe(1);
    expect(a?.layer).toBe("origin-fetch");
    expect(b?.entry.etag).toBe(a?.entry.etag);

    // 2. Subsequent read hits RAM LRU
    const memHit = await getOrFetchCachedImage(key, async () => {
      fetches += 1;
      return null;
    });
    expect(fetches).toBe(1);
    expect(memHit?.layer).toBe("memory-hit");

    // 3. Clearing RAM only -> hits persistent disk cache
    const g = globalThis as unknown as { __cardIntelImageCache?: { memory: Map<string, unknown>; memoryBytes: number } };
    g.__cardIntelImageCache?.memory.clear();
    if (g.__cardIntelImageCache) g.__cardIntelImageCache.memoryBytes = 0;

    const diskHit = await getOrFetchCachedImage(key, async () => {
      fetches += 1;
      return null;
    });
    expect(fetches).toBe(1);
    expect(diskHit?.layer).toBe("disk-hit");
    expect(diskHit?.entry.buffer.equals(v1)).toBe(true);

    // 4. Admin overwrite warms cache immediately with new ETag
    const put = await putCachedImage(key, v2, "image/webp");
    expect(put?.etag).not.toBe(a?.entry.etag);
    const updatedHit = await getOrFetchCachedImage(key, async () => null);
    expect(updatedHit?.layer).toBe("memory-hit");
    expect(updatedHit?.entry.buffer.equals(v2)).toBe(true);

    // 5. Explicit invalidation removes both RAM and disk file
    await invalidateCachedImage(key);
    const afterEvict = await getOrFetchCachedImage(key, async () => null);
    expect(afterEvict).toBeNull();
    expect(getImageCacheStats().diskDir).toBe(tmpDir);
  });
});
