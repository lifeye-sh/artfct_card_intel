import { NextResponse } from "next/server";
import { z } from "zod";
import { getCurrentAdminSession } from "@/lib/auth";
import { dbQuery, formatDbErrorMessage } from "@/lib/db";
import { createAndLaunchMigrationJob } from "@/lib/migration-runner";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const session = await getCurrentAdminSession();
  if (!session) return NextResponse.json({ ok: false, error: "未登录" }, { status: 401 });
  const { searchParams } = new URL(request.url);
  const limit = Math.min(Math.max(Number(searchParams.get("limit") ?? 20), 1), 100);
  const offset = Math.max(Number(searchParams.get("offset") ?? 0), 0);

  try {
    const [countRes, res] = await Promise.all([
      dbQuery<{ cnt: string }>(`SELECT COUNT(*) AS cnt FROM admin_ops.import_jobs`),
      dbQuery(
        `
        SELECT job_id::text, mode, source_type, source_path, oss_enabled,
               force_override_locked, status, preflight_json, diff_summary_json,
               progress_json, log_tail, verification_json, error_message,
               created_by, created_at::text, finished_at::text
        FROM admin_ops.import_jobs
        ORDER BY created_at DESC
        LIMIT $1 OFFSET $2
        `,
        [limit, offset],
      ),
    ]);
    return NextResponse.json(
      {
        ok: true,
        total: Number(countRes.rows[0]?.cnt ?? 0),
        defaults: {
          dataDir: process.env.CARD_INTEL_DEFAULT_DATA_DIR ?? "",
          slangJson: process.env.CARD_INTEL_DEFAULT_SLANG_JSON ?? "",
        },
        items: res.rows,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return NextResponse.json({ ok: false, error: formatDbErrorMessage(error), total: 0, items: [] }, { status: 500 });
  }
}

const StartJobSchema = z.object({
  mode: z.enum(["dry-run", "full", "incremental-preview", "incremental-apply"]),
  dataDir: z.string().min(1, "请填写 SQLite handoff 目录路径"),
  slangJsonPath: z.string().optional(),
  ossEnabled: z.boolean().default(false),
  forceOverrideLocked: z.boolean().default(false),
  truncateFirst: z.boolean().default(false),
});

export async function POST(request: Request) {
  const session = await getCurrentAdminSession();
  if (!session) return NextResponse.json({ ok: false, error: "未登录" }, { status: 401 });

  const parsed = StartJobSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { ok: false, error: parsed.error.issues[0]?.message ?? "任务参数无效" },
      { status: 400 },
    );
  }

  try {
    const jobId = await createAndLaunchMigrationJob({
      actor: session.sub,
      mode: parsed.data.mode,
      sourceType: "path",
      dataDir: parsed.data.dataDir,
      slangJsonPath: parsed.data.slangJsonPath,
      ossEnabled: parsed.data.ossEnabled,
      forceOverrideLocked: parsed.data.forceOverrideLocked,
      truncateFirst: parsed.data.truncateFirst,
    });
    return NextResponse.json({ ok: true, jobId }, { status: 202 });
  } catch (error) {
    return NextResponse.json({ ok: false, error: formatDbErrorMessage(error) }, { status: 400 });
  }
}
