import { NextResponse } from "next/server";
import { requireAdminApiSession } from "@/lib/auth";
import { dbQuery } from "@/lib/db";
import {
  assertPathInsideDbOps,
  DB_OPS_JOB_TYPES,
  enqueueDbOpsJob,
  resolveTargetDbName,
  scrubJobRow,
  type DbOpsJobType,
} from "@/lib/db-ops";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const auth = await requireAdminApiSession();
  if (!auth.ok) return auth.response;

  try {
    const url = new URL(request.url);
    const jobType = (url.searchParams.get("job_type") ?? "").trim();
    const status = (url.searchParams.get("status") ?? "").trim();
    const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit") ?? 30) || 30));
    const offset = Math.max(0, Number(url.searchParams.get("offset") ?? 0) || 0);

    const conds: string[] = [];
    const params: unknown[] = [];
    if (jobType) {
      params.push(jobType);
      conds.push(`job_type = $${params.length}`);
    }
    if (status) {
      params.push(status);
      conds.push(`status = $${params.length}`);
    }
    const whereSql = conds.length ? `WHERE ${conds.join(" AND ")}` : "";

    const [rowsRes, countRes] = await Promise.all([
      dbQuery<Record<string, unknown>>(
        `
        SELECT
          job_id::text, job_type, status, trigger_source, params_json,
          progress_pct, current_stage, stage_details_json, cancel_requested,
          artifact_path, download_filename, artifact_size_bytes::text, artifact_sha256,
          remote_key, pre_restore_backup_id, qa_report_json, diff_summary_json,
          error_message, created_by, created_at::text, started_at::text,
          finished_at::text, heartbeat_at::text
        FROM admin_ops.db_ops_jobs
        ${whereSql}
        ORDER BY created_at DESC
        LIMIT $${params.length + 1} OFFSET $${params.length + 2}
        `,
        [...params, limit, offset],
      ),
      dbQuery<{ total: number }>(
        `SELECT COUNT(*)::int AS total FROM admin_ops.db_ops_jobs ${whereSql}`,
        params,
      ),
    ]);

    return NextResponse.json(
      {
        ok: true,
        total: countRes.rows[0]?.total ?? 0,
        items: rowsRes.rows.map(scrubJobRow),
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "查询任务列表失败" },
      { status: 500 },
    );
  }
}

export async function POST(request: Request) {
  const auth = await requireAdminApiSession();
  if (!auth.ok) return auth.response;

  try {
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const jobType = String(body.jobType ?? "").trim() as DbOpsJobType;
    if (!DB_OPS_JOB_TYPES.includes(jobType)) {
      return NextResponse.json({ ok: false, error: `不支持的任务类型: ${jobType}` }, { status: 400 });
    }

    const params = { ...((body.params ?? {}) as Record<string, unknown>) };
    const passphrase = typeof body.passphrase === "string" ? body.passphrase.trim() : "";

    // Security validations per job type
    if (jobType === "export_bundle") {
      if ((params.encrypt_container || params.include_secrets) && passphrase.length < 6) {
        return NextResponse.json(
          { ok: false, error: "勾选静态加密或携密信封时，必须输入至少 6 位一次性口令" },
          { status: 400 },
        );
      }
    } else if (jobType === "import_bundle") {
      const bpath = String(params.bundle_path ?? "").trim();
      if (!bpath) {
        return NextResponse.json({ ok: false, error: "请先上传或选择一个便携包文件" }, { status: 400 });
      }
      params.bundle_path = assertPathInsideDbOps(bpath);
      if (params.mode === "force_overwrite") {
        const expected = resolveTargetDbName();
        if (String(params.confirm_target_db ?? "").trim() !== expected) {
          return NextResponse.json(
            { ok: false, error: `强覆写模式必须准确输入目标库名 "${expected}" 进行二次确认` },
            { status: 400 },
          );
        }
      }
    } else if (jobType === "biz_export") {
      if (!["cards", "search_aliases", "manual_overrides", "partner_store_sales"].includes(String(params.entity ?? ""))) {
        return NextResponse.json({ ok: false, error: "无效的业务导出实体" }, { status: 400 });
      }
    } else if (jobType === "biz_import") {
      const fpath = String(params.file_path ?? "").trim();
      if (!fpath) {
        return NextResponse.json({ ok: false, error: "请先上传 CSV / JSONL 业务数据文件" }, { status: 400 });
      }
      params.file_path = assertPathInsideDbOps(fpath);
    } else if (jobType === "restore_backup") {
      if (!String(params.backup_id ?? "").trim()) {
        return NextResponse.json({ ok: false, error: "缺少 backup_id" }, { status: 400 });
      }
      if (params.mode === "force_overwrite") {
        const expected = resolveTargetDbName();
        if (String(params.confirm_target_db ?? "").trim() !== expected) {
          return NextResponse.json(
            { ok: false, error: `强覆写还原必须输入目标库名 "${expected}" 二次确认` },
            { status: 400 },
          );
        }
      }
    } else if (jobType === "dr_restore") {
      if (params.mode === "force_overwrite") {
        const expected = resolveTargetDbName();
        if (String(params.confirm_target_db ?? "").trim() !== expected) {
          return NextResponse.json(
            { ok: false, error: `强覆写异地恢复必须输入目标库名 "${expected}" 二次确认` },
            { status: 400 },
          );
        }
      }
    } else if (jobType === "verify_drill") {
      if (!String(params.backup_id ?? "").trim() && !String(params.bundle_path ?? "").trim()) {
        return NextResponse.json({ ok: false, error: "请选择一个备份 ID 或便携包进行隔离库演练" }, { status: 400 });
      }
      if (params.bundle_path) {
        params.bundle_path = assertPathInsideDbOps(String(params.bundle_path));
      }
    } else if (jobType === "rollback_restore") {
      if (!String(params.target_job_id ?? "").trim() && !String(params.backup_id ?? "").trim()) {
        return NextResponse.json({ ok: false, error: "缺少要回滚的任务 ID 或前置保护快照 ID" }, { status: 400 });
      }
    }

    const created = await enqueueDbOpsJob({
      jobType,
      params,
      createdBy: auth.session.actor,
      passphrase: passphrase || null,
    });

    return NextResponse.json({ ok: true, job: created }, { status: 201 });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "提交任务失败" },
      { status: 500 },
    );
  }
}
