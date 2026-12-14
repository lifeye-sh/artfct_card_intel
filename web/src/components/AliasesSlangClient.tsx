"use client";

import { useCallback, useEffect, useState } from "react";
import { Download, Plus, RefreshCw, Sparkles, Trash2 } from "lucide-react";
import { PaginationBar, useClientPagination } from "@/components/PaginationBar";

interface SlangRow {
  slang_id: string;
  game_code: string;
  category: string;
  canonical_name: string;
  display_hint: string | null;
  slang_terms: string[];
  canonical_ids: string[];
  is_active: boolean;
  source: string;
}

interface AliasRow {
  alias_id: string;
  game_code: string;
  canonical_id: string | null;
  alias_text: string;
  alias_type: string;
  language: string | null;
}

interface ZeroQueryRow {
  rawQuery: string;
  hits: number;
  zeroHits: number;
  revertedHits: number;
  lastSeen: string;
  promotedToSlangId: string | null;
}

export function AliasesSlangClient() {
  const [tab, setTab] = useState<"slang" | "aliases" | "flywheel">("slang");
  const [q, setQ] = useState("");
  const [loading, setLoading] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [slangItems, setSlangItems] = useState<SlangRow[]>([]);
  const [aliasItems, setAliasItems] = useState<AliasRow[]>([]);
  const [aliasTotal, setAliasTotal] = useState(0);
  const [aliasPage, setAliasPage] = useState(1);
  const [aliasPageSize, setAliasPageSize] = useState(30);
  const [zeroQueries, setZeroQueries] = useState<ZeroQueryRow[]>([]);

  const slangPg = useClientPagination(slangItems, 20);
  const flywheelPg = useClientPagination(zeroQueries, 20);

  const [newSlang, setNewSlang] = useState({
    slangId: "",
    gameCode: "PTCG",
    category: "card_slang",
    canonicalName: "",
    displayHint: "",
    termsCsv: "",
    canonicalIdsCsv: "",
  });

  const [promoting, setPromoting] = useState<ZeroQueryRow | null>(null);
  const [promoteForm, setPromoteForm] = useState({
    slangId: "",
    gameCode: "PTCG",
    canonicalName: "",
    canonicalIdsCsv: "",
  });

  useEffect(() => {
    setAliasPage(1);
  }, [q, aliasPageSize]);

  const loadTab = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      if (tab === "slang") {
        const res = await fetch(`/api/admin/slang?q=${encodeURIComponent(q)}`, { cache: "no-store" });
        const json = (await res.json()) as { ok?: boolean; items?: SlangRow[]; error?: string };
        if (!res.ok || !json.ok) setError(json.error ?? "加载俗称词典失败");
        else setSlangItems(json.items ?? []);
      } else if (tab === "aliases") {
        const qs = new URLSearchParams({
          q,
          limit: String(aliasPageSize),
          offset: String((aliasPage - 1) * aliasPageSize),
        });
        const res = await fetch(`/api/admin/aliases?${qs.toString()}`, { cache: "no-store" });
        const json = (await res.json()) as { ok?: boolean; total?: number; items?: AliasRow[]; error?: string };
        if (!res.ok || !json.ok) setError(json.error ?? "加载标准别名失败");
        else {
          setAliasItems(json.items ?? []);
          setAliasTotal(json.total ?? 0);
        }
      } else {
        const res = await fetch("/api/admin/slang/promote", { cache: "no-store" });
        const json = (await res.json()) as { ok?: boolean; items?: ZeroQueryRow[]; error?: string };
        if (!res.ok || !json.ok) setError(json.error ?? "加载遥测零结果词失败");
        else setZeroQueries(json.items ?? []);
      }
    } finally {
      setLoading(false);
    }
  }, [tab, q, aliasPage, aliasPageSize]);

  useEffect(() => {
    void loadTab();
  }, [loadTab]);

  const createSlang = async () => {
    setToast(null);
    setError(null);
    const terms = newSlang.termsCsv.split(/[,，]/).map((s) => s.trim()).filter(Boolean);
    const cids = newSlang.canonicalIdsCsv.split(/[,，]/).map((s) => s.trim()).filter(Boolean);
    const res = await fetch("/api/admin/slang", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        slangId: newSlang.slangId.trim(),
        gameCode: newSlang.gameCode,
        category: newSlang.category,
        canonicalName: newSlang.canonicalName.trim(),
        displayHint: newSlang.displayHint.trim() || null,
        slangTerms: terms,
        canonicalIds: cids,
      }),
    });
    const json = (await res.json()) as { ok?: boolean; error?: string };
    if (!res.ok || !json.ok) {
      setError(json.error ?? "新增俗称失败");
      return;
    }
    setNewSlang({ slangId: "", gameCode: "PTCG", category: "card_slang", canonicalName: "", displayHint: "", termsCsv: "", canonicalIdsCsv: "" });
    setToast("已新增民间俗称词条，/api/v1/search 与图鉴搜索已即时生效");
    await loadTab();
  };

  const deleteSlang = async (slangId: string) => {
    if (!window.confirm(`确认删除俗称词条 ${slangId}？`)) return;
    const res = await fetch(`/api/admin/slang?slangId=${encodeURIComponent(slangId)}`, { method: "DELETE" });
    if (res.ok) {
      setToast(`已删除 ${slangId}（可在审计中心回滚）`);
      await loadTab();
    }
  };

  const submitPromote = async () => {
    if (!promoting) return;
    setToast(null);
    setError(null);
    const cids = promoteForm.canonicalIdsCsv.split(/[,，]/).map((s) => s.trim()).filter(Boolean);
    const res = await fetch("/api/admin/slang/promote", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        rawQuery: promoting.rawQuery,
        slangId: promoteForm.slangId.trim(),
        gameCode: promoteForm.gameCode,
        canonicalName: promoteForm.canonicalName.trim(),
        canonicalIds: cids,
      }),
    });
    const json = (await res.json()) as { ok?: boolean; error?: string };
    if (!res.ok || !json.ok) {
      setError(json.error ?? "转入俗称失败");
      return;
    }
    setToast(`已将零结果词「${promoting.rawQuery}」转入民间俗称 ${promoteForm.slangId}`);
    setPromoting(null);
    await loadTab();
  };

  return (
    <div className="mx-auto max-w-7xl space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-xl font-semibold">搜索别名、民间俗称与零结果飞轮</h1>
          <p className="mt-0.5 text-xs text-[var(--text-muted)]">
            热更新港台俗称词典（免改主卡库），支持导出 Meilisearch 同义词并将高频零结果词一键晋升为俗称
          </p>
        </div>
        <div className="flex items-center gap-2 text-xs">
          <a
            href="/api/admin/slang?export=json"
            className="inline-flex items-center gap-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 py-1.5 hover:bg-[var(--bg-subtle)]"
          >
            <Download className="h-3.5 w-3.5" /> 导出 community_slang.json
          </a>
          <a
            href="/api/admin/slang?export=meilisearch"
            className="inline-flex items-center gap-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 py-1.5 hover:bg-[var(--bg-subtle)]"
          >
            <Download className="h-3.5 w-3.5" /> 导出 Meilisearch 同义词
          </a>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-0.5 text-xs">
          {[
            { k: "slang" as const, l: `民间俗称词典 (${slangItems.length})` },
            { k: "aliases" as const, l: `标准搜索别名 (${aliasTotal > 0 ? aliasTotal.toLocaleString("zh-CN") : "10万+"})` },
            { k: "flywheel" as const, l: `零结果与纠偏飞轮 (${zeroQueries.length})` },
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

        <div className="flex items-center gap-2 text-xs">
          {tab !== "flywheel" && (
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="搜索俗称/别名/canonical_id..."
              className="w-56 rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 py-1.5 outline-none"
            />
          )}
          <button
            type="button"
            onClick={() => void loadTab()}
            className="inline-flex items-center gap-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 py-1.5"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} /> 查询
          </button>
        </div>
      </div>

      {toast && <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300">{toast}</div>}
      {error && <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">{error}</div>}

      {tab === "slang" && (
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 text-xs md:grid-cols-6">
            <input value={newSlang.slangId} onChange={(e) => setNewSlang((s) => ({ ...s, slangId: e.target.value }))} placeholder="ID (如 ptcg-new-pika)" className="rounded border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2 py-1.5" />
            <select value={newSlang.gameCode} onChange={(e) => setNewSlang((s) => ({ ...s, gameCode: e.target.value }))} className="rounded border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2 py-1.5">
              {["PTCG", "OPCG", "YGO", "LOR", "RFB", "MTG", "WS", "UA"].map((g) => (
                <option key={g} value={g}>{g}</option>
              ))}
            </select>
            <input value={newSlang.canonicalName} onChange={(e) => setNewSlang((s) => ({ ...s, canonicalName: e.target.value }))} placeholder="标准英文/官方名" className="rounded border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2 py-1.5" />
            <input value={newSlang.termsCsv} onChange={(e) => setNewSlang((s) => ({ ...s, termsCsv: e.target.value }))} placeholder="俗称词（逗号分隔）" className="rounded border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2 py-1.5" />
            <input value={newSlang.canonicalIdsCsv} onChange={(e) => setNewSlang((s) => ({ ...s, canonicalIdsCsv: e.target.value }))} placeholder="绑定 canonical_id（可选）" className="rounded border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2 py-1.5" />
            <button type="button" onClick={() => void createSlang()} className="inline-flex items-center justify-center gap-1 rounded bg-[var(--accent-primary)] px-3 py-1.5 font-medium text-white">
              <Plus className="h-3.5 w-3.5" /> 新增俗称
            </button>
          </div>

          <div className="overflow-x-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[11px] text-[var(--text-muted)]">
                <tr>
                  <th className="px-3 py-2">词条 ID</th>
                  <th className="px-3 py-2">游戏 / 分类</th>
                  <th className="px-3 py-2">官方名 / 提示</th>
                  <th className="px-3 py-2">俗称词列表</th>
                  <th className="px-3 py-2">绑定卡数</th>
                  <th className="px-3 py-2 text-right">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {slangPg.pageItems.map((s) => (
                  <tr key={s.slang_id}>
                    <td className="px-3 py-2 font-mono text-[11px]">{s.slang_id}</td>
                    <td className="px-3 py-2">{s.game_code} · {s.category}</td>
                    <td className="px-3 py-2">
                      <div className="font-medium">{s.display_hint ?? s.canonical_name}</div>
                      <div className="text-[10px] text-[var(--text-muted)]">{s.canonical_name}</div>
                    </td>
                    <td className="max-w-md px-3 py-2">
                      <div className="flex flex-wrap gap-1">
                        {s.slang_terms.slice(0, 8).map((t) => (
                          <span key={t} className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10px]">{t}</span>
                        ))}
                        {s.slang_terms.length > 8 && <span className="text-[10px] text-[var(--text-muted)]">+{s.slang_terms.length - 8}</span>}
                      </div>
                    </td>
                    <td className="px-3 py-2 font-mono">{s.canonical_ids.length}</td>
                    <td className="px-3 py-2 text-right">
                      <button type="button" onClick={() => void deleteSlang(s.slang_id)} className="rounded p-1 text-rose-600 hover:bg-rose-500/10">
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <PaginationBar
            page={slangPg.page}
            pageSize={slangPg.pageSize}
            total={slangPg.total}
            onPageChange={slangPg.setPage}
            onPageSizeChange={slangPg.setPageSize}
            pageSizeOptions={[20, 50, 100]}
          />
        </div>
      )}

      {tab === "aliases" && (
        <div className="space-y-3">
          <div className="overflow-x-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[11px] text-[var(--text-muted)]">
                <tr>
                  <th className="px-3 py-2">别名文本</th>
                  <th className="px-3 py-2">类型</th>
                  <th className="px-3 py-2">游戏 / 语种</th>
                  <th className="px-3 py-2">绑定 canonical_id</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {aliasItems.map((a) => (
                  <tr key={a.alias_id}>
                    <td className="px-3 py-1.5 font-medium">{a.alias_text}</td>
                    <td className="px-3 py-1.5 font-mono text-[11px]">{a.alias_type}</td>
                    <td className="px-3 py-1.5">{a.game_code} / {a.language ?? "—"}</td>
                    <td className="px-3 py-1.5 font-mono text-[11px]">{a.canonical_id ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <PaginationBar
            page={aliasPage}
            pageSize={aliasPageSize}
            total={aliasTotal}
            loading={loading}
            onPageChange={setAliasPage}
            onPageSizeChange={(sz) => {
              setAliasPageSize(sz);
              setAliasPage(1);
            }}
            pageSizeOptions={[30, 50, 100]}
          />
        </div>
      )}

      {tab === "flywheel" && (
        <div className="space-y-3">
          {promoting && (
            <div className="space-y-2 rounded-xl border border-[var(--accent-primary)] bg-[var(--accent-soft)] p-3.5 text-xs">
              <div className="font-semibold">
                一键转入民间俗称：「{promoting.rawQuery}」
              </div>
              <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
                <input value={promoteForm.slangId} onChange={(e) => setPromoteForm((f) => ({ ...f, slangId: e.target.value }))} placeholder="slang_id" className="rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 py-1.5" />
                <select value={promoteForm.gameCode} onChange={(e) => setPromoteForm((f) => ({ ...f, gameCode: e.target.value }))} className="rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 py-1.5">
                  {["PTCG", "OPCG", "YGO", "LOR", "RFB", "MTG", "WS", "UA"].map((g) => (
                    <option key={g} value={g}>{g}</option>
                  ))}
                </select>
                <input value={promoteForm.canonicalName} onChange={(e) => setPromoteForm((f) => ({ ...f, canonicalName: e.target.value }))} placeholder="目标官方卡名" className="rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 py-1.5" />
                <input value={promoteForm.canonicalIdsCsv} onChange={(e) => setPromoteForm((f) => ({ ...f, canonicalIdsCsv: e.target.value }))} placeholder="绑定 canonical_id（逗号分隔）" className="rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 py-1.5" />
              </div>
              <div className="flex gap-2">
                <button type="button" onClick={() => void submitPromote()} className="rounded bg-[var(--accent-primary)] px-3 py-1.5 font-medium text-white">
                  确认转正并回填遥测
                </button>
                <button type="button" onClick={() => setPromoting(null)} className="rounded border border-[var(--border-strong)] px-3 py-1.5">
                  取消
                </button>
              </div>
            </div>
          )}

          <div className="overflow-x-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[11px] text-[var(--text-muted)]">
                <tr>
                  <th className="px-3 py-2">用户输入词</th>
                  <th className="px-3 py-2">总触发 / 零结果 / 拒绝纠偏</th>
                  <th className="px-3 py-2">状态</th>
                  <th className="px-3 py-2 text-right">飞轮操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {zeroQueries.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="p-8 text-center text-[var(--text-muted)]">
                      暂无零结果或纠偏遥测事件（客户端上报 /api/v1/telemetry/search-correction 后自动汇总）
                    </td>
                  </tr>
                ) : (
                  flywheelPg.pageItems.map((z) => (
                    <tr key={z.rawQuery}>
                      <td className="px-3 py-2 font-medium">{z.rawQuery}</td>
                      <td className="px-3 py-2 font-mono">{z.hits} / {z.zeroHits} / {z.revertedHits}</td>
                      <td className="px-3 py-2">
                        {z.promotedToSlangId ? (
                          <span className="rounded bg-emerald-500/15 px-2 py-0.5 text-[11px] text-emerald-700 dark:text-emerald-300">
                            已转俗称 ({z.promotedToSlangId})
                          </span>
                        ) : (
                          <span className="text-[var(--text-muted)]">待处理</span>
                        )}
                      </td>
                      <td className="px-3 py-2 text-right">
                        {!z.promotedToSlangId && (
                          <button
                            type="button"
                            onClick={() => {
                              setPromoting(z);
                              setPromoteForm({
                                slangId: `slang-${Date.now().toString(36)}`,
                                gameCode: "PTCG",
                                canonicalName: "",
                                canonicalIdsCsv: "",
                              });
                            }}
                            className="inline-flex items-center gap-1 rounded bg-[var(--accent-primary)] px-2.5 py-1 text-[11px] font-medium text-white"
                          >
                            <Sparkles className="h-3 w-3" /> 一键转俗称
                          </button>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
          <PaginationBar
            page={flywheelPg.page}
            pageSize={flywheelPg.pageSize}
            total={flywheelPg.total}
            onPageChange={flywheelPg.setPage}
            onPageSizeChange={flywheelPg.setPageSize}
            pageSizeOptions={[20, 50, 100]}
          />
        </div>
      )}
    </div>
  );
}
