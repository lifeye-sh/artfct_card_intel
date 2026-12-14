"use client";

import { useCallback, useEffect, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  FileClock,
  Lock,
  RefreshCw,
  RotateCcw,
  Unlock,
} from "lucide-react";
import type { AuditLogRow, ManualOverrideRow } from "@/lib/audit";
import { PaginationBar } from "@/components/PaginationBar";

function fmtDate(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString("zh-CN", { hour12: false });
}

export function AuditCenterClient() {
  const [tab, setTab] = useState<"audit" | "overrides">("audit");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  // Audit logs state
  const [logs, setLogs] = useState<AuditLogRow[]>([]);
  const [logsTotal, setLogsTotal] = useState(0);
  const [auditPage, setAuditPage] = useState(1);
  const [auditPageSize, setAuditPageSize] = useState(25);
  const [filterAction, setFilterAction] = useState("");
  const [filterTable, setFilterTable] = useState("");
  const [filterPk, setFilterPk] = useState("");
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [rollingBackId, setRollingBackId] = useState<number | null>(null);

  // Manual overrides state
  const [overrides, setOverrides] = useState<ManualOverrideRow[]>([]);
  const [overridesTotal, setOverridesTotal] = useState(0);
  const [overridePage, setOverridePage] = useState(1);
  const [overridePageSize, setOverridePageSize] = useState(30);
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());
  const [unlocking, setUnlocking] = useState(false);

  useEffect(() => {
    setAuditPage(1);
    setOverridePage(1);
  }, [filterAction, filterTable, filterPk]);

  const fetchAudit = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({
        limit: String(auditPageSize),
        offset: String((auditPage - 1) * auditPageSize),
      });
      if (filterAction) qs.set("action", filterAction);
      if (filterTable.trim()) qs.set("table", filterTable.trim());
      if (filterPk.trim()) qs.set("recordPk", filterPk.trim());
      const res = await fetch(`/api/admin/audit?${qs.toString()}`, { cache: "no-store" });
      const json = (await res.json()) as {
        ok?: boolean;
        items?: AuditLogRow[];
        total?: number;
        error?: string;
      };
      if (!res.ok || !json.ok) {
        setError(json.error ?? "加载审计日志失败");
        setLogs([]);
        setLogsTotal(0);
        return;
      }
      setLogs(json.items ?? []);
      setLogsTotal(json.total ?? 0);
    } catch {
      setError("网络请求异常，请确认 PostgreSQL 18 服务已启动");
    } finally {
      setLoading(false);
    }
  }, [filterAction, filterTable, filterPk, auditPage, auditPageSize]);

  const fetchOverrides = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({
        limit: String(overridePageSize),
        offset: String((overridePage - 1) * overridePageSize),
      });
      if (filterTable.trim()) qs.set("table", filterTable.trim());
      if (filterPk.trim()) qs.set("recordPk", filterPk.trim());
      const res = await fetch(`/api/admin/overrides?${qs.toString()}`, { cache: "no-store" });
      const json = (await res.json()) as {
        ok?: boolean;
        items?: ManualOverrideRow[];
        total?: number;
        error?: string;
      };
      if (!res.ok || !json.ok) {
        setError(json.error ?? "加载人工覆盖锁失败");
        setOverrides([]);
        setOverridesTotal(0);
        return;
      }
      setOverrides(json.items ?? []);
      setOverridesTotal(json.total ?? 0);
      setSelectedKeys(new Set());
    } catch {
      setError("网络请求异常，请确认 PostgreSQL 18 服务已启动");
    } finally {
      setLoading(false);
    }
  }, [filterTable, filterPk, overridePage, overridePageSize]);

  useEffect(() => {
    if (tab === "audit") {
      void fetchAudit();
    } else {
      void fetchOverrides();
    }
  }, [tab, fetchAudit, fetchOverrides]);

  const handleRollback = async (logId: number) => {
    if (!window.confirm(`确认回滚审计日志 #${logId}？系统将在事务中恢复变更前数据并写入回滚记录。`)) {
      return;
    }
    setRollingBackId(logId);
    setToast(null);
    setError(null);
    try {
      const res = await fetch(`/api/admin/audit/${logId}/rollback`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        rollbackLogId?: number;
        target?: string;
        error?: string;
      };
      if (!res.ok || !json.ok) {
        setError(json.error ?? "回滚失败");
        return;
      }
      setToast(`回滚成功：已恢复 ${json.target}（生成回滚日志 #${json.rollbackLogId}）`);
      await fetchAudit();
    } finally {
      setRollingBackId(null);
    }
  };

  const overrideKey = (r: ManualOverrideRow) =>
    `${r.schema_name}|${r.table_name}|${r.record_pk}|${r.field_name}`;

  const toggleOverrideKey = (key: string) => {
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const handleUnlockSelected = async (targets: ManualOverrideRow[]) => {
    if (targets.length === 0) return;
    if (!window.confirm(`确认解锁选中的 ${targets.length} 条字段覆盖锁？解锁后下次 SQLite 增量同步将允许更新这些字段。`)) {
      return;
    }
    setUnlocking(true);
    setToast(null);
    setError(null);
    try {
      const res = await fetch("/api/admin/overrides/unlock", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          targets: targets.map((t) => ({
            schemaName: t.schema_name,
            tableName: t.table_name,
            recordPk: t.record_pk,
            fieldName: t.field_name,
          })),
        }),
      });
      const json = (await res.json()) as { ok?: boolean; unlockedCount?: number; error?: string };
      if (!res.ok || !json.ok) {
        setError(json.error ?? "解锁失败");
        return;
      }
      setToast(`已成功解锁 ${json.unlockedCount ?? 0} 条字段覆盖锁`);
      await fetchOverrides();
    } finally {
      setUnlocking(false);
    }
  };

  return (
    <div className="mx-auto max-w-7xl space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">审计日志、一键回滚与人工覆盖锁</h1>
          <p className="mt-0.5 text-xs text-[var(--text-muted)]">
            所有后台修改自动记录前后 JSON 快照并写入字段锁，保护 SQLite 增量同步不误覆人工校正成果
          </p>
        </div>

        <div className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-0.5 text-xs">
          <button
            type="button"
            onClick={() => setTab("audit")}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 font-medium ${
              tab === "audit"
                ? "bg-[var(--accent-primary)] text-white"
                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
          >
            <FileClock className="h-3.5 w-3.5" />
            审计日志与回滚 ({logsTotal})
          </button>
          <button
            type="button"
            onClick={() => setTab("overrides")}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 font-medium ${
              tab === "overrides"
                ? "bg-[var(--accent-primary)] text-white"
                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
            }`}
          >
            <Lock className="h-3.5 w-3.5" />
            人工覆盖锁 ({overridesTotal})
          </button>
        </div>
      </div>

      {/* Filter Bar */}
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 text-xs">
        {tab === "audit" && (
          <select
            value={filterAction}
            onChange={(e) => setFilterAction(e.target.value)}
            className="rounded-md border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2.5 py-1.5 outline-none"
          >
            <option value="">全部操作类型</option>
            <option value="create">create</option>
            <option value="update">update</option>
            <option value="batch_update">batch_update</option>
            <option value="media_upload">media_upload</option>
            <option value="slang_promote">slang_promote</option>
            <option value="delete">delete</option>
            <option value="rollback">rollback</option>
          </select>
        )}
        <input
          type="text"
          value={filterTable}
          onChange={(e) => setFilterTable(e.target.value)}
          placeholder="筛选表名（如 catalog.sets）"
          className="w-48 rounded-md border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2.5 py-1.5 outline-none"
        />
        <input
          type="text"
          value={filterPk}
          onChange={(e) => setFilterPk(e.target.value)}
          placeholder="筛选主键（如 PTCG-JP-SV2A）"
          className="w-52 rounded-md border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2.5 py-1.5 outline-none"
        />
        <button
          type="button"
          onClick={() => (tab === "audit" ? void fetchAudit() : void fetchOverrides())}
          disabled={loading}
          className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-strong)] px-3 py-1.5 font-medium hover:bg-[var(--bg-subtle)]"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          查询
        </button>

        {tab === "overrides" && selectedKeys.size > 0 && (
          <button
            type="button"
            disabled={unlocking}
            onClick={() =>
              void handleUnlockSelected(overrides.filter((o) => selectedKeys.has(overrideKey(o))))
            }
            className="ml-auto inline-flex items-center gap-1.5 rounded-md bg-amber-600 px-3 py-1.5 font-medium text-white hover:bg-amber-700 disabled:opacity-50"
          >
            <Unlock className="h-3.5 w-3.5" />
            批量解锁 ({selectedKeys.size})
          </button>
        )}
      </div>

      {toast && (
        <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3.5 py-2.5 text-xs text-emerald-700 dark:text-emerald-300">
          {toast}
        </div>
      )}
      {error && (
        <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-700 dark:text-rose-300">
          {error}
        </div>
      )}

      {tab === "audit" ? (
        <div className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
          {logs.length === 0 ? (
            <div className="p-8 text-center text-xs text-[var(--text-muted)]">
              {loading ? "加载中..." : "暂无符合条件的审计日志记录。"}
            </div>
          ) : (
            <div className="divide-y divide-[var(--border-subtle)] text-xs">
              {logs.map((log) => {
                const expanded = expandedId === log.log_id;
                const canRollback =
                  log.reverted_by_log_id === null &&
                  log.action !== "rollback" &&
                  log.action !== "import_apply";
                return (
                  <div key={log.log_id} className="p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => setExpandedId(expanded ? null : log.log_id)}
                        className="flex items-center gap-2 text-left"
                      >
                        {expanded ? (
                          <ChevronDown className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                        ) : (
                          <ChevronRight className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                        )}
                        <span className="font-mono text-[var(--text-muted)]">#{log.log_id}</span>
                        <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-medium">
                          {log.action}
                        </span>
                        <span className="font-mono font-medium">
                          {log.schema_name}.{log.table_name}
                        </span>
                        <span className="font-mono text-[var(--text-secondary)]">({log.record_pk})</span>
                        {log.changed_fields?.length > 0 && (
                          <span className="text-[11px] text-[var(--text-muted)]">
                            字段：{log.changed_fields.join(", ")}
                          </span>
                        )}
                      </button>

                      <div className="flex items-center gap-2.5">
                        <span className="text-[11px] text-[var(--text-muted)]">
                          {log.actor} · {fmtDate(log.created_at)}
                        </span>
                        {log.reverted_by_log_id !== null ? (
                          <span className="rounded bg-amber-500/15 px-2 py-0.5 text-[11px] text-amber-700 dark:text-amber-300">
                            已由 #{log.reverted_by_log_id} 回滚
                          </span>
                        ) : canRollback ? (
                          <button
                            type="button"
                            disabled={rollingBackId === log.log_id}
                            onClick={() => void handleRollback(log.log_id)}
                            className="inline-flex items-center gap-1 rounded border border-[var(--border-strong)] px-2 py-1 text-[11px] font-medium hover:bg-[var(--bg-subtle)] disabled:opacity-50"
                          >
                            <RotateCcw className="h-3 w-3" />
                            {rollingBackId === log.log_id ? "回滚中..." : "一键回滚"}
                          </button>
                        ) : null}
                      </div>
                    </div>

                    {expanded && (
                      <div className="mt-3 grid grid-cols-1 gap-3 border-t border-[var(--border-subtle)] pt-3 md:grid-cols-2">
                        <div>
                          <div className="mb-1 text-[11px] font-medium text-rose-600 dark:text-rose-400">
                            变更前快照 (before_json)
                          </div>
                          <pre className="max-h-64 overflow-auto rounded-lg bg-[var(--bg-subtle)] p-2.5 font-mono text-[11px]">
                            {JSON.stringify(log.before_json, null, 2)}
                          </pre>
                        </div>
                        <div>
                          <div className="mb-1 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
                            变更后快照 (after_json)
                          </div>
                          <pre className="max-h-64 overflow-auto rounded-lg bg-[var(--bg-subtle)] p-2.5 font-mono text-[11px]">
                            {JSON.stringify(log.after_json, null, 2)}
                          </pre>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[11px] text-[var(--text-muted)]">
              <tr>
                <th className="w-9 px-3 py-2">选</th>
                <th className="px-3 py-2">目标表</th>
                <th className="px-3 py-2">主键 (record_pk)</th>
                <th className="px-3 py-2">锁定字段</th>
                <th className="px-3 py-2">锁定值</th>
                <th className="px-3 py-2">锁定人 / 时间</th>
                <th className="px-3 py-2 text-right">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-subtle)]">
              {overrides.length === 0 ? (
                <tr>
                  <td colSpan={7} className="p-8 text-center text-[var(--text-muted)]">
                    {loading ? "加载中..." : "暂无人工覆盖锁记录。"}
                  </td>
                </tr>
              ) : (
                overrides.map((o) => {
                  const key = overrideKey(o);
                  return (
                    <tr key={key} className="hover:bg-[var(--bg-subtle)]/50">
                      <td className="px-3 py-2">
                        <input
                          type="checkbox"
                          checked={selectedKeys.has(key)}
                          onChange={() => toggleOverrideKey(key)}
                        />
                      </td>
                      <td className="px-3 py-2 font-mono">
                        {o.schema_name}.{o.table_name}
                      </td>
                      <td className="px-3 py-2 font-mono">{o.record_pk}</td>
                      <td className="px-3 py-2 font-mono font-medium text-amber-700 dark:text-amber-300">
                        {o.field_name}
                      </td>
                      <td className="max-w-xs truncate px-3 py-2 font-mono text-[11px]">
                        {JSON.stringify(o.locked_value)}
                      </td>
                      <td className="px-3 py-2 text-[11px] text-[var(--text-muted)]">
                        {o.locked_by} · {fmtDate(o.locked_at)}
                      </td>
                      <td className="px-3 py-2 text-right">
                        <button
                          type="button"
                          disabled={unlocking}
                          onClick={() => void handleUnlockSelected([o])}
                          className="inline-flex items-center gap-1 rounded border border-[var(--border-strong)] px-2 py-1 text-[11px] hover:bg-[var(--bg-subtle)]"
                        >
                          <Unlock className="h-3 w-3" />
                          解锁
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      )}

      {tab === "audit" ? (
        <PaginationBar
          page={auditPage}
          pageSize={auditPageSize}
          total={logsTotal}
          loading={loading}
          onPageChange={setAuditPage}
          onPageSizeChange={(sz) => {
            setAuditPageSize(sz);
            setAuditPage(1);
          }}
          pageSizeOptions={[25, 50, 100]}
        />
      ) : (
        <PaginationBar
          page={overridePage}
          pageSize={overridePageSize}
          total={overridesTotal}
          loading={loading}
          onPageChange={setOverridePage}
          onPageSizeChange={(sz) => {
            setOverridePageSize(sz);
            setOverridePage(1);
          }}
          pageSizeOptions={[30, 50, 100]}
        />
      )}
    </div>
  );
}
