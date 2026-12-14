"use client";

import { useCallback, useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { PaginationBar, useClientPagination } from "@/components/PaginationBar";

interface GameRow {
  game_code: string;
  game_name: string;
  is_active: boolean;
}
interface RarityRow {
  rarity_id: string;
  game_code: string;
  rarity_code: string;
  rarity_name_tc: string | null;
  rarity_name_en: string | null;
  display_order: number;
}
interface EraRow {
  game_code: string;
  era_key: string;
  display_en: string;
  display_tc: string;
  display_order: number;
}
interface VariantLabelRow {
  label_en: string;
  label_tc: string;
  display_order: number;
}

export function GamesTaxonomyClient() {
  const [tab, setTab] = useState<"games" | "rarities" | "eras" | "variants">("games");
  const [games, setGames] = useState<GameRow[]>([]);
  const [rarities, setRarities] = useState<RarityRow[]>([]);
  const [eras, setEras] = useState<EraRow[]>([]);
  const [variants, setVariants] = useState<VariantLabelRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const gamesPg = useClientPagination(games, 20);
  const raritiesPg = useClientPagination(rarities, 20);
  const erasPg = useClientPagination(eras, 20);
  const variantsPg = useClientPagination(variants, 20);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/admin/games", { cache: "no-store" });
      const json = (await res.json()) as {
        ok?: boolean;
        games?: GameRow[];
        rarities?: RarityRow[];
        seriesEras?: EraRow[];
        variantLabels?: VariantLabelRow[];
        error?: string;
      };
      if (!res.ok || !json.ok) {
        setError(json.error ?? "加载字典失败");
        return;
      }
      setGames(json.games ?? []);
      setRarities(json.rarities ?? []);
      setEras(json.seriesEras ?? []);
      setVariants(json.variantLabels ?? []);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const patchItem = async (payload: Record<string, unknown>, msg: string) => {
    setToast(null);
    setError(null);
    const res = await fetch("/api/admin/games", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const json = (await res.json()) as { ok?: boolean; error?: string };
    if (!res.ok || !json.ok) {
      setError(json.error ?? "更新失败");
      return;
    }
    setToast(msg);
    await load();
  };

  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-xl font-semibold">基础字典管理</h1>
          <p className="mt-0.5 text-xs text-[var(--text-muted)]">
            维护游戏启停、罕贵度排序、世代横向条文案与工艺变体字典（保存后即刻同步图鉴工作台）
          </p>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} /> 刷新
        </button>
      </div>

      <div className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-0.5 text-xs">
        {[
          { k: "games" as const, l: `游戏 (${games.length})` },
          { k: "rarities" as const, l: `罕贵度 (${rarities.length})` },
          { k: "eras" as const, l: `世代字典 (${eras.length})` },
          { k: "variants" as const, l: `工艺变体字典 (${variants.length})` },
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

      <div className="overflow-x-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
        {tab === "games" && (
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[11px] text-[var(--text-muted)]">
              <tr>
                <th className="px-3 py-2">代码</th>
                <th className="px-3 py-2">名称</th>
                <th className="px-3 py-2">状态</th>
                <th className="px-3 py-2 text-right">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-subtle)]">
              {gamesPg.pageItems.map((g) => (
                <tr key={g.game_code}>
                  <td className="px-3 py-2 font-mono font-semibold">{g.game_code}</td>
                  <td className="px-3 py-2">{g.game_name}</td>
                  <td className="px-3 py-2">{g.is_active ? "已启用" : "已停用"}</td>
                  <td className="px-3 py-2 text-right">
                    <button
                      type="button"
                      onClick={() =>
                        void patchItem(
                          { entity: "game", pk: g.game_code, patch: { is_active: !g.is_active } },
                          `已切换 ${g.game_code} 启用状态`,
                        )
                      }
                      className="rounded border border-[var(--border-strong)] px-2.5 py-1 text-[11px] hover:bg-[var(--bg-subtle)]"
                    >
                      {g.is_active ? "停用" : "启用"}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        {tab === "rarities" && (
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[11px] text-[var(--text-muted)]">
              <tr>
                <th className="px-3 py-2">游戏</th>
                <th className="px-3 py-2">代码</th>
                <th className="px-3 py-2">繁中名</th>
                <th className="px-3 py-2">英文名</th>
                <th className="px-3 py-2">排序</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-subtle)]">
              {raritiesPg.pageItems.map((r) => (
                <tr key={r.rarity_id}>
                  <td className="px-3 py-1.5 font-mono">{r.game_code}</td>
                  <td className="px-3 py-1.5 font-mono font-semibold">{r.rarity_code}</td>
                  <td className="px-3 py-1.5">{r.rarity_name_tc ?? "—"}</td>
                  <td className="px-3 py-1.5">{r.rarity_name_en ?? "—"}</td>
                  <td className="px-3 py-1.5 font-mono">{r.display_order}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        {tab === "eras" && (
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[11px] text-[var(--text-muted)]">
              <tr>
                <th className="px-3 py-2">游戏</th>
                <th className="px-3 py-2">世代键</th>
                <th className="px-3 py-2">英文名</th>
                <th className="px-3 py-2">繁中展示名</th>
                <th className="px-3 py-2">顺序</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-subtle)]">
              {erasPg.pageItems.map((e) => (
                <tr key={`${e.game_code}-${e.era_key}`}>
                  <td className="px-3 py-1.5 font-mono">{e.game_code}</td>
                  <td className="px-3 py-1.5 font-mono">{e.era_key}</td>
                  <td className="px-3 py-1.5">{e.display_en}</td>
                  <td className="px-3 py-1.5 font-medium">{e.display_tc}</td>
                  <td className="px-3 py-1.5 font-mono">{e.display_order}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        {tab === "variants" && (
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[11px] text-[var(--text-muted)]">
              <tr>
                <th className="px-3 py-2">英文标签 (label_en)</th>
                <th className="px-3 py-2">繁中展示名 (label_tc)</th>
                <th className="px-3 py-2">顺序</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-subtle)]">
              {variantsPg.pageItems.map((v) => (
                <tr key={v.label_en}>
                  <td className="px-3 py-1.5 font-mono">{v.label_en}</td>
                  <td className="px-3 py-1.5 font-medium">{v.label_tc}</td>
                  <td className="px-3 py-1.5 font-mono">{v.display_order}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {tab === "games" && (
        <PaginationBar
          page={gamesPg.page}
          pageSize={gamesPg.pageSize}
          total={gamesPg.total}
          onPageChange={gamesPg.setPage}
          onPageSizeChange={gamesPg.setPageSize}
          pageSizeOptions={[10, 20, 50]}
        />
      )}
      {tab === "rarities" && (
        <PaginationBar
          page={raritiesPg.page}
          pageSize={raritiesPg.pageSize}
          total={raritiesPg.total}
          onPageChange={raritiesPg.setPage}
          onPageSizeChange={raritiesPg.setPageSize}
          pageSizeOptions={[10, 20, 50]}
        />
      )}
      {tab === "eras" && (
        <PaginationBar
          page={erasPg.page}
          pageSize={erasPg.pageSize}
          total={erasPg.total}
          onPageChange={erasPg.setPage}
          onPageSizeChange={erasPg.setPageSize}
          pageSizeOptions={[10, 20, 50]}
        />
      )}
      {tab === "variants" && (
        <PaginationBar
          page={variantsPg.page}
          pageSize={variantsPg.pageSize}
          total={variantsPg.total}
          onPageChange={variantsPg.setPage}
          onPageSizeChange={variantsPg.setPageSize}
          pageSizeOptions={[10, 20, 50]}
        />
      )}
    </div>
  );
}
