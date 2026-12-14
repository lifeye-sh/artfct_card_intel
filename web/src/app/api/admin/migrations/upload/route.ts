import { NextResponse } from "next/server";
import { getCurrentAdminSession } from "@/lib/auth";
import { formatDbErrorMessage } from "@/lib/db";
import {
  createAndLaunchMigrationJob,
  stageUploadedZipOrSqlite,
  type ImportJobMode,
} from "@/lib/migration-runner";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const session = await getCurrentAdminSession();
  if (!session) return NextResponse.json({ ok: false, error: "未登录" }, { status: 401 });

  try {
    const form = await request.formData();
    const file = form.get("file");
    const modeRaw = String(form.get("mode") ?? "incremental-preview");
    const mode: ImportJobMode =
      modeRaw === "dry-run" || modeRaw === "incremental-preview" ? modeRaw : "incremental-preview";
    const ossEnabled = String(form.get("ossEnabled") ?? "0") === "1";

    if (!(file instanceof File) || file.size === 0) {
      return NextResponse.json({ ok: false, error: "请选择有效的 SQLite handoff ZIP 压缩包" }, { status: 400 });
    }

    const staged = await stageUploadedZipOrSqlite(file);
    const jobId = await createAndLaunchMigrationJob({
      actor: session.sub,
      mode,
      sourceType: "upload",
      dataDir: staged.resolvedDataDir,
      ossEnabled,
    });
    return NextResponse.json({ ok: true, jobId, resolvedDataDir: staged.resolvedDataDir }, { status: 202 });
  } catch (error) {
    return NextResponse.json({ ok: false, error: formatDbErrorMessage(error) }, { status: 400 });
  }
}
