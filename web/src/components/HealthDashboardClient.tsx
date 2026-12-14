"use client";

import Link from "next/link";
import { useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Database,
  FileClock,
  ImageOff,
  Lock,
  RefreshCw,
  SearchX,
  ServerOff,
} from "lucide-react";
import type { DataHealthSnapshot } from "@/lib/health";

function fmtInt(n: number): string {
  return new Intl.NumberFormat("zh-CN").format(n);
}

function fmtDate(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("zh-CN", { hour12: false });
}

export function HealthDashboardClient({ initial }: { initial: DataHealthSnapshot }) {
  const [data, setData] = useState<DataHealthSnapshot>(initial);
  const [refreshing, setRefreshing] = useState(false);
  const [rebuildingPrices, setRebuildingPrices] = useState(false);
  const [toast, setToast] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const reloadHealth = async () => {
    setRefreshing(true);
    setToast(null);
    try {
      const res = await fetch("/api/admin/health", { cache: "no-store" });
      const json = (await res.json()) as { ok?: boolean; snapshot?: DataHealthSnapshot };
      if (json.ok && json.snapshot) {
        setData(json.snapshot);
      }
    } finally {
      setRefreshing(false);
    }
  };

  const refreshPriceSummary = async () => {
    setRebuildingPrices(true);
    setToast(null);
    try {
      const res = await fetch("/api/admin/price-summary/refresh", { method: "POST" });
      const json = (await res.json()) as {
        ok?: boolean;
        cardsSummarized?: number;
        setsUpdated?: number;
        error?: string;
      };
      if (!res.ok || !json.ok) {
        setToast({ kind: "err", text: json.error ?? "刷新参考价读模型失败" });
        return;
      }
      setToast({
        kind: "ok",
        text: `已刷新 card_price_summary：汇总 ${fmtInt(json.cardsSummarized ?? 0)} 张卡，更新 ${fmtInt(json.setsUpdated ?? 0)} 套系列计数`,
      });
      await reloadHealth();
    } catch {
      setToast({ kind: "err", text: "请求异常，请检查数据库连接" });
    } finally {
      setRebuildingPrices(false);
    }
  };

  const c = data.counts;
  const priceCoveragePct =
    c.cards > 0 ? ((c.priceSummaryPriced / c.cards) * 100).toFixed(1) : "0.0";

  return (
    <div className="mx-auto max-w-7xl space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">数据健康总览</h1>
          <p className="mt-0.5 text-xs text-[var(--text-muted)]">
            PostgreSQL 18 六 Schema 独立卡库底座监控 · 对齐 App v2 图鉴与行情契约
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={refreshPriceSummary}
            disabled={rebuildingPrices || !data.dbConnected}
            className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium hover:bg-[var(--bg-subtle)] disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${rebuildingPrices ? "animate-spin" : ""}`} />
            刷新参考价读模型
          </button>
          <button
            type="button"
            onClick={reloadHealth}
            disabled={refreshing}
            className="inline-flex items-center gap-1.5 rounded-md bg-[var(--accent-primary)] px-3 py-1.5 text-xs font-medium text-white hover:bg-[var(--accent-primary-hover)] disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} />
            刷新看板
          </button>
        </div>
      </div>

      {toast && (
        <div
          className={`rounded-lg border px-3.5 py-2.5 text-xs ${
            toast.kind === "ok"
              ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
              : "border-rose-500/40 bg-rose-500/10 text-rose-700 dark:text-rose-300"
          }`}
        >
          {toast.text}
        </div>
      )}

      {/* DB Connection / Schema Status Banner */}
      {!data.dbConnected || data.dbError ? (
        <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 text-xs leading-relaxed text-amber-800 dark:text-amber-200">
          <div className="flex items-center gap-2 font-semibold">
            <ServerOff className="h-4 w-4 shrink-0" />
            <span>PostgreSQL 18 数据库尚未就绪</span>
          </div>
          <p className="mt-1.5">{data.dbError}</p>
          <div className="mt-3 rounded-md bg-black/5 p-2.5 font-mono text-[11px] dark:bg-black/30">
            <div>docker compose -f services/card-intel/docker-compose.yml up -d</div>
            <div>
              python services/card-intel/scripts/migrate_data_v2_to_pg.py --mode apply --truncate --data-dir &lt;data_v2&gt;
            </div>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/5 px-4 py-2.5 text-xs">
          <div className="flex items-center gap-2 text-emerald-700 dark:text-emerald-300">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span className="font-medium">PostgreSQL 连接正常</span>
            <span className="hidden text-[var(--text-muted)] sm:inline">
              · {data.dbVersion?.split(" on ")[0]}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {data.schemasPresent.map((s) => (
              <span
                key={s}
                className="rounded bg-[var(--bg-surface)] px-2 py-0.5 font-mono text-[11px] text-[var(--text-secondary)] ring-1 ring-[var(--border-subtle)]"
              >
                {s}
              </span>
            ))}
          </div>
        </div>
      )}

      {/* Primary KPI Grid */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[
          { label: "标准主卡 (catalog.cards)", value: fmtInt(c.cards), sub: `工艺变体 ${fmtInt(c.cardVariants)} 张` },
          { label: "卡集系列 (catalog.sets)", value: fmtInt(c.sets), sub: `游戏 ${c.games} 个 · 0卡空壳 ${fmtInt(data.gaps.emptyShellSets)}` },
          { label: "民间俗称 & 别名", value: `${fmtInt(c.slangEntries)} 组`, sub: `标准别名 ${fmtInt(c.searchAliases)} 条` },
          { label: "参考价读模型覆盖", value: `${priceCoveragePct}%`, sub: `有价 ${fmtInt(c.priceSummaryPriced)} / ${fmtInt(c.priceSummaryCards)}` },
          { label: "外部成交 / 日汇总", value: fmtInt(c.externalSales), sub: `日汇总 ${fmtInt(c.dailyRollups)} 条` },
          { label: "7 机构 POP 快照", value: fmtInt(c.popSnapshots), sub: `HK EV 费率表 ${c.agencyFees}/7 家` },
          { label: "PSA 待刷新队列", value: fmtInt(c.psaQueuePending), sub: data.psaQuotaToday ? `配额 ${data.psaQuotaToday.callsUsed}/${data.psaQuotaToday.dailyLimit}` : "暂无配额记录" },
          { label: "人工覆盖锁 / 审计日志", value: `${fmtInt(c.activeOverrides)} 锁`, sub: `历史审计 ${fmtInt(c.totalAuditLogs)} 条` },
        ].map((card) => (
          <div
            key={card.label}
            className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4"
          >
            <div className="text-[11px] font-medium text-[var(--text-muted)]">{card.label}</div>
            <div className="mt-1.5 text-2xl font-semibold tracking-tight">{card.value}</div>
            <div className="mt-1 text-[11px] text-[var(--text-secondary)]">{card.sub}</div>
          </div>
        ))}
      </div>

      {/* Gap Alerts & Flywheel */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* Missing Covers & Images */}
        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm font-semibold">
              <ImageOff className="h-4 w-4 text-amber-500" />
              <span>图鉴资产缺口预警</span>
            </div>
            <Link
              href="/media"
              className="text-xs font-medium text-[var(--accent-primary)] hover:underline"
            >
              前往 OSS 补图中心 →
            </Link>
          </div>
          <div className="mt-3 grid grid-cols-2 gap-2.5 text-xs">
            <div className="rounded-lg bg-[var(--bg-subtle)] p-3">
              <div className="text-[var(--text-muted)]">缺失系列封面</div>
              <div className="mt-1 text-lg font-semibold text-amber-600 dark:text-amber-400">
                {fmtInt(data.gaps.missingSetCovers)} 套
              </div>
            </div>
            <div className="rounded-lg bg-[var(--bg-subtle)] p-3">
              <div className="text-[var(--text-muted)]">缺失主卡图</div>
              <div className="mt-1 text-lg font-semibold">
                {fmtInt(data.gaps.missingCardImages)} 张
              </div>
            </div>
          </div>
          {data.gaps.missingSetCoversByGameLang.length > 0 ? (
            <div className="mt-3 flex flex-wrap gap-1.5">
              {data.gaps.missingSetCoversByGameLang.map((g) => (
                <span
                  key={`${g.gameCode}-${g.language}`}
                  className="rounded-md border border-[var(--border-subtle)] px-2 py-0.5 text-[11px] text-[var(--text-secondary)]"
                >
                  {g.gameCode}/{g.language}: <strong>{g.count}</strong>
                </span>
              ))}
            </div>
          ) : (
            <p className="mt-3 text-xs text-[var(--text-muted)]">
              {data.dbConnected ? "当前无缺失系列封面记录。" : "连接 PG 18 后将实时统计缺口分布。"}
            </p>
          )}
          <div className="mt-3 text-[11px] text-[var(--text-muted)]">
            读模型最近刷新：{fmtDate(data.gaps.priceSummaryLastUpdated)}
          </div>
        </div>

        {/* Top Zero-Result Queries */}
        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm font-semibold">
              <SearchX className="h-4 w-4 text-rose-500" />
              <span>高频零结果搜索词（待转俗称 Top 10）</span>
            </div>
            <Link
              href="/catalog/aliases"
              className="text-xs font-medium text-[var(--accent-primary)] hover:underline"
            >
              俗称飞轮工作台 →
            </Link>
          </div>
          {data.topZeroResultQueries.length > 0 ? (
            <div className="mt-3 divide-y divide-[var(--border-subtle)] text-xs">
              {data.topZeroResultQueries.map((q) => (
                <div key={q.rawQuery} className="flex items-center justify-between py-1.5">
                  <span className="font-medium">{q.rawQuery}</span>
                  <span className="text-[var(--text-muted)]">
                    {q.hits} 次 · {fmtDate(q.lastSeen)}
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <div className="mt-6 flex flex-col items-center justify-center py-4 text-center text-xs text-[var(--text-muted)]">
              <AlertTriangle className="mb-1.5 h-5 w-5 opacity-50" />
              <span>暂无待转化的零结果搜索词（写入 telemetry.search_correction_events 后自动汇总）</span>
            </div>
          )}
        </div>
      </div>

      {/* Recent Import Jobs & Recent Audit Logs */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm font-semibold">
              <Database className="h-4 w-4 text-[var(--accent-primary)]" />
              <span>最近 SQLite 迁移任务</span>
            </div>
            <Link href="/migrations" className="text-xs text-[var(--accent-primary)] hover:underline">
              迁移中心 →
            </Link>
          </div>
          {data.recentImportJobs.length > 0 ? (
            <div className="mt-3 divide-y divide-[var(--border-subtle)] text-xs">
              {data.recentImportJobs.map((j) => (
                <div key={j.jobId} className="flex items-center justify-between py-2">
                  <div>
                    <span className="font-mono font-medium">{j.mode}</span>
                    <span className="ml-2 text-[var(--text-muted)]">{j.sourceType}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[11px]">
                      {j.status}
                    </span>
                    <span className="text-[11px] text-[var(--text-muted)]">{fmtDate(j.createdAt)}</span>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <p className="mt-4 text-xs text-[var(--text-muted)]">暂无通过 Web 迁移中心发起的导入任务。</p>
          )}
        </div>

        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm font-semibold">
              <FileClock className="h-4 w-4 text-[var(--accent-primary)]" />
              <span>最近变更审计流</span>
            </div>
            <Link href="/audit" className="text-xs text-[var(--accent-primary)] hover:underline">
              全部审计与一键回滚 →
            </Link>
          </div>
          {data.recentAuditLogs.length > 0 ? (
            <div className="mt-3 divide-y divide-[var(--border-subtle)] text-xs">
              {data.recentAuditLogs.map((log) => (
                <div key={log.logId} className="flex items-center justify-between gap-2 py-2">
                  <div className="min-w-0 truncate">
                    <span className="mr-1.5 font-mono text-[11px] text-[var(--text-muted)]">#{log.logId}</span>
                    <span className="mr-1.5 rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[11px] font-medium">
                      {log.action}
                    </span>
                    <span className="font-mono text-[11px]">{log.target}</span>
                  </div>
                  <div className="flex shrink-0 items-center gap-2 text-[11px] text-[var(--text-muted)]">
                    {log.revertedByLogId && (
                      <span className="text-amber-600 dark:text-amber-400">已回滚</span>
                    )}
                    <span>{fmtDate(log.createdAt)}</span>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="mt-4 flex items-center gap-2 text-xs text-[var(--text-muted)]">
              <Lock className="h-3.5 w-3.5" />
              <span>暂无人工编辑审计记录；后台修改后将自动记录前后快照并加字段锁。</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
