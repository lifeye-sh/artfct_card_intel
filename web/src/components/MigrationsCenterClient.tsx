"use client";

import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Database,
  FolderOpen,
  Lock,
  Play,
  RefreshCw,
  Upload,
  XCircle,
} from "lucide-react";
import { PaginationBar, useClientPagination } from "@/components/PaginationBar";

interface ImportJobRow {
  job_id: string;
  mode: string;
  source_type: string;
  source_path: string;
  oss_enabled: boolean;
  force_override_locked: boolean;
  status: string;
  preflight_json: Record<string, unknown> | null;
  diff_summary_json: Record<
    string,
    {
      incoming_rows: number;
      inserts: number;
      existing_matched: number;
      locked_fields_protected: number;
      locked_fields_forced: number;
      sample_locked_overrides?: Array<{
        record_pk: string;
        field_name: string;
        locked_value: unknown;
        locked_by: string;
      }>;
    }
  > | null;
  progress_json: { step?: number; total_steps?: number; table?: string; rows_written?: number } | null;
  log_tail: string | null;
  verification_json: {
    overall_status?: string;
    passed_gates?: number;
    total_gates?: number;
    checks?: Array<{ gate: string; passed: boolean; details: unknown }>;
  } | null;
  error_message: string | null;
  created_by: string;
  created_at: string;
  finished_at: string | null;
}

export function MigrationsCenterClient() {
  const [sourceMode, setSourceMode] = useState<"path" | "upload">("path");
  const [dataDir, setDataDir] = useState("");
  const [slangJsonPath, setSlangJsonPath] = useState("");
  const [ossEnabled, setOssEnabled] = useState(false);
  const [uploadFile, setUploadFile] = useState<File | null>(null);

  const [jobs, setJobs] = useState<ImportJobRow[]>([]);
  const [jobsTotal, setJobsTotal] = useState(0);
  const [jobsPage, setJobsPage] = useState(1);
  const [jobsPageSize, setJobsPageSize] = useState(10);
  const [activeJob, setActiveJob] = useState<ImportJobRow | null>(null);
  const [forceOverrideLocked, setForceOverrideLocked] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [loading, setLoading] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadJobs = useCallback(async (selectId?: string) => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({
        limit: String(jobsPageSize),
        offset: String((jobsPage - 1) * jobsPageSize),
      });
      const res = await fetch(`/api/admin/migrations/jobs?${qs.toString()}`, { cache: "no-store" });
      const json = (await res.json()) as {
        ok?: boolean;
        total?: number;
        defaults?: { dataDir: string; slangJson: string };
        items?: ImportJobRow[];
        error?: string;
      };
      if (!res.ok || !json.ok) {
        setError(json.error ?? "加载迁移任务失败");
        return;
      }
      if (json.defaults) {
        setDataDir((prev) => prev || json.defaults!.dataDir);
        setSlangJsonPath((prev) => prev || json.defaults!.slangJson);
      }
      const list = json.items ?? [];
      setJobs(list);
      setJobsTotal(json.total ?? list.length);
      if (selectId) {
        const hit = list.find((j) => j.job_id === selectId);
        if (hit) setActiveJob(hit);
      } else if (!activeJob && list[0]) {
        setActiveJob(list[0]);
      }
    } finally {
      setLoading(false);
    }
  }, [activeJob, jobsPage, jobsPageSize]);

  useEffect(() => {
    void loadJobs();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jobsPage, jobsPageSize]);

  // Poll running job every 2 seconds
  useEffect(() => {
    if (!activeJob || activeJob.status !== "running") return;
    const timer = setInterval(async () => {
      const res = await fetch(`/api/admin/migrations/jobs/${activeJob.job_id}`, { cache: "no-store" });
      const json = (await res.json()) as { ok?: boolean; job?: ImportJobRow };
      if (json.ok && json.job) {
        setActiveJob(json.job);
        if (json.job.status !== "running") {
          void loadJobs(json.job.job_id);
        }
      }
    }, 2000);
    return () => clearInterval(timer);
  }, [activeJob, loadJobs]);

  const startStage1 = async (mode: "dry-run" | "incremental-preview") => {
    setSubmitting(true);
    setError(null);
    setToast(null);
    try {
      let res: Response;
      if (sourceMode === "upload") {
        if (!uploadFile) {
          setError("请先选择包含三库的 .zip 压缩包");
          return;
        }
        const fd = new FormData();
        fd.append("file", uploadFile);
        fd.append("mode", mode);
        fd.append("ossEnabled", ossEnabled ? "1" : "0");
        res = await fetch("/api/admin/migrations/upload", { method: "POST", body: fd });
      } else {
        res = await fetch("/api/admin/migrations/jobs", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            mode,
            dataDir: dataDir.trim(),
            slangJsonPath: slangJsonPath.trim() || undefined,
            ossEnabled,
          }),
        });
      }
      const json = (await res.json()) as { ok?: boolean; jobId?: string; error?: string };
      if (!res.ok || !json.ok || !json.jobId) {
        setError(json.error ?? "启动预检任务失败");
        return;
      }
      setToast(`已启动任务 ${json.jobId.slice(0, 8)}（${mode}），正在实时轮询进度...`);
      await loadJobs(json.jobId);
    } finally {
      setSubmitting(false);
    }
  };

  const confirmStage2Apply = async (applyMode: "full" | "incremental-apply", truncateFirst: boolean) => {
    if (!activeJob) return;
    const warn =
      applyMode === "full"
        ? "确认执行全量迁移导入（将清空并重新灌入 22 张源表）？"
        : forceOverrideLocked
          ? "警告：你已勾选「强制覆盖人工锁定字段」，确认继续执行增量落库？"
          : "确认执行受人工覆盖锁保护的增量合并？";
    if (!window.confirm(warn)) return;

    setSubmitting(true);
    setError(null);
    setToast(null);
    try {
      const res = await fetch(`/api/admin/migrations/jobs/${activeJob.job_id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          applyMode,
          forceOverrideLocked,
          truncateFirst,
          slangJsonPath: slangJsonPath.trim() || undefined,
        }),
      });
      const json = (await res.json()) as { ok?: boolean; jobId?: string; error?: string };
      if (!res.ok || !json.ok || !json.jobId) {
        setError(json.error ?? "启动落库任务失败");
        return;
      }
      setToast(`已启动落库任务 ${json.jobId.slice(0, 8)}（${applyMode}），完成后将自动跑 10 项 QA 验收`);
      await loadJobs(json.jobId);
    } finally {
      setSubmitting(false);
    }
  };

  const diffEntries = activeJob?.diff_summary_json ? Object.entries(activeJob.diff_summary_json) : [];
  const diffPg = useClientPagination(diffEntries, 12);
  const totalProtectedLocks = diffEntries.reduce((acc, [, v]) => acc + (v.locked_fields_protected ?? 0), 0);

  return (
    <div className="mx-auto max-w-7xl space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-xl font-semibold">SQLite 全量 / 增量迁移中心</h1>
          <p className="mt-0.5 text-xs text-[var(--text-muted)]">
            双入口（目录路径 / 网页 ZIP 上传）× 两阶段（先预检差异预览 → 确认受锁保护落库 → 自动 10 项 QA 验收）
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadJobs(activeJob?.job_id)}
          className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} /> 刷新任务列表
        </button>
      </div>

      {/* Stage 1 Launcher */}
      <div className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5">
            <button
              type="button"
              onClick={() => setSourceMode("path")}
              className={`inline-flex items-center gap-1 rounded-md px-3 py-1.5 font-medium ${sourceMode === "path" ? "bg-[var(--accent-primary)] text-white" : "text-[var(--text-secondary)]"}`}
            >
              <FolderOpen className="h-3.5 w-3.5" /> 方式 A：服务器/本机目录路径
            </button>
            <button
              type="button"
              onClick={() => setSourceMode("upload")}
              className={`inline-flex items-center gap-1 rounded-md px-3 py-1.5 font-medium ${sourceMode === "upload" ? "bg-[var(--accent-primary)] text-white" : "text-[var(--text-secondary)]"}`}
            >
              <Upload className="h-3.5 w-3.5" /> 方式 B：浏览器上传 ZIP 压缩包
            </button>
          </div>
          <label className="inline-flex items-center gap-1.5">
            <input type="checkbox" checked={ossEnabled} onChange={(e) => setOssEnabled(e.target.checked)} />
            同步扫描现网 OSS `sets/` 自动回填系列封面
          </label>
        </div>

        {sourceMode === "path" ? (
          <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
            <div>
              <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                SQLite Handoff 根目录路径（含 01_catalog / 02_price_engine / 03_grading_intel）
              </label>
              <input
                value={dataDir}
                onChange={(e) => setDataDir(e.target.value)}
                placeholder="例如：E:\...\handoff_2026-12-07_data_v2"
                className="w-full rounded border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2.5 py-1.5 font-mono"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                可选：community_slang.json 俗称词典路径
              </label>
              <input
                value={slangJsonPath}
                onChange={(e) => setSlangJsonPath(e.target.value)}
                placeholder="留空则跳过俗称种子导入"
                className="w-full rounded border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2.5 py-1.5 font-mono"
              />
            </div>
          </div>
        ) : (
          <div className="rounded-lg border border-dashed border-[var(--border-strong)] bg-[var(--bg-subtle)] p-4 text-center">
            <input
              type="file"
              accept=".zip"
              onChange={(e) => setUploadFile(e.target.files?.[0] ?? null)}
              className="text-xs"
            />
            <p className="mt-1.5 text-[11px] text-[var(--text-muted)]">
              服务端内置 zip-slip 安全校验解压；建议超大文件（&gt;500MB）优先使用方式 A 目录路径。
            </p>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={submitting}
            onClick={() => void startStage1("incremental-preview")}
            className="inline-flex items-center gap-1.5 rounded-md bg-[var(--accent-primary)] px-3.5 py-1.5 font-medium text-white hover:bg-[var(--accent-primary-hover)] disabled:opacity-50"
          >
            <Play className="h-3.5 w-3.5" /> 阶段一：发起增量差异预览 (incremental-preview)
          </button>
          <button
            type="button"
            disabled={submitting}
            onClick={() => void startStage1("dry-run")}
            className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-strong)] px-3.5 py-1.5 font-medium hover:bg-[var(--bg-subtle)] disabled:opacity-50"
          >
            <Database className="h-3.5 w-3.5" /> 仅运行 SQLite 离线预检 (dry-run)
          </button>
        </div>
      </div>

      {toast && <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300">{toast}</div>}
      {error && <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">{error}</div>}

      {/* Active Job Details + Stage 2 Confirm */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div className="space-y-4 lg:col-span-8">
          {activeJob ? (
            <div className="space-y-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-2.5">
                <div>
                  <span className="font-mono font-semibold">{activeJob.mode}</span>
                  <span className="ml-2 font-mono text-[11px] text-[var(--text-muted)]">{activeJob.job_id}</span>
                </div>
                <span className="rounded-full bg-[var(--accent-soft)] px-2.5 py-0.5 font-medium text-[var(--accent-primary)]">
                  {activeJob.status}
                </span>
              </div>

              {activeJob.error_message && (
                <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-2.5 font-mono text-[11px] text-rose-700 dark:text-rose-300">
                  {activeJob.error_message}
                </div>
              )}

              {/* Stage 2 Confirm Controls */}
              {activeJob.status === "preflight_ready" && (
                <div className="space-y-2.5 rounded-lg border border-[var(--accent-primary)]/40 bg-[var(--accent-soft)] p-3">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold">阶段二：预检与差异预览已就绪，请确认落库策略</span>
                    {totalProtectedLocks > 0 && (
                      <span className="inline-flex items-center gap-1 rounded bg-amber-500/20 px-2 py-0.5 text-[11px] font-medium text-amber-800 dark:text-amber-200">
                        <Lock className="h-3 w-3" /> 受保护人工锁定字段：{totalProtectedLocks} 处
                      </span>
                    )}
                  </div>
                  <label className="flex items-center gap-2 text-[11px]">
                    <input
                      type="checkbox"
                      checked={forceOverrideLocked}
                      onChange={(e) => setForceOverrideLocked(e.target.checked)}
                    />
                    <span className="text-amber-800 dark:text-amber-300">
                      强制覆盖人工锁定字段（默认关闭；勾选后将忽略 admin_ops.manual_overrides 锁）
                    </span>
                  </label>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => void confirmStage2Apply("incremental-apply", false)}
                      className="rounded bg-[var(--accent-primary)] px-3 py-1.5 font-medium text-white hover:bg-[var(--accent-primary-hover)]"
                    >
                      确认执行增量合并 (incremental-apply)
                    </button>
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => void confirmStage2Apply("full", true)}
                      className="rounded border border-rose-500/40 bg-rose-500/10 px-3 py-1.5 font-medium text-rose-700 dark:text-rose-300"
                    >
                      全量重灌 (--truncate apply)
                    </button>
                  </div>
                </div>
              )}

              {/* Staging Diff Summary Table */}
              {diffEntries.length > 0 && (
                <div>
                  <div className="mb-2 font-semibold">22 表增量差异矩阵</div>
                  <div className="max-h-64 overflow-y-auto rounded-lg border border-[var(--border-subtle)]">
                    <table className="w-full text-left text-[11px]">
                      <thead className="sticky top-0 border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-muted)]">
                        <tr>
                          <th className="px-2.5 py-1.5">目标表</th>
                          <th className="px-2.5 py-1.5">传入行数</th>
                          <th className="px-2.5 py-1.5">新增</th>
                          <th className="px-2.5 py-1.5">匹配已有</th>
                          <th className="px-2.5 py-1.5">锁定保护字段</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--border-subtle)] font-mono">
                        {diffPg.pageItems.map(([tbl, stat]) => (
                          <tr key={tbl}>
                            <td className="px-2.5 py-1">{tbl}</td>
                            <td className="px-2.5 py-1">{stat.incoming_rows.toLocaleString("zh-CN")}</td>
                            <td className="px-2.5 py-1 text-emerald-600 dark:text-emerald-400">+{stat.inserts}</td>
                            <td className="px-2.5 py-1">{stat.existing_matched}</td>
                            <td className="px-2.5 py-1 text-amber-600 dark:text-amber-400">{stat.locked_fields_protected}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <div className="mt-2">
                    <PaginationBar
                      compact
                      page={diffPg.page}
                      pageSize={diffPg.pageSize}
                      total={diffPg.total}
                      onPageChange={diffPg.setPage}
                      onPageSizeChange={diffPg.setPageSize}
                      pageSizeOptions={[12, 25]}
                    />
                  </div>
                </div>
              )}

              {/* 10-Point QA Report */}
              {activeJob.verification_json?.checks && (
                <div>
                  <div className="mb-2 flex items-center justify-between font-semibold">
                    <span>10 项 QA 自动验收报告</span>
                    <span className="font-mono">
                      {activeJob.verification_json.passed_gates}/{activeJob.verification_json.total_gates} ({activeJob.verification_json.overall_status})
                    </span>
                  </div>
                  <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                    {activeJob.verification_json.checks.map((chk) => (
                      <div key={chk.gate} className="flex items-center gap-2 rounded bg-[var(--bg-subtle)] px-2.5 py-1.5 font-mono text-[11px]">
                        {chk.passed ? (
                          <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                        ) : (
                          <XCircle className="h-3.5 w-3.5 shrink-0 text-rose-500" />
                        )}
                        <span className="truncate">{chk.gate}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Real-time Log Tail */}
              {activeJob.log_tail && (
                <div>
                  <div className="mb-1 font-semibold">实时执行日志</div>
                  <pre className="max-h-52 overflow-auto rounded-lg bg-zinc-950 p-3 font-mono text-[11px] text-zinc-200">
                    {activeJob.log_tail}
                  </pre>
                </div>
              )}
            </div>
          ) : (
            <div className="flex flex-col items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] py-16 text-xs text-[var(--text-muted)]">
              <AlertTriangle className="mb-2 h-6 w-6 opacity-50" />
              <span>尚未选择或创建迁移任务，请在上方填写目录路径或上传 ZIP 包发起预检。</span>
            </div>
          )}
        </div>

        {/* Right: Historical Jobs */}
        <div className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 lg:col-span-4">
          <div className="text-sm font-semibold">历史迁移任务 ({jobsTotal})</div>
          <div className="divide-y divide-[var(--border-subtle)] text-xs">
            {jobs.map((j) => (
              <button
                key={j.job_id}
                type="button"
                onClick={() => setActiveJob(j)}
                className={`block w-full py-2.5 text-left hover:bg-[var(--bg-subtle)]/50 ${activeJob?.job_id === j.job_id ? "rounded bg-[var(--accent-soft)] px-2" : ""}`}
              >
                <div className="flex items-center justify-between">
                  <span className="font-mono font-medium">{j.mode}</span>
                  <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10px]">{j.status}</span>
                </div>
                <div className="mt-0.5 truncate font-mono text-[10px] text-[var(--text-muted)]">{j.source_path}</div>
                <div className="mt-0.5 text-[10px] text-[var(--text-muted)]">{j.created_by} · {j.created_at.slice(0, 16)}</div>
              </button>
            ))}
          </div>
          <PaginationBar
            compact
            page={jobsPage}
            pageSize={jobsPageSize}
            total={jobsTotal}
            loading={loading}
            onPageChange={setJobsPage}
            onPageSizeChange={(sz) => {
              setJobsPageSize(sz);
              setJobsPage(1);
            }}
            pageSizeOptions={[10, 20, 50]}
          />
        </div>
      </div>
    </div>
  );
}
