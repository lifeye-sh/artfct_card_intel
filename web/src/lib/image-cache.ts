import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { sanitizeMediaRelativePath } from "./catalog-v1-core";

export type ImageCacheLayer = "memory-hit" | "disk-hit" | "origin-fetch";

export interface CachedImageEntry {
  buffer: Buffer;
  contentType: string;
  etag: string;
  size: number;
  storedAt: number;
}

export interface ImageCacheStats {
  memoryEntries: number;
  memoryBytes: number;
  memoryMaxBytes: number;
  diskDir: string;
  memoryHits: number;
  diskHits: number;
  originFetches: number;
  misses: number;
}

const DEFAULT_MEMORY_MAX_BYTES = 64 * 1024 * 1024; // 64 MB RAM LRU
const DEFAULT_MEMORY_MAX_ENTRIES = 1000;
const DEFAULT_MEMORY_TTL_MS = 30 * 60 * 1000; // 30 min
const DEFAULT_DISK_MAX_BYTES = 1024 * 1024 * 1024; // 1 GB persistent disk cache
const DEFAULT_DISK_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const PRUNE_INTERVAL_MS = 5 * 60 * 1000;

interface CacheRuntimeState {
  memory: Map<string, CachedImageEntry>;
  memoryBytes: number;
  inFlight: Map<string, Promise<{ entry: CachedImageEntry; layer: ImageCacheLayer } | null>>;
  lastPruneAt: number;
  writesSincePrune: number;
  stats: {
    memoryHits: number;
    diskHits: number;
    originFetches: number;
    misses: number;
  };
}

const globalForCache = globalThis as unknown as { __cardIntelImageCache?: CacheRuntimeState };

function getRuntime(): CacheRuntimeState {
  if (!globalForCache.__cardIntelImageCache) {
    globalForCache.__cardIntelImageCache = {
      memory: new Map(),
      memoryBytes: 0,
      inFlight: new Map(),
      lastPruneAt: 0,
      writesSincePrune: 0,
      stats: {
        memoryHits: 0,
        diskHits: 0,
        originFetches: 0,
        misses: 0,
      },
    };
  }
  return globalForCache.__cardIntelImageCache;
}

function getMemoryMaxBytes(): number {
  const mb = Number(process.env.CARD_INTEL_IMAGE_RAM_CACHE_MB ?? "");
  return Number.isFinite(mb) && mb > 0 ? Math.round(mb * 1024 * 1024) : DEFAULT_MEMORY_MAX_BYTES;
}

function getDiskMaxBytes(): number {
  const mb = Number(process.env.CARD_INTEL_MEDIA_CACHE_MAX_MB ?? "");
  return Number.isFinite(mb) && mb > 0 ? Math.round(mb * 1024 * 1024) : DEFAULT_DISK_MAX_BYTES;
}

function getDiskTtlMs(): number {
  const hours = Number(process.env.CARD_INTEL_MEDIA_CACHE_TTL_HOURS ?? "");
  return Number.isFinite(hours) && hours > 0 ? hours * 3600 * 1000 : DEFAULT_DISK_TTL_MS;
}

export function getDiskCacheRootDir(): string {
  const envDir = (process.env.CARD_INTEL_MEDIA_CACHE_DIR ?? "").trim();
  if (envDir) return path.resolve(envDir);
  return path.resolve(process.cwd(), "..", ".media-cache");
}

export function guessImageContentType(relPath: string): string {
  const ext = path.extname(relPath).toLowerCase();
  if (ext === ".webp") return "image/webp";
  if (ext === ".png") return "image/png";
  if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg";
  if (ext === ".avif") return "image/avif";
  return "application/octet-stream";
}

export function computeWeakEtag(buffer: Buffer): string {
  const hash = crypto.createHash("sha1").update(buffer).digest("hex").slice(0, 20);
  return `"${hash}-${buffer.byteLength}"`;
}

function resolveSafeDiskPath(relPath: string): string | null {
  const safe = sanitizeMediaRelativePath(relPath);
  if (!safe) return null;
  const root = getDiskCacheRootDir();
  const full = path.resolve(root, safe);
  if (!full.startsWith(root + path.sep)) return null;
  return full;
}

function putInMemory(key: string, entry: CachedImageEntry): void {
  const rt = getRuntime();
  const maxBytes = getMemoryMaxBytes();
  if (entry.size > maxBytes * 0.25) return; // Don't evict whole cache for a single giant file

  const existing = rt.memory.get(key);
  if (existing) {
    rt.memoryBytes -= existing.size;
    rt.memory.delete(key);
  }
  rt.memory.set(key, entry);
  rt.memoryBytes += entry.size;

  while (rt.memoryBytes > maxBytes || rt.memory.size > DEFAULT_MEMORY_MAX_ENTRIES) {
    const oldestKey = rt.memory.keys().next().value as string | undefined;
    if (!oldestKey) break;
    const evicted = rt.memory.get(oldestKey);
    rt.memory.delete(oldestKey);
    if (evicted) rt.memoryBytes = Math.max(0, rt.memoryBytes - evicted.size);
  }
}

function getFromMemory(key: string): CachedImageEntry | null {
  const rt = getRuntime();
  const found = rt.memory.get(key);
  if (!found) return null;
  if (Date.now() - found.storedAt > DEFAULT_MEMORY_TTL_MS) {
    rt.memory.delete(key);
    rt.memoryBytes = Math.max(0, rt.memoryBytes - found.size);
    return null;
  }
  // LRU touch
  rt.memory.delete(key);
  rt.memory.set(key, found);
  return found;
}

async function readFromDisk(relPath: string): Promise<CachedImageEntry | null> {
  const diskPath = resolveSafeDiskPath(relPath);
  if (!diskPath) return null;
  try {
    const stat = await fs.stat(diskPath);
    if (!stat.isFile() || stat.size === 0) return null;
    if (Date.now() - stat.mtimeMs > getDiskTtlMs()) {
      return null;
    }
    const buffer = await fs.readFile(diskPath);
    if (buffer.byteLength === 0) return null;
    return {
      buffer,
      contentType: guessImageContentType(relPath),
      etag: computeWeakEtag(buffer),
      size: buffer.byteLength,
      storedAt: Date.now(),
    };
  } catch {
    return null;
  }
}

async function collectFilesRecursive(
  dir: string,
  out: Array<{ filePath: string; size: number; mtimeMs: number }>,
): Promise<void> {
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const ent of entries) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      await collectFilesRecursive(full, out);
    } else if (ent.isFile() && !ent.name.includes(".tmp.")) {
      const st = await fs.stat(full).catch(() => null);
      if (st) out.push({ filePath: full, size: st.size, mtimeMs: st.mtimeMs });
    }
  }
}

async function maybePruneDiskCache(): Promise<void> {
  const rt = getRuntime();
  const now = Date.now();
  rt.writesSincePrune += 1;
  if (rt.writesSincePrune < 25 && now - rt.lastPruneAt < PRUNE_INTERVAL_MS) return;
  rt.lastPruneAt = now;
  rt.writesSincePrune = 0;

  const maxBytes = getDiskMaxBytes();
  const root = getDiskCacheRootDir();
  const files: Array<{ filePath: string; size: number; mtimeMs: number }> = [];
  await collectFilesRecursive(root, files);
  let totalBytes = files.reduce((acc, f) => acc + f.size, 0);
  if (totalBytes <= maxBytes) return;

  // Evict oldest files first until below 85% of cap
  const targetBytes = Math.floor(maxBytes * 0.85);
  files.sort((a, b) => a.mtimeMs - b.mtimeMs);
  for (const f of files) {
    if (totalBytes <= targetBytes) break;
    await fs.unlink(f.filePath).catch(() => undefined);
    totalBytes -= f.size;
  }
}

async function writeToDiskAtomic(relPath: string, buffer: Buffer): Promise<void> {
  const diskPath = resolveSafeDiskPath(relPath);
  if (!diskPath || buffer.byteLength === 0) return;
  try {
    await fs.mkdir(path.dirname(diskPath), { recursive: true });
    const tmpPath = `${diskPath}.tmp.${process.pid}.${Math.random().toString(36).slice(2, 8)}`;
    await fs.writeFile(tmpPath, buffer);
    try {
      await fs.rename(tmpPath, diskPath);
    } catch {
      await fs.unlink(tmpPath).catch(() => undefined);
    }
    void maybePruneDiskCache();
  } catch {
    // Disk cache write failure should never break image serving
  }
}

export async function putCachedImage(
  relPath: string,
  buffer: Buffer,
  contentType?: string,
): Promise<CachedImageEntry | null> {
  const safe = sanitizeMediaRelativePath(relPath);
  if (!safe || buffer.byteLength === 0) return null;
  const entry: CachedImageEntry = {
    buffer,
    contentType: contentType || guessImageContentType(safe),
    etag: computeWeakEtag(buffer),
    size: buffer.byteLength,
    storedAt: Date.now(),
  };
  putInMemory(safe, entry);
  await writeToDiskAtomic(safe, buffer);
  return entry;
}

export async function invalidateCachedImage(relPath: string): Promise<void> {
  const safe = sanitizeMediaRelativePath(relPath);
  if (!safe) return;
  const rt = getRuntime();
  const existing = rt.memory.get(safe);
  if (existing) {
    rt.memory.delete(safe);
    rt.memoryBytes = Math.max(0, rt.memoryBytes - existing.size);
  }
  const diskPath = resolveSafeDiskPath(safe);
  if (diskPath) {
    await fs.unlink(diskPath).catch(() => undefined);
  }
}

export async function getOrFetchCachedImage(
  relPath: string,
  originFetcher: () => Promise<{ buffer: Buffer; contentType?: string } | null>,
  options?: { forceRefresh?: boolean },
): Promise<{ entry: CachedImageEntry; layer: ImageCacheLayer } | null> {
  const safe = sanitizeMediaRelativePath(relPath);
  if (!safe) return null;
  const rt = getRuntime();

  if (!options?.forceRefresh) {
    // Tier 2: In-Memory LRU
    const mem = getFromMemory(safe);
    if (mem) {
      rt.stats.memoryHits += 1;
      return { entry: mem, layer: "memory-hit" };
    }
  }

  // Deduplicate concurrent fetches for the exact same relative path
  const inflightKey = options?.forceRefresh ? `${safe}::refresh` : safe;
  const existingPromise = rt.inFlight.get(inflightKey);
  if (existingPromise) {
    return existingPromise;
  }

  const task = (async (): Promise<{ entry: CachedImageEntry; layer: ImageCacheLayer } | null> => {
    if (!options?.forceRefresh) {
      // Tier 3: Persistent Local Disk Cache
      const disk = await readFromDisk(safe);
      if (disk) {
        putInMemory(safe, disk);
        rt.stats.diskHits += 1;
        return { entry: disk, layer: "disk-hit" };
      }
    }

    // Tier 4: Origin Fetch (Aliyun OSS / Local Media Dir)
    const fetched = await originFetcher();
    if (!fetched || fetched.buffer.byteLength === 0) {
      rt.stats.misses += 1;
      return null;
    }
    const entry = await putCachedImage(safe, fetched.buffer, fetched.contentType);
    if (!entry) {
      rt.stats.misses += 1;
      return null;
    }
    rt.stats.originFetches += 1;
    return { entry, layer: "origin-fetch" };
  })();

  rt.inFlight.set(inflightKey, task);
  try {
    return await task;
  } finally {
    rt.inFlight.delete(inflightKey);
  }
}

export function getImageCacheStats(): ImageCacheStats {
  const rt = getRuntime();
  return {
    memoryEntries: rt.memory.size,
    memoryBytes: rt.memoryBytes,
    memoryMaxBytes: getMemoryMaxBytes(),
    diskDir: getDiskCacheRootDir(),
    ...rt.stats,
  };
}
