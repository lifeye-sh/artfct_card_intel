"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import {
  Activity,
  AlertTriangle,
  Bell,
  CheckCircle2,
  Clock,
  Cpu,
  KeyRound,
  Play,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Sliders,
  Square,
  XCircle,
} from "lucide-react";
import { PaginationBar } from "@/components/PaginationBar";
import { MigrationsCenterClient } from "@/components/MigrationsCenterClient";
import { PipelinesAlertsTab } from "@/components/PipelinesAlertsTab";

type PipelineTab = "overview" | "sources" | "runs" | "approval" | "qa_rollback" | "alerts";

interface SourceItem {
  source_key: string;
  display_name: string;
  description: string | null;
  domain: string;
  execution_mode: string;
  schedule_enabled: boolean;
  schedule_type: string;
  run_time_hhmm: string | null;
  interval_minutes: number | null;
  timezone: string;
  gate_policy: string;
  rate_limit_rpm: number;
  concurrency_slot: string;
  sla_freshness_hours: number;
  breaker_config_json: Record<string, unknown>;
  source_config_json: Record<string, unknown>;
  collector_token_hint: string | null;
  consecutive_failures: number;
  circuit_state: string;
  circuit_reason: string | null;
  last_run_id: string | null;
  last_run_status: string | null;
  last_run_at: string | null;
  last_success_at: string | null;
  next_run_at: string | null;
  sla: { state: string; ageHours: number | null; remainingHours: number | null };
  recent_runs: Array<{ run_id: string; status: string; created_at: string }>;
}

interface WorkerRow {
  worker_id: string;
  hostname: string;
  pid: number;
  version: string;
  max_concurrency: number;
  active_runs: number;
  live_status: string;
  last_heartbeat_at: string;
}

interface RunRow {
  run_id: string;
  source_key: string;
  source_name: string;
  domain: string;
  trigger_type: string;
  triggered_by: string;
  status: string;
  current_stage: string;
  progress_pct: number;
  worker_id: string | null;
  retry_count: number;
  metrics_json: Record<string, unknown>;
  diff_summary_json: Record<string, unknown> | null;
  qa_report_json: Record<string, unknown> | null;
  approval_reason: string | null;
  error_message: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
}

interface RunDetail {
  run: RunRow & { checkpoint_json?: Record<string, unknown>; artifact_path?: string | null };
  stages: Array<{
    stage_name: string;
    status: string;
    records_in: number;
    records_out: number;
    records_error: number;
    duration_ms: number | null;
    summary_json: Record<string, unknown>;
  }>;
  logs: Array<{
    log_id: number;
    stage_name: string;
    level: string;
    event_code: string;
    message: string;
    created_at: string;
  }>;
  items: Array<{
    item_id: number;
    target_schema: string;
    target_table: string;
    record_pk: string;
    canonical_id: string | null;
    item_type: string;
    before_json: Record<string, unknown> | null;
    after_json: Record<string, unknown> | null;
    reason: string | null;
    resolution_status: string;
    raw_payload_ref: string | null;
  }>;
}

const STAGE_LABELS: Record<string, string> = {
  collect: "1. Collect 采集",
  stage: "2. Stage 暂存校验",
  diff_gate: "3. Diff & Gate 闸门",
  load: "4. Load 血缘入库",
  post_hook: "5. Post-Hook 汇总",
  qa: "6. QA 门禁验收",
};

function fmtTime(iso: string | null | undefined) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("zh-CN", { hour12: false });
}

function statusPillClass(status: string) {
  switch (status) {
    case "succeeded":
      return "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300";
    case "running":
    case "approved":
      return "bg-sky-500/15 text-sky-700 dark:text-sky-300";
    case "queued":
      return "bg-indigo-500/15 text-indigo-700 dark:text-indigo-300";
    case "awaiting_approval":
      return "bg-amber-500/20 text-amber-800 dark:text-amber-300";
    case "failed":
      return "bg-rose-500/15 text-rose-700 dark:text-rose-300";
    case "rolled_back":
      return "bg-purple-500/15 text-purple-700 dark:text-purple-300";
    default:
      return "bg-zinc-500/15 text-[var(--text-muted)]";
  }
}

export function PipelinesCenterClient() {
  const searchParams = useSearchParams();
  const initialTab = (searchParams.get("tab") as PipelineTab) || "overview";
  const initialRunId = searchParams.get("runId") || null;

  const [tab, setTab] = useState<PipelineTab>(
    ["overview", "sources", "runs", "approval", "qa_rollback", "alerts"].includes(initialTab)
      ? initialTab
      : "overview",
  );
  const [overview, setOverview] = useState<{
    summary: Record<string, number>;
    workers: WorkerRow[];
    sources: SourceItem[];
    quotas: Array<Record<string, unknown>>;
  } | null>(null);
  const [runs, setRuns] = useState<RunRow[]>([]);
  const [runsTotal, setRunsTotal] = useState(0);
  const [runsPage, setRunsPage] = useState(1);
  const [runsPageSize, setRunsPageSize] = useState(20);
  const [runSourceFilter, setRunSourceFilter] = useState("");
  const [runStatusFilter, setRunStatusFilter] = useState("");

  const [selectedRunId, setSelectedRunId] = useState<string | null>(initialRunId);
  const [runDetail, setRunDetail] = useState<RunDetail | null>(null);
  const [logLevel, setLogLevel] = useState("");

  const [approvalRuns, setApprovalRuns] = useState<RunRow[]>([]);
  const [forceLockMap, setForceLockMap] = useState<Record<string, boolean>>({});
  const [editingSource, setEditingSource] = useState<SourceItem | null>(null);
  const [issuedToken, setIssuedToken] = useState<{ source_key: string; token: string } | null>(null);
  const [snkrSetFilter, setSnkrSetFilter] = useState("");
  const [snkrBatchLimit, setSnkrBatchLimit] = useState(20);
  const [popAgencyKey, setPopAgencyKey] = useState<"pop_cgc" | "pop_ars" | "pop_gea">("pop_cgc");
  const [popSetFilter, setPopSetFilter] = useState("");
  const [popBatchLimit, setPopBatchLimit] = useState(30);
  const [slabxFeedUrl, setSlabxFeedUrl] = useState("");

  const [loading, setLoading] = useState(false);
  const [toast, setToast] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const pushToast = useCallback((kind: "ok" | "err", text: string) => {
    setToast({ kind, text });
  }, []);

  const loadOverview = useCallback(async () => {
    const res = await fetch("/api/admin/pipelines/overview", { cache: "no-store" });
    const json = (await res.json()) as {
      ok?: boolean;
      summary?: Record<string, number>;
      workers?: WorkerRow[];
      sources?: SourceItem[];
      quotas?: Array<Record<string, unknown>>;
    };
    if (json.ok && json.summary) {
      setOverview({
        summary: json.summary,
        workers: json.workers ?? [],
        sources: json.sources ?? [],
        quotas: json.quotas ?? [],
      });
    }
  }, []);

  const loadRuns = useCallback(async () => {
    const qs = new URLSearchParams({
      limit: String(runsPageSize),
      offset: String((runsPage - 1) * runsPageSize),
    });
    if (runSourceFilter) qs.set("sourceKey", runSourceFilter);
    if (runStatusFilter) qs.set("status", runStatusFilter);
    const res = await fetch(`/api/admin/pipelines/runs?${qs.toString()}`, { cache: "no-store" });
    const json = (await res.json()) as { ok?: boolean; items?: RunRow[]; total?: number };
    if (json.ok) {
      setRuns(json.items ?? []);
      setRunsTotal(json.total ?? 0);
    }
  }, [runsPage, runsPageSize, runSourceFilter, runStatusFilter]);

  const loadApprovalRuns = useCallback(async () => {
    const res = await fetch(`/api/admin/pipelines/runs?status=awaiting_approval&limit=50&offset=0`, {
      cache: "no-store",
    });
    const json = (await res.json()) as { ok?: boolean; items?: RunRow[] };
    if (json.ok) setApprovalRuns(json.items ?? []);
  }, []);

  const loadRunDetail = useCallback(
    async (runId: string) => {
      const qs = logLevel ? `?level=${encodeURIComponent(logLevel)}` : "";
      const res = await fetch(`/api/admin/pipelines/runs/${encodeURIComponent(runId)}${qs}`, {
        cache: "no-store",
      });
      const json = (await res.json()) as ({ ok?: boolean } & Partial<RunDetail>);
      if (json.ok && json.run) {
        setRunDetail({
          run: json.run,
          stages: json.stages ?? [],
          logs: json.logs ?? [],
          items: json.items ?? [],
        });
      }
    },
    [logLevel],
  );

  const refreshAll = useCallback(async () => {
    setLoading(true);
    try {
      await Promise.all([loadOverview(), loadRuns(), loadApprovalRuns()]);
      if (selectedRunId) await loadRunDetail(selectedRunId);
    } finally {
      setLoading(false);
    }
  }, [loadOverview, loadRuns, loadApprovalRuns, loadRunDetail, selectedRunId]);

  useEffect(() => {
    void refreshAll();
  }, [refreshAll]);

  // Auto-poll every 4s when any task is queued/running
  const hasActiveRun = useMemo(() => {
    const sum = overview?.summary;
    return Boolean((sum?.running_now ?? 0) > 0 || (sum?.queued_now ?? 0) > 0);
  }, [overview]);

  useEffect(() => {
    if (!hasActiveRun && tab !== "runs") return;
    const timer = setInterval(() => {
      void loadOverview();
      if (tab === "runs" || tab === "qa_rollback") void loadRuns();
      if (selectedRunId) void loadRunDetail(selectedRunId);
    }, 4000);
    return () => clearInterval(timer);
  }, [hasActiveRun, tab, selectedRunId, loadOverview, loadRuns, loadRunDetail]);

  const triggerManualRun = async (sourceKey: string, extraParams?: Record<string, unknown>) => {
    const res = await fetch("/api/admin/pipelines/runs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ source_key: sourceKey, params_json: extraParams ?? {} }),
    });
    const json = (await res.json()) as { ok?: boolean; run_id?: string; error?: string };
    if (!res.ok || !json.ok) {
      pushToast("err", json.error ?? "触发任务入队失败");
      return;
    }
    pushToast("ok", `已将 ${sourceKey} 推入队列（批次 ${json.run_id?.slice(0, 8)}），等待独立 Worker 认领执行`);
    if (json.run_id) {
      setSelectedRunId(json.run_id);
      setTab("runs");
    }
    await refreshAll();
  };

  const runAction = async (
    runId: string,
    action: "approve" | "reject" | "cancel" | "retry" | "rollback",
    extra?: Record<string, unknown>,
  ) => {
    if (
      action === "rollback" &&
      !window.confirm(
        `确认按批次 ${runId.slice(0, 8)} 执行一键回滚？将事务删除本批带血缘的新增行并还原更新前快照，同时自动刷新 card_price_summary。`,
      )
    ) {
      return;
    }
    const res = await fetch(`/api/admin/pipelines/runs/${encodeURIComponent(runId)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, ...(extra ?? {}) }),
    });
    const json = (await res.json()) as {
      ok?: boolean;
      error?: string;
      new_run_id?: string;
      summary?: Record<string, unknown>;
    };
    if (!res.ok || !json.ok) {
      pushToast("err", json.error ?? "执行批次操作失败");
      return;
    }
    if (action === "rollback") {
      pushToast("ok", `批次 ${runId.slice(0, 8)} 回滚成功：${JSON.stringify(json.summary ?? {})}`);
    } else if (action === "retry" && json.new_run_id) {
      pushToast("ok", `已从断点创建续跑批次 ${json.new_run_id.slice(0, 8)}`);
      setSelectedRunId(json.new_run_id);
    } else {
      pushToast("ok", `批次 ${runId.slice(0, 8)} 操作 (${action}) 已生效`);
    }
    await refreshAll();
  };

  const saveSourceEdit = async (src: SourceItem, resetCircuit = false) => {
    const res = await fetch("/api/admin/pipelines/sources", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        source_key: src.source_key,
        schedule_enabled: src.schedule_enabled,
        schedule_type: src.schedule_type,
        run_time_hhmm: src.run_time_hhmm,
        interval_minutes: src.interval_minutes,
        timezone: src.timezone,
        gate_policy: src.gate_policy,
        rate_limit_rpm: src.rate_limit_rpm,
        sla_freshness_hours: src.sla_freshness_hours,
        reset_circuit: resetCircuit,
      }),
    });
    const json = (await res.json()) as { ok?: boolean; error?: string };
    if (!res.ok || !json.ok) {
      pushToast("err", json.error ?? "保存数据源配置失败");
      return;
    }
    pushToast("ok", resetCircuit ? `已解除 ${src.source_key} 熔断` : `已保存 ${src.source_key} 调度配置`);
    setEditingSource(null);
    await loadOverview();
  };

  const rotateToken = async (sourceKey: string) => {
    const res = await fetch(`/api/admin/pipelines/sources/${encodeURIComponent(sourceKey)}/token`, {
      method: "POST",
    });
    const json = (await res.json()) as { ok?: boolean; token?: string; error?: string };
    if (!res.ok || !json.ok || !json.token) {
      pushToast("err", json.error ?? "签发令牌失败");
      return;
    }
    setIssuedToken({ source_key: sourceKey, token: json.token });
    pushToast("ok", `已为 ${sourceKey} 轮换新的外部采集令牌（仅展示一次，请立即保存）`);
    await loadOverview();
  };

  const resolveItem = async (itemId: number, resolution: "accepted" | "rejected") => {
    const res = await fetch(`/api/admin/pipelines/items/${itemId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ resolution }),
    });
    if (res.ok) {
      pushToast("ok", resolution === "accepted" ? "已确认保留该样本并纳入基准价" : "已作废并维持隔离");
      if (selectedRunId) await loadRunDetail(selectedRunId);
    }
  };

  const sum = overview?.summary;

  return (
    <div className="mx-auto max-w-7xl space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-xl font-semibold">采集与迁入中心（6 阶段编排 · 血缘回滚 · SLA 监控）</h1>
          <p className="mt-0.5 text-xs text-[var(--text-muted)]">
            独立常驻 Python Worker 驱动 PG18 持久化队列；支持定时/增量托管源、外部上报网关、分层闸门审批与按批次一键回滚
          </p>
        </div>
        <button
          type="button"
          onClick={() => void refreshAll()}
          className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium hover:bg-[var(--bg-subtle)]"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} /> 刷新态势
        </button>
      </div>

      {/* Top P0 Banner if firing */}
      {(sum?.firing_p0 ?? 0) > 0 && (
        <div className="flex items-center justify-between rounded-lg border border-rose-500/50 bg-rose-500/15 px-3.5 py-2 text-xs text-rose-700 dark:text-rose-200">
          <span className="flex items-center gap-2 font-medium">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            当前存在 {sum?.firing_p0} 条 P0 阻断级告警，请立即前往告警中心处置！
          </span>
          <button
            type="button"
            onClick={() => setTab("alerts")}
            className="rounded bg-rose-600 px-2.5 py-1 text-[11px] font-medium text-white"
          >
            立即查看
          </button>
        </div>
      )}

      {toast && (
        <div
          className={`flex items-center justify-between rounded-lg border px-3.5 py-2 text-xs ${
            toast.kind === "ok"
              ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
              : "border-rose-500/40 bg-rose-500/10 text-rose-700 dark:text-rose-300"
          }`}
        >
          <span>{toast.text}</span>
          <button type="button" onClick={() => setToast(null)} className="ml-3 text-[11px] underline">
            关闭
          </button>
        </div>
      )}

      {issuedToken && (
        <div className="rounded-xl border border-amber-500/50 bg-amber-500/10 p-3.5 text-xs">
          <div className="flex items-center justify-between font-semibold text-amber-800 dark:text-amber-200">
            <span>外部采集器一次性令牌（{issuedToken.source_key}）— 关闭后不再显示明文</span>
            <button type="button" onClick={() => setIssuedToken(null)} className="underline">
              我已复制，关闭
            </button>
          </div>
          <div className="mt-2 select-all rounded bg-black/10 p-2 font-mono text-[11px] dark:bg-black/40">
            X-Collector-Token: {issuedToken.token}
          </div>
          <div className="mt-1.5 text-[11px] text-[var(--text-secondary)]">
            上报入口：<code>POST /api/ingest/runs/register</code> → <code>heartbeat</code> →{" "}
            <code>artifact</code> → <code>complete</code>
          </div>
        </div>
      )}

      {/* 6 Navigation Tabs */}
      <div className="flex flex-wrap gap-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1 text-xs">
        {[
          { k: "overview" as const, l: "1. 态势总览 & SLA", icon: Activity },
          { k: "sources" as const, l: "2. 数据源与定时编排", icon: Sliders },
          {
            k: "runs" as const,
            l: `3. 实时运行与日志${(sum?.running_now ?? 0) > 0 ? ` (${sum?.running_now} 运行中)` : ""}`,
            icon: Clock,
          },
          {
            k: "approval" as const,
            l: `4. 待审批与迁入队列${(sum?.awaiting_approval_now ?? 0) > 0 ? ` (${sum?.awaiting_approval_now})` : ""}`,
            icon: ShieldCheck,
          },
          { k: "qa_rollback" as const, l: "5. 质量门禁与血缘回滚", icon: RotateCcw },
          {
            k: "alerts" as const,
            l: `6. 告警中心 & Webhook${(sum?.firing_total ?? 0) > 0 ? ` (${sum?.firing_total})` : ""}`,
            icon: Bell,
          },
        ].map((item) => {
          const Icon = item.icon;
          return (
            <button
              key={item.k}
              type="button"
              onClick={() => setTab(item.k)}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-medium transition-colors ${
                tab === item.k
                  ? "bg-[var(--accent-primary)] text-white"
                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              <span>{item.l}</span>
            </button>
          );
        })}
      </div>

      {/* TAB 1: Overview & SLA */}
      {tab === "overview" && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3.5">
              <div className="flex items-center justify-between text-xs text-[var(--text-muted)]">
                <span>独立常驻 Worker</span>
                <Cpu className="h-4 w-4 text-[var(--accent-primary)]" />
              </div>
              <div className="mt-1.5 text-2xl font-bold">
                <span className={(sum?.online_workers ?? 0) > 0 ? "text-emerald-600 dark:text-emerald-400" : "text-amber-600"}>
                  {sum?.online_workers ?? 0}
                </span>
                <span className="ml-1 text-xs font-normal text-[var(--text-muted)]">
                  / {sum?.total_workers ?? 0} 节点在线
                </span>
              </div>
              <div className="mt-1 text-[11px] text-[var(--text-muted)]">
                运行中 {sum?.running_now ?? 0} · 排队中 {sum?.queued_now ?? 0}
              </div>
            </div>

            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3.5">
              <div className="text-xs text-[var(--text-muted)]">近 24h 执行成功率</div>
              <div className="mt-1.5 text-2xl font-bold tabular-nums">{sum?.success_rate_24h ?? 100}%</div>
              <div className="mt-1 text-[11px] text-[var(--text-muted)]">
                共 {sum?.runs_24h ?? 0} 次（成功 {sum?.succeeded_24h ?? 0} / 失败 {sum?.failed_24h ?? 0}）
              </div>
            </div>

            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3.5">
              <div className="text-xs text-[var(--text-muted)]">待审批迁入队列</div>
              <div className="mt-1.5 text-2xl font-bold text-amber-600 dark:text-amber-400">
                {sum?.awaiting_approval_now ?? 0}
              </div>
              <div className="mt-1 text-[11px] text-[var(--text-muted)]">
                主目录变更 / 锁冲突 / 熔断拦截批次
              </div>
            </div>

            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3.5">
              <div className="text-xs text-[var(--text-muted)]">活跃触发中告警</div>
              <div className="mt-1.5 text-2xl font-bold">
                <span className={(sum?.firing_p0 ?? 0) > 0 ? "text-rose-600" : ""}>
                  {sum?.firing_total ?? 0}
                </span>
              </div>
              <div className="mt-1 text-[11px] text-[var(--text-muted)]">
                P0: {sum?.firing_p0 ?? 0} · P1: {sum?.firing_p1 ?? 0} · P2: {sum?.firing_p2 ?? 0}
              </div>
            </div>
          </div>

          {/* Sources SLA Matrix */}
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
            <h2 className="text-sm font-semibold">数据源新鲜度 SLA 与近 7 次运行走势</h2>
            <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-2">
              {(overview?.sources ?? []).map((src) => {
                const slaState = src.sla.state;
                return (
                  <div
                    key={src.source_key}
                    className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 text-xs"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="font-semibold">{src.display_name}</div>
                        <div className="mt-0.5 font-mono text-[10px] text-[var(--text-muted)]">
                          {src.source_key} · {src.execution_mode} · 闸门:{src.gate_policy}
                        </div>
                      </div>
                      <span
                        className={`shrink-0 rounded px-2 py-0.5 text-[10px] font-semibold ${
                          slaState === "ok"
                            ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                            : slaState === "paused" || slaState === "breached"
                              ? "bg-rose-500/15 text-rose-700 dark:text-rose-300"
                              : "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                        }`}
                      >
                        {slaState === "ok"
                          ? "SLA 正常"
                          : slaState === "paused"
                            ? "熔断暂停"
                            : slaState === "breached"
                              ? "SLA 超期"
                              : slaState === "warning"
                                ? "即将到期"
                                : "待首跑"}
                      </span>
                    </div>

                    <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--text-muted)]">
                      <span>
                        上次成功：{fmtTime(src.last_success_at)}（SLA {src.sla_freshness_hours}h）
                      </span>
                      <div className="flex items-center gap-1">
                        {src.recent_runs.length === 0 ? (
                          <span className="text-[10px]">暂无历史</span>
                        ) : (
                          src.recent_runs.map((rr) => (
                            <button
                              key={rr.run_id}
                              type="button"
                              title={`${rr.status} · ${fmtTime(rr.created_at)}`}
                              onClick={() => {
                                setSelectedRunId(rr.run_id);
                                setTab("runs");
                              }}
                              className={`h-3.5 w-2.5 rounded-sm ${
                                rr.status === "succeeded"
                                  ? "bg-emerald-500"
                                  : rr.status === "failed"
                                    ? "bg-rose-500"
                                    : rr.status === "awaiting_approval"
                                      ? "bg-amber-500"
                                      : rr.status === "rolled_back"
                                        ? "bg-purple-500"
                                        : "bg-sky-500"
                              }`}
                            />
                          ))
                        )}
                      </div>
                    </div>

                    {src.circuit_reason && (
                      <div className="mt-2 rounded bg-rose-500/10 px-2 py-1 text-[11px] text-rose-700 dark:text-rose-300">
                        熔断原因：{src.circuit_reason}
                      </div>
                    )}

                    <div className="mt-2.5 flex flex-wrap items-center gap-2">
                      {src.execution_mode === "managed_worker" && (
                        <button
                          type="button"
                          onClick={() => void triggerManualRun(src.source_key)}
                          className="inline-flex items-center gap-1 rounded bg-[var(--accent-primary)] px-2.5 py-1 text-[11px] font-medium text-white hover:bg-[var(--accent-primary-hover)]"
                        >
                          <Play className="h-3 w-3" /> 立即触发
                        </button>
                      )}
                      {src.circuit_state === "open_paused" && (
                        <button
                          type="button"
                          onClick={() => void saveSourceEdit(src, true)}
                          className="inline-flex items-center gap-1 rounded border border-emerald-500/50 px-2.5 py-1 text-[11px] text-emerald-700 dark:text-emerald-300"
                        >
                          解除熔断
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          setEditingSource(src);
                          setTab("sources");
                        }}
                        className="rounded border border-[var(--border-strong)] px-2.5 py-1 text-[11px] hover:bg-[var(--bg-subtle)]"
                      >
                        编排配置
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Worker Nodes & Quotas */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 text-xs">
              <h3 className="text-sm font-semibold">独立 Worker 进程心跳</h3>
              <div className="mt-2.5 space-y-2">
                {(overview?.workers ?? []).length === 0 ? (
                  <div className="rounded bg-amber-500/10 p-3 text-amber-800 dark:text-amber-200">
                    暂未检测到独立 Worker 心跳。请运行 <code>start-stack.cmd</code> 或{" "}
                    <code>python -m worker.main</code> 启动常驻 Worker 引擎。
                  </div>
                ) : (
                  (overview?.workers ?? []).map((w) => (
                    <div
                      key={w.worker_id}
                      className="flex items-center justify-between rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2"
                    >
                      <div>
                        <div className="font-mono font-semibold">{w.worker_id}</div>
                        <div className="text-[10px] text-[var(--text-muted)]">
                          Host: {w.hostname} · PID {w.pid} · 并发 {w.active_runs}/{w.max_concurrency}
                        </div>
                      </div>
                      <div className="text-right">
                        <span
                          className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                            w.live_status === "online"
                              ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                              : "bg-zinc-500/15 text-[var(--text-muted)]"
                          }`}
                        >
                          {w.live_status}
                        </span>
                        <div className="mt-0.5 font-mono text-[10px] text-[var(--text-muted)]">
                          {fmtTime(w.last_heartbeat_at)}
                        </div>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>

            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 text-xs">
              <h3 className="text-sm font-semibold">外部 API 日配额水位（api_quota_ledger）</h3>
              <div className="mt-2.5 space-y-2">
                {(overview?.quotas ?? []).length === 0 ? (
                  <div className="py-4 text-center text-[var(--text-muted)]">
                    暂无 API 配额消耗记录（PSA / eBay 等接入后自动实时追踪 80% / 95% 阈值）
                  </div>
                ) : (
                  (overview?.quotas ?? []).map((q, idx) => {
                    const used = Number(q.calls_used ?? 0);
                    const limit = Math.max(1, Number(q.daily_limit ?? 100));
                    const pct = Math.min(100, Math.round((used / limit) * 100));
                    return (
                      <div key={idx} className="rounded border border-[var(--border-subtle)] p-2.5">
                        <div className="flex justify-between font-mono text-[11px]">
                          <span>
                            {String(q.api_provider)} ({String(q.quota_date)})
                          </span>
                          <span>
                            {used} / {limit} ({pct}%)
                          </span>
                        </div>
                        <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded bg-[var(--bg-subtle)]">
                          <div
                            className={`h-full ${pct >= 95 ? "bg-rose-500" : pct >= 80 ? "bg-amber-500" : "bg-emerald-500"}`}
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: Sources & Scheduling */}
      {tab === "sources" && (
        <div className="space-y-4">
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
            <h2 className="text-sm font-semibold">全部数据源调度与熔断编排</h2>
            <div className="mt-3 overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[var(--border-subtle)] text-[11px] text-[var(--text-muted)]">
                  <tr>
                    <th className="py-2 pr-3">数据源</th>
                    <th className="py-2 pr-3">模式 / 闸门</th>
                    <th className="py-2 pr-3">定时计划</th>
                    <th className="py-2 pr-3">熔断 / 令牌</th>
                    <th className="py-2 text-right">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {(overview?.sources ?? []).map((s) => (
                    <tr key={s.source_key}>
                      <td className="py-2.5 pr-3">
                        <div className="font-semibold">{s.display_name}</div>
                        <div className="font-mono text-[10px] text-[var(--text-muted)]">{s.source_key}</div>
                      </td>
                      <td className="py-2.5 pr-3 text-[11px]">
                        <div>{s.execution_mode}</div>
                        <div className="text-[10px] text-[var(--text-muted)]">{s.gate_policy}</div>
                      </td>
                      <td className="py-2.5 pr-3 font-mono text-[11px]">
                        <div>
                          {s.schedule_enabled ? "启用" : "停用"} ·{" "}
                          {s.schedule_type === "daily_time"
                            ? `每日 ${s.run_time_hhmm}`
                            : s.schedule_type === "interval_min"
                              ? `每 ${s.interval_minutes} 分钟`
                              : "按需触发"}
                        </div>
                        <div className="text-[10px] text-[var(--text-muted)]">
                          下次：{fmtTime(s.next_run_at)}
                        </div>
                      </td>
                      <td className="py-2.5 pr-3 text-[11px]">
                        <span
                          className={`rounded px-1.5 py-0.5 font-mono text-[10px] ${
                            s.circuit_state === "closed"
                              ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                              : "bg-rose-500/15 text-rose-700 dark:text-rose-300"
                          }`}
                        >
                          {s.circuit_state}
                        </span>
                        {s.collector_token_hint && (
                          <div className="mt-0.5 font-mono text-[10px] text-[var(--text-muted)]">
                            Token: {s.collector_token_hint}
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 text-right">
                        <div className="inline-flex flex-wrap justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => setEditingSource({ ...s })}
                            className="rounded border border-[var(--border-strong)] px-2 py-1 text-[11px] hover:bg-[var(--bg-subtle)]"
                          >
                            配置
                          </button>
                          {s.execution_mode === "managed_worker" && (
                            <button
                              type="button"
                              onClick={() => void triggerManualRun(s.source_key)}
                              className="rounded bg-[var(--accent-primary)] px-2 py-1 text-[11px] text-white"
                            >
                              触发
                            </button>
                          )}
                          {s.execution_mode === "external_push" && (
                            <button
                              type="button"
                              onClick={() => void rotateToken(s.source_key)}
                              className="inline-flex items-center gap-1 rounded border border-[var(--border-strong)] px-2 py-1 text-[11px]"
                            >
                              <KeyRound className="h-3 w-3" /> 签发/轮换令牌
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* SNKRDUNK Targeted Manual Run */}
            <div className="mt-4 flex flex-wrap items-end gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 text-xs">
              <div>
                <div className="font-medium">SNKRDUNK 定向增量拉取（测试/补采）</div>
                <div className="text-[10px] text-[var(--text-muted)]">
                  可指定系列码（如 m7 / m6a）或留空按 hot/standard 层级续跑，遇 403/429 自动合规熔断
                </div>
              </div>
              <input
                value={snkrSetFilter}
                onChange={(e) => setSnkrSetFilter(e.target.value)}
                placeholder="系列码（可选，如 m7）"
                className="rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 py-1 font-mono"
              />
              <input
                type="number"
                min={1}
                max={300}
                value={snkrBatchLimit}
                onChange={(e) => setSnkrBatchLimit(Number(e.target.value))}
                className="w-20 rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 py-1 font-mono"
                title="本次拉取映射上限"
              />
              <button
                type="button"
                onClick={() =>
                  void triggerManualRun("price_snkrdunk_daily", {
                    set_code: snkrSetFilter.trim() || undefined,
                    batch_limit: snkrBatchLimit,
                  })
                }
                className="inline-flex items-center gap-1 rounded-md bg-[var(--accent-primary)] px-3 py-1.5 font-medium text-white"
              >
                <Play className="h-3.5 w-3.5" /> 发起 SNKRDUNK 采集
              </button>
            </div>
            {/* Phase 2 Targeted POP & Catalog Incremental Launchers */}
            <div className="mt-3 grid grid-cols-1 gap-3 lg:grid-cols-2">
              <div className="flex flex-wrap items-end gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 text-xs">
                <div className="w-full">
                  <div className="font-medium">Phase 2 · CGC / ARS / GEA 直连 POP 定向补采</div>
                  <div className="text-[10px] text-[var(--text-muted)]">
                    内置防假零红线门禁与 403/429 合规熔断，结果直写 card_population_snapshots (agency_direct)
                  </div>
                </div>
                <select
                  value={popAgencyKey}
                  onChange={(e) => setPopAgencyKey(e.target.value as "pop_cgc" | "pop_ars" | "pop_gea")}
                  className="rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 py-1 font-mono"
                >
                  <option value="pop_cgc">CGC (pop_cgc)</option>
                  <option value="pop_ars">ARS (pop_ars)</option>
                  <option value="pop_gea">GEA (pop_gea)</option>
                </select>
                <input
                  value={popSetFilter}
                  onChange={(e) => setPopSetFilter(e.target.value)}
                  placeholder="系列码（可选）"
                  className="w-28 rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 py-1 font-mono"
                />
                <input
                  type="number"
                  min={1}
                  max={200}
                  value={popBatchLimit}
                  onChange={(e) => setPopBatchLimit(Number(e.target.value))}
                  className="w-16 rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 py-1 font-mono"
                />
                <button
                  type="button"
                  onClick={() =>
                    void triggerManualRun(popAgencyKey, {
                      set_code: popSetFilter.trim() || undefined,
                      batch_limit: popBatchLimit,
                    })
                  }
                  className="inline-flex items-center gap-1 rounded-md bg-[var(--accent-primary)] px-3 py-1.5 font-medium text-white"
                >
                  <Play className="h-3.5 w-3.5" /> 拉取 POP
                </button>
              </div>

              <div className="flex flex-wrap items-end gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 text-xs">
                <div className="w-full">
                  <div className="font-medium">Phase 2 · slabx 主目录增量发现（强审批 + 缺图联动）</div>
                  <div className="text-[10px] text-[var(--text-muted)]">
                    发现新系列/新卡后强制挂起至「待审批队列」展示 Diff 与锁冲突；审批入库后自动同步缺图至 /media
                  </div>
                </div>
                <input
                  value={slabxFeedUrl}
                  onChange={(e) => setSlabxFeedUrl(e.target.value)}
                  placeholder="增量 JSON Feed URL（或使用已保存配置）"
                  className="min-w-0 flex-1 rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 py-1 font-mono text-[11px]"
                />
                <button
                  type="button"
                  onClick={() =>
                    void triggerManualRun("catalog_slabx_incremental", {
                      feed_url: slabxFeedUrl.trim() || undefined,
                    })
                  }
                  className="inline-flex items-center gap-1 rounded-md bg-[var(--accent-primary)] px-3 py-1.5 font-medium text-white"
                >
                  <Play className="h-3.5 w-3.5" /> 发现目录增量
                </button>
              </div>
              <div className="flex flex-wrap items-end gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 text-xs">
                <div className="w-full">
                  <div className="font-medium">Phase 3 · 配额驱动源（eBay / PSA）与双端 4 级图片缓存预热</div>
                  <div className="text-[10px] text-[var(--text-muted)]">
                    eBay/PSA 受 api_quota_ledger 80%/95% 守卫保护；媒体预热自动刷新 Web (:3100) 与 App (:3000) 热门封面/卡图本地缓存
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void triggerManualRun("media_oss_sync_and_warm", { warm_set_covers_limit: 20, warm_card_images_limit: 24 })}
                  className="inline-flex items-center gap-1 rounded-md bg-[var(--accent-primary)] px-3 py-1.5 font-medium text-white"
                >
                  <Play className="h-3.5 w-3.5" /> 立即预热双端缓存
                </button>
                <button
                  type="button"
                  onClick={() => void triggerManualRun("pop_psa_official_quota", { batch_limit: 15 })}
                  className="inline-flex items-center gap-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 py-1.5 font-medium hover:bg-[var(--bg-subtle)]"
                >
                  <Play className="h-3.5 w-3.5" /> 触发 PSA 配额队列
                </button>
                <button
                  type="button"
                  onClick={() => void triggerManualRun("price_ebay_en_incremental", { batch_limit: 20 })}
                  className="inline-flex items-center gap-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 py-1.5 font-medium hover:bg-[var(--bg-subtle)]"
                >
                  <Play className="h-3.5 w-3.5" /> 触发 eBay 分层行情
                </button>
              </div>
            </div>
          </div>

          {editingSource && (
            <div className="rounded-xl border border-[var(--accent-primary)]/50 bg-[var(--bg-surface)] p-4 text-xs">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold">编辑数据源配置：{editingSource.display_name}</h3>
                <button type="button" onClick={() => setEditingSource(null)} className="text-[var(--text-muted)] underline">
                  取消
                </button>
              </div>
              <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3 lg:grid-cols-6">
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={editingSource.schedule_enabled}
                    onChange={(e) =>
                      setEditingSource({ ...editingSource, schedule_enabled: e.target.checked })
                    }
                  />
                  启用自动调度
                </label>
                <div>
                  <label className="mb-1 block text-[11px] text-[var(--text-muted)]">每日时间 (HH:MM)</label>
                  <input
                    type="time"
                    value={editingSource.run_time_hhmm ?? "09:30"}
                    onChange={(e) =>
                      setEditingSource({ ...editingSource, run_time_hhmm: e.target.value })
                    }
                    className="w-full rounded border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2 py-1 font-mono"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-[var(--text-muted)]">闸门策略</label>
                  <select
                    value={editingSource.gate_policy}
                    onChange={(e) =>
                      setEditingSource({ ...editingSource, gate_policy: e.target.value })
                    }
                    className="w-full rounded border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2 py-1"
                  >
                    <option value="auto_with_breaker">自动入库 + 熔断保护</option>
                    <option value="manual_approval">强制人工审批</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-[var(--text-muted)]">限流 RPM</label>
                  <input
                    type="number"
                    min={1}
                    value={editingSource.rate_limit_rpm}
                    onChange={(e) =>
                      setEditingSource({ ...editingSource, rate_limit_rpm: Number(e.target.value) })
                    }
                    className="w-full rounded border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2 py-1 font-mono"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-[var(--text-muted)]">SLA 新鲜度 (小时)</label>
                  <input
                    type="number"
                    min={1}
                    value={editingSource.sla_freshness_hours}
                    onChange={(e) =>
                      setEditingSource({
                        ...editingSource,
                        sla_freshness_hours: Number(e.target.value),
                      })
                    }
                    className="w-full rounded border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2 py-1 font-mono"
                  />
                </div>
                <div className="flex items-end gap-2">
                  <button
                    type="button"
                    onClick={() => void saveSourceEdit(editingSource, false)}
                    className="w-full rounded-md bg-[var(--accent-primary)] px-3 py-1.5 font-medium text-white"
                  >
                    保存生效
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 3: Real-time Runs & 6-Stage Logs */}
      {tab === "runs" && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          <div className="space-y-3 lg:col-span-6">
            <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 text-xs">
              <select
                value={runSourceFilter}
                onChange={(e) => {
                  setRunSourceFilter(e.target.value);
                  setRunsPage(1);
                }}
                className="rounded border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2 py-1"
              >
                <option value="">全部数据源</option>
                {(overview?.sources ?? []).map((s) => (
                  <option key={s.source_key} value={s.source_key}>
                    {s.source_key}
                  </option>
                ))}
              </select>
              <select
                value={runStatusFilter}
                onChange={(e) => {
                  setRunStatusFilter(e.target.value);
                  setRunsPage(1);
                }}
                className="rounded border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2 py-1"
              >
                <option value="">全部状态</option>
                <option value="queued">queued</option>
                <option value="running">running</option>
                <option value="awaiting_approval">awaiting_approval</option>
                <option value="succeeded">succeeded</option>
                <option value="failed">failed</option>
                <option value="rolled_back">rolled_back</option>
              </select>
              <span className="ml-auto text-[var(--text-muted)]">共 {runsTotal} 条批次</span>
            </div>

            <div className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
              <div className="divide-y divide-[var(--border-subtle)]">
                {runs.length === 0 ? (
                  <div className="p-8 text-center text-xs text-[var(--text-muted)]">暂无采集运行记录</div>
                ) : (
                  runs.map((r) => (
                    <div
                      key={r.run_id}
                      onClick={() => setSelectedRunId(r.run_id)}
                      className={`cursor-pointer p-3 text-xs transition-colors ${
                        selectedRunId === r.run_id
                          ? "bg-[var(--accent-soft)]"
                          : "hover:bg-[var(--bg-subtle)]/50"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="font-semibold">
                          {r.source_key}
                          <span className="ml-2 font-mono text-[10px] font-normal text-[var(--text-muted)]">
                            {r.run_id.slice(0, 8)}
                          </span>
                        </div>
                        <span className={`rounded px-2 py-0.5 font-mono text-[10px] font-semibold ${statusPillClass(r.status)}`}>
                          {r.status} · {r.progress_pct}%
                        </span>
                      </div>
                      <div className="mt-1 flex flex-wrap items-center justify-between text-[11px] text-[var(--text-muted)]">
                        <span>
                          触发：{r.trigger_type} ({r.triggered_by}) · 阶段：{r.current_stage}
                        </span>
                        <span className="font-mono text-[10px]">{fmtTime(r.created_at)}</span>
                      </div>
                      {r.error_message && (
                        <div className="mt-1 truncate text-[11px] text-rose-600 dark:text-rose-400">
                          {r.error_message}
                        </div>
                      )}
                    </div>
                  ))
                )}
              </div>
            </div>

            <PaginationBar
              page={runsPage}
              pageSize={runsPageSize}
              total={runsTotal}
              loading={loading}
              onPageChange={setRunsPage}
              onPageSizeChange={(sz) => {
                setRunsPageSize(sz);
                setRunsPage(1);
              }}
            />
          </div>

          {/* Right: 6-Stage Pipeline Detail & Live Logs */}
          <div className="lg:col-span-6">
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 text-xs">
              {!runDetail ? (
                <div className="py-12 text-center text-[var(--text-muted)]">
                  在左侧点击任一批次查看 6 阶段进度、实时结构化日志与血缘回滚操作
                </div>
              ) : (
                <div className="space-y-4">
                  <div className="flex flex-wrap items-start justify-between gap-2 border-b border-[var(--border-subtle)] pb-3">
                    <div>
                      <div className="text-sm font-semibold">{runDetail.run.source_name}</div>
                      <div className="mt-0.5 font-mono text-[10px] text-[var(--text-muted)]">
                        run_id: {runDetail.run.run_id}
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {["queued", "running"].includes(runDetail.run.status) && (
                        <button
                          type="button"
                          onClick={() => void runAction(runDetail.run.run_id, "cancel")}
                          className="inline-flex items-center gap-1 rounded border border-rose-500/50 px-2 py-1 text-[11px] text-rose-600"
                        >
                          <Square className="h-3 w-3" /> 取消任务
                        </button>
                      )}
                      {["failed", "cancelled"].includes(runDetail.run.status) && (
                        <button
                          type="button"
                          onClick={() => void runAction(runDetail.run.run_id, "retry")}
                          className="inline-flex items-center gap-1 rounded bg-[var(--accent-primary)] px-2.5 py-1 text-[11px] text-white"
                        >
                          <Play className="h-3 w-3" /> 断点续跑
                        </button>
                      )}
                      {["succeeded", "partial"].includes(runDetail.run.status) && (
                        <button
                          type="button"
                          onClick={() => void runAction(runDetail.run.run_id, "rollback")}
                          className="inline-flex items-center gap-1 rounded border border-purple-500/50 px-2.5 py-1 text-[11px] text-purple-700 dark:text-purple-300"
                        >
                          <RotateCcw className="h-3 w-3" /> 按批次一键回滚
                        </button>
                      )}
                    </div>
                  </div>

                  {/* 6-Stage Progress */}
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                    {runDetail.stages.map((st) => (
                      <div
                        key={st.stage_name}
                        className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2"
                      >
                        <div className="flex items-center justify-between text-[11px] font-medium">
                          <span>{STAGE_LABELS[st.stage_name] ?? st.stage_name}</span>
                          <span className={`rounded px-1 py-0.5 font-mono text-[9px] ${statusPillClass(st.status)}`}>
                            {st.status}
                          </span>
                        </div>
                        <div className="mt-1 font-mono text-[10px] text-[var(--text-muted)]">
                          入:{st.records_in} / 出:{st.records_out} / 错:{st.records_error}
                        </div>
                        <div className="font-mono text-[10px] text-[var(--text-muted)]">
                          耗时：{st.duration_ms != null ? `${st.duration_ms}ms` : "—"}
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* Media Sync Linkage Banner if catalog run introduced missing artworks */}
                  {Boolean(runDetail.run.metrics_json?.media_sync) && (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-800 dark:text-amber-200">
                      <span>
                        媒体联动：本批入库新增{" "}
                        {String(
                          (runDetail.run.metrics_json.media_sync as Record<string, unknown>)
                            ?.missing_set_covers_queued ?? 0,
                        )}{" "}
                        个缺封面系列、
                        {String(
                          (runDetail.run.metrics_json.media_sync as Record<string, unknown>)
                            ?.missing_card_images_queued ?? 0,
                        )}{" "}
                        张缺主卡图
                      </span>
                      <Link
                        href="/media"
                        className="rounded bg-[var(--accent-primary)] px-2 py-0.5 font-medium text-white"
                      >
                        前往 /media 补图队列 →
                      </Link>
                    </div>
                  )}

                  {/* Structured Live Log Stream */}
                  <div>
                    <div className="mb-1.5 flex items-center justify-between">
                      <span className="font-semibold">结构化实时日志（{runDetail.logs.length} 条）</span>
                      <select
                        value={logLevel}
                        onChange={(e) => setLogLevel(e.target.value)}
                        className="rounded border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2 py-0.5 text-[11px]"
                      >
                        <option value="">全部级别</option>
                        <option value="INFO">INFO</option>
                        <option value="WARN">WARN</option>
                        <option value="ERROR">ERROR</option>
                      </select>
                    </div>
                    <div className="max-h-72 space-y-1 overflow-y-auto rounded-lg bg-[#0d1117] p-2.5 font-mono text-[11px] text-zinc-200">
                      {runDetail.logs.length === 0 ? (
                        <div className="text-zinc-500">暂无日志</div>
                      ) : (
                        runDetail.logs.map((l) => (
                          <div key={l.log_id} className="leading-relaxed">
                            <span className="text-zinc-500">[{fmtTime(l.created_at)}]</span>{" "}
                            <span
                              className={
                                l.level === "ERROR"
                                  ? "text-rose-400"
                                  : l.level === "WARN"
                                    ? "text-amber-300"
                                    : "text-emerald-400"
                              }
                            >
                              {l.level}
                            </span>{" "}
                            <span className="text-sky-300">[{l.stage_name}]</span> {l.message}
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: Approval Queue + Built-in SQLite Migration Uploader */}
      {tab === "approval" && (
        <div className="space-y-5">
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 text-xs">
            <h2 className="text-sm font-semibold">
              待审批放行队列（{approvalRuns.length} 批等待管理员确认）
            </h2>
            {approvalRuns.length === 0 ? (
              <div className="py-6 text-center text-[var(--text-muted)]">
                当前没有挂起的待审批批次（所有高频且无异常的批次已自动放行入库）
              </div>
            ) : (
              <div className="mt-3 space-y-3">
                {approvalRuns.map((r) => (
                  <div
                    key={r.run_id}
                    className="rounded-lg border border-amber-500/40 bg-amber-500/5 p-3.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <span className="font-semibold">{r.source_name}</span>
                        <span className="ml-2 font-mono text-[10px] text-[var(--text-muted)]">
                          {r.run_id}
                        </span>
                      </div>
                      <span className="font-mono text-[10px] text-[var(--text-muted)]">
                        {fmtTime(r.created_at)}
                      </span>
                    </div>
                    <div className="mt-1.5 text-amber-800 dark:text-amber-200">
                      拦截原因：{r.approval_reason ?? "触发分层闸门审批"}
                    </div>
                    {r.diff_summary_json && (
                      <pre className="mt-2 max-h-36 overflow-auto rounded bg-black/5 p-2 font-mono text-[10px] dark:bg-black/30">
                        {JSON.stringify(r.diff_summary_json, null, 2)}
                      </pre>
                    )}
                    <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
                      <label className="inline-flex items-center gap-1.5 text-[11px]">
                        <input
                          type="checkbox"
                          checked={Boolean(forceLockMap[r.run_id])}
                          onChange={(e) =>
                            setForceLockMap((m) => ({ ...m, [r.run_id]: e.target.checked }))
                          }
                        />
                        允许覆盖已加锁的人工覆盖字段（默认保护人工锁）
                      </label>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedRunId(r.run_id);
                            setTab("runs");
                          }}
                          className="rounded border border-[var(--border-strong)] px-2.5 py-1 text-[11px]"
                        >
                          查看日志与锁样本
                        </button>
                        <button
                          type="button"
                          onClick={() => void runAction(r.run_id, "reject")}
                          className="inline-flex items-center gap-1 rounded border border-rose-500/50 px-2.5 py-1 text-[11px] text-rose-600"
                        >
                          <XCircle className="h-3.5 w-3.5" /> 驳回丢弃
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            void runAction(r.run_id, "approve", {
                              force_override_locked: Boolean(forceLockMap[r.run_id]),
                            })
                          }
                          className="inline-flex items-center gap-1 rounded bg-emerald-600 px-3 py-1 text-[11px] font-medium text-white"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" /> 批准迁入（交 Worker 续跑 Stage 4-6）
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Embedded original SQLite migration center (path / ZIP upload) */}
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
            <MigrationsCenterClient />
          </div>
        </div>
      )}

      {/* TAB 5: QA Gates, Outlier Quarantine & Run Rollback */}
      {tab === "qa_rollback" && (
        <div className="space-y-4">
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 text-xs">
            <h2 className="text-sm font-semibold">已入库批次 QA 验收与一键血缘回滚</h2>
            <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
              按 <code>run_id</code> 精准追溯并回滚单次批次写入的全部成交/走势/POP/汇率与卡片补丁，自动触发汇总重算并写入审计账本
            </p>
            <div className="mt-3 overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[var(--border-subtle)] text-[11px] text-[var(--text-muted)]">
                  <tr>
                    <th className="py-2 pr-3">批次 / 数据源</th>
                    <th className="py-2 pr-3">状态</th>
                    <th className="py-2 pr-3">写入指标</th>
                    <th className="py-2 pr-3">QA 验收</th>
                    <th className="py-2 text-right">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {runs.map((r) => {
                    const qaPassed = (r.qa_report_json as { passed?: boolean } | null)?.passed;
                    return (
                      <tr key={r.run_id}>
                        <td className="py-2 pr-3">
                          <div className="font-semibold">{r.source_key}</div>
                          <div className="font-mono text-[10px] text-[var(--text-muted)]">
                            {r.run_id} · {fmtTime(r.finished_at ?? r.created_at)}
                          </div>
                        </td>
                        <td className="py-2 pr-3">
                          <span className={`rounded px-2 py-0.5 font-mono text-[10px] ${statusPillClass(r.status)}`}>
                            {r.status}
                          </span>
                        </td>
                        <td className="py-2 pr-3 font-mono text-[11px]">
                          读:{String(r.metrics_json?.read ?? 0)} · 增:{String(r.metrics_json?.inserted ?? 0)} ·
                          改:{String(r.metrics_json?.updated ?? 0)} · 隔离:{String(r.metrics_json?.outliers ?? 0)}
                        </td>
                        <td className="py-2 pr-3">
                          {qaPassed === true ? (
                            <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
                              <ShieldCheck className="h-3.5 w-3.5" /> PASS
                            </span>
                          ) : qaPassed === false ? (
                            <span className="inline-flex items-center gap-1 text-rose-600 dark:text-rose-400">
                              <ShieldAlert className="h-3.5 w-3.5" /> FAIL
                            </span>
                          ) : (
                            <span className="text-[var(--text-muted)]">—</span>
                          )}
                        </td>
                        <td className="py-2 text-right">
                          <div className="inline-flex gap-1.5">
                            <button
                              type="button"
                              onClick={() => setSelectedRunId(r.run_id)}
                              className="rounded border border-[var(--border-strong)] px-2 py-1 text-[11px]"
                            >
                              查样本/隔离区
                            </button>
                            {["succeeded", "partial"].includes(r.status) && (
                              <button
                                type="button"
                                onClick={() => void runAction(r.run_id, "rollback")}
                                className="inline-flex items-center gap-1 rounded border border-purple-500/50 px-2 py-1 text-[11px] text-purple-700 dark:text-purple-300"
                              >
                                <RotateCcw className="h-3 w-3" /> 一键回滚
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {runDetail && (
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 text-xs">
              <h3 className="text-sm font-semibold">
                批次 {runDetail.run.run_id.slice(0, 8)} 样本、锁冲突与离群隔离区（{runDetail.items.length} 条）
              </h3>
              <div className="mt-2.5 overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-[var(--border-subtle)] text-[11px] text-[var(--text-muted)]">
                    <tr>
                      <th className="py-2 pr-3">类型</th>
                      <th className="py-2 pr-3">目标表 / 主键</th>
                      <th className="py-2 pr-3">原因 / 变更摘要</th>
                      <th className="py-2 pr-3">处理状态</th>
                      <th className="py-2 text-right">操作</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-subtle)]">
                    {runDetail.items.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="py-6 text-center text-[var(--text-muted)]">
                          该批次无隔离/异常数据样本
                        </td>
                      </tr>
                    ) : (
                      runDetail.items.map((it) => (
                        <tr key={it.item_id}>
                          <td className="py-2 pr-3 font-mono text-[10px]">{it.item_type}</td>
                          <td className="py-2 pr-3 font-mono text-[10px]">
                            <div>
                              {it.target_schema}.{it.target_table}
                            </div>
                            <div className="text-[var(--text-muted)]">{it.record_pk}</div>
                          </td>
                          <td className="py-2 pr-3 max-w-md text-[11px]">
                            <div>{it.reason ?? "正常抽样/变更快照"}</div>
                            {it.raw_payload_ref && (
                              <div className="font-mono text-[10px] text-[var(--text-muted)]">
                                失败报文：{it.raw_payload_ref}
                              </div>
                            )}
                          </td>
                          <td className="py-2 pr-3 font-mono text-[10px]">{it.resolution_status}</td>
                          <td className="py-2 text-right">
                            {it.item_type === "outlier_quarantine" && it.resolution_status === "pending" && (
                              <div className="inline-flex gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => void resolveItem(it.item_id, "accepted")}
                                  className="rounded bg-emerald-600 px-2 py-0.5 text-[10px] text-white"
                                >
                                  确认保留
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void resolveItem(it.item_id, "rejected")}
                                  className="rounded border border-rose-500/50 px-2 py-0.5 text-[10px] text-rose-600"
                                >
                                  作废隔离
                                </button>
                              </div>
                            )}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 6: Alerts & Webhooks */}
      {tab === "alerts" && (
        <PipelinesAlertsTab
          onSelectRun={(rid) => {
            setSelectedRunId(rid);
            setTab("runs");
          }}
          onToast={pushToast}
        />
      )}
    </div>
  );
}
