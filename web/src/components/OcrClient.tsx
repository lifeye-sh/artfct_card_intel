"use client";

import Link from "next/link";
import { Fragment, useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  Bot,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Database,
  ExternalLink,
  Image as ImageIcon,
  Maximize2,
  RefreshCw,
  Search,
  Sparkles,
  X,
} from "lucide-react";
import { PaginationBar } from "@/components/PaginationBar";

interface SearchHit {
  canonicalId: string;
  name: string;
  setCode: string;
  cardNumber: string;
  langCode: string;
}

function catalogItemHref(canonicalId: string): string {
  return canonicalId.startsWith("ARTFCT-SLD-")
    ? `/catalog?domain=sealed&q=${encodeURIComponent(canonicalId)}`
    : `/catalog/cards/${encodeURIComponent(canonicalId)}`;
}

interface StoredImageMeta {
  relativePath?: string;
  mimeType?: string;
  width?: number | null;
  height?: number | null;
  sizeBytes?: number;
  originalMimeType?: string;
}

interface StoredIdentity {
  productType?: string;
  cardCategory?: string;
  cardName?: string;
  cardSet?: string;
  language?: string;
  cardNumber?: string;
  year?: string;
  rarity?: string;
  gradingOrg?: string;
  gradingScore?: string;
  certNumber?: string;
}

interface StoredMarketPrice {
  currency?: string;
  referencePriceHKD?: number | null;
  rawPriceHKD?: number | null;
  gradedPriceHKD?: number | null;
  gradedLabel?: string | null;
  psa10PriceHKD?: number | null;
  psa9PriceHKD?: number | null;
  matchedPriceHKD?: number | null;
  matchedPriceLabel?: string | null;
  asOfDate?: string | null;
}

interface StoredCandidate {
  canonicalId?: string | null;
  cardName?: string;
  cardSet?: string;
  cardNumber?: string;
  year?: string;
  language?: string;
  rarity?: string | null;
  imageUrl?: string | null;
  productType?: string;
  cardCategory?: string;
  gradingOrg?: string;
  gradingScore?: string;
  certNumber?: string;
  referencePriceHKD?: number | null;
  rawPriceHKD?: number | null;
  gradedPriceHKD?: number | null;
  gradedLabel?: string | null;
  psa10PriceHKD?: number | null;
  psa9PriceHKD?: number | null;
  marketPrice?: StoredMarketPrice | null;
}

interface StoredCatalogMatch {
  canonicalId?: string;
  setId?: string;
  setCode?: string;
  setLabel?: string;
  cardNumber?: string;
  cardName?: string;
  rarity?: string | null;
  imageUrl?: string | null;
  matchReason?: string;
  referencePriceHKD?: number | null;
  rawPriceHKD?: number | null;
  gradedPriceHKD?: number | null;
  gradedLabel?: string | null;
  psa10PriceHKD?: number | null;
  psa9PriceHKD?: number | null;
  marketPrice?: StoredMarketPrice | null;
}

interface StoredPagination {
  page?: number;
  pageSize?: number;
  total?: number;
  totalPages?: number;
  hasMore?: boolean;
}

interface StoredAiAttempt {
  provider?: string;
  model?: string;
  status?: string;
  rawText?: string | null;
  error?: string | null;
}

interface SignalPayload {
  requestId?: string | null;
  mode?: string;
  tier?: number;
  model?: string;
  providerOrder?: string[];
  promptCustomized?: boolean;
  matchReason?: string | null;
  matchedSignals?: string[];
  diagnostics?: string[];
  hints?: Record<string, string | undefined> | null;
  parsedHints?: {
    mode?: string;
    cardSet?: string;
    cardNumber?: string;
    gameCode?: string | null;
    langCode?: string | null;
  } | null;
  inputImages?: {
    front?: StoredImageMeta;
    back?: StoredImageMeta;
  } | null;
  rawIdentity?: StoredIdentity;
  alignedIdentity?: StoredIdentity;
  labelCardMismatch?: boolean;
  mismatchNote?: string;
  aiResponse?: {
    provider?: string;
    tier?: number;
    model?: string;
    status?: string;
    confidence?: number;
    identity?: StoredIdentity;
    candidates?: StoredCandidate[];
    uncertainFields?: string[];
    labelCardMismatch?: boolean;
    mismatchNote?: string;
    rawText?: string | null;
  } | null;
  aiAttempts?: StoredAiAttempt[];
  catalogResult?: {
    mode?: string;
    matchReason?: string | null;
    matchedSignals?: string[];
    catalogMatch?: StoredCatalogMatch | null;
    alignedIdentity?: StoredIdentity | null;
    pagination?: StoredPagination | null;
    candidates?: StoredCandidate[];
  } | null;
  userAction?: string;
  userConfirmedAt?: string;
  userFeedbackText?: string | null;
}

function parseSignalPayload(raw: unknown): SignalPayload | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  return raw as SignalPayload;
}

function formatBytes(bytes?: number): string {
  if (!bytes || !Number.isFinite(bytes)) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatHkdPrice(value: unknown): string | null {
  const n = typeof value === "number" ? value : value != null && value !== "" ? Number(value) : NaN;
  if (!Number.isFinite(n) || n <= 0) return null;
  return `HK$${Math.round(n).toLocaleString("en-US")}`;
}

function formatPrettyJson(raw?: string | null): string {
  if (!raw) return "";
  const trimmed = raw.trim();
  try {
    return JSON.stringify(JSON.parse(trimmed), null, 2);
  } catch {
    return trimmed;
  }
}

export function OcrClient() {
  const [tab, setTab] = useState<"predictions" | "runs">("predictions");
  const [lowConfOnly, setLowConfOnly] = useState(false);
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [predictions, setPredictions] = useState<Array<Record<string, unknown>>>([]);
  const [predTotal, setPredTotal] = useState(0);
  const [predPage, setPredPage] = useState(1);
  const [predPageSize, setPredPageSize] = useState(25);

  const [runs, setRuns] = useState<Array<Record<string, unknown>>>([]);
  const [runTotal, setRunTotal] = useState(0);
  const [runPage, setRunPage] = useState(1);
  const [runPageSize, setRunPageSize] = useState(20);
  const [loading, setLoading] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [correctingId, setCorrectingId] = useState<string | null>(null);
  const [targetCid, setTargetCid] = useState("");
  const [aliasText, setAliasText] = useState("");
  const [cardSearchQ, setCardSearchQ] = useState("");
  const [cardSearchHits, setCardSearchHits] = useState<SearchHit[]>([]);
  const [searchingCards, setSearchingCards] = useState(false);

  const [lightbox, setLightbox] = useState<{ src: string; title: string; subtitle?: string } | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  useEffect(() => {
    setPredPage(1);
  }, [lowConfOnly, statusFilter, predPageSize]);

  useEffect(() => {
    if (!lightbox) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setLightbox(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [lightbox]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({
        lowConfOnly: lowConfOnly ? "1" : "0",
        predLimit: String(predPageSize),
        predOffset: String((predPage - 1) * predPageSize),
        runLimit: String(runPageSize),
        runOffset: String((runPage - 1) * runPageSize),
      });
      if (statusFilter !== "all") {
        qs.set("status", statusFilter);
      }
      const res = await fetch(`/api/admin/ocr?${qs.toString()}`, { cache: "no-store" });
      const json = (await res.json()) as {
        ok?: boolean;
        predTotal?: number;
        runTotal?: number;
        predictions?: Array<Record<string, unknown>>;
        ingestRuns?: Array<Record<string, unknown>>;
        error?: string;
      };
      if (!res.ok || !json.ok) setError(json.error ?? "加载 OCR 账本失败");
      else {
        setPredictions(json.predictions ?? []);
        setPredTotal(json.predTotal ?? 0);
        setRuns(json.ingestRuns ?? []);
        setRunTotal(json.runTotal ?? 0);
      }
    } finally {
      setLoading(false);
    }
  }, [lowConfOnly, statusFilter, predPage, predPageSize, runPage, runPageSize]);

  useEffect(() => {
    void load();
  }, [load]);

  const runCardSearch = async () => {
    const q = cardSearchQ.trim();
    if (!q) {
      setCardSearchHits([]);
      return;
    }
    setSearchingCards(true);
    try {
      const [cardRes, sealedRes] = await Promise.all([
        fetch(`/api/v1/search?q=${encodeURIComponent(q)}&limit=8`, { cache: "no-store" }),
        fetch(`/api/v1/sealed?q=${encodeURIComponent(q)}&limit=6&includeContents=false`, { cache: "no-store" }),
      ]);
      const [cardJson, sealedJson] = (await Promise.all([
        cardRes.json().catch(() => ({})),
        sealedRes.json().catch(() => ({})),
      ])) as [
        { results?: SearchHit[] },
        {
          products?: Array<{
            sealedCanonicalId: string;
            name: string;
            setCode: string;
            productCategory: string;
            langCode: string;
          }>;
        },
      ];
      const sealedHits: SearchHit[] = Array.isArray(sealedJson.products)
        ? sealedJson.products.map((box) => ({
            canonicalId: box.sealedCanonicalId,
            name: `[卡盒] ${box.name}`,
            setCode: box.setCode,
            cardNumber: box.productCategory,
            langCode: box.langCode,
          }))
        : [];
      const cardHits = Array.isArray(cardJson.results) ? cardJson.results : [];
      setCardSearchHits(
        q.toUpperCase().startsWith("ARTFCT-SLD-") ? [...sealedHits, ...cardHits] : [...cardHits, ...sealedHits],
      );
    } finally {
      setSearchingCards(false);
    }
  };

  const openCorrectionFor = (
    predictionId: string,
    defaultCid: string,
    defaultAlias: string,
    defaultQuery: string,
  ) => {
    setCorrectingId(predictionId);
    setTargetCid(defaultCid);
    setAliasText(defaultAlias);
    setCardSearchQ(defaultQuery);
    setCardSearchHits([]);
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const submitCorrection = async () => {
    if (!correctingId || !targetCid.trim()) return;
    setToast(null);
    setError(null);
    const res = await fetch("/api/admin/ocr", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        predictionId: correctingId,
        correctedCanonicalId: targetCid.trim(),
        addAliasText: aliasText.trim() || undefined,
      }),
    });
    const json = (await res.json()) as { ok?: boolean; error?: string };
    if (!res.ok || !json.ok) setError(json.error ?? "提交纠偏失败");
    else {
      setToast(
        "已记录 OCR 人工纠偏" +
          (aliasText.trim() ? "并同步回流至 search_aliases (OCR_FEEDBACK)" : ""),
      );
      setCorrectingId(null);
      setTargetCid("");
      setAliasText("");
      setCardSearchQ("");
      setCardSearchHits([]);
      await load();
    }
  };

  const copyText = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(key);
      setTimeout(() => setCopiedId((prev) => (prev === key ? null : prev)), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <div className="mx-auto max-w-[1440px] space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-xl font-semibold">OCR 审核与纠偏工作台</h1>
          <p className="mt-0.5 text-xs text-[var(--text-muted)]">
            完整留存 <code>POST /api/v1/ocr/recognize</code> 的<strong>识别原图</strong>、
            <strong>AI 原始返回信息</strong>与<strong>PG18 卡片查询候选结果</strong>；支持展开核对并一键回流纠偏别名
          </p>
        </div>
        <div className="flex items-center gap-2 text-xs">
          <Link
            href="/ai-ocr"
            className="rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-1.5 font-medium hover:bg-[var(--bg-subtle)]"
          >
            AI 识卡配置与提示词 →
          </Link>
          <button
            type="button"
            onClick={() => void load()}
            className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-1.5 font-medium"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} /> 刷新
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-0.5 text-xs">
          <button
            type="button"
            onClick={() => setTab("predictions")}
            className={`rounded-md px-3 py-1.5 font-medium ${tab === "predictions" ? "bg-[var(--accent-primary)] text-white" : "text-[var(--text-secondary)]"}`}
          >
            OCR 识别日志 ({predTotal})
          </button>
          <button
            type="button"
            onClick={() => setTab("runs")}
            className={`rounded-md px-3 py-1.5 font-medium ${tab === "runs" ? "bg-[var(--accent-primary)] text-white" : "text-[var(--text-secondary)]"}`}
          >
            采集/迁移同步账本 ({runTotal})
          </button>
        </div>

        {tab === "predictions" && (
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 py-1 text-xs"
            >
              <option value="all">全部状态</option>
              <option value="matched">matched（已命中）</option>
              <option value="uncertain">uncertain（待确认）</option>
              <option value="failed">failed（未命中）</option>
              <option value="fallback">fallback（降级/未配置）</option>
            </select>
            <label className="inline-flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={lowConfOnly}
                onChange={(e) => setLowConfOnly(e.target.checked)}
              />
              仅看低置信度 (&lt;0.75 或 uncertain / failed / fallback)
            </label>
          </div>
        )}
      </div>

      {toast && (
        <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300">
          {toast}
        </div>
      )}
      {error && (
        <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
          {error}
        </div>
      )}

      {correctingId && (
        <div className="space-y-2.5 rounded-xl border border-[var(--accent-primary)] bg-[var(--accent-soft)] p-3.5 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold">人工改判 OCR 记录（{correctingId.slice(0, 8)}...）</span>
            <button
              type="button"
              onClick={() => {
                setCorrectingId(null);
                setCardSearchHits([]);
              }}
              className="rounded border border-[var(--border-strong)] px-2.5 py-0.5 text-[11px]"
            >
              取消
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1">
              <input
                value={cardSearchQ}
                onChange={(e) => setCardSearchQ(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void runCardSearch();
                }}
                placeholder="搜主卡库找正确卡（卡名 / 系列 / 编号）"
                className="w-64 rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 py-1"
              />
              <button
                type="button"
                onClick={() => void runCardSearch()}
                disabled={searchingCards}
                className="inline-flex items-center gap-1 rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 py-1 font-medium hover:bg-[var(--bg-subtle)]"
              >
                <Search className="h-3.5 w-3.5" /> {searchingCards ? "搜索中..." : "搜卡"}
              </button>
            </div>
            <input
              value={targetCid}
              onChange={(e) => setTargetCid(e.target.value)}
              placeholder="正确 canonical_id"
              className="w-60 rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 py-1 font-mono"
            />
            <input
              value={aliasText}
              onChange={(e) => setAliasText(e.target.value)}
              placeholder="可选：将误识词回流 search_aliases"
              className="w-60 rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 py-1"
            />
            <button
              type="button"
              onClick={() => void submitCorrection()}
              className="rounded bg-[var(--accent-primary)] px-3 py-1 font-medium text-white"
            >
              提交纠偏
            </button>
          </div>

          {cardSearchHits.length > 0 && (
            <div className="flex flex-wrap gap-1.5 pt-1">
              {cardSearchHits.map((hit) => (
                <button
                  key={hit.canonicalId}
                  type="button"
                  onClick={() => setTargetCid(hit.canonicalId)}
                  className={`rounded-md border px-2 py-1 text-left text-[11px] transition ${
                    targetCid === hit.canonicalId
                      ? "border-[var(--accent-primary)] bg-[var(--accent-primary)] text-white"
                      : "border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-subtle)]"
                  }`}
                >
                  <span className="font-medium">{hit.name}</span>{" "}
                  <span className="font-mono opacity-80">
                    [{hit.setCode} {hit.cardNumber} · {hit.langCode}]
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="overflow-x-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
        {tab === "predictions" ? (
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[11px] text-[var(--text-muted)]">
              <tr>
                <th className="w-[78px] px-3 py-2">识别图片</th>
                <th className="px-3 py-2">时间 / 来源 / 模型</th>
                <th className="px-3 py-2">AI 返回信息摘要</th>
                <th className="px-3 py-2">卡片查询结果（真库对齐）</th>
                <th className="px-3 py-2">置信度 / 耗时 / 确认</th>
                <th className="px-3 py-2 text-right">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-subtle)]">
              {predictions.length === 0 ? (
                <tr>
                  <td colSpan={6} className="p-8 text-center text-[var(--text-muted)]">
                    暂无 OCR 识别日志（当 App 或在线沙盒调用 <code>POST /api/v1/ocr/recognize</code> 后将自动记录于此）
                  </td>
                </tr>
              ) : (
                predictions.map((p) => {
                  const id = String(p.prediction_id);
                  const isOpen = expandedId === id;
                  const signals = parseSignalPayload(p.matched_signals_json);
                  const aiResp = signals?.aiResponse ?? null;
                  const rawId = aiResp?.identity ?? signals?.rawIdentity ?? null;
                  const catalogRes = signals?.catalogResult ?? null;
                  const candidates = catalogRes?.candidates ?? [];
                  const totalCandidates = catalogRes?.pagination?.total ?? candidates.length;
                  const isImageless =
                    signals?.mode === "imageless_lookup" ||
                    String(p.engine_name ?? "") === "catalog-direct-lookup";

                  const frontImageUrl =
                    typeof p.front_image_url === "string" ? p.front_image_url : null;
                  const backImageUrl =
                    typeof p.back_image_url === "string" ? p.back_image_url : null;
                  const predictedImageUrl =
                    typeof p.predicted_image_url === "string"
                      ? p.predicted_image_url
                      : (catalogRes?.catalogMatch?.imageUrl ?? null);

                  const statusStr = String(p.status ?? "");
                  const statusColor =
                    statusStr === "matched"
                      ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                      : statusStr === "uncertain"
                        ? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                        : "bg-rose-500/15 text-rose-700 dark:text-rose-300";

                  const aiHintsSummary = signals?.hints
                    ? [
                        signals.hints.cardSet,
                        signals.hints.cardNumber,
                        signals.hints.cardCategory,
                        signals.hints.language,
                      ]
                        .filter(Boolean)
                        .join(" · ")
                    : "";

                  return (
                    <Fragment key={id}>
                      <tr className={isOpen ? "bg-[var(--accent-soft)]/35" : "hover:bg-[var(--bg-subtle)]/30"}>
                        {/* Col 1: Input image thumbnail */}
                        <td className="px-3 py-2 align-middle">
                          {frontImageUrl ? (
                            <button
                              type="button"
                              onClick={() =>
                                setLightbox({
                                  src: frontImageUrl,
                                  title: `识别正面图 (${id.slice(0, 8)})`,
                                  subtitle: rawId?.cardName
                                    ? `AI 识别：${rawId.cardName} ${rawId.cardSet ?? ""} ${rawId.cardNumber ?? ""}`
                                    : undefined,
                                })
                              }
                              className="group relative block h-14 w-10 overflow-hidden rounded border border-[var(--border-strong)] bg-[var(--bg-canvas)] shadow-xs"
                              title="点击放大查看识别时上传图片"
                            >
                              {/* eslint-disable-next-line @next/next/no-img-element */}
                              <img
                                src={frontImageUrl}
                                alt="识别原图"
                                className="h-full w-full object-cover transition-transform group-hover:scale-105"
                              />
                              {backImageUrl && (
                                <span className="absolute bottom-0 right-0 rounded-tl bg-black/75 px-1 text-[9px] font-medium text-white">
                                  +背
                                </span>
                              )}
                            </button>
                          ) : backImageUrl ? (
                            <button
                              type="button"
                              onClick={() =>
                                setLightbox({
                                  src: backImageUrl,
                                  title: `识别背面图 (${id.slice(0, 8)})`,
                                })
                              }
                              className="group relative block h-14 w-10 overflow-hidden rounded border border-[var(--border-strong)] bg-[var(--bg-canvas)]"
                              title="点击放大查看背面图"
                            >
                              {/* eslint-disable-next-line @next/next/no-img-element */}
                              <img
                                src={backImageUrl}
                                alt="识别背面图"
                                className="h-full w-full object-cover"
                              />
                            </button>
                          ) : (
                            <div className="flex h-14 w-10 flex-col items-center justify-center rounded border border-dashed border-[var(--border-strong)] bg-[var(--bg-canvas)] px-0.5 text-center text-[9px] leading-tight text-[var(--text-muted)]">
                              <ImageIcon className="mb-0.5 h-3 w-3 opacity-60" />
                              {isImageless ? "无图直查" : "未存图"}
                            </div>
                          )}
                        </td>

                        {/* Col 2: Time / Source / Model */}
                        <td className="px-3 py-2 align-middle text-[11px]">
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => setExpandedId(isOpen ? null : id)}
                              className="rounded p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
                              title="展开识别原图、AI 返回与卡片查询结果"
                            >
                              {isOpen ? (
                                <ChevronDown className="h-3.5 w-3.5" />
                              ) : (
                                <ChevronRight className="h-3.5 w-3.5" />
                              )}
                            </button>
                            <span className="font-mono text-[11px]">{String(p.created_at).slice(0, 19).replace("T", " ")}</span>
                            <span className={`rounded px-1.5 py-0.5 font-mono text-[10px] ${statusColor}`}>
                              {statusStr || "—"}
                            </span>
                          </div>
                          <div className="mt-1 pl-6 font-mono text-[10px] text-[var(--text-muted)]">
                            {String(p.caller_service ?? "app")} · {String(p.engine_name ?? "—")}
                          </div>
                        </td>

                        {/* Col 3: AI response summary */}
                        <td className="px-3 py-2 align-middle text-[11px]">
                          {isImageless ? (
                            <div>
                              <span className="inline-flex items-center gap-1 rounded bg-sky-500/12 px-1.5 py-0.5 text-[10px] font-medium text-sky-700 dark:text-sky-300">
                                无图直查（跳过 AI）
                              </span>
                              <div className="mt-0.5 font-mono text-[10px] text-[var(--text-secondary)]">
                                {aiHintsSummary ||
                                  [signals?.parsedHints?.cardSet, signals?.parsedHints?.cardNumber]
                                    .filter(Boolean)
                                    .join(" / ") ||
                                  "—"}
                              </div>
                            </div>
                          ) : rawId && (rawId.cardName || rawId.cardSet || rawId.cardNumber) ? (
                            <div className="max-w-[240px]">
                              <div className="truncate font-medium text-[var(--text-primary)]">
                                {rawId.cardName || "(未识别卡名)"}
                              </div>
                              <div className="mt-0.5 flex flex-wrap items-center gap-1 font-mono text-[10px] text-[var(--text-muted)]">
                                {rawId.cardSet && <span>{rawId.cardSet}</span>}
                                {rawId.cardNumber && <span>#{rawId.cardNumber}</span>}
                                {rawId.language && (
                                  <span className="rounded bg-[var(--bg-subtle)] px-1 text-[9px]">
                                    {rawId.language}
                                  </span>
                                )}
                                {rawId.gradingOrg && (
                                  <span className="rounded bg-amber-500/15 px-1 text-[9px] text-amber-700 dark:text-amber-300">
                                    {rawId.gradingOrg} {rawId.gradingScore ?? ""}
                                  </span>
                                )}
                              </div>
                              {(aiResp?.labelCardMismatch || signals?.labelCardMismatch) && (
                                <div className="mt-0.5 inline-flex items-center gap-1 text-[10px] text-rose-600 dark:text-rose-400">
                                  <AlertTriangle className="h-3 w-3" /> 标签与卡面疑似不符
                                </div>
                              )}
                            </div>
                          ) : signals?.aiAttempts?.length ? (
                            <div className="max-w-[240px] text-[10px] text-rose-600 dark:text-rose-400">
                              AI 调用失败 ({signals.aiAttempts.length} 次尝试)
                              <div className="truncate text-[var(--text-muted)]">
                                {signals.aiAttempts[0]?.error}
                              </div>
                            </div>
                          ) : (
                            <span className="text-[var(--text-muted)]">无 AI 结构化返回</span>
                          )}
                        </td>

                        {/* Col 4: Catalog query result */}
                        <td className="px-3 py-2 align-middle text-[11px]">
                          {p.predicted_canonical_id ? (
                            <div className="flex items-center gap-2">
                              {predictedImageUrl ? (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setLightbox({
                                      src: predictedImageUrl,
                                      title: String(p.predicted_card_name ?? p.predicted_canonical_id),
                                      subtitle: `${String(p.predicted_set_code ?? "")} #${String(p.predicted_card_number ?? "")} · ${String(p.predicted_canonical_id)}`,
                                    })
                                  }
                                  className="h-12 w-9 shrink-0 overflow-hidden rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)]"
                                  title="点击放大查看命中卡图"
                                >
                                  {/* eslint-disable-next-line @next/next/no-img-element */}
                                  <img
                                    src={predictedImageUrl}
                                    alt={String(p.predicted_card_name ?? "命中卡")}
                                    onError={(e) => {
                                      if (!e.currentTarget.dataset.fallback) {
                                        e.currentTarget.dataset.fallback = "1";
                                        e.currentTarget.src = "/images/placeholders/card-missing.webp";
                                      }
                                    }}
                                    className="h-full w-full object-cover"
                                  />
                                </button>
                              ) : null}
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5">
                                  <Link
                                    href={catalogItemHref(String(p.predicted_canonical_id))}
                                    className="truncate font-medium text-[var(--text-primary)] hover:text-[var(--accent-primary)] hover:underline"
                                  >
                                    {String(p.predicted_card_name ?? "已命中")}
                                  </Link>
                                  {totalCandidates > 1 && (
                                    <span className="shrink-0 rounded-full bg-[var(--accent-soft)] px-1.5 py-0.5 text-[9.5px] font-medium text-[var(--accent-primary)]">
                                      共 {totalCandidates} 候选
                                    </span>
                                  )}
                                </div>
                                <div className="mt-0.5 flex flex-wrap items-center gap-1 font-mono text-[10px] text-[var(--text-muted)]">
                                  {p.predicted_set_code ? <span>{String(p.predicted_set_code)}</span> : null}
                                  {p.predicted_card_number ? <span>#{String(p.predicted_card_number)}</span> : null}
                                  {p.predicted_language ? <span>· {String(p.predicted_language)}</span> : null}
                                  {p.predicted_rarity ? <span>· {String(p.predicted_rarity)}</span> : null}
                                </div>
                                <div className="truncate font-mono text-[9.5px] text-[var(--text-muted)]">
                                  {String(p.predicted_canonical_id)}
                                </div>
                              </div>
                            </div>
                          ) : (
                            <div className="text-[10.5px] text-[var(--text-muted)]">
                              未命中主卡库
                              {totalCandidates > 0 ? `（含 ${totalCandidates} 条候选）` : ""}
                            </div>
                          )}
                        </td>

                        {/* Col 5: Confidence / Latency / Confirmation */}
                        <td className="px-3 py-2 align-middle text-[11px]">
                          <div className="font-mono">
                            {p.confidence != null ? Number(p.confidence).toFixed(2) : "—"} ·{" "}
                            {String(p.latency_ms ?? "—")}ms
                          </div>
                          <div className="mt-0.5">
                            {p.human_corrected_canonical_id ? (
                              <span className="inline-flex items-center gap-1 text-[10px] font-medium text-emerald-700 dark:text-emerald-300">
                                已确认：{String(p.corrected_card_name ?? p.human_corrected_canonical_id)}
                                {p.corrected_card_number ? ` #${String(p.corrected_card_number)}` : ""}
                              </span>
                            ) : (
                              <span className="text-[10px] text-[var(--text-muted)]">未修正</span>
                            )}
                          </div>
                        </td>

                        {/* Col 6: Actions */}
                        <td className="px-3 py-2 align-middle text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => setExpandedId(isOpen ? null : id)}
                              className={`rounded border px-2 py-1 text-[11px] font-medium transition ${
                                isOpen
                                  ? "border-[var(--accent-primary)] bg-[var(--accent-primary)] text-white"
                                  : "border-[var(--border-strong)] bg-[var(--bg-surface)] hover:bg-[var(--bg-subtle)]"
                              }`}
                            >
                              {isOpen ? "收起详情" : "查看详情"}
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                openCorrectionFor(
                                  id,
                                  String(p.human_corrected_canonical_id ?? p.predicted_canonical_id ?? ""),
                                  rawId?.cardName ?? "",
                                  rawId?.cardName ?? String(p.predicted_card_name ?? ""),
                                )
                              }
                              className="rounded border border-[var(--border-strong)] px-2 py-1 text-[11px] hover:bg-[var(--bg-subtle)]"
                            >
                              人工改判
                            </button>
                          </div>
                        </td>
                      </tr>

                      {/* Expanded 3-Section Full Inspector */}
                      {isOpen && (
                        <tr className="bg-[var(--bg-canvas)]/70">
                          <td colSpan={6} className="p-4 text-[11px]">
                            <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
                              {/* Panel 1: Submitted Images & Input Hints */}
                              <div className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3.5 xl:col-span-3">
                                <div className="flex items-center justify-between border-b border-[var(--border-subtle)] pb-2">
                                  <div className="flex items-center gap-1.5 font-semibold text-[var(--text-primary)]">
                                    <ImageIcon className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
                                    1. 识别时图片与输入线索
                                  </div>
                                  <span className="font-mono text-[10px] text-[var(--text-muted)]">
                                    {id.slice(0, 8)}
                                  </span>
                                </div>

                                {frontImageUrl || backImageUrl ? (
                                  <div className="grid grid-cols-2 gap-2.5">
                                    {frontImageUrl && (
                                      <div className="space-y-1">
                                        <div className="flex items-center justify-between text-[10px] font-medium text-[var(--text-secondary)]">
                                          <span>正面图片</span>
                                          <button
                                            type="button"
                                            onClick={() =>
                                              setLightbox({
                                                src: frontImageUrl,
                                                title: `正面识别原图 (${id})`,
                                              })
                                            }
                                            className="inline-flex items-center gap-0.5 text-[var(--accent-primary)] hover:underline"
                                          >
                                            <Maximize2 className="h-3 w-3" /> 放大
                                          </button>
                                        </div>
                                        <button
                                          type="button"
                                          onClick={() =>
                                            setLightbox({
                                              src: frontImageUrl,
                                              title: `正面识别原图 (${id})`,
                                            })
                                          }
                                          className="block w-full overflow-hidden rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)]"
                                        >
                                          {/* eslint-disable-next-line @next/next/no-img-element */}
                                          <img
                                            src={frontImageUrl}
                                            alt="正面识别图片"
                                            className="max-h-56 w-full object-contain"
                                          />
                                        </button>
                                        {signals?.inputImages?.front && (
                                          <div className="font-mono text-[9.5px] text-[var(--text-muted)]">
                                            {signals.inputImages.front.width && signals.inputImages.front.height
                                              ? `${signals.inputImages.front.width}×${signals.inputImages.front.height} · `
                                              : ""}
                                            {formatBytes(signals.inputImages.front.sizeBytes)}
                                          </div>
                                        )}
                                      </div>
                                    )}
                                    {backImageUrl && (
                                      <div className="space-y-1">
                                        <div className="flex items-center justify-between text-[10px] font-medium text-[var(--text-secondary)]">
                                          <span>背面图片</span>
                                          <button
                                            type="button"
                                            onClick={() =>
                                              setLightbox({
                                                src: backImageUrl,
                                                title: `背面识别原图 (${id})`,
                                              })
                                            }
                                            className="inline-flex items-center gap-0.5 text-[var(--accent-primary)] hover:underline"
                                          >
                                            <Maximize2 className="h-3 w-3" /> 放大
                                          </button>
                                        </div>
                                        <button
                                          type="button"
                                          onClick={() =>
                                            setLightbox({
                                              src: backImageUrl,
                                              title: `背面识别原图 (${id})`,
                                            })
                                          }
                                          className="block w-full overflow-hidden rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)]"
                                        >
                                          {/* eslint-disable-next-line @next/next/no-img-element */}
                                          <img
                                            src={backImageUrl}
                                            alt="背面识别图片"
                                            className="max-h-56 w-full object-contain"
                                          />
                                        </button>
                                        {signals?.inputImages?.back && (
                                          <div className="font-mono text-[9.5px] text-[var(--text-muted)]">
                                            {signals.inputImages.back.width && signals.inputImages.back.height
                                              ? `${signals.inputImages.back.width}×${signals.inputImages.back.height} · `
                                              : ""}
                                            {formatBytes(signals.inputImages.back.sizeBytes)}
                                          </div>
                                        )}
                                      </div>
                                    )}
                                  </div>
                                ) : (
                                  <div className="rounded-lg border border-dashed border-[var(--border-strong)] bg-[var(--bg-canvas)] p-4 text-center text-[11px] text-[var(--text-muted)]">
                                    {isImageless
                                      ? "本次请求为「无图直查」，未上传卡图"
                                      : "该历史记录未留存图片（升级后的新识卡请求均会自动留存正/背面 WebP 原图）"}
                                  </div>
                                )}

                                <div className="space-y-1 rounded-lg bg-[var(--bg-canvas)] p-2.5 text-[10px]">
                                  <div className="font-semibold text-[var(--text-secondary)]">请求元信息 & Hints</div>
                                  <div className="font-mono text-[var(--text-muted)] break-all">
                                    recognition_id: {id}
                                  </div>
                                  {signals?.requestId && (
                                    <div className="font-mono text-[var(--text-muted)]">
                                      requestId: {signals.requestId}
                                    </div>
                                  )}
                                  <div className="font-mono text-[var(--text-muted)]">
                                    hints:{" "}
                                    {signals?.hints && Object.values(signals.hints).some(Boolean)
                                      ? JSON.stringify(signals.hints)
                                      : "无附加 hints"}
                                  </div>
                                  {signals?.parsedHints && (
                                    <div className="font-mono text-sky-700 dark:text-sky-300">
                                      parsedHints: {JSON.stringify(signals.parsedHints)}
                                    </div>
                                  )}
                                </div>
                              </div>

                              {/* Panel 2: AI Returned Info */}
                              <div className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3.5 xl:col-span-4">
                                <div className="flex items-center justify-between border-b border-[var(--border-subtle)] pb-2">
                                  <div className="flex items-center gap-1.5 font-semibold text-[var(--text-primary)]">
                                    <Bot className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
                                    2. AI 返回信息
                                  </div>
                                  <span className="font-mono text-[10px] text-[var(--text-muted)]">
                                    {aiResp?.model ?? signals?.model ?? String(p.engine_name ?? "—")}
                                    {aiResp?.tier ?? signals?.tier ? ` · T${aiResp?.tier ?? signals?.tier}` : ""}
                                  </span>
                                </div>

                                {isImageless ? (
                                  <div className="rounded-lg border border-sky-500/30 bg-sky-500/8 p-3 text-[11px] text-sky-800 dark:text-sky-200">
                                    本次识别为无图元数据直查模式（<code>catalog-direct-lookup</code>），未调用 AI 视觉大模型，直接按系列/编号检索 PG18 主卡库。
                                  </div>
                                ) : (
                                  <>
                                    {rawId ? (
                                      <div className="grid grid-cols-2 gap-x-3 gap-y-1.5 rounded-lg bg-[var(--bg-canvas)] p-2.5 text-[10.5px]">
                                        <div>
                                          <span className="text-[var(--text-muted)]">品项/类型：</span>
                                          <span className="font-medium">
                                            {rawId.cardCategory || "—"} / {rawId.productType || "—"}
                                          </span>
                                        </div>
                                        <div>
                                          <span className="text-[var(--text-muted)]">语系：</span>
                                          <span className="font-medium">{rawId.language || "—"}</span>
                                        </div>
                                        <div className="col-span-2">
                                          <span className="text-[var(--text-muted)]">AI 识别卡名：</span>
                                          <span className="font-semibold text-[var(--text-primary)]">
                                            {rawId.cardName || "—"}
                                          </span>
                                        </div>
                                        <div>
                                          <span className="text-[var(--text-muted)]">系列：</span>
                                          <span className="font-mono">{rawId.cardSet || "—"}</span>
                                        </div>
                                        <div>
                                          <span className="text-[var(--text-muted)]">卡号：</span>
                                          <span className="font-mono">{rawId.cardNumber || "—"}</span>
                                        </div>
                                        <div>
                                          <span className="text-[var(--text-muted)]">年份 / 罕贵度：</span>
                                          <span className="font-mono">
                                            {rawId.year || "—"} / {rawId.rarity || "—"}
                                          </span>
                                        </div>
                                        <div>
                                          <span className="text-[var(--text-muted)]">评级信息：</span>
                                          <span className="font-mono">
                                            {rawId.gradingOrg
                                              ? `${rawId.gradingOrg} ${rawId.gradingScore ?? ""} ${rawId.certNumber ? `#${rawId.certNumber}` : ""}`
                                              : "裸卡"}
                                          </span>
                                        </div>
                                      </div>
                                    ) : (
                                      <div className="rounded-lg bg-[var(--bg-canvas)] p-2.5 text-[11px] text-[var(--text-muted)]">
                                        AI 未返回有效的结构化卡牌字段
                                      </div>
                                    )}

                                    {aiResp?.uncertainFields && aiResp.uncertainFields.length > 0 && (
                                      <div className="flex flex-wrap items-center gap-1 text-[10px]">
                                        <span className="text-[var(--text-muted)]">不确定字段：</span>
                                        {aiResp.uncertainFields.map((f) => (
                                          <span
                                            key={f}
                                            className="rounded bg-amber-500/15 px-1.5 py-0.5 font-mono text-amber-700 dark:text-amber-300"
                                          >
                                            {f}
                                          </span>
                                        ))}
                                      </div>
                                    )}

                                    {(aiResp?.labelCardMismatch || signals?.labelCardMismatch) && (
                                      <div className="rounded-lg border border-rose-500/35 bg-rose-500/10 p-2 text-[10.5px] text-rose-700 dark:text-rose-300">
                                        <strong>标签/卡面不符告警：</strong>
                                        {aiResp?.mismatchNote || signals?.mismatchNote || "AI 判定评级壳标签与卡面主体不一致"}
                                      </div>
                                    )}

                                    {aiResp?.candidates && aiResp.candidates.length > 0 && (
                                      <div className="space-y-1">
                                        <div className="text-[10.5px] font-semibold text-[var(--text-secondary)]">
                                          AI 原始候选 ({aiResp.candidates.length})
                                        </div>
                                        <div className="space-y-1">
                                          {aiResp.candidates.map((c, idx) => (
                                            <div
                                              key={idx}
                                              className="rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-1 font-mono text-[10px]"
                                            >
                                              #{idx + 1} {c.cardName || "—"} · {c.cardSet || "—"} #{c.cardNumber || "—"}
                                              {c.year ? ` (${c.year})` : ""}
                                            </div>
                                          ))}
                                        </div>
                                      </div>
                                    )}

                                    {aiResp?.rawText && (
                                      <div className="space-y-1">
                                        <div className="flex items-center justify-between">
                                          <span className="inline-flex items-center gap-1 text-[10.5px] font-semibold text-[var(--text-secondary)]">
                                            <Sparkles className="h-3 w-3 text-[var(--accent-primary)]" />
                                            AI 原始返回原文 (Raw Output)
                                          </span>
                                          <button
                                            type="button"
                                            onClick={() => void copyText(`raw-${id}`, aiResp.rawText!)}
                                            className="inline-flex items-center gap-1 rounded border border-[var(--border-strong)] px-1.5 py-0.5 text-[10px] hover:bg-[var(--bg-subtle)]"
                                          >
                                            {copiedId === `raw-${id}` ? (
                                              <>
                                                <Check className="h-3 w-3 text-emerald-600" /> 已复制
                                              </>
                                            ) : (
                                              <>
                                                <Copy className="h-3 w-3" /> 复制
                                              </>
                                            )}
                                          </button>
                                        </div>
                                        <pre className="max-h-52 overflow-auto rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5 font-mono text-[10px] leading-relaxed text-[var(--text-secondary)] whitespace-pre-wrap break-all">
                                          {formatPrettyJson(aiResp.rawText)}
                                        </pre>
                                      </div>
                                    )}

                                    {signals?.aiAttempts && signals.aiAttempts.length > 0 && (
                                      <div className="space-y-1">
                                        <div className="text-[10.5px] font-semibold text-rose-700 dark:text-rose-300">
                                          模型失败 / 降级尝试记录 ({signals.aiAttempts.length})
                                        </div>
                                        {signals.aiAttempts.map((att, idx) => (
                                          <div
                                            key={idx}
                                            className="rounded-lg border border-rose-500/30 bg-rose-500/5 p-2 font-mono text-[10px]"
                                          >
                                            <div className="font-semibold text-rose-700 dark:text-rose-300">
                                              [{att.provider}] {att.model} ({att.status})
                                            </div>
                                            {att.error && (
                                              <div className="mt-0.5 text-[var(--text-secondary)]">{att.error}</div>
                                            )}
                                            {att.rawText && (
                                              <pre className="mt-1 max-h-28 overflow-auto rounded bg-[var(--bg-canvas)] p-1.5 text-[9.5px] text-[var(--text-muted)] whitespace-pre-wrap break-all">
                                                {att.rawText}
                                              </pre>
                                            )}
                                          </div>
                                        ))}
                                      </div>
                                    )}
                                  </>
                                )}
                              </div>

                              {/* Panel 3: Catalog Query Results */}
                              <div className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3.5 xl:col-span-5">
                                <div className="flex items-center justify-between border-b border-[var(--border-subtle)] pb-2">
                                  <div className="flex items-center gap-1.5 font-semibold text-[var(--text-primary)]">
                                    <Database className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
                                    3. 卡片查询结果（PG18 真库对齐）
                                  </div>
                                  <span className="font-mono text-[10px] text-[var(--text-muted)]">
                                    {catalogRes?.pagination
                                      ? `共 ${catalogRes.pagination.total ?? 0} 张 · 第 ${catalogRes.pagination.page ?? 1}/${catalogRes.pagination.totalPages ?? 1} 页`
                                      : p.predicted_canonical_id
                                        ? "已命中 1 张"
                                        : "0 命中"}
                                  </span>
                                </div>

                                {/* Top matched card highlight */}
                                {Boolean(p.predicted_canonical_id) && (
                                  <div className="flex items-start gap-3 rounded-lg border border-emerald-500/35 bg-emerald-500/8 p-2.5">
                                    {predictedImageUrl ? (
                                      <button
                                        type="button"
                                        onClick={() =>
                                          setLightbox({
                                            src: predictedImageUrl,
                                            title: String(p.predicted_card_name ?? p.predicted_canonical_id),
                                          })
                                        }
                                        className="h-20 w-14 shrink-0 overflow-hidden rounded border border-[var(--border-strong)] bg-[var(--bg-canvas)]"
                                      >
                                        {/* eslint-disable-next-line @next/next/no-img-element */}
                                        <img
                                          src={predictedImageUrl}
                                          alt="最佳命中卡图"
                                          onError={(e) => {
                                            if (!e.currentTarget.dataset.fallback) {
                                              e.currentTarget.dataset.fallback = "1";
                                              e.currentTarget.src = "/images/placeholders/card-missing.webp";
                                            }
                                          }}
                                          className="h-full w-full object-cover"
                                        />
                                      </button>
                                    ) : null}
                                    <div className="min-w-0 flex-1 space-y-1">
                                      <div className="flex flex-wrap items-center justify-between gap-1">
                                        <span className="rounded bg-emerald-600 px-1.5 py-0.5 text-[9.5px] font-semibold text-white">
                                          最佳命中
                                        </span>
                                        <Link
                                          href={catalogItemHref(String(p.predicted_canonical_id))}
                                          className="inline-flex items-center gap-0.5 text-[10px] font-medium text-[var(--accent-primary)] hover:underline"
                                        >
                                          {String(p.predicted_canonical_id).startsWith("ARTFCT-SLD-")
                                            ? "打开卡盒图鉴"
                                            : "打开单卡详情"}{" "}
                                          <ExternalLink className="h-3 w-3" />
                                        </Link>
                                      </div>
                                      <div className="font-semibold text-[var(--text-primary)]">
                                        {String(p.predicted_card_name ?? catalogRes?.catalogMatch?.cardName ?? "已命中")}
                                      </div>
                                      <div className="font-mono text-[10px] text-[var(--text-secondary)]">
                                        {String(p.predicted_set_code ?? catalogRes?.catalogMatch?.setCode ?? "")}{" "}
                                        {p.predicted_set_name ? `(${String(p.predicted_set_name)})` : ""}{" "}
                                        #{String(p.predicted_card_number ?? catalogRes?.catalogMatch?.cardNumber ?? "")}
                                        {p.predicted_language ? ` · ${String(p.predicted_language)}` : ""}
                                        {p.predicted_rarity ? ` · ${String(p.predicted_rarity)}` : ""}
                                      </div>
                                      <div className="font-mono text-[9.5px] text-[var(--text-muted)]">
                                        {String(p.predicted_canonical_id)}
                                      </div>
                                      {(() => {
                                        const cm = catalogRes?.catalogMatch;
                                        const mp = cm?.marketPrice;
                                        const alignedProdType = signals?.alignedIdentity?.productType ?? rawId?.productType;
                                        const alignedOrg = signals?.alignedIdentity?.gradingOrg ?? rawId?.gradingOrg;
                                        const alignedScore = signals?.alignedIdentity?.gradingScore ?? rawId?.gradingScore;
                                        const rawMatchedHkd =
                                          mp !== undefined && mp !== null
                                            ? mp.matchedPriceHKD
                                            : cm !== undefined && cm !== null
                                              ? cm.referencePriceHKD
                                              : statusStr === "matched" && alignedProdType !== "graded" && !alignedOrg
                                                ? p.predicted_reference_price_hkd
                                                : null;
                                        const matchedP = statusStr === "matched" ? formatHkdPrice(rawMatchedHkd) : null;
                                        const matchedLbl = mp?.matchedPriceLabel ?? null;
                                        const isGradedUnpriced =
                                          statusStr === "matched" &&
                                          (alignedProdType === "graded" || Boolean(alignedOrg)) &&
                                          !matchedP;
                                        const unpricedGradeTitle =
                                          [alignedOrg, alignedScore].filter(Boolean).join(" ") || matchedLbl || "该评级";
                                        const rawP = formatHkdPrice(cm?.rawPriceHKD ?? p.predicted_raw_nm_hkd);
                                        const grdP = formatHkdPrice(cm?.gradedPriceHKD ?? p.predicted_graded_hkd);
                                        const grdLbl = cm?.gradedLabel ?? (typeof p.predicted_graded_label === "string" ? p.predicted_graded_label : "PSA 10");
                                        if (!matchedP && !isGradedUnpriced && !rawP && !grdP) return null;
                                        return (
                                          <div className="flex flex-wrap items-center gap-1 pt-0.5 font-mono text-[10px]">
                                            {matchedP ? (
                                              <span className="rounded bg-emerald-600/15 px-1.5 py-0.5 font-semibold text-emerald-700 dark:text-emerald-300">
                                                匹配行情{matchedLbl ? ` (${matchedLbl})` : ""} {matchedP}
                                              </span>
                                            ) : isGradedUnpriced ? (
                                              <span className="rounded bg-amber-500/15 px-1.5 py-0.5 font-semibold text-amber-700 dark:text-amber-300">
                                                暂无 {unpricedGradeTitle} 近期行情
                                              </span>
                                            ) : null}
                                            {rawP && (
                                              <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[var(--text-secondary)]">
                                                RAW {rawP}
                                              </span>
                                            )}
                                            {grdP && (
                                              <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[var(--text-secondary)]">
                                                {grdLbl} {grdP}
                                              </span>
                                            )}
                                          </div>
                                        );
                                      })()}
                                    </div>
                                  </div>
                                )}

                                {/* Candidate list returned by catalog query */}
                                {candidates.length > 0 ? (
                                  <div className="space-y-1.5">
                                    <div className="text-[10.5px] font-semibold text-[var(--text-secondary)]">
                                      查询返回候选卡片列表（本页 {candidates.length} 张）
                                    </div>
                                    <div className="max-h-64 space-y-1.5 overflow-y-auto pr-1">
                                      {candidates.map((cand, idx) => {
                                        const isTop =
                                          Boolean(cand.canonicalId) &&
                                          cand.canonicalId === String(p.predicted_canonical_id ?? "");
                                        const isConfirmed =
                                          Boolean(cand.canonicalId) &&
                                          cand.canonicalId === String(p.human_corrected_canonical_id ?? "");
                                        return (
                                          <div
                                            key={`${cand.canonicalId ?? cand.cardName ?? idx}-${idx}`}
                                            className={`flex items-center gap-2.5 rounded-lg border p-2 ${
                                              isConfirmed
                                                ? "border-emerald-500/50 bg-emerald-500/8"
                                                : isTop
                                                  ? "border-[var(--accent-primary)]/45 bg-[var(--accent-soft)]/45"
                                                  : "border-[var(--border-subtle)] bg-[var(--bg-canvas)]"
                                            }`}
                                          >
                                            <span className="w-5 shrink-0 text-center font-mono text-[10px] font-semibold text-[var(--text-muted)]">
                                              #{idx + 1}
                                            </span>
                                            {cand.imageUrl ? (
                                              <button
                                                type="button"
                                                onClick={() =>
                                                  setLightbox({
                                                    src: cand.imageUrl!,
                                                    title: `${cand.cardName ?? ""} (${cand.cardSet ?? ""} #${cand.cardNumber ?? ""})`,
                                                  })
                                                }
                                                className="h-12 w-9 shrink-0 overflow-hidden rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
                                              >
                                                {/* eslint-disable-next-line @next/next/no-img-element */}
                                                <img
                                                  src={cand.imageUrl}
                                                  alt={cand.cardName ?? "候选卡"}
                                                  onError={(e) => {
                                                    if (!e.currentTarget.dataset.fallback) {
                                                      e.currentTarget.dataset.fallback = "1";
                                                      e.currentTarget.src = "/images/placeholders/card-missing.webp";
                                                    }
                                                  }}
                                                  className="h-full w-full object-cover"
                                                />
                                              </button>
                                            ) : (
                                              <div className="flex h-12 w-9 shrink-0 items-center justify-center rounded border border-dashed border-[var(--border-strong)] text-[9px] text-[var(--text-muted)]">
                                                无图
                                              </div>
                                            )}
                                            <div className="min-w-0 flex-1">
                                              <div className="flex items-center gap-1.5">
                                                {cand.canonicalId ? (
                                                  <Link
                                                    href={catalogItemHref(cand.canonicalId)}
                                                    className="truncate font-medium text-[var(--text-primary)] hover:text-[var(--accent-primary)] hover:underline"
                                                  >
                                                    {cand.cardName || "—"}
                                                  </Link>
                                                ) : (
                                                  <span className="truncate font-medium">
                                                    {cand.cardName || "—"}
                                                  </span>
                                                )}
                                                {cand.rarity && (
                                                  <span className="rounded bg-[var(--bg-subtle)] px-1 text-[9px] font-mono">
                                                    {cand.rarity}
                                                  </span>
                                                )}
                                              </div>
                                              <div className="truncate font-mono text-[10px] text-[var(--text-secondary)]">
                                                {cand.cardSet || "—"} · #{cand.cardNumber || "—"}
                                                {cand.language ? ` · ${cand.language}` : ""}
                                              </div>
                                              {cand.canonicalId && (
                                                <div className="truncate font-mono text-[9.5px] text-[var(--text-muted)]">
                                                  {cand.canonicalId}
                                                </div>
                                              )}
                                              {(() => {
                                                const refP = formatHkdPrice(
                                                  cand.marketPrice ? cand.marketPrice.matchedPriceHKD : cand.referencePriceHKD,
                                                );
                                                const rawP = formatHkdPrice(cand.rawPriceHKD ?? cand.marketPrice?.rawPriceHKD);
                                                const grdP = formatHkdPrice(cand.gradedPriceHKD ?? cand.marketPrice?.gradedPriceHKD);
                                                const grdLbl = cand.gradedLabel ?? cand.marketPrice?.gradedLabel ?? "PSA 10";
                                                if (!refP && !rawP && !grdP) return null;
                                                return (
                                                  <div className="mt-0.5 flex flex-wrap items-center gap-1 font-mono text-[9.5px]">
                                                    {refP && (
                                                      <span className="font-semibold text-emerald-700 dark:text-emerald-300">
                                                        匹配 {refP}
                                                      </span>
                                                    )}
                                                    {rawP && (
                                                      <span className="text-[var(--text-secondary)]">
                                                        RAW {rawP}
                                                      </span>
                                                    )}
                                                    {grdP && (
                                                      <span className="text-[var(--text-secondary)]">
                                                        {grdLbl} {grdP}
                                                      </span>
                                                    )}
                                                  </div>
                                                );
                                              })()}
                                            </div>
                                            {cand.canonicalId && (
                                              <button
                                                type="button"
                                                onClick={() =>
                                                  openCorrectionFor(
                                                    id,
                                                    cand.canonicalId!,
                                                    rawId?.cardName ?? "",
                                                    cand.cardName ?? "",
                                                  )
                                                }
                                                className="shrink-0 rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 py-1 text-[10px] font-medium hover:border-[var(--accent-primary)] hover:text-[var(--accent-primary)]"
                                              >
                                                选为改判
                                              </button>
                                            )}
                                          </div>
                                        );
                                      })}
                                    </div>
                                  </div>
                                ) : (
                                  <div className="rounded-lg border border-dashed border-[var(--border-strong)] bg-[var(--bg-canvas)] p-3 text-[10.5px] text-[var(--text-muted)]">
                                    该记录未留存候选列表明细（历史记录或无命中记录）
                                  </div>
                                )}

                                {/* Matching signals & diagnostics */}
                                <div className="space-y-1 rounded-lg bg-[var(--bg-canvas)] p-2.5 font-mono text-[10px] text-[var(--text-muted)]">
                                  <div>
                                    matchReason:{" "}
                                    <span className="text-[var(--text-primary)]">
                                      {catalogRes?.matchReason ?? signals?.matchReason ?? "—"}
                                    </span>
                                  </div>
                                  <div>
                                    signals:{" "}
                                    {(catalogRes?.matchedSignals ?? signals?.matchedSignals)?.length
                                      ? (catalogRes?.matchedSignals ?? signals?.matchedSignals)!.join(" | ")
                                      : "—"}
                                  </div>
                                  {signals?.diagnostics?.length ? (
                                    <div className="text-amber-700 dark:text-amber-300">
                                      diagnostics: {signals.diagnostics.join(" | ")}
                                    </div>
                                  ) : (
                                    <div>diagnostics: 无降级告警</div>
                                  )}
                                  {signals?.userAction && (
                                    <div className="text-emerald-700 dark:text-emerald-300">
                                      userConfirm: {signals.userAction} ({signals.userConfirmedAt ?? ""})
                                      {signals.userFeedbackText ? ` · ${signals.userFeedbackText}` : ""}
                                    </div>
                                  )}
                                </div>
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })
              )}
            </tbody>
          </table>
        ) : (
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[11px] text-[var(--text-muted)]">
              <tr>
                <th className="px-3 py-2">任务类型</th>
                <th className="px-3 py-2">状态</th>
                <th className="px-3 py-2">读取 / 写入行数</th>
                <th className="px-3 py-2">开始 / 结束时间</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-subtle)]">
              {runs.length === 0 ? (
                <tr>
                  <td colSpan={4} className="p-8 text-center text-[var(--text-muted)]">
                    暂无同步账本记录
                  </td>
                </tr>
              ) : (
                runs.map((r) => (
                  <tr key={String(r.run_id)}>
                    <td className="px-3 py-1.5 font-mono font-medium">{String(r.job_type)}</td>
                    <td className="px-3 py-1.5">{String(r.status)}</td>
                    <td className="px-3 py-1.5 font-mono">
                      {String(r.records_read ?? 0)} / {String(r.records_written ?? 0)}
                    </td>
                    <td className="px-3 py-1.5 text-[11px] text-[var(--text-muted)]">
                      {String(r.started_at).slice(0, 16)} →{" "}
                      {r.finished_at ? String(r.finished_at).slice(0, 16) : "进行中"}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        )}
      </div>

      {tab === "predictions" ? (
        <PaginationBar
          page={predPage}
          pageSize={predPageSize}
          total={predTotal}
          loading={loading}
          onPageChange={setPredPage}
          onPageSizeChange={(sz) => {
            setPredPageSize(sz);
            setPredPage(1);
          }}
          pageSizeOptions={[25, 50, 100]}
        />
      ) : (
        <PaginationBar
          page={runPage}
          pageSize={runPageSize}
          total={runTotal}
          loading={loading}
          onPageChange={setRunPage}
          onPageSizeChange={(sz) => {
            setRunPageSize(sz);
            setRunPage(1);
          }}
          pageSizeOptions={[20, 50, 100]}
        />
      )}

      {/* Fullscreen Image Lightbox */}
      {lightbox && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-xs"
          onClick={() => setLightbox(null)}
        >
          <div
            className="relative flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-white/15 bg-[var(--bg-surface)] shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-4 py-3">
              <div className="min-w-0">
                <div className="truncate text-xs font-semibold text-[var(--text-primary)]">
                  {lightbox.title}
                </div>
                {lightbox.subtitle && (
                  <div className="truncate text-[11px] text-[var(--text-muted)]">
                    {lightbox.subtitle}
                  </div>
                )}
              </div>
              <button
                type="button"
                onClick={() => setLightbox(null)}
                className="rounded-lg border border-[var(--border-strong)] p-1.5 text-[var(--text-secondary)] hover:bg-rose-500/10 hover:text-rose-600"
                title="关闭 (ESC)"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex flex-1 items-center justify-center overflow-auto bg-[var(--bg-canvas)] p-4">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={lightbox.src}
                alt={lightbox.title}
                className="max-h-[78vh] w-auto rounded-lg border border-[var(--border-subtle)] object-contain shadow-sm"
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
