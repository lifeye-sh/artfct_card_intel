"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, Clock, Globe, Plus, RefreshCw, Save } from "lucide-react";
import { PaginationBar, useClientPagination } from "@/components/PaginationBar";
import {
  FX_SOURCE_PROVIDERS,
  FX_TIMEZONE_OPTIONS,
  type FxScheduleRecord,
  type FxSourceProvider,
} from "@/lib/fx-sync-core";

interface CoverageRow {
  gameCode: string;
  language: string;
  totalCards: number;
  pricedCards: number;
  realOwnedCards: number;
  lastUpdated: string | null;
}
interface PartnerRegionRow {
  regionCode: string;
  distinctStores: number;
  validSales: number;
  meetsAnonymityThreshold: boolean;
}
interface FxRow {
  rateDate: string;
  baseCurrency: string;
  quoteCurrency: string;
  rate: number;
  sourceCode: string;
}

export function PricesClient() {
  const [tab, setTab] = useState<"overview" | "partners" | "outliers" | "mappings" | "fx">("overview");
  const [loading, setLoading] = useState(false);
  const [refreshingSummary, setRefreshingSummary] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [coverage, setCoverage] = useState<CoverageRow[]>([]);
  const [partnerRegions, setPartnerRegions] = useState<PartnerRegionRow[]>([]);
  const [fxRates, setFxRates] = useState<FxRow[]>([]);

  const [stores, setStores] = useState<Array<Record<string, unknown>>>([]);
  const [partnerSales, setPartnerSales] = useState<Array<Record<string, unknown>>>([]);
  const [partnerSalesTotal, setPartnerSalesTotal] = useState(0);
  const [partnerPage, setPartnerPage] = useState(1);
  const [partnerPageSize, setPartnerPageSize] = useState(25);

  const [extSales, setExtSales] = useState<Array<Record<string, unknown>>>([]);
  const [extSalesTotal, setExtSalesTotal] = useState(0);
  const [salesPage, setSalesPage] = useState(1);
  const [salesPageSize, setSalesPageSize] = useState(30);

  const [mappings, setMappings] = useState<Array<Record<string, unknown>>>([]);
  const [mappingsTotal, setMappingsTotal] = useState(0);
  const [mapPage, setMapPage] = useState(1);
  const [mapPageSize, setMapPageSize] = useState(30);

  const coveragePg = useClientPagination(coverage, 15);
  const fxPg = useClientPagination(fxRates, 20);

  const [salesQuery, setSalesQuery] = useState("");
  const [outlierOnly, setOutlierOnly] = useState(false);
  const [mapQuery, setMapQuery] = useState("");

  // Quick-log partner sale form
  const [newSale, setNewSale] = useState({
    canonicalId: "",
    partnerStoreId: "",
    priceOriginal: "",
    currency: "HKD",
    conditionType: "RAW",
    gradingCompany: "PSA",
    grade: "10",
    regionCode: "HK",
  });

  // FX update form
  const [newFx, setNewFx] = useState({
    rateDate: new Date().toISOString().slice(0, 10),
    baseCurrency: "USD",
    rate: "7.800000",
  });

  // Scheduled Official FX Auto-Sync state
  const [fxSchedule, setFxSchedule] = useState<
    (FxScheduleRecord & { nextRunLabel: string; schedulerActive: boolean }) | null
  >(null);
  const [fxSchedForm, setFxSchedForm] = useState<{
    enabled: boolean;
    runTimeHhmm: string;
    timezone: string;
    sourceProvider: FxSourceProvider;
    autoRefreshSummary: boolean;
  }>({
    enabled: true,
    runTimeHhmm: "09:30",
    timezone: "Asia/Hong_Kong",
    sourceProvider: "auto",
    autoRefreshSummary: true,
  });
  const [savingFxSchedule, setSavingFxSchedule] = useState(false);
  const [syncingFxNow, setSyncingFxNow] = useState(false);

  useEffect(() => {
    setSalesPage(1);
  }, [salesQuery, outlierOnly, salesPageSize]);

  useEffect(() => {
    setMapPage(1);
  }, [mapQuery, mapPageSize]);

  const loadTab = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      if (tab === "overview" || tab === "fx") {
        const [res, schedRes] = await Promise.all([
          fetch("/api/admin/prices/overview", { cache: "no-store" }),
          tab === "fx"
            ? fetch("/api/admin/prices/fx/schedule", { cache: "no-store" })
            : Promise.resolve(null),
        ]);
        const json = (await res.json()) as {
          ok?: boolean;
          coverage?: CoverageRow[];
          partnerRegions?: PartnerRegionRow[];
          fxRates?: FxRow[];
          error?: string;
        };
        if (!res.ok || !json.ok) setError(json.error ?? "加载行情总览失败");
        else {
          setCoverage(json.coverage ?? []);
          setPartnerRegions(json.partnerRegions ?? []);
          setFxRates(json.fxRates ?? []);
        }
        if (schedRes) {
          const sJson = (await schedRes.json()) as {
            ok?: boolean;
            schedule?: FxScheduleRecord & { nextRunLabel: string; schedulerActive: boolean };
          };
          if (schedRes.ok && sJson.ok && sJson.schedule) {
            setFxSchedule(sJson.schedule);
            setFxSchedForm({
              enabled: sJson.schedule.enabled,
              runTimeHhmm: sJson.schedule.runTimeHhmm,
              timezone: sJson.schedule.timezone,
              sourceProvider: sJson.schedule.sourceProvider,
              autoRefreshSummary: sJson.schedule.autoRefreshSummary,
            });
          }
        }
      } else if (tab === "partners") {
        const pQs = new URLSearchParams({
          limit: String(partnerPageSize),
          offset: String((partnerPage - 1) * partnerPageSize),
        });
        const [stRes, slRes] = await Promise.all([
          fetch("/api/admin/prices/partner-stores", { cache: "no-store" }),
          fetch(`/api/admin/prices/partner-sales?${pQs.toString()}`, { cache: "no-store" }),
        ]);
        const stJson = (await stRes.json()) as { ok?: boolean; items?: Array<Record<string, unknown>>; error?: string };
        const slJson = (await slRes.json()) as { total?: number; items?: Array<Record<string, unknown>> };
        if (!stRes.ok || !stJson.ok) setError(stJson.error ?? "加载合作店失败");
        else {
          setStores(stJson.items ?? []);
          setPartnerSales(slJson.items ?? []);
          setPartnerSalesTotal(slJson.total ?? (slJson.items?.length ?? 0));
          if (!newSale.partnerStoreId && stJson.items?.[0]?.store_id) {
            setNewSale((s) => ({ ...s, partnerStoreId: String(stJson.items![0].store_id) }));
          }
        }
      } else if (tab === "outliers") {
        const qs = new URLSearchParams({
          limit: String(salesPageSize),
          offset: String((salesPage - 1) * salesPageSize),
        });
        if (salesQuery.trim()) qs.set("canonicalId", salesQuery.trim());
        if (outlierOnly) qs.set("outlierOnly", "1");
        const res = await fetch(`/api/admin/prices/sales?${qs.toString()}`, { cache: "no-store" });
        const json = (await res.json()) as { ok?: boolean; total?: number; items?: Array<Record<string, unknown>>; error?: string };
        if (!res.ok || !json.ok) setError(json.error ?? "加载外部成交失败");
        else {
          setExtSales(json.items ?? []);
          setExtSalesTotal(json.total ?? 0);
        }
      } else if (tab === "mappings") {
        const qs = new URLSearchParams({
          limit: String(mapPageSize),
          offset: String((mapPage - 1) * mapPageSize),
        });
        if (mapQuery.trim()) qs.set("q", mapQuery.trim());
        const res = await fetch(`/api/admin/prices/mappings?${qs.toString()}`, { cache: "no-store" });
        const json = (await res.json()) as { ok?: boolean; total?: number; items?: Array<Record<string, unknown>>; error?: string };
        if (!res.ok || !json.ok) setError(json.error ?? "加载外部映射失败");
        else {
          setMappings(json.items ?? []);
          setMappingsTotal(json.total ?? 0);
        }
      }
    } finally {
      setLoading(false);
    }
  }, [tab, salesQuery, outlierOnly, mapQuery, newSale.partnerStoreId, partnerPage, partnerPageSize, salesPage, salesPageSize, mapPage, mapPageSize]);

  useEffect(() => {
    void loadTab();
  }, [loadTab]);

  const triggerRefreshSummary = async () => {
    setRefreshingSummary(true);
    setToast(null);
    setError(null);
    try {
      const res = await fetch("/api/admin/price-summary/refresh", { method: "POST" });
      const json = (await res.json()) as { ok?: boolean; cardsSummarized?: number; setsUpdated?: number; error?: string };
      if (!res.ok || !json.ok) setError(json.error ?? "刷新失败");
      else {
        setToast(`已刷新 card_price_summary：汇总 ${json.cardsSummarized} 张卡、${json.setsUpdated} 套系列`);
        await loadTab();
      }
    } finally {
      setRefreshingSummary(false);
    }
  };

  const toggleOutlier = async (saleId: number, current: boolean) => {
    setToast(null);
    const res = await fetch("/api/admin/prices/sales", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ saleId, isOutlier: !current }),
    });
    const json = (await res.json()) as { ok?: boolean; error?: string };
    if (!res.ok || !json.ok) setError(json.error ?? "标定失败");
    else {
      setToast(`成交 #${saleId} 已${!current ? "标定为离群异常" : "恢复有效"}（原金额保留并写入审计锁）`);
      await loadTab();
    }
  };

  const submitPartnerSale = async () => {
    setToast(null);
    setError(null);
    const res = await fetch("/api/admin/prices/partner-sales", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        canonicalId: newSale.canonicalId.trim(),
        partnerStoreId: newSale.partnerStoreId.trim(),
        soldAt: new Date().toISOString(),
        priceOriginal: Number(newSale.priceOriginal),
        currency: newSale.currency,
        conditionType: newSale.conditionType,
        gradingCompany: newSale.conditionType === "GRADED" ? newSale.gradingCompany : null,
        grade: newSale.conditionType === "GRADED" ? newSale.grade : null,
        regionCode: newSale.regionCode,
      }),
    });
    const json = (await res.json()) as { ok?: boolean; error?: string };
    if (!res.ok || !json.ok) setError(json.error ?? "速记实单失败");
    else {
      setToast("合作店实单已写入（已验证 0 孤儿并记入审计日志）");
      setNewSale((s) => ({ ...s, canonicalId: "", priceOriginal: "" }));
      await loadTab();
    }
  };

  const submitFx = async () => {
    setToast(null);
    setError(null);
    const res = await fetch("/api/admin/prices/fx", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        rateDate: newFx.rateDate,
        baseCurrency: newFx.baseCurrency,
        rate: Number(newFx.rate),
      }),
    });
    const json = (await res.json()) as { ok?: boolean; error?: string };
    if (!res.ok || !json.ok) setError(json.error ?? "保存汇率失败");
    else {
      setToast(`已更新 ${newFx.baseCurrency} → HKD (${newFx.rate})，可点击右上角刷新读模型`);
      await loadTab();
    }
  };

  const saveFxSchedule = async () => {
    setSavingFxSchedule(true);
    setToast(null);
    setError(null);
    try {
      const res = await fetch("/api/admin/prices/fx/schedule", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(fxSchedForm),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        schedule?: FxScheduleRecord & { nextRunLabel: string; schedulerActive: boolean };
        error?: string;
      };
      if (!res.ok || !json.ok || !json.schedule) {
        setError(json.error ?? "保存定时配置失败");
      } else {
        setFxSchedule(json.schedule);
        setToast(
          json.schedule.enabled
            ? `已保存每日汇率定时更新：每天 ${json.schedule.runTimeHhmm} (${json.schedule.timezone}) 自动拉取官网汇率`
            : "已暂停每日汇率自动更新",
        );
      }
    } finally {
      setSavingFxSchedule(false);
    }
  };

  const triggerOfficialFxSync = async () => {
    setSyncingFxNow(true);
    setToast(null);
    setError(null);
    try {
      const res = await fetch("/api/admin/prices/fx/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sourceProvider: fxSchedForm.sourceProvider,
          refreshSummary: fxSchedForm.autoRefreshSummary,
        }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        message?: string;
        schedule?: FxScheduleRecord & { nextRunLabel: string; schedulerActive: boolean };
        error?: string;
      };
      if (!res.ok || !json.ok) {
        setError(json.error ?? "拉取官网汇率失败");
      } else {
        if (json.schedule) setFxSchedule(json.schedule);
        setToast(json.message ?? "已完成官网汇率同步");
        await loadTab();
      }
    } finally {
      setSyncingFxNow(false);
    }
  };

  return (
    <div className="mx-auto max-w-7xl space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-xl font-semibold">行情引擎与合作实体店管理</h1>
          <p className="mt-0.5 text-xs text-[var(--text-muted)]">
            维护 card_price_summary 物化读模型、合作店匿名红线（≥2 店）、外部成交 Outlier 标定与每日汇率
          </p>
        </div>
        <button
          type="button"
          onClick={() => void triggerRefreshSummary()}
          disabled={refreshingSummary}
          className="inline-flex items-center gap-1.5 rounded-md bg-[var(--accent-primary)] px-3 py-1.5 text-xs font-medium text-white hover:bg-[var(--accent-primary-hover)] disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${refreshingSummary ? "animate-spin" : ""}`} />
          一键刷新参考价读模型
        </button>
      </div>

      <div className="inline-flex flex-wrap rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-0.5 text-xs">
        {[
          { k: "overview" as const, l: "读模型与匿名红线" },
          { k: "partners" as const, l: "合作实体店与速记实单" },
          { k: "outliers" as const, l: "外部成交 Outlier 标定" },
          { k: "mappings" as const, l: "外部平台映射" },
          { k: "fx" as const, l: "每日汇率 (HKD)" },
        ].map((t) => (
          <button
            key={t.k}
            type="button"
            onClick={() => setTab(t.k)}
            className={`rounded-md px-3 py-1.5 font-medium ${tab === t.k ? "bg-[var(--accent-primary)] text-white" : "text-[var(--text-secondary)]"}`}
          >
            {t.l}
          </button>
        ))}
      </div>

      {toast && <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300">{toast}</div>}
      {error && <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">{error}</div>}

      {tab === "overview" && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
            <h2 className="mb-3 text-sm font-semibold">card_price_summary 分语种有价覆盖</h2>
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[var(--border-subtle)] text-[11px] text-[var(--text-muted)]">
                <tr>
                  <th className="py-1.5">游戏/语种</th>
                  <th className="py-1.5">总卡数</th>
                  <th className="py-1.5">有价卡数</th>
                  <th className="py-1.5">真实引擎覆盖</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {coveragePg.pageItems.map((c) => (
                  <tr key={`${c.gameCode}-${c.language}`}>
                    <td className="py-1.5 font-mono font-semibold">{c.gameCode}/{c.language}</td>
                    <td className="py-1.5 font-mono">{c.totalCards.toLocaleString("zh-CN")}</td>
                    <td className="py-1.5 font-mono">{c.pricedCards.toLocaleString("zh-CN")}</td>
                    <td className="py-1.5 font-mono">{c.realOwnedCards.toLocaleString("zh-CN")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="mt-2">
              <PaginationBar
                compact
                page={coveragePg.page}
                pageSize={coveragePg.pageSize}
                total={coveragePg.total}
                onPageChange={coveragePg.setPage}
                onPageSizeChange={coveragePg.setPageSize}
                pageSizeOptions={[10, 15, 30]}
              />
            </div>
          </div>

          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
            <h2 className="mb-3 text-sm font-semibold">合作店区域匿名红线校验（min_contributing_stores ≥ 2）</h2>
            <div className="space-y-2 text-xs">
              {partnerRegions.length === 0 ? (
                <p className="text-[var(--text-muted)]">暂无合作店成交数据</p>
              ) : (
                partnerRegions.map((r) => (
                  <div key={r.regionCode} className="flex items-center justify-between rounded-lg bg-[var(--bg-subtle)] p-3">
                    <div>
                      <span className="font-mono font-semibold">{r.regionCode}</span>
                      <span className="ml-2 text-[var(--text-secondary)]">
                        {r.distinctStores} 家独立合作店 · {r.validSales} 笔有效成交
                      </span>
                    </div>
                    {r.meetsAnonymityThreshold ? (
                      <span className="inline-flex items-center gap-1 rounded bg-emerald-500/15 px-2 py-0.5 text-[11px] text-emerald-700 dark:text-emerald-300">
                        <CheckCircle2 className="h-3.5 w-3.5" /> 满足 ≥2 匿名红线
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 rounded bg-amber-500/15 px-2 py-0.5 text-[11px] text-amber-700 dark:text-amber-300">
                        <AlertTriangle className="h-3.5 w-3.5" /> 未满 2 店（对外自动隐藏）
                      </span>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {tab === "partners" && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 text-xs md:grid-cols-6">
            <input value={newSale.canonicalId} onChange={(e) => setNewSale((s) => ({ ...s, canonicalId: e.target.value }))} placeholder="canonical_id" className="rounded border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2 py-1.5" />
            <select value={newSale.partnerStoreId} onChange={(e) => setNewSale((s) => ({ ...s, partnerStoreId: e.target.value }))} className="rounded border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2 py-1.5">
              <option value="">选择合作店</option>
              {stores.map((st) => (
                <option key={String(st.store_id)} value={String(st.store_id)}>
                  {String(st.store_id)} · {String(st.store_name)}
                </option>
              ))}
            </select>
            <input type="number" value={newSale.priceOriginal} onChange={(e) => setNewSale((s) => ({ ...s, priceOriginal: e.target.value }))} placeholder="成交价 (HKD)" className="rounded border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2 py-1.5" />
            <select value={newSale.conditionType} onChange={(e) => setNewSale((s) => ({ ...s, conditionType: e.target.value }))} className="rounded border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2 py-1.5">
              <option value="RAW">裸卡 RAW</option>
              <option value="GRADED">评级卡 GRADED</option>
            </select>
            <input value={newSale.grade} disabled={newSale.conditionType !== "GRADED"} onChange={(e) => setNewSale((s) => ({ ...s, grade: e.target.value }))} placeholder="分数 (如 10)" className="rounded border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2 py-1.5 disabled:opacity-40" />
            <button type="button" onClick={() => void submitPartnerSale()} className="inline-flex items-center justify-center gap-1 rounded bg-[var(--accent-primary)] px-3 py-1.5 font-medium text-white">
              <Plus className="h-3.5 w-3.5" /> 速记实单
            </button>
          </div>

          <div className="overflow-x-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[11px] text-[var(--text-muted)]">
                <tr>
                  <th className="px-3 py-2">合作店</th>
                  <th className="px-3 py-2">卡牌 canonical_id</th>
                  <th className="px-3 py-2">品相 / 评级</th>
                  <th className="px-3 py-2">成交原价</th>
                  <th className="px-3 py-2">时间</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {partnerSales.map((ps) => (
                  <tr key={String(ps.partner_sale_id)}>
                    <td className="px-3 py-1.5">{String(ps.store_name ?? ps.partner_store_id)}</td>
                    <td className="px-3 py-1.5 font-mono text-[11px]">{String(ps.canonical_id)}</td>
                    <td className="px-3 py-1.5">{String(ps.condition_type)} {ps.grading_company ? `${String(ps.grading_company)} ${String(ps.grade ?? "")}` : ""}</td>
                    <td className="px-3 py-1.5 font-mono">{String(ps.currency)} {String(ps.price_original)}</td>
                    <td className="px-3 py-1.5 text-[11px] text-[var(--text-muted)]">{String(ps.sold_at).slice(0, 16)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <PaginationBar
            page={partnerPage}
            pageSize={partnerPageSize}
            total={partnerSalesTotal}
            loading={loading}
            onPageChange={setPartnerPage}
            onPageSizeChange={(sz) => {
              setPartnerPageSize(sz);
              setPartnerPage(1);
            }}
            pageSizeOptions={[25, 50, 100]}
          />
        </div>
      )}

      {tab === "outliers" && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <input value={salesQuery} onChange={(e) => setSalesQuery(e.target.value)} placeholder="按 canonical_id 检索..." className="w-56 rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 py-1.5" />
            <label className="inline-flex items-center gap-1.5">
              <input type="checkbox" checked={outlierOnly} onChange={(e) => setOutlierOnly(e.target.checked)} />
              仅看已标定离群异常
            </label>
            <button type="button" onClick={() => void loadTab()} className="rounded border border-[var(--border-strong)] px-3 py-1.5">
              {loading ? "查询中..." : "查询"}
            </button>
          </div>
          <div className="overflow-x-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[11px] text-[var(--text-muted)]">
                <tr>
                  <th className="px-3 py-2">ID</th>
                  <th className="px-3 py-2">canonical_id</th>
                  <th className="px-3 py-2">平台 / 品相</th>
                  <th className="px-3 py-2">原价 / 折合 HKD</th>
                  <th className="px-3 py-2">状态</th>
                  <th className="px-3 py-2 text-right">离群标定</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {extSales.map((s) => {
                  const isOut = Boolean(s.is_outlier);
                  return (
                    <tr key={String(s.sale_id)}>
                      <td className="px-3 py-1.5 font-mono text-[11px]">#{String(s.sale_id)}</td>
                      <td className="px-3 py-1.5 font-mono text-[11px]">{String(s.canonical_id)}</td>
                      <td className="px-3 py-1.5">{String(s.source_platform)} · {String(s.condition_type)} {s.grading_company ? `${String(s.grading_company)} ${String(s.grade ?? "")}` : ""}</td>
                      <td className="px-3 py-1.5 font-mono">{String(s.currency)} {String(s.price_original)} / HK${String(s.price_hkd)}</td>
                      <td className="px-3 py-1.5">
                        {isOut ? (
                          <span className="rounded bg-rose-500/15 px-1.5 py-0.5 text-[11px] text-rose-700 dark:text-rose-300">已标离群</span>
                        ) : (
                          <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[11px] text-emerald-700 dark:text-emerald-300">有效</span>
                        )}
                      </td>
                      <td className="px-3 py-1.5 text-right">
                        <button
                          type="button"
                          onClick={() => void toggleOutlier(Number(s.sale_id), isOut)}
                          className="rounded border border-[var(--border-strong)] px-2 py-0.5 text-[11px] hover:bg-[var(--bg-subtle)]"
                        >
                          {isOut ? "恢复有效" : "标为离群"}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <PaginationBar
            page={salesPage}
            pageSize={salesPageSize}
            total={extSalesTotal}
            loading={loading}
            onPageChange={setSalesPage}
            onPageSizeChange={(sz) => {
              setSalesPageSize(sz);
              setSalesPage(1);
            }}
            pageSizeOptions={[30, 50, 100]}
          />
        </div>
      )}

      {tab === "mappings" && (
        <div className="space-y-3">
          <div className="flex items-center gap-2 text-xs">
            <input value={mapQuery} onChange={(e) => setMapQuery(e.target.value)} placeholder="搜索 canonical_id 或外部商品 ID..." className="w-64 rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 py-1.5" />
            <button type="button" onClick={() => void loadTab()} className="rounded border border-[var(--border-strong)] px-3 py-1.5">查询</button>
          </div>
          <div className="overflow-x-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[11px] text-[var(--text-muted)]">
                <tr>
                  <th className="px-3 py-2">canonical_id</th>
                  <th className="px-3 py-2">平台 / 外部 ID</th>
                  <th className="px-3 py-2">审核状态</th>
                  <th className="px-3 py-2">抓取 Tier</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {mappings.map((m) => (
                  <tr key={String(m.mapping_id)}>
                    <td className="px-3 py-1.5 font-mono text-[11px]">{String(m.canonical_id)}</td>
                    <td className="px-3 py-1.5 font-mono text-[11px]">{String(m.source_platform)} · {String(m.external_item_id)}</td>
                    <td className="px-3 py-1.5">{String(m.review_status)}</td>
                    <td className="px-3 py-1.5 font-mono">Tier {String(m.refresh_tier)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <PaginationBar
            page={mapPage}
            pageSize={mapPageSize}
            total={mappingsTotal}
            loading={loading}
            onPageChange={setMapPage}
            onPageSizeChange={(sz) => {
              setMapPageSize(sz);
              setMapPage(1);
            }}
            pageSizeOptions={[30, 50, 100]}
          />
        </div>
      )}

      {tab === "fx" && (
        <div className="space-y-4">
          {/* Scheduled Official FX Auto-Sync Panel */}
          <div className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Clock className="h-4 w-4 text-[var(--accent-primary)]" />
                <div>
                  <div className="text-sm font-semibold">每日官网汇率自动定时更新</div>
                  <div className="text-[11px] text-[var(--text-muted)]">
                    到达设定时间点后由服务端后台调度器自动请求官方汇率接口并落库，无需人工值守
                  </div>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Link
                  href="/pipelines"
                  className="rounded-md border border-[var(--border-strong)] px-2.5 py-1.5 text-[11px] font-medium hover:bg-[var(--bg-subtle)]"
                >
                  采集与迁入中心 →
                </Link>
                <span
                  className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                    fxSchedule?.schedulerActive && fxSchedForm.enabled
                      ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                      : "bg-zinc-500/15 text-[var(--text-muted)]"
                  }`}
                >
                  {fxSchedule?.schedulerActive && fxSchedForm.enabled ? "调度器运行中" : "定时已暂停"}
                </span>
                <button
                  type="button"
                  disabled={syncingFxNow}
                  onClick={() => void triggerOfficialFxSync()}
                  className="inline-flex items-center gap-1.5 rounded-md bg-[var(--accent-primary)] px-3 py-1.5 font-medium text-white hover:bg-[var(--accent-primary-hover)] disabled:opacity-50"
                >
                  <Globe className={`h-3.5 w-3.5 ${syncingFxNow ? "animate-spin" : ""}`} />
                  {syncingFxNow ? "正在从官网拉取..." : "立即从官网拉取更新"}
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 md:grid-cols-12">
              <label className="flex items-center gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 md:col-span-3">
                <input
                  type="checkbox"
                  checked={fxSchedForm.enabled}
                  onChange={(e) => setFxSchedForm((s) => ({ ...s, enabled: e.target.checked }))}
                />
                <span className="font-medium">启用每日自动更新</span>
              </label>

              <div className="md:col-span-2">
                <label className="mb-1 block text-[11px] text-[var(--text-muted)]">每日更新时间点</label>
                <input
                  type="time"
                  value={fxSchedForm.runTimeHhmm}
                  onChange={(e) => setFxSchedForm((s) => ({ ...s, runTimeHhmm: e.target.value }))}
                  className="w-full rounded border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2.5 py-1.5 font-mono"
                />
              </div>

              <div className="md:col-span-3">
                <label className="mb-1 block text-[11px] text-[var(--text-muted)]">调度时区</label>
                <select
                  value={fxSchedForm.timezone}
                  onChange={(e) => setFxSchedForm((s) => ({ ...s, timezone: e.target.value }))}
                  className="w-full rounded border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2 py-1.5"
                >
                  {FX_TIMEZONE_OPTIONS.map((tz) => (
                    <option key={tz.value} value={tz.value}>
                      {tz.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="md:col-span-4">
                <label className="mb-1 block text-[11px] text-[var(--text-muted)]">官方汇率源</label>
                <select
                  value={fxSchedForm.sourceProvider}
                  onChange={(e) =>
                    setFxSchedForm((s) => ({ ...s, sourceProvider: e.target.value as FxSourceProvider }))
                  }
                  className="w-full rounded border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2 py-1.5"
                >
                  {FX_SOURCE_PROVIDERS.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-2.5">
              <div className="space-y-0.5 text-[11px] text-[var(--text-muted)]">
                <div>
                  {FX_SOURCE_PROVIDERS.find((p) => p.id === fxSchedForm.sourceProvider)?.description}
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  <span>
                    下次预计执行：<strong className="text-[var(--text-primary)]">{fxSchedule?.nextRunLabel ?? "—"}</strong>
                  </span>
                  {fxSchedule?.lastRunAt && (
                    <span>
                      上次同步：{fxSchedule.lastRunAt.slice(0, 19).replace("T", " ")}（
                      <strong
                        className={
                          fxSchedule.lastRunStatus === "success"
                            ? "text-emerald-600 dark:text-emerald-400"
                            : "text-rose-600 dark:text-rose-400"
                        }
                      >
                        {fxSchedule.lastRunStatus ?? "—"}
                      </strong>
                      {fxSchedule.lastRunSource ? ` · ${fxSchedule.lastRunSource}` : ""}）
                    </span>
                  )}
                </div>
                {fxSchedule?.lastRunMessage && (
                  <div className="text-[var(--text-secondary)]">上次摘要：{fxSchedule.lastRunMessage}</div>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <label className="inline-flex items-center gap-1.5 text-[11px]">
                  <input
                    type="checkbox"
                    checked={fxSchedForm.autoRefreshSummary}
                    onChange={(e) =>
                      setFxSchedForm((s) => ({ ...s, autoRefreshSummary: e.target.checked }))
                    }
                  />
                  更新汇率后自动刷新港币参考价读模型
                </label>
                <button
                  type="button"
                  disabled={savingFxSchedule}
                  onClick={() => void saveFxSchedule()}
                  className="inline-flex items-center gap-1 rounded border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-3 py-1.5 font-medium hover:bg-[var(--bg-subtle)] disabled:opacity-50"
                >
                  <Save className="h-3.5 w-3.5" />
                  {savingFxSchedule ? "保存中..." : "保存定时配置"}
                </button>
              </div>
            </div>
          </div>

          {/* Manual Single-Rate Override Form */}
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 text-xs">
            <span className="font-medium text-[var(--text-muted)]">手工应急覆盖：</span>
            <input type="date" value={newFx.rateDate} onChange={(e) => setNewFx((f) => ({ ...f, rateDate: e.target.value }))} className="rounded border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2 py-1.5" />
            <select value={newFx.baseCurrency} onChange={(e) => setNewFx((f) => ({ ...f, baseCurrency: e.target.value }))} className="rounded border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2 py-1.5">
              {["USD", "JPY", "TWD", "CNY", "EUR", "GBP", "HKD"].map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
            <input type="number" step="0.000001" value={newFx.rate} onChange={(e) => setNewFx((f) => ({ ...f, rate: e.target.value }))} placeholder="1 单位外币 = ? HKD" className="w-40 rounded border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2 py-1.5" />
            <button type="button" onClick={() => void submitFx()} className="rounded border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-3 py-1.5 font-medium hover:bg-[var(--bg-subtle)]">
              手工写入汇率
            </button>
          </div>
          <div className="overflow-x-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[11px] text-[var(--text-muted)]">
                <tr>
                  <th className="px-3 py-2">币种对</th>
                  <th className="px-3 py-2">汇率 (→ HKD)</th>
                  <th className="px-3 py-2">生效日期</th>
                  <th className="px-3 py-2">来源</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {fxPg.pageItems.map((fx) => (
                  <tr key={`${fx.baseCurrency}-${fx.quoteCurrency}`}>
                    <td className="px-3 py-2 font-mono font-semibold">{fx.baseCurrency} / {fx.quoteCurrency}</td>
                    <td className="px-3 py-2 font-mono">{fx.rate}</td>
                    <td className="px-3 py-2 font-mono">{fx.rateDate}</td>
                    <td className="px-3 py-2 text-[var(--text-muted)]">{fx.sourceCode}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <PaginationBar
            page={fxPg.page}
            pageSize={fxPg.pageSize}
            total={fxPg.total}
            onPageChange={fxPg.setPage}
            onPageSizeChange={fxPg.setPageSize}
            pageSizeOptions={[10, 20, 50]}
          />
        </div>
      )}
    </div>
  );
}
