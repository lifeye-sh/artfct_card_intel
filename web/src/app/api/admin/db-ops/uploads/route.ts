import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { NextResponse } from "next/server";
import { requireAdminApiSession } from "@/lib/auth";
import { listLocalSelectableFiles, resolveDbOpsDir } from "@/lib/db-ops";

export const runtime = "nodejs";

const ALLOWED_EXTS = [".tar.gz", ".artfctdb.enc", ".csv", ".jsonl", ".ndjson"];
const CHUNK_SIZE_BYTES = 4 * 1024 * 1024; // 4 MiB per chunk (safe behind Nginx/Cloudflare/Next proxy)
const UPLOAD_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STALE_CHUNK_MS = 24 * 60 * 60 * 1000;

interface ChunkSessionMeta {
  uploadId: string;
  originalFilename: string;
  totalSize: number;
  receivedBytes: number;
  createdAt: string;
}

function sanitizeUploadFilename(raw: string): string {
  const base = path.basename(raw || "upload.bin").replace(/[^a-zA-Z0-9._-]/g, "_");
  return base || "upload.bin";
}

function isAllowedFilename(name: string): boolean {
  const low = name.toLowerCase();
  return ALLOWED_EXTS.some((ext) => low.endsWith(ext));
}

function parsePositiveIntHeader(raw: string | null): number | null {
  if (!raw) return null;
  const n = Number(raw.trim());
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < 0) return null;
  return n;
}

function cleanupStaleChunkSessions(chunksDir: string): void {
  try {
    const now = Date.now();
    for (const entry of fs.readdirSync(chunksDir)) {
      const fp = path.join(chunksDir, entry);
      try {
        const st = fs.statSync(fp);
        if (now - st.mtimeMs > STALE_CHUNK_MS) {
          fs.unlinkSync(fp);
        }
      } catch {
        // ignore concurrent cleanup
      }
    }
  } catch {
    // ignore
  }
}

async function computeFileSha256(filePath: string): Promise<string> {
  const hasher = crypto.createHash("sha256");
  const rs = fs.createReadStream(filePath);
  for await (const chunk of rs) {
    hasher.update(chunk as Buffer);
  }
  return hasher.digest("hex");
}

function removeQuietly(fp: string): void {
  try {
    if (fs.existsSync(fp)) fs.unlinkSync(fp);
  } catch {
    // ignore
  }
}

export async function GET() {
  const auth = await requireAdminApiSession();
  if (!auth.ok) return auth.response;

  try {
    const files = listLocalSelectableFiles();
    return NextResponse.json({ ok: true, files }, { status: 200, headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "读取服务器本地文件列表失败" },
      { status: 500 },
    );
  }
}

export async function POST(request: Request) {
  const auth = await requireAdminApiSession();
  if (!auth.ok) return auth.response;

  const uploadDir = path.join(resolveDbOpsDir(), "uploads");
  const chunksDir = path.join(uploadDir, ".chunks");
  fs.mkdirSync(uploadDir, { recursive: true });
  fs.mkdirSync(chunksDir, { recursive: true });

  const url = new URL(request.url);
  const chunkPhase = (url.searchParams.get("chunked") ?? "").trim().toLowerCase();

  try {
    // =========================================================================
    // Mode A: Resumable-friendly Chunked Streaming Upload (init / part / finish / abort)
    // =========================================================================
    if (chunkPhase === "init") {
      cleanupStaleChunkSessions(chunksDir);
      const body = (await request.json().catch(() => ({}))) as {
        filename?: string;
        totalSize?: number;
      };
      const filename = sanitizeUploadFilename(String(body.filename ?? ""));
      if (!isAllowedFilename(filename)) {
        return NextResponse.json(
          { ok: false, error: `不支持的文件后缀，仅允许：${ALLOWED_EXTS.join(" / ")}` },
          { status: 400 },
        );
      }
      const totalSize = Number(body.totalSize);
      if (!Number.isFinite(totalSize) || !Number.isInteger(totalSize) || totalSize <= 0) {
        return NextResponse.json({ ok: false, error: "无效的文件总大小 totalSize" }, { status: 400 });
      }
      const uploadId = crypto.randomUUID();
      const meta: ChunkSessionMeta = {
        uploadId,
        originalFilename: filename,
        totalSize,
        receivedBytes: 0,
        createdAt: new Date().toISOString(),
      };
      fs.writeFileSync(path.join(chunksDir, `${uploadId}.json`), JSON.stringify(meta), "utf8");
      fs.writeFileSync(path.join(chunksDir, `${uploadId}.part`), Buffer.alloc(0));
      return NextResponse.json(
        { ok: true, uploadId, chunkSize: CHUNK_SIZE_BYTES, totalSize, originalFilename: filename },
        { status: 200 },
      );
    }

    if (chunkPhase === "part") {
      const uploadId = (url.searchParams.get("uploadId") ?? "").trim();
      const offset = parsePositiveIntHeader(url.searchParams.get("offset"));
      if (!UPLOAD_ID_RE.test(uploadId) || offset === null) {
        return NextResponse.json({ ok: false, error: "无效的分片参数 uploadId / offset" }, { status: 400 });
      }
      const metaPath = path.join(chunksDir, `${uploadId}.json`);
      const partPath = path.join(chunksDir, `${uploadId}.part`);
      if (!fs.existsSync(metaPath) || !fs.existsSync(partPath)) {
        return NextResponse.json({ ok: false, error: "上传会话不存在或已过期，请重新上传" }, { status: 404 });
      }
      const meta = JSON.parse(fs.readFileSync(metaPath, "utf8")) as ChunkSessionMeta;
      const currentSize = fs.statSync(partPath).size;
      if (offset !== currentSize || offset !== meta.receivedBytes) {
        return NextResponse.json(
          {
            ok: false,
            error: `分片偏移不一致（期望 offset=${currentSize}，收到 ${offset}），请重新上传`,
          },
          { status: 409 },
        );
      }
      if (!request.body) {
        return NextResponse.json({ ok: false, error: "分片请求体为空" }, { status: 400 });
      }

      const expectedChunkSize =
        parsePositiveIntHeader(request.headers.get("x-expected-size")) ??
        parsePositiveIntHeader(request.headers.get("content-length"));

      let chunkWritten = 0;
      const nodeStream = Readable.fromWeb(request.body as unknown as Parameters<typeof Readable.fromWeb>[0]);
      const ws = fs.createWriteStream(partPath, { flags: "a" });
      nodeStream.on("data", (chunk: Buffer) => {
        chunkWritten += chunk.length;
      });
      await pipeline(nodeStream, ws);

      if (expectedChunkSize !== null && chunkWritten !== expectedChunkSize) {
        // Roll back partial append so session isn't silently corrupted
        fs.truncateSync(partPath, currentSize);
        return NextResponse.json(
          {
            ok: false,
            error: `分片传输不完整（期望 ${expectedChunkSize} 字节，实际接收 ${chunkWritten} 字节）`,
          },
          { status: 400 },
        );
      }

      meta.receivedBytes = currentSize + chunkWritten;
      if (meta.receivedBytes > meta.totalSize) {
        removeQuietly(partPath);
        removeQuietly(metaPath);
        return NextResponse.json(
          { ok: false, error: `上传字节数超出声明总大小（${meta.receivedBytes} > ${meta.totalSize}）` },
          { status: 400 },
        );
      }
      fs.writeFileSync(metaPath, JSON.stringify(meta), "utf8");
      return NextResponse.json(
        { ok: true, uploadId, receivedBytes: meta.receivedBytes, totalSize: meta.totalSize },
        { status: 200 },
      );
    }

    if (chunkPhase === "finish") {
      const body = (await request.json().catch(() => ({}))) as { uploadId?: string };
      const uploadId = String(body.uploadId ?? url.searchParams.get("uploadId") ?? "").trim();
      if (!UPLOAD_ID_RE.test(uploadId)) {
        return NextResponse.json({ ok: false, error: "无效的 uploadId" }, { status: 400 });
      }
      const metaPath = path.join(chunksDir, `${uploadId}.json`);
      const partPath = path.join(chunksDir, `${uploadId}.part`);
      if (!fs.existsSync(metaPath) || !fs.existsSync(partPath)) {
        return NextResponse.json({ ok: false, error: "上传会话不存在或已过期，请重新上传" }, { status: 404 });
      }
      const meta = JSON.parse(fs.readFileSync(metaPath, "utf8")) as ChunkSessionMeta;
      const actualSize = fs.statSync(partPath).size;
      if (actualSize !== meta.totalSize) {
        removeQuietly(partPath);
        removeQuietly(metaPath);
        return NextResponse.json(
          {
            ok: false,
            error: `上传文件不完整：声明大小 ${meta.totalSize} 字节，实际仅接收 ${actualSize} 字节，请重新上传`,
          },
          { status: 400 },
        );
      }

      const sha256 = await computeFileSha256(partPath);
      const stamp = new Date().toISOString().replace(/[-:T.Z]/g, "").slice(0, 14);
      const targetPath = path.join(uploadDir, `${stamp}_${meta.originalFilename}`);
      fs.renameSync(partPath, targetPath);
      removeQuietly(metaPath);

      return NextResponse.json(
        {
          ok: true,
          uploadPath: targetPath,
          filename: path.basename(targetPath),
          originalFilename: meta.originalFilename,
          sizeBytes: actualSize,
          sha256,
        },
        { status: 201 },
      );
    }

    if (chunkPhase === "abort") {
      const uploadId = (url.searchParams.get("uploadId") ?? "").trim();
      if (UPLOAD_ID_RE.test(uploadId)) {
        removeQuietly(path.join(chunksDir, `${uploadId}.part`));
        removeQuietly(path.join(chunksDir, `${uploadId}.json`));
      }
      return NextResponse.json({ ok: true }, { status: 200 });
    }

    // =========================================================================
    // Mode B: Single-Request Streaming / Multipart Upload (with strict size check)
    // =========================================================================
    const contentType = (request.headers.get("content-type") ?? "").toLowerCase();
    let filename = "";
    let targetPath = "";
    let sizeBytes = 0;
    const hasher = crypto.createHash("sha256");

    if (contentType.includes("multipart/form-data")) {
      const form = await request.formData();
      const file = form.get("file");
      if (!(file instanceof File)) {
        return NextResponse.json({ ok: false, error: "未接收到上传文件字段 file" }, { status: 400 });
      }
      filename = sanitizeUploadFilename(file.name);
      if (!isAllowedFilename(filename)) {
        return NextResponse.json(
          { ok: false, error: `不支持的文件后缀，仅允许：${ALLOWED_EXTS.join(" / ")}` },
          { status: 400 },
        );
      }
      const expectedSize = parsePositiveIntHeader(request.headers.get("x-expected-size")) ?? file.size;
      const stamp = new Date().toISOString().replace(/[-:T.Z]/g, "").slice(0, 14);
      targetPath = path.join(uploadDir, `${stamp}_${filename}`);
      const tmpPath = `${targetPath}.tmp`;
      try {
        const nodeStream = Readable.fromWeb(file.stream() as unknown as Parameters<typeof Readable.fromWeb>[0]);
        const ws = fs.createWriteStream(tmpPath);
        nodeStream.on("data", (chunk: Buffer) => {
          sizeBytes += chunk.length;
          hasher.update(chunk);
        });
        await pipeline(nodeStream, ws);
        if (expectedSize > 0 && sizeBytes !== expectedSize) {
          removeQuietly(tmpPath);
          return NextResponse.json(
            {
              ok: false,
              error: `上传文件不完整：期望 ${expectedSize} 字节，实际仅接收 ${sizeBytes} 字节，请重试`,
            },
            { status: 400 },
          );
        }
        fs.renameSync(tmpPath, targetPath);
      } catch (e) {
        removeQuietly(tmpPath);
        throw e;
      }
    } else {
      const hdrName = request.headers.get("x-file-name") || url.searchParams.get("filename") || "";
      filename = sanitizeUploadFilename(decodeURIComponent(hdrName));
      if (!isAllowedFilename(filename)) {
        return NextResponse.json(
          { ok: false, error: `不支持的文件后缀，仅允许：${ALLOWED_EXTS.join(" / ")}` },
          { status: 400 },
        );
      }
      if (!request.body) {
        return NextResponse.json({ ok: false, error: "请求体为空" }, { status: 400 });
      }
      const expectedSize =
        parsePositiveIntHeader(request.headers.get("x-expected-size")) ??
        parsePositiveIntHeader(request.headers.get("content-length"));

      const stamp = new Date().toISOString().replace(/[-:T.Z]/g, "").slice(0, 14);
      targetPath = path.join(uploadDir, `${stamp}_${filename}`);
      const tmpPath = `${targetPath}.tmp`;
      try {
        const nodeStream = Readable.fromWeb(request.body as unknown as Parameters<typeof Readable.fromWeb>[0]);
        const ws = fs.createWriteStream(tmpPath);
        nodeStream.on("data", (chunk: Buffer) => {
          sizeBytes += chunk.length;
          hasher.update(chunk);
        });
        await pipeline(nodeStream, ws);
        if (expectedSize !== null && expectedSize > 0 && sizeBytes !== expectedSize) {
          removeQuietly(tmpPath);
          return NextResponse.json(
            {
              ok: false,
              error: `上传文件不完整：期望 ${expectedSize} 字节，实际仅接收 ${sizeBytes} 字节（请检查代理体大小限制或重试）`,
            },
            { status: 400 },
          );
        }
        fs.renameSync(tmpPath, targetPath);
      } catch (e) {
        removeQuietly(tmpPath);
        throw e;
      }
    }

    const sha256 = hasher.digest("hex");
    return NextResponse.json(
      {
        ok: true,
        uploadPath: targetPath,
        filename: path.basename(targetPath),
        originalFilename: filename,
        sizeBytes,
        sha256,
      },
      { status: 201 },
    );
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "流式上传失败" },
      { status: 500 },
    );
  }
}
