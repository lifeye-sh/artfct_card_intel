"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { RefreshCw, Save, ShieldAlert } from "lucide-react";
import { PaginationBar, useClientPagination } from "@/components/PaginationBar";
import { SEVEN_GRADING_AGENCIES, type GradingAgencyCode, type GradingEvEvaluation } from "@/lib/catalog-v1-core";

interface FeeRow {
  grading_company: GradingAgencyCode;
  base_fee_hkd: string;
  shipping_insurance_hkd: string;
  partner_discount_hkd: string;
  turnaround_label: string;
  is_estimated: boolean;
  notes: string | null;
}

export function GradingClient() {
  const [tab, setTab] = useState<"fees" | "standards" | "pop" | "queue">("fees");
  const [loading, setLoading] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [fees, setFees] = useState<FeeRow[]>([]);
  const [standards, setStandards] = useState<Array<Record<string, unknown>>>([]);
  const [pops, setPops] = useState<Array<Record<string, unknown>>>([]);
  const [popsTotal, setPopsTotal] = useState(0);
  const [popPage, setPopPage] = useState(1);
  const [popPageSize, setPopPageSize] = useState(30);

  const [queue, setQueue] = useState<Array<Record<string, unknown>>>([]);
  const [queueTotal, setQueueTotal] = useState(0);
  const [queuePage, setQueuePage] = useState(1);
  const [queuePageSize, setQueuePageSize] = useState(30);
  const [quotas, setQuotas] = useState<Array<Record<string, unknown>>>([]);

  const standardsPg = useClientPagination(standards, 15);

  const [agencyFilter, setAgencyFilter] = useState("");
  const [popQuery, setPopQuery] = useState("");

  // Live EV Tester
  const [testCardId, setTestCardId] = useState("");
  const [testAgency, setTestAgency] = useState<GradingAgencyCode>("PSA");
  const [testEv, setTestEv] = useState<GradingEvEvaluation | null>(null);

  useEffect(() => {
    setPopPage(1);
  }, [agencyFilter, popQuery, popPageSize]);

  const loadTab = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      if (tab === "fees") {
        const res = await fetch("/api/admin/grading/fees", { cache: "no-store" });
        const json = (await res.json()) as { ok?: boolean; items?: FeeRow[]; error?: string };
        if (!res.ok || !json.ok) setError(json.error ?? "加载费率表失败");
        else setFees(json.items ?? []);
      } else if (tab === "standards") {
        const qs = agencyFilter ? `?agency=${agencyFilter}` : "";
        const res = await fetch(`/api/admin/grading/standards${qs}`, { cache: "no-store" });
        const json = (await res.json()) as { ok?: boolean; items?: Array<Record<string, unknown>>; error?: string };
        if (!res.ok || !json.ok) setError(json.error ?? "加载 7 机构标准失败");
        else setStandards(json.items ?? []);
      } else if (tab === "pop") {
        const qs = new URLSearchParams({
          limit: String(popPageSize),
          offset: String((popPage - 1) * popPageSize),
        });
        if (agencyFilter) qs.set("agency", agencyFilter);
        if (popQuery.trim()) qs.set("q", popQuery.trim());
        const res = await fetch(`/api/admin/grading/pop?${qs.toString()}`, { cache: "no-store" });
        const json = (await res.json()) as { ok?: boolean; total?: number; items?: Array<Record<string, unknown>>; error?: string };
        if (!res.ok || !json.ok) setError(json.error ?? "加载 POP 快照失败");
        else {
          setPops(json.items ?? []);
          setPopsTotal(json.total ?? 0);
        }
      } else {
        const qs = new URLSearchParams({
          limit: String(queuePageSize),
          offset: String((queuePage - 1) * queuePageSize),
        });
        const res = await fetch(`/api/admin/grading/queue?${qs.toString()}`, { cache: "no-store" });
        const json = (await res.json()) as {
          ok?: boolean;
          total?: number;
          queue?: Array<Record<string, unknown>>;
          quotas?: Array<Record<string, unknown>>;
          error?: string;
        };
        if (!res.ok || !json.ok) setError(json.error ?? "加载 PSA 队列失败");
        else {
          setQueue(json.queue ?? []);
          setQueueTotal(json.total ?? 0);
          setQuotas(json.quotas ?? []);
        }
      }
    } finally {
      setLoading(false);
    }
  }, [tab, agencyFilter, popQuery, popPage, popPageSize, queuePage, queuePageSize]);

  useEffect(() => {
    void loadTab();
  }, [loadTab]);

  const saveFeeRow = async (row: FeeRow) => {
    setToast(null);
    setError(null);
    const res = await fetch("/api/admin/grading/fees", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        gradingCompany: row.grading_company,
        patch: {
          base_fee_hkd: Number(row.base_fee_hkd),
          shipping_insurance_hkd: Number(row.shipping_insurance_hkd),
          partner_discount_hkd: Number(row.partner_discount_hkd),
          turnaround_label: row.turnaround_label,
          is_estimated: row.is_estimated,
        },
      }),
    });
    const json = (await res.json()) as { ok?: boolean; error?: string };
    if (!res.ok || !json.ok) setError(json.error ?? "保存费率失败");
    else setToast(`已保存 ${row.grading_company} HK 送评费率，/api/v1/grading-ev 已即时生效`);
  };

  const runEvTest = async () => {
    if (!testCardId.trim()) return;
    const res = await fetch(
      `/api/v1/grading-ev?cardId=${encodeURIComponent(testCardId.trim())}&agency=${testAgency}`,
      { cache: "no-store" },
    );
    const json = (await res.json()) as { evaluation?: GradingEvEvaluation };
    setTestEv(json.evaluation ?? null);
  };

  const markPopUnavailable = async (snapshotId: number, status: "official_unreleased" | "pending") => {
    setToast(null);
    const res = await fetch("/api/admin/grading/pop", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ snapshotId, data: { pop_availability_status: status } }),
    });
    const json = (await res.json()) as { ok?: boolean; error?: string };
    if (!res.ok || !json.ok) setError(json.error ?? "更新 POP 状态失败");
    else {
      setToast(`POP #${snapshotId} 已置为 ${status}（反零值闸门已强制清空全部存量列为 NULL）`);
      await loadTab();
    }
  };

  return (
    <div className="mx-auto max-w-7xl space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-xl font-semibold">7 大机构评级 POP 与送评 EV 运维</h1>
          <p className="mt-0.5 text-xs text-[var(--text-muted)]">
            统一管理 PSA / BGS / CGC / TAG / ACE / ARS / GEA 费率表、34 级标准、防假零 POP 快照与 PSA 队列配额
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Link
            href="/pipelines"
            className="rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium hover:bg-[var(--bg-subtle)]"
          >
            POP 采集编排 (/pipelines) →
          </Link>
          <button
            type="button"
            onClick={() => void loadTab()}
            className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} /> 刷新
          </button>
        </div>
      </div>

      <div className="inline-flex flex-wrap rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-0.5 text-xs">
        {[
          { k: "fees" as const, l: "7 机构 HK EV 费率表" },
          { k: "standards" as const, l: "7 机构 34 级标准" },
          { k: "pop" as const, l: "POP 快照（防假零）" },
          { k: "queue" as const, l: "PSA 刷新队列与配额" },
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

      {tab === "fees" && (
        <div className="space-y-4">
          <div className="overflow-x-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[11px] text-[var(--text-muted)]">
                <tr>
                  <th className="px-3 py-2">机构</th>
                  <th className="px-3 py-2">基础费 (HK$)</th>
                  <th className="px-3 py-2">运费保费 (HK$)</th>
                  <th className="px-3 py-2">合作店折扣 (HK$)</th>
                  <th className="px-3 py-2">预计周期</th>
                  <th className="px-3 py-2">估算标识</th>
                  <th className="px-3 py-2 text-right">保存</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {fees.map((f, idx) => (
                  <tr key={f.grading_company}>
                    <td className="px-3 py-2 font-mono font-bold">{f.grading_company}</td>
                    <td className="px-3 py-2">
                      <input
                        type="number"
                        value={f.base_fee_hkd}
                        onChange={(e) => setFees((prev) => prev.map((x, i) => (i === idx ? { ...x, base_fee_hkd: e.target.value } : x)))}
                        className="w-24 rounded border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2 py-1 font-mono"
                      />
                    </td>
                    <td className="px-3 py-2">
                      <input
                        type="number"
                        value={f.shipping_insurance_hkd}
                        onChange={(e) => setFees((prev) => prev.map((x, i) => (i === idx ? { ...x, shipping_insurance_hkd: e.target.value } : x)))}
                        className="w-24 rounded border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2 py-1 font-mono"
                      />
                    </td>
                    <td className="px-3 py-2">
                      <input
                        type="number"
                        value={f.partner_discount_hkd}
                        onChange={(e) => setFees((prev) => prev.map((x, i) => (i === idx ? { ...x, partner_discount_hkd: e.target.value } : x)))}
                        className="w-24 rounded border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2 py-1 font-mono"
                      />
                    </td>
                    <td className="px-3 py-2">
                      <input
                        value={f.turnaround_label}
                        onChange={(e) => setFees((prev) => prev.map((x, i) => (i === idx ? { ...x, turnaround_label: e.target.value } : x)))}
                        className="w-32 rounded border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2 py-1"
                      />
                    </td>
                    <td className="px-3 py-2">
                      <input
                        type="checkbox"
                        checked={f.is_estimated}
                        onChange={(e) => setFees((prev) => prev.map((x, i) => (i === idx ? { ...x, is_estimated: e.target.checked } : x)))}
                      />
                    </td>
                    <td className="px-3 py-2 text-right">
                      <button
                        type="button"
                        onClick={() => void saveFeeRow(f)}
                        className="inline-flex items-center gap-1 rounded bg-[var(--accent-primary)] px-2.5 py-1 text-[11px] font-medium text-white"
                      >
                        <Save className="h-3 w-3" /> 保存
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Live Single-Card EV Verifier */}
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 text-xs">
            <div className="flex items-center justify-between">
              <span className="font-semibold">单卡 HK 送评 EV 实时试算检验器</span>
              <span className="rounded bg-amber-500/15 px-2 py-0.5 text-[10px] text-amber-700 dark:text-amber-300">
                advisory_only: true（严禁接入交易定价）
              </span>
            </div>
            <div className="mt-2.5 flex flex-wrap items-center gap-2">
              <input value={testCardId} onChange={(e) => setTestCardId(e.target.value)} placeholder="输入任意 canonical_id..." className="w-72 rounded border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2.5 py-1.5 font-mono" />
              <select value={testAgency} onChange={(e) => setTestAgency(e.target.value as GradingAgencyCode)} className="rounded border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2.5 py-1.5">
                {SEVEN_GRADING_AGENCIES.map((a) => <option key={a} value={a}>{a}</option>)}
              </select>
              <button type="button" onClick={() => void runEvTest()} className="rounded bg-[var(--accent-primary)] px-3 py-1.5 font-medium text-white">
                试算 EV
              </button>
            </div>
            {testEv && (
              <div className="mt-3 rounded-lg bg-[var(--bg-subtle)] p-3 font-mono text-[11px]">
                结论：{testEv.decision} ({testEv.decisionLabel}) · 总送评费 HK${testEv.totalGradingCostHkd} ·
                预期净利 {testEv.netExpectedProfitHkd != null ? `HK$${testEv.netExpectedProfitHkd}` : "—"} ·
                ROI {testEv.netRoiPct != null ? `${testEv.netRoiPct}%` : "—"} ·
                损益平衡 10 分率 {testEv.breakevenGemRatePct != null ? `${testEv.breakevenGemRatePct}%` : "—"}
              </div>
            )}
          </div>
        </div>
      )}

      {tab === "standards" && (
        <div className="space-y-3">
          <div className="flex items-center gap-2 text-xs">
            <select value={agencyFilter} onChange={(e) => setAgencyFilter(e.target.value)} className="rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 py-1.5">
              <option value="">全部 7 家机构</option>
              {SEVEN_GRADING_AGENCIES.map((a) => <option key={a} value={a}>{a}</option>)}
            </select>
          </div>
          <div className="overflow-x-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[11px] text-[var(--text-muted)]">
                <tr>
                  <th className="px-3 py-2">机构 / 等级</th>
                  <th className="px-3 py-2">正面置中 / 背面置中</th>
                  <th className="px-3 py-2">置中权重策略</th>
                  <th className="px-3 py-2">官方 POP 公开</th>
                  <th className="px-3 py-2">规则置信度</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {standardsPg.pageItems.map((s) => (
                  <tr key={String(s.standard_id)}>
                    <td className="px-3 py-1.5 font-mono font-semibold">{String(s.grading_company)} · {String(s.grade_code)} ({String(s.grade_label)})</td>
                    <td className="px-3 py-1.5 font-mono">{String(s.front_lr_max_ratio ?? "—")} / {String(s.back_centering_max_ratio ?? "—")}</td>
                    <td className="px-3 py-1.5">{String(s.centering_weight_policy)}</td>
                    <td className="px-3 py-1.5">{s.official_pop_public ? "公开" : "未公开"}</td>
                    <td className="px-3 py-1.5">{String(s.rule_confidence)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <PaginationBar
            page={standardsPg.page}
            pageSize={standardsPg.pageSize}
            total={standardsPg.total}
            onPageChange={standardsPg.setPage}
            onPageSizeChange={standardsPg.setPageSize}
            pageSizeOptions={[15, 34, 50]}
          />
        </div>
      )}

      {tab === "pop" && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <select value={agencyFilter} onChange={(e) => setAgencyFilter(e.target.value)} className="rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 py-1.5">
              <option value="">全部机构</option>
              {SEVEN_GRADING_AGENCIES.map((a) => <option key={a} value={a}>{a}</option>)}
            </select>
            <input value={popQuery} onChange={(e) => setPopQuery(e.target.value)} placeholder="搜索 canonical_id..." className="w-60 rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 py-1.5" />
            <span className="inline-flex items-center gap-1 text-[11px] text-amber-700 dark:text-amber-300">
              <ShieldAlert className="h-3.5 w-3.5" /> 非 available 状态自动清空全部数值为 NULL，杜绝假 0
            </span>
          </div>
          <div className="overflow-x-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[11px] text-[var(--text-muted)]">
                <tr>
                  <th className="px-3 py-2">机构 / canonical_id</th>
                  <th className="px-3 py-2">状态</th>
                  <th className="px-3 py-2">总存量 / Gem10 / Gem率</th>
                  <th className="px-3 py-2">日期 / 来源</th>
                  <th className="px-3 py-2 text-right">快捷防假零置空</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {pops.map((p) => (
                  <tr key={String(p.snapshot_id)}>
                    <td className="px-3 py-1.5 font-mono text-[11px]">
                      <strong>{String(p.grading_company)}</strong> · {String(p.canonical_id)}
                    </td>
                    <td className="px-3 py-1.5">{String(p.pop_availability_status)}</td>
                    <td className="px-3 py-1.5 font-mono">
                      {p.total_graded != null ? String(p.total_graded) : "—"} / {p.pop_grade_10_gem != null ? String(p.pop_grade_10_gem) : "—"} / {p.gem_rate != null ? String(p.gem_rate) : "—"}
                    </td>
                    <td className="px-3 py-1.5 text-[11px] text-[var(--text-muted)]">{String(p.snapshot_date)} · {String(p.data_origin)}</td>
                    <td className="px-3 py-1.5 text-right">
                      <button
                        type="button"
                        onClick={() => void markPopUnavailable(Number(p.snapshot_id), "official_unreleased")}
                        className="rounded border border-[var(--border-strong)] px-2 py-0.5 text-[11px] hover:bg-[var(--bg-subtle)]"
                      >
                        标未公开(NULL)
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <PaginationBar
            page={popPage}
            pageSize={popPageSize}
            total={popsTotal}
            loading={loading}
            onPageChange={setPopPage}
            onPageSizeChange={(sz) => {
              setPopPageSize(sz);
              setPopPage(1);
            }}
            pageSizeOptions={[30, 50, 100]}
          />
        </div>
      )}

      {tab === "queue" && (
        <div className="space-y-4">
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 text-xs">
            <div className="mb-2 font-semibold">每日 API 配额消耗 (api_quota_ledger)</div>
            <div className="flex flex-wrap gap-2">
              {quotas.map((q) => (
                <div key={String(q.ledger_id)} className="rounded-lg bg-[var(--bg-subtle)] px-3 py-2 font-mono">
                  {String(q.provider)} · {String(q.quota_date_utc)}：<strong>{String(q.calls_used)} / {String(q.daily_limit)}</strong>
                </div>
              ))}
            </div>
          </div>

          <div className="overflow-x-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[11px] text-[var(--text-muted)]">
                <tr>
                  <th className="px-3 py-2">队列 ID</th>
                  <th className="px-3 py-2">canonical_id</th>
                  <th className="px-3 py-2">优先级</th>
                  <th className="px-3 py-2">状态</th>
                  <th className="px-3 py-2">最后错误</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {queue.map((q) => (
                  <tr key={String(q.queue_id)}>
                    <td className="px-3 py-1.5 font-mono">#{String(q.queue_id)}</td>
                    <td className="px-3 py-1.5 font-mono text-[11px]">{String(q.canonical_id)}</td>
                    <td className="px-3 py-1.5 font-mono">{String(q.priority_score)}</td>
                    <td className="px-3 py-1.5">{String(q.status)}</td>
                    <td className="max-w-xs truncate px-3 py-1.5 text-[11px] text-rose-600">{String(q.last_error ?? "—")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <PaginationBar
            page={queuePage}
            pageSize={queuePageSize}
            total={queueTotal}
            loading={loading}
            onPageChange={setQueuePage}
            onPageSizeChange={(sz) => {
              setQueuePageSize(sz);
              setQueuePage(1);
            }}
            pageSizeOptions={[30, 50, 100]}
          />
        </div>
      )}
    </div>
  );
}
