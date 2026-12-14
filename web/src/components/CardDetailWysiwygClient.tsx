"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import {
  ArrowLeft,
  ImagePlus,
  Lock,
  Monitor,
  Plus,
  RefreshCw,
  Smartphone,
  Trash2,
  Unlock,
} from "lucide-react";
import type { V1CardItem } from "@/lib/catalog-v1";
import { SEVEN_GRADING_AGENCIES, type GradingAgencyCode, type GradingEvEvaluation, type UiLocale } from "@/lib/catalog-v1-core";
import { PaginationBar, useClientPagination } from "@/components/PaginationBar";
import { CardArtwork } from "@/components/CatalogMediaImage";
import { CardLineagePanel } from "@/components/CardLineagePanel";

interface VariantRow {
  variantId: string;
  variantLabel: string;
  variantName: string | null;
  finish: string | null;
  printEdition: string | null;
  imageUrl: string | null;
  priceHKD: number | null;
}

interface DevMarketState {
  data_source_mode?: string;
  provenance_label?: string | null;
  raw_hkd?: number | null;
  psa10_hkd?: number | null;
  psa9_hkd?: number | null;
  partner_hk_summary?: {
    available: boolean;
    medianHkd: number | null;
    salesVolume: number;
    contributingStoresCount: number;
  };
  pop_by_agency?: Array<{
    agency: string;
    popAvailabilityStatus: string;
    totalGraded: number | null;
    pop10Gem: number | null;
    gemRatePct: number | null;
  }>;
  recent_sales?: Array<{
    id: string;
    source: string;
    soldAt: string;
    priceHKD: number;
    conditionType: string;
    grader: string | null;
    grade: string | null;
  }>;
}

function fmtHkd(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return "—";
  return `HK$${Math.round(v).toLocaleString("zh-CN")}`;
}

export function CardDetailWysiwygClient({ canonicalId }: { canonicalId: string }) {
  const [viewMode, setViewMode] = useState<"app" | "web">("web");
  const [uiLang, setUiLang] = useState<UiLocale>("zh-HK");
  const [tab, setTab] = useState<"base" | "variants" | "aliases" | "market">("base");
  const [cacheBust, setCacheBust] = useState(0);

  const [card, setCard] = useState<V1CardItem | null>(null);
  const [editorialNote, setEditorialNote] = useState("");
  const [aliases, setAliases] = useState<Array<{ alias_id: string; alias_text: string; alias_type: string; language: string | null }>>([]);
  const [slangEntries, setSlangEntries] = useState<Array<{ slang_id: string; display_hint: string | null; slang_terms: string[] }>>([]);
  const [variants, setVariants] = useState<VariantRow[]>([]);
  const [activeVariantId, setActiveVariantId] = useState<string | null>(null);
  const [market, setMarket] = useState<DevMarketState | null>(null);

  // Grading EV advisory live state
  const [evAgency, setEvAgency] = useState<GradingAgencyCode>("PSA");
  const [acqCost, setAcqCost] = useState("");
  const [evEval, setEvEval] = useState<GradingEvEvaluation | null>(null);

  // Forms
  const [form, setForm] = useState({
    name_tc: "",
    name_sc: "",
    name_jp: "",
    name_en: "",
    card_number: "",
    rarity: "",
    card_type: "",
    illustrator: "",
  });
  const [newVar, setNewVar] = useState({ id: "", label: "", finish: "" });
  const [newAliasText, setNewAliasText] = useState("");

  const variantsPg = useClientPagination(variants, 10);
  const aliasesPg = useClientPagination(aliases, 15);
  const salesPg = useClientPagination(market?.recent_sales ?? [], 10);

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [toast, setToast] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [detailRes, varRes, mktRes] = await Promise.all([
        fetch(`/api/admin/cards/${encodeURIComponent(canonicalId)}`, { cache: "no-store" }),
        fetch(`/api/v1/variants?cardId=${encodeURIComponent(canonicalId)}`, { cache: "no-store" }),
        fetch(`/api/v1/dev-market?cardId=${encodeURIComponent(canonicalId)}`, { cache: "no-store" }),
      ]);
      const detail = (await detailRes.json()) as {
        ok?: boolean;
        card?: V1CardItem;
        editorialNote?: string;
        aliases?: typeof aliases;
        slangEntries?: typeof slangEntries;
        error?: string;
      };
      if (detail.ok && detail.card) {
        setCard(detail.card);
        setEditorialNote(detail.editorialNote ?? "");
        setAliases(detail.aliases ?? []);
        setSlangEntries(detail.slangEntries ?? []);
        setForm({
          name_tc: detail.card.nameTc ?? "",
          name_sc: detail.card.nameSc ?? "",
          name_jp: detail.card.nameJp ?? "",
          name_en: detail.card.nameEn ?? "",
          card_number: detail.card.cardNumber ?? "",
          rarity: detail.card.rarity ?? "",
          card_type: detail.card.cardType ?? "",
          illustrator: detail.card.illustrator ?? "",
        });
      } else if (detail.error) {
        setToast({ kind: "err", text: detail.error });
      }
      const varJson = (await varRes.json()) as { variants?: VariantRow[] };
      setVariants(varJson.variants ?? []);
      const mktJson = (await mktRes.json()) as DevMarketState;
      setMarket(mktJson);
    } finally {
      setLoading(false);
    }
  }, [canonicalId]);

  const loadEv = useCallback(async () => {
    const qs = new URLSearchParams({ cardId: canonicalId, agency: evAgency });
    if (acqCost.trim()) qs.set("acquisitionCostHkd", acqCost.trim());
    const res = await fetch(`/api/v1/grading-ev?${qs.toString()}`, { cache: "no-store" });
    const json = (await res.json()) as { evaluation?: GradingEvEvaluation };
    setEvEval(json.evaluation ?? null);
  }, [canonicalId, evAgency, acqCost]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    void loadEv();
  }, [loadEv]);

  const saveBase = async () => {
    setSaving(true);
    setToast(null);
    try {
      const res = await fetch(`/api/admin/cards/${encodeURIComponent(canonicalId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          patch: {
            name_tc: form.name_tc.trim() || null,
            name_sc: form.name_sc.trim() || null,
            name_jp: form.name_jp.trim() || null,
            name_en: form.name_en.trim() || null,
            card_number: form.card_number.trim() || null,
            rarity: form.rarity.trim() || null,
            card_type: form.card_type.trim() || null,
            illustrator: form.illustrator.trim() || null,
          },
          editorialNote,
        }),
      });
      const json = (await res.json()) as { ok?: boolean; auditLogId?: number | null; error?: string };
      if (!res.ok || !json.ok) {
        setToast({ kind: "err", text: json.error ?? "保存失败" });
        return;
      }
      setToast({ kind: "ok", text: `保存成功（审计 #${json.auditLogId ?? "-"}），左侧详情预览已同步刷新` });
      await loadAll();
    } finally {
      setSaving(false);
    }
  };

  const unlockField = async (fieldName: string) => {
    const res = await fetch("/api/admin/overrides/unlock", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        targets: [{ schemaName: "catalog", tableName: "cards", recordPk: canonicalId, fieldName }],
      }),
    });
    if (res.ok) {
      setToast({ kind: "ok", text: `已解锁字段 ${fieldName}` });
      await loadAll();
    }
  };

  const uploadImg = async (file: File, targetType: "card" | "variant", targetId: string) => {
    setUploading(true);
    setToast(null);
    try {
      const fd = new FormData();
      fd.append("file", file);
      fd.append("targetType", targetType);
      fd.append("targetId", targetId);
      const res = await fetch("/api/admin/media/upload", { method: "POST", body: fd });
      const json = (await res.json()) as { ok?: boolean; relativePath?: string; error?: string };
      if (!res.ok || !json.ok) {
        setToast({ kind: "err", text: json.error ?? "上传失败" });
        return;
      }
      setCacheBust((n) => n + 1);
      setToast({ kind: "ok", text: `已转 WebP 上传至 ${json.relativePath}` });
      await loadAll();
    } finally {
      setUploading(false);
    }
  };

  const addVariant = async () => {
    if (!newVar.id.trim() || !newVar.label.trim()) return;
    const res = await fetch(`/api/admin/cards/${encodeURIComponent(canonicalId)}/variants`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        variantCanonicalId: newVar.id.trim(),
        variantLabel: newVar.label.trim(),
        finish: newVar.finish.trim() || null,
      }),
    });
    const json = (await res.json()) as { ok?: boolean; error?: string };
    if (!res.ok || !json.ok) {
      setToast({ kind: "err", text: json.error ?? "新增变体失败" });
      return;
    }
    setNewVar({ id: "", label: "", finish: "" });
    setToast({ kind: "ok", text: "已新增工艺变体" });
    await loadAll();
  };

  const deleteVariant = async (variantId: string) => {
    if (!window.confirm(`确认删除变体 ${variantId}？`)) return;
    const res = await fetch(
      `/api/admin/cards/${encodeURIComponent(canonicalId)}/variants?variantId=${encodeURIComponent(variantId)}`,
      { method: "DELETE" },
    );
    if (res.ok) {
      setToast({ kind: "ok", text: `已删除变体 ${variantId}（可通过审计日志回滚）` });
      await loadAll();
    }
  };

  const addAlias = async () => {
    if (!newAliasText.trim() || !card) return;
    const res = await fetch("/api/admin/aliases", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        gameCode: card.gameCode,
        canonicalId: card.canonicalId,
        aliasText: newAliasText.trim(),
      }),
    });
    const json = (await res.json()) as { ok?: boolean; error?: string };
    if (!res.ok || !json.ok) {
      setToast({ kind: "err", text: json.error ?? "新增别名失败" });
      return;
    }
    setNewAliasText("");
    setToast({ kind: "ok", text: "已新增搜索别名" });
    await loadAll();
  };

  const activeVariant = variants.find((v) => v.variantId === activeVariantId) ?? null;
  const previewImg = activeVariant?.imageUrl ?? card?.imageUrl ?? null;
  const imgSrc = previewImg ? `${previewImg}${previewImg.includes("?") ? "&" : "?"}v=${cacheBust}` : null;

  return (
    <div className="mx-auto max-w-7xl space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-3">
          <Link
            href="/catalog"
            className="inline-flex items-center gap-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs font-medium hover:bg-[var(--bg-subtle)]"
          >
            <ArrowLeft className="h-3.5 w-3.5" /> 返回 5 层图鉴工作台
          </Link>
          <div>
            <h1 className="text-base font-semibold">Level 5 · 单卡图鉴详情所见即所得工作台</h1>
            <div className="font-mono text-[11px] text-[var(--text-muted)]">{canonicalId}</div>
          </div>
        </div>

        <div className="flex items-center gap-2 text-xs">
          <div className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-0.5">
            <button
              type="button"
              onClick={() => setViewMode("app")}
              className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 ${viewMode === "app" ? "bg-[var(--accent-primary)] text-white" : ""}`}
            >
              <Smartphone className="h-3.5 w-3.5" /> App 390px
            </button>
            <button
              type="button"
              onClick={() => setViewMode("web")}
              className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 ${viewMode === "web" ? "bg-[var(--accent-primary)] text-white" : ""}`}
            >
              <Monitor className="h-3.5 w-3.5" /> Web 宽屏
            </button>
          </div>
          <select
            value={uiLang}
            onChange={(e) => setUiLang(e.target.value as UiLocale)}
            className="rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 py-1"
          >
            <option value="zh-HK">繁中 (zh-HK)</option>
            <option value="zh-CN">简中 (zh-CN)</option>
            <option value="en">English</option>
            <option value="ja">日本語</option>
          </select>
          <button
            type="button"
            onClick={() => void loadAll()}
            className="inline-flex items-center gap-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 py-1"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} /> 刷新
          </button>
        </div>
      </div>

      {toast && (
        <div
          className={`rounded-lg border px-3.5 py-2 text-xs ${
            toast.kind === "ok"
              ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
              : "border-rose-500/40 bg-rose-500/10 text-rose-700 dark:text-rose-300"
          }`}
        >
          {toast.text}
        </div>
      )}

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Left: Live App / Web Card Detail Preview */}
        <div className="lg:col-span-6">
          <div
            className={
              viewMode === "app"
                ? "mx-auto w-[390px] max-w-full space-y-4 rounded-[28px] border-[6px] border-zinc-800 bg-[var(--bg-surface)] p-4 shadow-lg dark:border-zinc-700"
                : "space-y-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5"
            }
          >
            {card ? (
              <>
                <div className="flex flex-col items-center">
                  <div className="relative flex h-64 w-48 items-center justify-center overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-1.5">
                    <CardArtwork
                      src={imgSrc}
                      alt={card.namesByLocale[uiLang]}
                      cardNumber={card.cardNumber}
                      setCode={card.setCode}
                      className="rounded-lg"
                    />
                  </div>
                  <h2 className="mt-3 text-center text-base font-bold">{card.namesByLocale[uiLang]}</h2>
                  <div className="mt-1 flex flex-wrap justify-center gap-1.5 text-[11px] text-[var(--text-muted)]">
                    <span className="font-mono">{card.setCode}</span>
                    <span>·</span>
                    <span className="font-mono">{card.cardNumber}</span>
                    {card.rarity && (
                      <>
                        <span>·</span>
                        <span className="font-medium text-[var(--text-primary)]">{card.rarity}</span>
                      </>
                    )}
                    {card.cardType && <span>· {card.cardType}</span>}
                  </div>
                </div>

                {/* Variant Switcher Pills */}
                {variants.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      onClick={() => setActiveVariantId(null)}
                      className={`rounded-full px-2.5 py-0.5 text-[11px] ${
                        activeVariantId === null
                          ? "bg-[var(--accent-primary)] text-white"
                          : "bg-[var(--bg-subtle)] text-[var(--text-secondary)]"
                      }`}
                    >
                      标准主卡
                    </button>
                    {variants.map((v) => (
                      <button
                        key={v.variantId}
                        type="button"
                        onClick={() => setActiveVariantId(v.variantId)}
                        className={`rounded-full px-2.5 py-0.5 text-[11px] ${
                          activeVariantId === v.variantId
                            ? "bg-[var(--accent-primary)] text-white"
                            : "bg-[var(--bg-subtle)] text-[var(--text-secondary)]"
                        }`}
                      >
                        {v.variantLabel}
                        {v.priceHKD ? ` · ${fmtHkd(v.priceHKD)}` : ""}
                      </button>
                    ))}
                  </div>
                )}

                {/* Price Reference Row */}
                <div className="grid grid-cols-3 gap-2 text-center text-xs">
                  <div className="rounded-lg bg-[var(--bg-subtle)] p-2">
                    <div className="text-[10px] text-[var(--text-muted)]">PSA 10</div>
                    <div className="mt-0.5 font-mono font-semibold">{fmtHkd(market?.psa10_hkd)}</div>
                  </div>
                  <div className="rounded-lg bg-[var(--bg-subtle)] p-2">
                    <div className="text-[10px] text-[var(--text-muted)]">PSA 9</div>
                    <div className="mt-0.5 font-mono font-semibold">{fmtHkd(market?.psa9_hkd)}</div>
                  </div>
                  <div className="rounded-lg bg-[var(--bg-subtle)] p-2">
                    <div className="text-[10px] text-[var(--text-muted)]">裸卡 RAW</div>
                    <div className="mt-0.5 font-mono font-semibold">{fmtHkd(market?.raw_hkd)}</div>
                  </div>
                </div>

                {/* Partner HK Anonymity Guard Preview */}
                <div className="rounded-lg border border-[var(--border-subtle)] p-2.5 text-[11px]">
                  <div className="flex items-center justify-between font-medium">
                    <span>香港合作店匿名参考价</span>
                    <span className="text-[10px] text-[var(--text-muted)]">
                      贡献店数：{market?.partner_hk_summary?.contributingStoresCount ?? 0}（门槛 ≥2）
                    </span>
                  </div>
                  <div className="mt-1 text-[var(--text-secondary)]">
                    {market?.partner_hk_summary?.available
                      ? `中位价 ${fmtHkd(market.partner_hk_summary.medianHkd)} · ${market.partner_hk_summary.salesVolume} 笔`
                      : "未达 ≥2 家独立店匿名红线，前端自动隐藏"}
                  </div>
                </div>

                {/* 7-Agency POP Matrix (Strict anti-zero) */}
                <div className="rounded-lg border border-[var(--border-subtle)] p-2.5">
                  <div className="mb-2 text-xs font-semibold">7 大评级机构 POP 存量（防假零展示）</div>
                  <div className="grid grid-cols-7 gap-1 text-center text-[10px]">
                    {(market?.pop_by_agency ?? []).map((p) => (
                      <div key={p.agency} className="rounded bg-[var(--bg-subtle)] p-1.5">
                        <div className="font-semibold">{p.agency}</div>
                        <div className="mt-0.5 font-mono">
                          {p.popAvailabilityStatus === "available" && p.totalGraded != null
                            ? p.totalGraded
                            : "—"}
                        </div>
                        <div className="text-[9px] text-[var(--text-muted)]">
                          {p.popAvailabilityStatus === "available" && p.gemRatePct != null
                            ? `${p.gemRatePct}%`
                            : p.popAvailabilityStatus === "official_unreleased"
                              ? "未公开"
                              : "待同步"}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                {/* HK Grading EV Advisory Card */}
                <div className="rounded-lg border border-[var(--border-subtle)] p-3 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold">送评 EV 试算预览</span>
                    <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-700 dark:text-amber-300">
                      advisory_only: true
                    </span>
                  </div>
                  <div className="mt-2 flex items-center gap-2">
                    <select
                      value={evAgency}
                      onChange={(e) => setEvAgency(e.target.value as GradingAgencyCode)}
                      className="rounded border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2 py-1 text-xs"
                    >
                      {SEVEN_GRADING_AGENCIES.map((ag) => (
                        <option key={ag} value={ag}>{ag}</option>
                      ))}
                    </select>
                    <input
                      type="number"
                      value={acqCost}
                      onChange={(e) => setAcqCost(e.target.value)}
                      placeholder="可选入手价 HK$"
                      className="flex-1 rounded border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2 py-1 text-xs"
                    />
                  </div>
                  {evEval && (
                    <div className="mt-2 space-y-1 rounded bg-[var(--bg-subtle)] p-2 text-[11px]">
                      <div className="font-semibold">{evEval.decisionLabel}</div>
                      <div className="text-[var(--text-secondary)]">
                        送评总成本：{fmtHkd(evEval.totalGradingCostHkd)}（{evEval.turnaroundLabel}）·
                        预期净利：{fmtHkd(evEval.netExpectedProfitHkd)}
                        {evEval.netRoiPct != null ? ` · ROI ${evEval.netRoiPct}%` : ""}
                      </div>
                    </div>
                  )}
                </div>
              </>
            ) : (
              <div className="py-12 text-center text-xs text-[var(--text-muted)]">
                {loading ? "加载中..." : "未找到卡牌数据"}
              </div>
            )}
          </div>
        </div>

        {/* Right: 4-Tab Instant Maintenance Panel */}
        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 lg:col-span-6">
          <div className="mb-4 flex gap-1 border-b border-[var(--border-subtle)] pb-2 text-xs">
            {[
              { id: "base" as const, label: "基础与卡图" },
              { id: "variants" as const, label: `工艺变体 (${variants.length})` },
              { id: "aliases" as const, label: `别名与俗称 (${aliases.length + slangEntries.length})` },
              { id: "market" as const, label: `成交明细 (${market?.recent_sales?.length ?? 0})` },
            ].map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className={`rounded-md px-3 py-1.5 font-medium ${
                  tab === t.id
                    ? "bg-[var(--accent-primary)] text-white"
                    : "text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          {tab === "base" && (
            <div className="space-y-3 text-xs">
              <div className="flex items-center justify-between rounded-lg border border-dashed border-[var(--border-strong)] bg-[var(--bg-subtle)] p-3">
                <div>
                  <div className="font-medium">替换主卡图（自动转 WebP + _archive 备份）</div>
                  <div className="font-mono text-[10px] text-[var(--text-muted)]">
                    当前路径：{card?.imagePath ?? "缺失"}
                  </div>
                </div>
                <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md bg-[var(--accent-primary)] px-3 py-1.5 font-medium text-white">
                  <ImagePlus className="h-3.5 w-3.5" />
                  {uploading ? "上传中..." : "选择图片"}
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    className="hidden"
                    disabled={uploading}
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) void uploadImg(f, "card", canonicalId);
                    }}
                  />
                </label>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                {[
                  { k: "name_tc" as const, l: "繁中卡名 (name_tc)" },
                  { k: "name_sc" as const, l: "简中卡名 (name_sc)" },
                  { k: "name_jp" as const, l: "日文卡名 (name_jp)" },
                  { k: "name_en" as const, l: "英文卡名 (name_en)" },
                  { k: "card_number" as const, l: "卡号 (card_number)" },
                  { k: "rarity" as const, l: "罕贵度 (rarity)" },
                  { k: "card_type" as const, l: "卡种 (card_type)" },
                  { k: "illustrator" as const, l: "插画师 (illustrator)" },
                ].map((f) => {
                  const locked = card?.lockedFields?.includes(f.k);
                  return (
                    <div key={f.k}>
                      <div className="mb-1 flex items-center justify-between text-[11px] text-[var(--text-muted)]">
                        <span>{f.l}</span>
                        {locked && (
                          <button
                            type="button"
                            onClick={() => void unlockField(f.k)}
                            title="点击解锁此字段"
                            className="inline-flex items-center gap-0.5 text-[10px] text-amber-600 hover:underline dark:text-amber-400"
                          >
                            <Lock className="h-2.5 w-2.5" /> 锁定 <Unlock className="h-2.5 w-2.5" />
                          </button>
                        )}
                      </div>
                      <input
                        value={form[f.k]}
                        onChange={(e) => setForm((prev) => ({ ...prev, [f.k]: e.target.value }))}
                        className="w-full rounded border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2.5 py-1.5"
                      />
                    </div>
                  );
                })}
              </div>

              <div>
                <label className="mb-1 block text-[11px] text-[var(--text-muted)]">
                  运营备注 / 人工注记 (catalog.card_editorial_notes)
                </label>
                <textarea
                  rows={3}
                  value={editorialNote}
                  onChange={(e) => setEditorialNote(e.target.value)}
                  className="w-full rounded border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2.5 py-1.5"
                />
              </div>

              <button
                type="button"
                disabled={saving}
                onClick={() => void saveBase()}
                className="w-full rounded-md bg-[var(--accent-primary)] py-2 font-medium text-white hover:bg-[var(--accent-primary-hover)] disabled:opacity-50"
              >
                {saving ? "保存中..." : "保存修改并即时刷新左侧详情预览"}
              </button>
            </div>
          )}

          {tab === "variants" && (
            <div className="space-y-3 text-xs">
              <div className="grid grid-cols-3 gap-2 rounded-lg bg-[var(--bg-subtle)] p-2.5">
                <input
                  value={newVar.id}
                  onChange={(e) => setNewVar((v) => ({ ...v, id: e.target.value }))}
                  placeholder="变体主键 (如 CID-MB)"
                  className="rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 py-1"
                />
                <input
                  value={newVar.label}
                  onChange={(e) => setNewVar((v) => ({ ...v, label: e.target.value }))}
                  placeholder="变体标签 (如 Master Ball)"
                  className="rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 py-1"
                />
                <button
                  type="button"
                  onClick={() => void addVariant()}
                  className="inline-flex items-center justify-center gap-1 rounded bg-[var(--accent-primary)] px-2 py-1 font-medium text-white"
                >
                  <Plus className="h-3.5 w-3.5" /> 新增变体
                </button>
              </div>
              <div className="divide-y divide-[var(--border-subtle)]">
                {variants.length === 0 ? (
                  <p className="py-6 text-center text-[var(--text-muted)]">暂无工艺变体</p>
                ) : (
                  variantsPg.pageItems.map((v) => (
                    <div key={v.variantId} className="flex items-center justify-between py-2">
                      <div>
                        <div className="font-medium">{v.variantLabel}</div>
                        <div className="font-mono text-[10px] text-[var(--text-muted)]">{v.variantId}</div>
                      </div>
                      <div className="flex items-center gap-2">
                        <label className="cursor-pointer rounded border border-[var(--border-strong)] px-2 py-1 text-[11px] hover:bg-[var(--bg-subtle)]">
                          上传图
                          <input
                            type="file"
                            accept="image/png,image/jpeg,image/webp"
                            className="hidden"
                            onChange={(e) => {
                              const f = e.target.files?.[0];
                              if (f) void uploadImg(f, "variant", v.variantId);
                            }}
                          />
                        </label>
                        <button
                          type="button"
                          onClick={() => void deleteVariant(v.variantId)}
                          className="rounded p-1 text-rose-600 hover:bg-rose-500/10"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
              <PaginationBar
                compact
                page={variantsPg.page}
                pageSize={variantsPg.pageSize}
                total={variantsPg.total}
                onPageChange={variantsPg.setPage}
                onPageSizeChange={variantsPg.setPageSize}
                pageSizeOptions={[10, 20, 50]}
              />
            </div>
          )}

          {tab === "aliases" && (
            <div className="space-y-3 text-xs">
              <div className="flex gap-2">
                <input
                  value={newAliasText}
                  onChange={(e) => setNewAliasText(e.target.value)}
                  placeholder="补充该卡新别名或港台译名..."
                  className="flex-1 rounded border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2.5 py-1.5"
                />
                <button
                  type="button"
                  onClick={() => void addAlias()}
                  className="rounded bg-[var(--accent-primary)] px-3 py-1.5 font-medium text-white"
                >
                  添加别名
                </button>
              </div>
              {slangEntries.length > 0 && (
                <div className="rounded-lg bg-[var(--accent-soft)] p-2.5">
                  <div className="font-semibold text-[var(--accent-primary)]">关联民间俗称词条</div>
                  {slangEntries.map((s) => (
                    <div key={s.slang_id} className="mt-1">
                      <span className="font-medium">{s.display_hint ?? s.slang_id}：</span>
                      <span>{s.slang_terms.join(" / ")}</span>
                    </div>
                  ))}
                </div>
              )}
              <div className="divide-y divide-[var(--border-subtle)]">
                {aliasesPg.pageItems.map((a) => (
                  <div key={a.alias_id} className="flex items-center justify-between py-1.5">
                    <div>
                      <span className="font-medium">{a.alias_text}</span>
                      <span className="ml-2 text-[10px] text-[var(--text-muted)]">{a.alias_type}</span>
                    </div>
                    <span className="font-mono text-[10px] text-[var(--text-muted)]">{a.language ?? "—"}</span>
                  </div>
                ))}
              </div>
              <PaginationBar
                compact
                page={aliasesPg.page}
                pageSize={aliasesPg.pageSize}
                total={aliasesPg.total}
                onPageChange={aliasesPg.setPage}
                onPageSizeChange={aliasesPg.setPageSize}
                pageSizeOptions={[15, 30, 50]}
              />
            </div>
          )}

          {tab === "market" && (
            <div className="space-y-2 text-xs">
              <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)]">
                <span>来源模式：{market?.data_source_mode ?? "unavailable"}</span>
                <Link href="/prices" className="text-[var(--accent-primary)] hover:underline">
                  前往行情与 Outlier 管理 →
                </Link>
              </div>
              <div className="divide-y divide-[var(--border-subtle)]">
                {(market?.recent_sales ?? []).length === 0 ? (
                  <p className="py-6 text-center text-[var(--text-muted)]">暂无有效外部成交明细</p>
                ) : (
                  salesPg.pageItems.map((s) => (
                    <div key={s.id} className="flex items-center justify-between py-1.5">
                      <div>
                        <span className="font-medium">{s.source}</span>
                        <span className="ml-2 text-[11px] text-[var(--text-muted)]">
                          {s.grader ? `${s.grader} ${s.grade ?? ""}` : s.conditionType}
                        </span>
                      </div>
                      <div className="font-mono">
                        {fmtHkd(s.priceHKD)} <span className="text-[10px] text-[var(--text-muted)]">({s.soldAt.slice(0, 10)})</span>
                      </div>
                    </div>
                  ))
                )}
              </div>
              <PaginationBar
                compact
                page={salesPg.page}
                pageSize={salesPg.pageSize}
                total={salesPg.total}
                onPageChange={salesPg.setPage}
                onPageSizeChange={salesPg.setPageSize}
                pageSizeOptions={[10, 20, 40]}
              />
            </div>
          )}
        </div>
      </div>

      <CardLineagePanel canonicalId={canonicalId} />
    </div>
  );
}
