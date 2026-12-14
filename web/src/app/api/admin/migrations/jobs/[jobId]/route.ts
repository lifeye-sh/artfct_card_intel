import { NextResponse } from "next/server";
import { getCurrentAdminSession } from "@/lib/auth";
import { dbQuery, formatDbErrorMessage } from "@/lib/db";
import { createAndLaunchMigrationJob } from "@/lib/migration-runner";

export const runtime = "nodejs";

export async function GET(
  _request: Request,
  context: { params: Promise<{ jobId: string }> },
) {
  const session = await getCurrentAdminSession();
  if (!session) return NextResponse.json({ ok: false, error: "未登录" }, { status: 401 });
  const { jobId } = await context.params;

  try {
    const res = await dbQuery(
      `
      SELECT job_id::text, mode, source_type, source_path, oss_enabled,
             force_override_locked, status, preflight_json, diff_summary_json,
             progress_json, log_tail, verification_json, error_message,
             created_by, created_at::text, finished_at::text
      FROM admin_ops.import_jobs
      WHERE job_id = $1::uuid
      `,
      [jobId],
    );
    if (res.rowCount === 0) {
      return NextResponse.json({ ok: false, error: "未找到该迁移任务" }, { status: 404 });
    }
    return NextResponse.json({ ok: true, job: res.rows[0] }, { status: 200, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json({ ok: false, error: formatDbErrorMessage(error) }, { status: 400 });
  }
}

export async function POST(
  request: Request,
  context: { params: Promise<{ jobId: string }> },
) {
  const session = await getCurrentAdminSession();
  if (!session) return NextResponse.json({ ok: false, error: "未登录" }, { status: 401 });
  const { jobId } = await context.params;
  const body = (await request.json().catch(() => ({}))) as {
    applyMode?: "full" | "incremental-apply";
    forceOverrideLocked?: boolean;
    truncateFirst?: boolean;
    slangJsonPath?: string;
  };

  try {
    const srcRes = await dbQuery<{ source_type: "path" | "upload"; source_path: string; oss_enabled: boolean }>(
      `SELECT source_type, source_path, oss_enabled FROM admin_ops.import_jobs WHERE job_id = $1::uuid`,
      [jobId],
    );
    const src = srcRes.rows[0];
    if (!src) return NextResponse.json({ ok: false, error: "未找到预检任务" }, { status: 404 });

    const applyJobId = await createAndLaunchMigrationJob({
      actor: session.sub,
      mode: body.applyMode ?? "incremental-apply",
      sourceType: src.source_type,
      dataDir: src.source_path,
      slangJsonPath: body.slangJsonPath,
      ossEnabled: src.oss_enabled,
      forceOverrideLocked: Boolean(body.forceOverrideLocked),
      truncateFirst: Boolean(body.truncateFirst),
    });
    return NextResponse.json({ ok: true, jobId: applyJobId }, { status: 202 });
  } catch (error) {
    return NextResponse.json({ ok: false, error: formatDbErrorMessage(error) }, { status: 400 });
  }
}
