"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  CheckCircle2,
  Clock,
  Download,
  FileText,
  Loader2,
  RefreshCw,
  RotateCcw,
  Search,
  StopCircle,
  Terminal,
  XCircle,
} from "lucide-react";

export interface DbOpsJobRow {
  job_id: string;
  job_type: string;
  status: "queued" | "running" | "succeeded" | "failed" | "cancelled";
  trigger_source: string;
  params_json: Record<string, unknown>;
  progress_pct: number;
  current_stage: string;
  stage_details_json: Record<string, unknown>;
  cancel_requested: boolean;
  artifact_path: string | null;
  download_filename: string | null;
  artifact_size_bytes: string | null;
  artifact_sha256: string | null;
  remote_key: string | null;
  pre_restore_backup_id: string | null;
  qa_report_json: {
    passed?: boolean;
    passed_count?: number;
    total_count?: number;
    checks?: Array<{
      gate_id: string;
      title: string;
      passed: boolean;
      detail: string;
    }>;
  } | null;
  diff_summary_json: Record<string, unknown> | null;
  error_message: string | null;
  created_by: string;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  heartbeat_at: string | null;
}

interface LogLine {
  log_id: string;
  seq: number;
  ts: string;
  level: "INFO" | "WARN" | "ERROR";
  stage: string;
  message: string;
}

const JOB_TYPE_LABELS: Record<string, string> = {
  export_bundle: "系统包导出",
  import_bundle: "系统包导入",
  biz_export: "业务明细导出",
  biz_import: "业务明细导入",
  backup_full: "全量备份",
  restore_backup: "备份还原",
  dr_restore: "异地拉取恢复",
  verify_drill: "隔离库演练",
  rollback_restore: "一键回滚",
  retention_prune: "过期清理",
};

function formatBytes(raw: string | number | null | undefined): string {
  const n = Number(raw ?? 0);
  if (!Number.isFinite(n) || n <= 0) return "-";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function StatusBadge({ status }: { status: string }) {
  const cls =
    status === "succeeded"
      ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30"
      : status === "running"
        ? "bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/30"
        : status === "queued"
          ? "bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30"
          : status === "cancelled"
            ? "bg-slate-500/15 text-slate-600 dark:text-slate-300 border-slate-500/30"
            : "bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30";
  return (
    <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium ${cls}`}>
      {status === "running" && <Loader2 className="h-3 w-3 animate-spin" />}
      {status === "succeeded" && <CheckCircle2 className="h-3 w-3" />}
      {status === "failed" && <XCircle className="h-3 w-3" />}
      {status === "queued" && <Clock className="h-3 w-3" />}
      {status}
    </span>
  );
}

export function DbOpsMonitorTab({
  selectedJobId,
  onSelectJob,
  onTriggerRollback,
  refreshNonce,
}: {
  selectedJobId: string | null;
  onSelectJob: (jobId: string) => void;
  onTriggerRollback: (targetJobId: string, preBackupId: string) => void;
  refreshNonce: number;
}) {
  const [jobs, setJobs] = useState<DbOpsJobRow[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [typeFilter, setTypeFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [detailJob, setDetailJob] = useState<DbOpsJobRow | null>(null);
  const [logs, setLogs] = useState<LogLine[]>([]);
  const [logLevel, setLogLevel] = useState("ALL");
  const [logQuery, setLogQuery] = useState("");
  const [autoScroll, setAutoScroll] = useState(true);
  const [actionMsg, setActionMsg] = useState<string | null>(null);
  const lastSeqRef = useRef(0);
  const logBoxRef = useRef<HTMLDivElement | null>(null);

  const loadJobs = useCallback(async () => {
    const qs = new URLSearchParams({ limit: "40" });
    if (typeFilter) qs.set("job_type", typeFilter);
    if (statusFilter) qs.set("status", statusFilter);
    try {
      const res = await fetch(`/api/admin/db-ops/jobs?${qs.toString()}`, { cache: "no-store" });
      const data = await res.json();
      if (data.ok) {
        setJobs(data.items ?? []);
        setTotal(data.total ?? 0);
        if (!selectedJobId && data.items?.length > 0) {
          onSelectJob(data.items[0].job_id);
        }
      }
    } finally {
      setLoading(false);
    }
  }, [typeFilter, statusFilter, selectedJobId, onSelectJob]);

  useEffect(() => {
    void loadJobs();
  }, [loadJobs, refreshNonce]);

  // Poll jobs list every 3s while any job is queued/running
  useEffect(() => {
    const hasActive = jobs.some((j) => j.status === "queued" || j.status === "running");
    if (!hasActive) return;
    const t = setInterval(() => {
      void loadJobs();
    }, 3000);
    return () => clearInterval(t);
  }, [jobs, loadJobs]);

  const fetchLogs = useCallback(
    async (jobId: string, reset: boolean) => {
      if (reset) {
        lastSeqRef.current = 0;
      }
      const qs = new URLSearchParams({ after_seq: String(reset ? 0 : lastSeqRef.current) });
      if (logLevel !== "ALL") qs.set("level", logLevel);
      if (logQuery.trim()) qs.set("q", logQuery.trim());
      const res = await fetch(`/api/admin/db-ops/jobs/${encodeURIComponent(jobId)}?${qs.toString()}`, {
        cache: "no-store",
      });
      const data = await res.json();
      if (data.ok) {
        setDetailJob(data.job);
        const incoming: LogLine[] = data.logs ?? [];
        if (reset) {
          setLogs(incoming);
        } else if (incoming.length > 0) {
          setLogs((prev) => [...prev, ...incoming]);
        }
        lastSeqRef.current = data.lastSeq ?? lastSeqRef.current;
      }
    },
    [logLevel, logQuery],
  );

  useEffect(() => {
    if (!selectedJobId) {
      setDetailJob(null);
      setLogs([]);
      return;
    }
    void fetchLogs(selectedJobId, true);
  }, [selectedJobId, fetchLogs]);

  // Incremental live log stream every 2s while selected job is queued/running
  useEffect(() => {
    if (!selectedJobId || !detailJob) return;
    if (detailJob.status !== "queued" && detailJob.status !== "running") return;
    const t = setInterval(() => {
      void fetchLogs(selectedJobId, false);
    }, 2000);
    return () => clearInterval(t);
  }, [selectedJobId, detailJob, fetchLogs]);

  useEffect(() => {
    if (autoScroll && logBoxRef.current) {
      logBoxRef.current.scrollTop = logBoxRef.current.scrollHeight;
    }
  }, [logs, autoScroll]);

  const handleCancel = async (jobId: string) => {
    setActionMsg(null);
    const res = await fetch(`/api/admin/db-ops/jobs/${encodeURIComponent(jobId)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "cancel" }),
    });
    const data = await res.json();
    setActionMsg(data.ok ? "已发送取消信号" : `取消失败：${data.error}`);
    await loadJobs();
    if (selectedJobId === jobId) {
      await fetchLogs(jobId, false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Filter Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value)}
            className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800"
          >
            <option value="">全部任务类型 ({total})</option>
            {Object.entries(JOB_TYPE_LABELS).map(([k, lbl]) => (
              <option key={k} value={k}>
                {lbl}
              </option>
            ))}
          </select>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800"
          >
            <option value="">全部状态</option>
            <option value="running">running</option>
            <option value="queued">queued</option>
            <option value="succeeded">succeeded</option>
            <option value="failed">failed</option>
            <option value="cancelled">cancelled</option>
          </select>
          {actionMsg && <span className="text-xs text-sky-600 dark:text-sky-400">{actionMsg}</span>}
        </div>
        <button
          onClick={() => void loadJobs()}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          刷新队列
        </button>
      </div>

      {/* Split Layout: Job Queue Table + Live Log Terminal */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        {/* Left: Job Table */}
        <div className="xl:col-span-6 rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900 overflow-hidden">
          <div className="border-b border-slate-200 px-4 py-2.5 text-xs font-semibold text-slate-600 dark:border-slate-800 dark:text-slate-300">
            任务执行历史与队列（点击任务查看实时日志与 QA 详情）
          </div>
          <div className="max-h-[540px] overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
            {jobs.length === 0 && (
              <div className="p-8 text-center text-xs text-slate-500">暂无数据库运维任务记录</div>
            )}
            {jobs.map((job) => {
              const active = selectedJobId === job.job_id;
              return (
                <div
                  key={job.job_id}
                  onClick={() => onSelectJob(job.job_id)}
                  className={`cursor-pointer p-3 transition-colors ${
                    active
                      ? "bg-amber-50/70 dark:bg-amber-950/30"
                      : "hover:bg-slate-50 dark:hover:bg-slate-800/50"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <StatusBadge status={job.status} />
                      <span className="text-sm font-medium truncate">
                        {JOB_TYPE_LABELS[job.job_type] ?? job.job_type}
                      </span>
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-500 dark:bg-slate-800">
                        {job.trigger_source}
                      </span>
                    </div>
                    <span className="font-mono text-[11px] text-slate-400">{job.job_id.slice(0, 8)}</span>
                  </div>

                  {/* Progress bar */}
                  <div className="mt-2 flex items-center gap-2">
                    <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                      <div
                        className={`h-full transition-all ${
                          job.status === "failed"
                            ? "bg-rose-500"
                            : job.status === "succeeded"
                              ? "bg-emerald-500"
                              : "bg-sky-500"
                        }`}
                        style={{ width: `${job.progress_pct}%` }}
                      />
                    </div>
                    <span className="text-[11px] text-slate-500">
                      {job.progress_pct}% · {job.current_stage}
                    </span>
                  </div>

                  <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
                    <span>
                      {new Date(job.created_at).toLocaleString()} · {job.created_by}
                      {job.artifact_size_bytes ? ` · ${formatBytes(job.artifact_size_bytes)}` : ""}
                    </span>
                    <div className="flex items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
                      {job.artifact_path && (
                        <a
                          href={`/api/admin/db-ops/downloads/job-artifact/${encodeURIComponent(job.job_id)}`}
                          className="inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-700 hover:bg-emerald-500/20 dark:text-emerald-300"
                        >
                          <Download className="h-3 w-3" />
                          下载产出
                        </a>
                      )}
                      {job.pre_restore_backup_id && (
                        <button
                          onClick={() => onTriggerRollback(job.job_id, job.pre_restore_backup_id!)}
                          className="inline-flex items-center gap-1 rounded border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-700 hover:bg-amber-500/20 dark:text-amber-300"
                        >
                          <RotateCcw className="h-3 w-3" />
                          一键回滚
                        </button>
                      )}
                      {(job.status === "queued" || job.status === "running") && !job.cancel_requested && (
                        <button
                          onClick={() => void handleCancel(job.job_id)}
                          className="inline-flex items-center gap-1 rounded border border-rose-500/40 bg-rose-500/10 px-2 py-0.5 text-[11px] font-medium text-rose-700 hover:bg-rose-500/20 dark:text-rose-300"
                        >
                          <StopCircle className="h-3 w-3" />
                          取消
                        </button>
                      )}
                    </div>
                  </div>
                  {job.error_message && (
                    <div className="mt-1.5 rounded bg-rose-500/10 px-2 py-1 text-[11px] text-rose-700 dark:text-rose-300 line-clamp-2">
                      {job.error_message}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* Right: Real-time Log Terminal + QA Report */}
        <div className="xl:col-span-6 space-y-4">
          <div className="rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900 overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-2.5 dark:border-slate-800">
              <div className="flex items-center gap-2 text-xs font-semibold">
                <Terminal className="h-4 w-4 text-sky-500" />
                实时脱敏执行日志
                {detailJob && (
                  <span className="font-mono text-[11px] text-slate-400">({detailJob.job_id.slice(0, 8)})</span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <select
                  value={logLevel}
                  onChange={(e) => setLogLevel(e.target.value)}
                  className="rounded border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] dark:border-slate-700 dark:bg-slate-800"
                >
                  <option value="ALL">全部级别</option>
                  <option value="INFO">INFO</option>
                  <option value="WARN">WARN</option>
                  <option value="ERROR">ERROR</option>
                </select>
                <div className="relative">
                  <Search className="pointer-events-none absolute left-2 top-1.5 h-3 w-3 text-slate-400" />
                  <input
                    value={logQuery}
                    onChange={(e) => setLogQuery(e.target.value)}
                    placeholder="过滤关键词..."
                    className="w-28 rounded border border-slate-200 bg-slate-50 pl-6 pr-2 py-1 text-[11px] dark:border-slate-700 dark:bg-slate-800"
                  />
                </div>
                <label className="inline-flex items-center gap-1 text-[11px] text-slate-500 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={autoScroll}
                    onChange={(e) => setAutoScroll(e.target.checked)}
                  />
                  自动滚底
                </label>
                {detailJob && (
                  <a
                    href={`/api/admin/db-ops/downloads/job-log/${encodeURIComponent(detailJob.job_id)}`}
                    className="inline-flex items-center gap-1 rounded border border-slate-200 px-2 py-1 text-[11px] font-medium hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-800"
                  >
                    <FileText className="h-3 w-3" />
                    下载 .log
                  </a>
                )}
              </div>
            </div>

            <div
              ref={logBoxRef}
              className="h-72 overflow-y-auto bg-slate-950 p-3 font-mono text-[11px] leading-relaxed text-slate-200"
            >
              {!detailJob ? (
                <div className="text-slate-500">← 请在左侧选择一个任务以查看实时执行日志</div>
              ) : logs.length === 0 ? (
                <div className="text-slate-500">
                  {detailJob.status === "queued"
                    ? "任务正在排队等待 Worker 领取..."
                    : "暂无匹配的日志输出"}
                </div>
              ) : (
                logs.map((line) => (
                  <div key={line.seq} className="whitespace-pre-wrap break-all">
                    <span className="text-slate-500">[{new Date(line.ts).toLocaleTimeString()}]</span>{" "}
                    <span
                      className={
                        line.level === "ERROR"
                          ? "text-rose-400 font-semibold"
                          : line.level === "WARN"
                            ? "text-amber-300"
                            : "text-emerald-400"
                      }
                    >
                      [{line.level}]
                    </span>{" "}
                    <span className="text-sky-400">[{line.stage}]</span> {line.message}
                  </div>
                ))
              )}
            </div>
          </div>

          {/* 10-Gate QA Report Panel */}
          {detailJob?.qa_report_json && (
            <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
              <div className="flex items-center justify-between mb-2">
                <h4 className="text-xs font-semibold">
                  10 项纯库一致性 QA 验收报告（{detailJob.qa_report_json.passed_count}/
                  {detailJob.qa_report_json.total_count}）
                </h4>
                <StatusBadge status={detailJob.qa_report_json.passed ? "succeeded" : "failed"} />
              </div>
              <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                {(detailJob.qa_report_json.checks ?? []).map((chk) => (
                  <div
                    key={chk.gate_id}
                    className={`rounded-lg border px-2.5 py-1.5 text-[11px] ${
                      chk.passed
                        ? "border-emerald-500/25 bg-emerald-500/5"
                        : "border-rose-500/40 bg-rose-500/10"
                    }`}
                  >
                    <div className="flex items-center gap-1.5 font-medium">
                      {chk.passed ? (
                        <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500 shrink-0" />
                      ) : (
                        <XCircle className="h-3.5 w-3.5 text-rose-500 shrink-0" />
                      )}
                      <span>{chk.title}</span>
                    </div>
                    <div className="mt-0.5 text-slate-500 dark:text-slate-400">{chk.detail}</div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Diff / Summary JSON */}
          {detailJob?.diff_summary_json && (
            <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
              <div className="text-xs font-semibold mb-2">执行结果摘要</div>
              <pre className="max-h-48 overflow-auto rounded-lg bg-slate-950 p-3 text-[11px] text-slate-200">
                {JSON.stringify(detailJob.diff_summary_json, null, 2)}
              </pre>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
