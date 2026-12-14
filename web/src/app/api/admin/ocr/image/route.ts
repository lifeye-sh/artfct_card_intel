import { NextResponse } from "next/server";
import { getCurrentAdminSession } from "@/lib/auth";
import { dbQuery } from "@/lib/db";
import { readOcrLogImage } from "@/lib/ocr-log-images";

export const runtime = "nodejs";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function GET(request: Request) {
  const session = await getCurrentAdminSession();
  if (!session) {
    return NextResponse.json({ ok: false, error: "未登录" }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const id = (searchParams.get("id") ?? "").trim();
  const side = (searchParams.get("side") ?? "front").trim().toLowerCase();

  if (!UUID_RE.test(id) || (side !== "front" && side !== "back")) {
    return NextResponse.json({ ok: false, error: "无效的图片查询参数" }, { status: 400 });
  }

  try {
    const res = await dbQuery<{ rel_path: string | null }>(
      `
      SELECT fallback_chain_used -> 'inputImages' -> $2 ->> 'relativePath' AS rel_path
      FROM ocr_ops.ocr_recognition_logs
      WHERE recognition_id = $1::uuid
      LIMIT 1
      `,
      [id, side],
    );
    const relPath = res.rows[0]?.rel_path;
    if (!relPath) {
      return NextResponse.json({ ok: false, error: "该识别记录未留存图片" }, { status: 404 });
    }

    const loaded = await readOcrLogImage(relPath);
    if (!loaded) {
      return NextResponse.json({ ok: false, error: "图片文件不存在或已清理" }, { status: 404 });
    }

    return new NextResponse(new Uint8Array(loaded.buffer), {
      status: 200,
      headers: {
        "Content-Type": loaded.mimeType,
        "Content-Length": String(loaded.buffer.byteLength),
        "Cache-Control": "private, max-age=3600",
      },
    });
  } catch {
    return NextResponse.json({ ok: false, error: "读取识别图片失败" }, { status: 500 });
  }
}
