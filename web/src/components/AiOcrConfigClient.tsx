"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  CheckCircle2,
  Cpu,
  Eye,
  EyeOff,
  FileText,
  FlaskConical,
  History,
  PlugZap,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Upload,
  XCircle,
} from "lucide-react";
import { CardArtwork } from "@/components/CatalogMediaImage";
import { PaginationBar } from "@/components/PaginationBar";

interface SettingItem {
  key: string;
  category: string;
  label: string;
  description: string;
  isSecret: boolean;
  placeholder: string;
  source: "db" | "env" | "unset";
  value: string | null;
  hint: string | null;
  configured: boolean;
  updatedBy: string | null;
  updatedAt: string | null;
}

interface DefaultsPayload {
  primaryProvider: string;
  openRouterBaseUrl: string;
  openRouterVisionModel: string;
  openRouterFallbackModels: string;
  geminiVisionModel: string;
  ollamaBaseUrl: string;
  ollamaVisionModel: string;
  ollamaKeepAlive: string;
  temperature: string;
  maxTokens: string;
  timeoutMs: string;
  cooldownMinutes: string;
  minCatalogConfidence: string;
  systemPrompt: string;
  userPrompt: string;
  extraRules: string;
}

interface OllamaModelOption {
  name: string;
  sizeMb: number;
  parameterSize: string | null;
  family: string | null;
}

interface CircuitInfo {
  open: boolean;
  blockedUntil: string | null;
  reason: string | null;
}

interface AuditHistoryRow {
  log_id: string;
  actor: string;
  changed_fields: string[] | null;
  after_json: Record<string, unknown> | null;
  note: string | null;
  created_at: string;
}

interface TestResult {
  ok: boolean;
  status?: number;
  message: string;
  latencyMs: number;
}

interface SandboxResult {
  recognitionId: string | null;
  status: string;
  source: string;
  tier: number;
  model: string;
  confidence: number;
  canonicalId: string | null;
  rarity?: string | null;
  identity?: Record<string, unknown>;
  candidates?: Array<Record<string, unknown>>;
  pagination?: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
    hasMore: boolean;
  };
  catalogMatch?: {
    canonicalId: string;
    setCode: string;
    setLabel: string;
    cardNumber: string;
    cardName: string;
    rarity: string | null;
    imageUrl: string | null;
    matchReason: string;
    referencePriceHKD?: number | null;
    rawPriceHKD?: number | null;
    gradedPriceHKD?: number | null;
    gradedLabel?: string | null;
    psa10PriceHKD?: number | null;
    psa9PriceHKD?: number | null;
  } | null;
  marketPrice?: {
    currency?: string;
    referencePriceHKD?: number | null;
    rawPriceHKD?: number | null;
    gradedPriceHKD?: number | null;
    gradedLabel?: string | null;
    matchedPriceHKD?: number | null;
    matchedPriceLabel?: string | null;
    asOfDate?: string | null;
  } | null;
  debugReason?: string;
  latencyMs: number;
  promptPreview?: string;
}

const PROVIDER_OPTIONS = [
  {
    value: "openrouter_first",
    title: "OpenRouter 优先 → Gemini / Ollama",
    desc: "先走 OpenRouter 多模型链，异常时依次降级 Gemini 与 Ollama",
  },
  {
    value: "gemini_first",
    title: "Gemini 优先 → OpenRouter / Ollama",
    desc: "优先使用 Gemini Structured Output，异常时依次降级",
  },
  {
    value: "ollama_first",
    title: "Ollama 本地优先 → 云端兜底",
    desc: "优先走本机/内网 Ollama 零费用推理，未命中或超时时自动降级云端",
  },
  {
    value: "ollama_only",
    title: "仅使用 Ollama（离线/内网）",
    desc: "完全在本地或内网 GPU 推理，不调用任何外部云端 API",
  },
  {
    value: "openrouter_only",
    title: "仅使用 OpenRouter / 兼容网关",
    desc: "所有识卡流量仅通过 OpenRouter 或自定义兼容网关路由",
  },
  {
    value: "gemini_only",
    title: "仅使用 Google Gemini 直连",
    desc: "直连 Google Gemini，跳过其他通道",
  },
] as const;

async function compressFileToDataUrl(file: File): Promise<string> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("无法读取图片文件"));
      el.src = objectUrl;
    });
    const maxEdge = 1160;
    const scale = Math.min(1, maxEdge / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
    const w = Math.max(32, Math.round((img.naturalWidth || 1) * scale));
    const h = Math.max(32, Math.round((img.naturalHeight || 1) * scale));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas 初始化失败");
    ctx.drawImage(img, 0, 0, w, h);
    return canvas.toDataURL("image/jpeg", 0.85);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export function AiOcrConfigClient() {
  const [tab, setTab] = useState<"models" | "prompts" | "sandbox">("models");
  const [items, setItems] = useState<SettingItem[]>([]);
  const [defaults, setDefaults] = useState<DefaultsPayload | null>(null);
  const [circuits, setCircuits] = useState<{ openrouter: CircuitInfo; gemini: CircuitInfo; ollama: CircuitInfo } | null>(null);
  const [history, setHistory] = useState<AuditHistoryRow[]>([]);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [revealed, setRevealed] = useState<Record<string, boolean>>({});
  const [ollamaModels, setOllamaModels] = useState<OllamaModelOption[]>([]);
  const [fetchingOllamaModels, setFetchingOllamaModels] = useState(false);
  const [ollamaProbeMsg, setOllamaProbeMsg] = useState<string | null>(null);

  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testingConn, setTestingConn] = useState(false);
  const [connResult, setConnResult] = useState<TestResult | null>(null);
  const [toast, setToast] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  // Sandbox states
  const [frontPreview, setFrontPreview] = useState<string>("");
  const [backPreview, setBackPreview] = useState<string>("");
  const [hintSet, setHintSet] = useState("");
  const [hintNumber, setHintNumber] = useState("");
  const [hintCategory, setHintCategory] = useState("");
  const [hintLanguage, setHintLanguage] = useState("");
  const [sandboxPage, setSandboxPage] = useState(1);
  const [sandboxPageSize, setSandboxPageSize] = useState(10);
  const [useDraftOverrides, setUseDraftOverrides] = useState(true);
  const [runningSandbox, setRunningSandbox] = useState(false);
  const [sandboxRes, setSandboxRes] = useState<SandboxResult | null>(null);

  const itemByKey = useMemo(() => new Map(items.map((it) => [it.key, it])), [items]);

  const hydrateFromItems = useCallback((list: SettingItem[], defs: DefaultsPayload | null) => {
    const next: Record<string, string> = {};
    for (const it of list) {
      if (it.isSecret) {
        next[it.key] = "";
      } else {
        next[it.key] = it.value ?? "";
      }
    }
    if (!next.OCR_PRIMARY_PROVIDER && defs) next.OCR_PRIMARY_PROVIDER = defs.primaryProvider;
    if (!next.OPENROUTER_BASE_URL && defs) next.OPENROUTER_BASE_URL = defs.openRouterBaseUrl;
    if (!next.OPENROUTER_VISION_MODEL && defs) next.OPENROUTER_VISION_MODEL = defs.openRouterVisionModel;
    if (!next.OPENROUTER_FALLBACK_MODELS && defs) next.OPENROUTER_FALLBACK_MODELS = defs.openRouterFallbackModels;
    if (!next.GEMINI_VISION_MODEL && defs) next.GEMINI_VISION_MODEL = defs.geminiVisionModel;
    if (!next.OLLAMA_BASE_URL && defs) next.OLLAMA_BASE_URL = defs.ollamaBaseUrl;
    if (!next.OLLAMA_KEEP_ALIVE && defs) next.OLLAMA_KEEP_ALIVE = defs.ollamaKeepAlive;
    if (!next.OCR_TEMPERATURE && defs) next.OCR_TEMPERATURE = defs.temperature;
    if (!next.OCR_MAX_TOKENS && defs) next.OCR_MAX_TOKENS = defs.maxTokens;
    if (!next.OCR_TIMEOUT_MS && defs) next.OCR_TIMEOUT_MS = defs.timeoutMs;
    if (!next.OCR_COOLDOWN_MINUTES && defs) next.OCR_COOLDOWN_MINUTES = defs.cooldownMinutes;
    if (!next.OCR_MIN_CATALOG_CONFIDENCE && defs) next.OCR_MIN_CATALOG_CONFIDENCE = defs.minCatalogConfidence;
    if (!next.OCR_USER_PROMPT && defs) next.OCR_USER_PROMPT = defs.userPrompt;
    setDrafts(next);
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/admin/ai-ocr", { cache: "no-store" });
      const json = (await res.json()) as {
        ok?: boolean;
        items?: SettingItem[];
        defaults?: DefaultsPayload;
        circuits?: { openrouter: CircuitInfo; gemini: CircuitInfo; ollama: CircuitInfo };
        history?: AuditHistoryRow[];
        error?: string;
      };
      if (!res.ok || !json.ok) {
        setToast({ kind: "err", text: json.error ?? "读取 AI 识卡配置失败" });
        return;
      }
      const list = json.items ?? [];
      const defs = json.defaults ?? null;
      setItems(list);
      setDefaults(defs);
      setCircuits(json.circuits ?? null);
      setHistory(json.history ?? []);
      hydrateFromItems(list, defs);
    } finally {
      setLoading(false);
    }
  }, [hydrateFromItems]);

  useEffect(() => {
    void load();
  }, [load]);

  const saveKeys = async (keys: string[], successMsg: string) => {
    setSaving(true);
    setToast(null);
    try {
      const values: Record<string, string> = {};
      for (const k of keys) {
        const meta = itemByKey.get(k);
        const val = drafts[k] ?? "";
        if (meta?.isSecret) {
          if (val.trim()) values[k] = val.trim();
        } else {
          values[k] = val;
        }
      }
      const res = await fetch("/api/admin/ai-ocr", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ values }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        savedKeys?: string[];
        clearedKeys?: string[];
        items?: SettingItem[];
        circuits?: { openrouter: CircuitInfo; gemini: CircuitInfo; ollama: CircuitInfo };
        history?: AuditHistoryRow[];
        error?: string;
      };
      if (!res.ok || !json.ok) {
        setToast({ kind: "err", text: json.error ?? "保存失败" });
        return;
      }
      const updated = json.items ?? [];
      setItems(updated);
      setCircuits(json.circuits ?? null);
      setHistory(json.history ?? []);
      hydrateFromItems(updated, defaults);
      setToast({
        kind: "ok",
        text: `${successMsg}（更新 ${json.savedKeys?.length ?? 0} 项，清除 ${json.clearedKeys?.length ?? 0} 项，已立即热生效并重置熔断冷却）`,
      });
    } finally {
      setSaving(false);
    }
  };

  const clearSettingKey = async (key: string, label: string) => {
    if (!window.confirm(`确认清除「${label}」的页面托管覆盖值？（将恢复内置默认值或 .env.local）`)) return;
    setSaving(true);
    setToast(null);
    try {
      const res = await fetch("/api/admin/ai-ocr", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ values: {}, clearKeys: [key] }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        items?: SettingItem[];
        circuits?: { openrouter: CircuitInfo; gemini: CircuitInfo; ollama: CircuitInfo };
        history?: AuditHistoryRow[];
        error?: string;
      };
      if (!res.ok || !json.ok) {
        setToast({ kind: "err", text: json.error ?? "清除失败" });
        return;
      }
      const updated = json.items ?? [];
      setItems(updated);
      setCircuits(json.circuits ?? null);
      setHistory(json.history ?? []);
      hydrateFromItems(updated, defaults);
      setToast({ kind: "ok", text: `已清除「${label}」的自定义覆盖值` });
    } finally {
      setSaving(false);
    }
  };

  const testConnection = async () => {
    setTestingConn(true);
    setConnResult(null);
    try {
      const res = await fetch("/api/admin/ai-ocr", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "test_connection" }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        result?: TestResult;
        circuits?: { openrouter: CircuitInfo; gemini: CircuitInfo; ollama: CircuitInfo };
        error?: string;
      };
      if (json.circuits) setCircuits(json.circuits);
      if (json.result) setConnResult(json.result);
      else setConnResult({ ok: false, message: json.error ?? "连通性测试异常", latencyMs: 0 });
    } finally {
      setTestingConn(false);
    }
  };

  const resetCircuit = async () => {
    const res = await fetch("/api/admin/ai-ocr", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "reset_circuit" }),
    });
    const json = (await res.json()) as {
      ok?: boolean;
      message?: string;
      circuits?: { openrouter: CircuitInfo; gemini: CircuitInfo; ollama: CircuitInfo };
    };
    if (json.circuits) setCircuits(json.circuits);
    setToast({ kind: "ok", text: json.message ?? "已重置熔断状态" });
  };

  const fetchOllamaModels = async () => {
    setFetchingOllamaModels(true);
    setOllamaProbeMsg(null);
    try {
      const res = await fetch("/api/admin/ai-ocr", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "list_ollama_models",
          baseUrl: drafts.OLLAMA_BASE_URL || undefined,
        }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        models?: OllamaModelOption[];
        baseUrl?: string;
        error?: string;
      };
      if (!res.ok || !json.ok) {
        setOllamaModels([]);
        setOllamaProbeMsg(json.error ?? "拉取 Ollama 模型列表失败");
        return;
      }
      const list = json.models ?? [];
      setOllamaModels(list);
      setOllamaProbeMsg(
        list.length > 0
          ? `已从 ${json.baseUrl} 拉取 ${list.length} 个本地模型，点击下方标签即可选用`
          : `Ollama 服务已连通 (${json.baseUrl})，当前暂无已安装模型（请先执行 ollama pull qwen2.5vl:7b）`,
      );
    } finally {
      setFetchingOllamaModels(false);
    }
  };

  const runSandbox = async (targetPage = 1, targetPageSize = sandboxPageSize) => {
    const hasImages = Boolean(frontPreview || backPreview);
    const hasLookupHints = Boolean(hintSet.trim() || hintNumber.trim());
    if (!hasImages && !hasLookupHints) {
      setToast({ kind: "err", text: "请上传卡图，或填写系列 / 编号进行无图直查" });
      return;
    }
    setSandboxPage(targetPage);
    setSandboxPageSize(targetPageSize);
    setRunningSandbox(true);
    if (targetPage === 1) setSandboxRes(null);
    setToast(null);
    try {
      const overrides = useDraftOverrides
        ? {
            primaryProvider: drafts.OCR_PRIMARY_PROVIDER || undefined,
            openRouterBaseUrl: drafts.OPENROUTER_BASE_URL || undefined,
            openRouterModel: drafts.OPENROUTER_VISION_MODEL || undefined,
            openRouterFallbackModels: drafts.OPENROUTER_FALLBACK_MODELS || undefined,
            geminiModel: drafts.GEMINI_VISION_MODEL || undefined,
            ollamaBaseUrl: drafts.OLLAMA_BASE_URL || undefined,
            ollamaModel: drafts.OLLAMA_VISION_MODEL || undefined,
            ollamaKeepAlive: drafts.OLLAMA_KEEP_ALIVE || undefined,
            temperature: Number.isFinite(Number(drafts.OCR_TEMPERATURE)) ? Number(drafts.OCR_TEMPERATURE) : undefined,
            maxTokens: Number.isFinite(Number(drafts.OCR_MAX_TOKENS)) ? Number(drafts.OCR_MAX_TOKENS) : undefined,
            timeoutMs: Number.isFinite(Number(drafts.OCR_TIMEOUT_MS)) ? Number(drafts.OCR_TIMEOUT_MS) : undefined,
            minCatalogConfidence: Number.isFinite(Number(drafts.OCR_MIN_CATALOG_CONFIDENCE))
              ? Number(drafts.OCR_MIN_CATALOG_CONFIDENCE)
              : undefined,
            systemPrompt: drafts.OCR_SYSTEM_PROMPT,
            extraRules: drafts.OCR_EXTRA_RULES,
            userPrompt: drafts.OCR_USER_PROMPT,
          }
        : undefined;

      const res = await fetch("/api/admin/ai-ocr", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "sandbox_test",
          frontImage: frontPreview || undefined,
          backImage: backPreview || undefined,
          hints: {
            cardSet: hintSet.trim() || undefined,
            cardNumber: hintNumber.trim() || undefined,
            cardCategory: hintCategory || undefined,
            language: hintLanguage || undefined,
          },
          page: targetPage,
          pageSize: targetPageSize,
          overrides,
        }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        result?: SandboxResult;
        circuits?: { openrouter: CircuitInfo; gemini: CircuitInfo; ollama: CircuitInfo };
        error?: string;
      };
      if (json.circuits) setCircuits(json.circuits);
      if (!res.ok || !json.ok || !json.result) {
        setToast({ kind: "err", text: json.error ?? "沙盒试跑失败" });
        return;
      }
      setSandboxRes(json.result);
    } finally {
      setRunningSandbox(false);
    }
  };

  const renderedPromptPreview = useMemo(() => {
    const base = (drafts.OCR_SYSTEM_PROMPT ?? "").trim() || defaults?.systemPrompt || "";
    const sampleHints = '\nUser-provided hints (verify against the image, do not blindly trust if contradicting the card): cardSet="SV2a", cardNumber="205/165".';
    let out = base.includes("{{hints}}") ? base.replace(/\{\{hints\}\}/g, sampleHints) : `${base}${sampleHints}`;
    const extra = (drafts.OCR_EXTRA_RULES ?? "").trim();
    if (extra) {
      out = `${out}\n\nAdditional operational rules:\n${extra}`;
    }
    return out;
  }, [defaults?.systemPrompt, drafts.OCR_EXTRA_RULES, drafts.OCR_SYSTEM_PROMPT]);

  const openRouterConfigured = Boolean(itemByKey.get("OPENROUTER_API_KEY")?.configured);
  const geminiConfigured = Boolean(itemByKey.get("GEMINI_API_KEY")?.configured);
  const ollamaModelConfigured = Boolean((itemByKey.get("OLLAMA_VISION_MODEL")?.value ?? "").trim());
  const customPromptActive = Boolean(
    itemByKey.get("OCR_SYSTEM_PROMPT")?.configured || itemByKey.get("OCR_EXTRA_RULES")?.configured,
  );
  const effectiveSystemDraft = drafts.OCR_SYSTEM_PROMPT ?? "";
  const approxTokens = Math.ceil((renderedPromptPreview.length || 0) / 3.6);

  return (
    <div className="mx-auto max-w-7xl space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-semibold">
            <Sparkles className="h-5 w-5 text-[var(--accent-primary)]" />
            AI 识卡配置与提示词维护
          </h1>
          <p className="mt-0.5 text-xs text-[var(--text-muted)]">
            统一治理卡库识卡接口 <code>POST /api/v1/ocr/recognize</code> 的视觉模型路由、加密密钥、推理参数与提示词模板；保存后实时热生效
          </p>
        </div>
        <div className="flex items-center gap-2 text-xs">
          <Link
            href="/ocr"
            className="rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-1.5 font-medium hover:bg-[var(--bg-subtle)]"
          >
            OCR 审核纠偏 →
          </Link>
          <button
            type="button"
            onClick={() => void load()}
            className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-1.5 font-medium hover:bg-[var(--bg-subtle)]"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} /> 刷新
          </button>
        </div>
      </div>

      {/* Live Status Strip */}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-5">
        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 text-xs">
          <div className="text-[11px] text-[var(--text-muted)]">OpenRouter / 兼容网关</div>
          <div className="mt-1 flex items-center justify-between">
            <span className={`font-semibold ${openRouterConfigured ? "text-emerald-600 dark:text-emerald-400" : "text-amber-600 dark:text-amber-400"}`}>
              {openRouterConfigured ? "密钥已托管" : "未配置密钥"}
            </span>
            <span className={`rounded px-1.5 py-0.5 font-mono text-[10px] ${circuits?.openrouter.open ? "bg-rose-500/15 text-rose-600" : "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"}`}>
              {circuits?.openrouter.open ? "熔断冷却中" : "通道正常"}
            </span>
          </div>
          {circuits?.openrouter.open && (
            <div className="mt-1 truncate text-[10px] text-rose-600" title={circuits.openrouter.reason ?? ""}>
              {circuits.openrouter.reason}
            </div>
          )}
        </div>

        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 text-xs">
          <div className="text-[11px] text-[var(--text-muted)]">Google Gemini Direct</div>
          <div className="mt-1 flex items-center justify-between">
            <span className={`font-semibold ${geminiConfigured ? "text-emerald-600 dark:text-emerald-400" : "text-amber-600 dark:text-amber-400"}`}>
              {geminiConfigured ? "密钥已托管" : "未配置密钥"}
            </span>
            <span className={`rounded px-1.5 py-0.5 font-mono text-[10px] ${circuits?.gemini.open ? "bg-rose-500/15 text-rose-600" : "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"}`}>
              {circuits?.gemini.open ? "熔断冷却中" : "通道正常"}
            </span>
          </div>
          {circuits?.gemini.open && (
            <div className="mt-1 truncate text-[10px] text-rose-600" title={circuits.gemini.reason ?? ""}>
              {circuits.gemini.reason}
            </div>
          )}
        </div>

        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 text-xs">
          <div className="text-[11px] text-[var(--text-muted)]">Ollama 本地 / 内网</div>
          <div className="mt-1 flex items-center justify-between">
            <span className={`truncate font-semibold ${ollamaModelConfigured ? "text-emerald-600 dark:text-emerald-400" : "text-[var(--text-muted)]"}`}>
              {ollamaModelConfigured ? itemByKey.get("OLLAMA_VISION_MODEL")?.value : "未指定模型"}
            </span>
            <span className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px] ${circuits?.ollama?.open ? "bg-rose-500/15 text-rose-600" : "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"}`}>
              {circuits?.ollama?.open ? "熔断冷却中" : "通道正常"}
            </span>
          </div>
          {circuits?.ollama?.open && (
            <div className="mt-1 truncate text-[10px] text-rose-600" title={circuits.ollama.reason ?? ""}>
              {circuits.ollama.reason}
            </div>
          )}
        </div>

        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 text-xs">
          <div className="text-[11px] text-[var(--text-muted)]">提示词模板状态</div>
          <div className="mt-1 flex items-center justify-between">
            <span className="font-semibold">
              {customPromptActive ? "自定义模板生效中" : "内置默认模板"}
            </span>
            <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-secondary)]">
              ~{approxTokens} tok
            </span>
          </div>
          <div className="mt-1 truncate font-mono text-[10px] text-[var(--text-muted)]">
            策略: {drafts.OCR_PRIMARY_PROVIDER || "openrouter_first"}
          </div>
        </div>

        <div className="flex flex-col justify-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 text-xs">
          <button
            type="button"
            disabled={testingConn}
            onClick={() => void testConnection()}
            className="inline-flex items-center justify-center gap-1.5 rounded-md border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2.5 py-1.5 font-medium hover:bg-[var(--bg-subtle)] disabled:opacity-50"
          >
            <PlugZap className="h-3.5 w-3.5" />
            {testingConn ? "检测中..." : "测试 AI 视觉连通性"}
          </button>
          <button
            type="button"
            onClick={() => void resetCircuit()}
            className="inline-flex items-center justify-center gap-1.5 rounded-md border border-[var(--border-subtle)] px-2.5 py-1 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
          >
            <ShieldAlert className="h-3.5 w-3.5" /> 重置熔断冷却
          </button>
        </div>
      </div>

      {connResult && (
        <div
          className={`flex items-center justify-between rounded-lg border px-3.5 py-2 text-xs ${
            connResult.ok
              ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
              : "border-rose-500/40 bg-rose-500/10 text-rose-700 dark:text-rose-300"
          }`}
        >
          <span className="flex items-center gap-1.5">
            {connResult.ok ? <CheckCircle2 className="h-4 w-4 shrink-0" /> : <XCircle className="h-4 w-4 shrink-0" />}
            <span>{connResult.message}</span>
          </span>
          <span className="font-mono text-[10px] opacity-80">{connResult.latencyMs}ms</span>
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

      {/* Tabs */}
      <div className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-0.5 text-xs">
        <button
          type="button"
          onClick={() => setTab("models")}
          className={`inline-flex items-center gap-1.5 rounded-md px-3.5 py-1.5 font-medium ${tab === "models" ? "bg-[var(--accent-primary)] text-white" : "text-[var(--text-secondary)]"}`}
        >
          <Cpu className="h-3.5 w-3.5" /> 模型与路由配置
        </button>
        <button
          type="button"
          onClick={() => setTab("prompts")}
          className={`inline-flex items-center gap-1.5 rounded-md px-3.5 py-1.5 font-medium ${tab === "prompts" ? "bg-[var(--accent-primary)] text-white" : "text-[var(--text-secondary)]"}`}
        >
          <FileText className="h-3.5 w-3.5" /> 提示词维护与历史
        </button>
        <button
          type="button"
          onClick={() => setTab("sandbox")}
          className={`inline-flex items-center gap-1.5 rounded-md px-3.5 py-1.5 font-medium ${tab === "sandbox" ? "bg-[var(--accent-primary)] text-white" : "text-[var(--text-secondary)]"}`}
        >
          <FlaskConical className="h-3.5 w-3.5" /> 在线识卡沙盒
        </button>
      </div>

      {/* TAB 1: Models & Routing */}
      {tab === "models" && (
        <div className="space-y-4">
          <section className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
            <div className="flex items-center justify-between border-b border-[var(--border-subtle)] pb-2.5">
              <div>
                <h2 className="text-sm font-semibold">1. 视觉模型路由策略</h2>
                <p className="text-[11px] text-[var(--text-muted)]">决定卡库收到 App 识卡请求时的提供商调用顺序</p>
              </div>
              <button
                type="button"
                disabled={saving}
                onClick={() =>
                  void saveKeys(
                    [
                      "OCR_PRIMARY_PROVIDER",
                      "OPENROUTER_API_KEY",
                      "OPENROUTER_BASE_URL",
                      "OPENROUTER_VISION_MODEL",
                      "OPENROUTER_FALLBACK_MODELS",
                      "GEMINI_API_KEY",
                      "GEMINI_VISION_MODEL",
                      "OLLAMA_BASE_URL",
                      "OLLAMA_VISION_MODEL",
                      "OLLAMA_API_KEY",
                      "OLLAMA_KEEP_ALIVE",
                      "OCR_TEMPERATURE",
                      "OCR_MAX_TOKENS",
                      "OCR_TIMEOUT_MS",
                      "OCR_COOLDOWN_MINUTES",
                      "OCR_MIN_CATALOG_CONFIDENCE",
                    ],
                    "已加密保存 AI 模型与路由配置",
                  )
                }
                className="inline-flex items-center gap-1.5 rounded-md bg-[var(--accent-primary)] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[var(--accent-primary-hover)] disabled:opacity-50"
              >
                <Save className="h-3.5 w-3.5" /> {saving ? "保存中..." : "保存配置并热生效"}
              </button>
            </div>

            <div className="mt-3 grid grid-cols-1 gap-2.5 md:grid-cols-2 lg:grid-cols-3">
              {PROVIDER_OPTIONS.map((opt) => {
                const selected = (drafts.OCR_PRIMARY_PROVIDER || "openrouter_first") === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => setDrafts((d) => ({ ...d, OCR_PRIMARY_PROVIDER: opt.value }))}
                    className={`rounded-lg border p-3 text-left text-xs transition ${
                      selected
                        ? "border-[var(--accent-primary)] bg-[var(--accent-soft)]"
                        : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-subtle)]"
                    }`}
                  >
                    <div className="font-semibold">{opt.title}</div>
                    <div className="mt-1 text-[11px] leading-relaxed text-[var(--text-muted)]">{opt.desc}</div>
                  </button>
                );
              })}
            </div>
          </section>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {/* OpenRouter Card */}
            <section className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 text-xs">
              <div className="flex items-center justify-between border-b border-[var(--border-subtle)] pb-2">
                <div>
                  <h2 className="text-sm font-semibold">2A. OpenRouter / OpenAI 兼容视觉网关</h2>
                  <p className="text-[11px] text-[var(--text-muted)]">支持 OpenRouter 或任意 OpenAI Chat Completions 视觉中转端点</p>
                </div>
                <ShieldCheck className="h-4 w-4 text-emerald-600" />
              </div>

              {(["OPENROUTER_API_KEY", "OPENROUTER_BASE_URL", "OPENROUTER_VISION_MODEL"] as const).map((key) => {
                const it = itemByKey.get(key);
                if (!it) return null;
                const isRevealed = Boolean(revealed[key]);
                return (
                  <div key={key} className="space-y-1">
                    <div className="flex items-center justify-between">
                      <label className="font-medium">{it.label}</label>
                      <div className="flex items-center gap-1.5">
                        <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-muted)]">
                          {it.source === "db" ? "页面托管" : it.source === "env" ? ".env.local" : "默认/未配"}
                        </span>
                        {it.source === "db" && (
                          <button
                            type="button"
                            onClick={() => void clearSettingKey(key, it.label)}
                            title="清除页面覆盖"
                            className="rounded p-0.5 text-[var(--text-muted)] hover:text-rose-600"
                          >
                            <RotateCcw className="h-3 w-3" />
                          </button>
                        )}
                      </div>
                    </div>
                    <div className="relative">
                      <input
                        type={it.isSecret && !isRevealed ? "password" : "text"}
                        autoComplete="off"
                        value={drafts[key] ?? ""}
                        onChange={(e) => setDrafts((d) => ({ ...d, [key]: e.target.value }))}
                        placeholder={
                          it.isSecret && it.hint ? `当前已生效：${it.hint}（留空保持不变）` : it.placeholder
                        }
                        className="w-full rounded-md border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2.5 py-1.5 pr-8 font-mono text-[11px]"
                      />
                      {it.isSecret && (
                        <button
                          type="button"
                          onClick={() => setRevealed((r) => ({ ...r, [key]: !r[key] }))}
                          className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--text-muted)]"
                        >
                          {isRevealed ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                        </button>
                      )}
                    </div>
                    <p className="text-[10.5px] text-[var(--text-muted)]">{it.description}</p>
                  </div>
                );
              })}

              <div className="space-y-1">
                <label className="font-medium">OpenRouter 降级模型链（逗号或换行分隔）</label>
                <textarea
                  rows={3}
                  value={drafts.OPENROUTER_FALLBACK_MODELS ?? ""}
                  onChange={(e) => setDrafts((d) => ({ ...d, OPENROUTER_FALLBACK_MODELS: e.target.value }))}
                  placeholder={defaults?.openRouterFallbackModels}
                  className="w-full rounded-md border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2.5 py-1.5 font-mono text-[11px]"
                />
                <p className="text-[10.5px] text-[var(--text-muted)]">
                  当主视觉模型超时或返回空结果时，依次尝试以下模型（已自动屏蔽退役占位模型）
                </p>
              </div>
            </section>

            {/* Gemini + Inference Guard Card */}
            <section className="space-y-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 text-xs">
              <div className="space-y-3">
                <div className="border-b border-[var(--border-subtle)] pb-2">
                  <h2 className="text-sm font-semibold">2B. Google Gemini 直连（Structured Output）</h2>
                  <p className="text-[11px] text-[var(--text-muted)]">强制走 Gemini JSON Schema 结构化输出，字段稳定性极高</p>
                </div>

                {(["GEMINI_API_KEY", "GEMINI_VISION_MODEL"] as const).map((key) => {
                  const it = itemByKey.get(key);
                  if (!it) return null;
                  const isRevealed = Boolean(revealed[key]);
                  return (
                    <div key={key} className="space-y-1">
                      <div className="flex items-center justify-between">
                        <label className="font-medium">{it.label}</label>
                        <div className="flex items-center gap-1.5">
                          <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-muted)]">
                            {it.source === "db" ? "页面托管" : it.source === "env" ? ".env.local" : "默认/未配"}
                          </span>
                          {it.source === "db" && (
                            <button
                              type="button"
                              onClick={() => void clearSettingKey(key, it.label)}
                              title="清除页面覆盖"
                              className="rounded p-0.5 text-[var(--text-muted)] hover:text-rose-600"
                            >
                              <RotateCcw className="h-3 w-3" />
                            </button>
                          )}
                        </div>
                      </div>
                      <div className="relative">
                        <input
                          type={it.isSecret && !isRevealed ? "password" : "text"}
                          autoComplete="off"
                          value={drafts[key] ?? ""}
                          onChange={(e) => setDrafts((d) => ({ ...d, [key]: e.target.value }))}
                          placeholder={
                            it.isSecret && it.hint ? `当前已生效：${it.hint}（留空保持不变）` : it.placeholder
                          }
                          className="w-full rounded-md border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2.5 py-1.5 pr-8 font-mono text-[11px]"
                        />
                        {it.isSecret && (
                          <button
                            type="button"
                            onClick={() => setRevealed((r) => ({ ...r, [key]: !r[key] }))}
                            className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--text-muted)]"
                          >
                            {isRevealed ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="space-y-2.5 border-t border-[var(--border-subtle)] pt-3">
                <h2 className="text-sm font-semibold">3. 推理参数与熔断守卫</h2>
                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                  {[
                    { key: "OCR_TEMPERATURE", label: "Temperature (0~1)", step: "0.05" },
                    { key: "OCR_MAX_TOKENS", label: "Max Tokens", step: "10" },
                    { key: "OCR_TIMEOUT_MS", label: "单次超时 (ms)", step: "1000" },
                    { key: "OCR_COOLDOWN_MINUTES", label: "熔断冷却 (分钟)", step: "1" },
                    { key: "OCR_MIN_CATALOG_CONFIDENCE", label: "补全置信度阈值", step: "0.05" },
                  ].map((field) => (
                    <div key={field.key} className="space-y-1">
                      <label className="text-[11px] font-medium text-[var(--text-secondary)]">{field.label}</label>
                      <input
                        type="number"
                        step={field.step}
                        value={drafts[field.key] ?? ""}
                        onChange={(e) => setDrafts((d) => ({ ...d, [field.key]: e.target.value }))}
                        className="w-full rounded-md border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2 py-1 font-mono text-[11px]"
                      />
                    </div>
                  ))}
                </div>
              </div>
            </section>
          </div>

          {/* 2C. Ollama Local / LAN Vision Card */}
          <section className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-2.5">
              <div>
                <h2 className="text-sm font-semibold">2C. Ollama 本地 / 内网视觉模型（原生 /api/chat）</h2>
                <p className="text-[11px] text-[var(--text-muted)]">
                  直连本机或局域网 Ollama 服务（零外网 Token 费用），支持 <code>qwen2.5vl</code> / <code>qwen3-vl</code> / <code>llama3.2-vision</code> / <code>minicpm-v</code> 等多模态视觉模型
                </p>
              </div>
              <button
                type="button"
                disabled={fetchingOllamaModels}
                onClick={() => void fetchOllamaModels()}
                className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-3 py-1.5 font-medium hover:bg-[var(--bg-subtle)] disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${fetchingOllamaModels ? "animate-spin" : ""}`} />
                {fetchingOllamaModels ? "探测中..." : "拉取 Ollama 已安装模型"}
              </button>
            </div>

            {ollamaProbeMsg && (
              <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-[11px] text-[var(--text-secondary)]">
                {ollamaProbeMsg}
              </div>
            )}

            {ollamaModels.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {ollamaModels.map((m) => {
                  const active = (drafts.OLLAMA_VISION_MODEL ?? "").trim() === m.name;
                  return (
                    <button
                      key={m.name}
                      type="button"
                      onClick={() => setDrafts((d) => ({ ...d, OLLAMA_VISION_MODEL: m.name }))}
                      className={`rounded-md border px-2.5 py-1 font-mono text-[11px] transition ${
                        active
                          ? "border-[var(--accent-primary)] bg-[var(--accent-primary)] text-white"
                          : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-subtle)]"
                      }`}
                    >
                      {m.name}
                      {m.parameterSize ? ` · ${m.parameterSize}` : ""}
                      {m.sizeMb > 0 ? ` (${(m.sizeMb / 1024).toFixed(1)}GB)` : ""}
                    </button>
                  );
                })}
              </div>
            )}

            <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-4">
              {(["OLLAMA_BASE_URL", "OLLAMA_VISION_MODEL", "OLLAMA_KEEP_ALIVE", "OLLAMA_API_KEY"] as const).map((key) => {
                const it = itemByKey.get(key);
                if (!it) return null;
                const isRevealed = Boolean(revealed[key]);
                return (
                  <div key={key} className="space-y-1">
                    <div className="flex items-center justify-between">
                      <label className="font-medium">{it.label}</label>
                      <div className="flex items-center gap-1">
                        <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-muted)]">
                          {it.source === "db" ? "页面托管" : it.source === "env" ? ".env.local" : "默认/未配"}
                        </span>
                        {it.source === "db" && (
                          <button
                            type="button"
                            onClick={() => void clearSettingKey(key, it.label)}
                            title="清除页面覆盖"
                            className="rounded p-0.5 text-[var(--text-muted)] hover:text-rose-600"
                          >
                            <RotateCcw className="h-3 w-3" />
                          </button>
                        )}
                      </div>
                    </div>
                    <div className="relative">
                      <input
                        type={it.isSecret && !isRevealed ? "password" : "text"}
                        autoComplete="off"
                        value={drafts[key] ?? ""}
                        onChange={(e) => setDrafts((d) => ({ ...d, [key]: e.target.value }))}
                        placeholder={
                          it.isSecret && it.hint ? `当前已生效：${it.hint}（留空保持不变）` : it.placeholder
                        }
                        className="w-full rounded-md border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2.5 py-1.5 pr-8 font-mono text-[11px]"
                      />
                      {it.isSecret && (
                        <button
                          type="button"
                          onClick={() => setRevealed((r) => ({ ...r, [key]: !r[key] }))}
                          className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--text-muted)]"
                        >
                          {isRevealed ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                        </button>
                      )}
                    </div>
                    <p className="text-[10px] leading-snug text-[var(--text-muted)]">{it.description}</p>
                  </div>
                );
              })}
            </div>
          </section>
        </div>
      )}

      {/* TAB 2: Prompt Engineering & Audit History */}
      {tab === "prompts" && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
            {/* Editor column */}
            <section className="space-y-3.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 text-xs lg:col-span-7">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-2.5">
                <div>
                  <h2 className="text-sm font-semibold">识卡提示词模板维护</h2>
                  <p className="text-[11px] text-[var(--text-muted)]">
                    支持 <code>{"{{hints}}"}</code> 占位符自动注入用户传入的系列/卡号提示；留空系统模板即回退内置默认规则
                  </p>
                </div>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() =>
                    void saveKeys(
                      ["OCR_SYSTEM_PROMPT", "OCR_EXTRA_RULES", "OCR_USER_PROMPT"],
                      "已保存识卡提示词模板",
                    )
                  }
                  className="inline-flex items-center gap-1.5 rounded-md bg-[var(--accent-primary)] px-3.5 py-1.5 font-medium text-white hover:bg-[var(--accent-primary-hover)] disabled:opacity-50"
                >
                  <Save className="h-3.5 w-3.5" /> {saving ? "保存中..." : "保存提示词并热生效"}
                </button>
              </div>

              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="font-semibold">
                    系统提示词模板 (<code>OCR_SYSTEM_PROMPT</code>)
                  </label>
                  <div className="flex items-center gap-1.5">
                    <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[10px]">
                      {effectiveSystemDraft.trim() ? `自定义 · ${effectiveSystemDraft.length} 字符` : "当前留空（使用内置默认）"}
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        setDrafts((d) => ({ ...d, OCR_SYSTEM_PROMPT: defaults?.systemPrompt ?? "" }))
                      }
                      className="rounded border border-[var(--border-strong)] px-2 py-0.5 text-[10.5px] hover:bg-[var(--bg-subtle)]"
                    >
                      载入内置默认模板编辑
                    </button>
                    <button
                      type="button"
                      onClick={() => setDrafts((d) => ({ ...d, OCR_SYSTEM_PROMPT: "" }))}
                      className="rounded border border-[var(--border-subtle)] px-2 py-0.5 text-[10.5px] text-[var(--text-muted)] hover:bg-[var(--bg-subtle)]"
                    >
                      清空恢复默认
                    </button>
                  </div>
                </div>
                <textarea
                  rows={12}
                  value={effectiveSystemDraft}
                  onChange={(e) => setDrafts((d) => ({ ...d, OCR_SYSTEM_PROMPT: e.target.value }))}
                  placeholder={defaults?.systemPrompt ?? "留空使用内置默认系统提示词"}
                  className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] p-2.5 font-mono text-[11px] leading-relaxed"
                />
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="font-semibold">
                    业务补充热修规则 (<code>OCR_EXTRA_RULES</code>)
                  </label>
                  <span className="text-[10.5px] text-[var(--text-muted)]">附加在系统提示词末尾，适合新系列/特例防误判</span>
                </div>
                <textarea
                  rows={4}
                  value={drafts.OCR_EXTRA_RULES ?? ""}
                  onChange={(e) => setDrafts((d) => ({ ...d, OCR_EXTRA_RULES: e.target.value }))}
                  placeholder="例如：6. 若卡面右下角含 SV9a 标记且为日文假名，优先识别为 SV9a 熱風のアリーナ。"
                  className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] p-2.5 font-mono text-[11px] leading-relaxed"
                />
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label className="font-semibold">
                    用户消息指令 (<code>OCR_USER_PROMPT</code>)
                  </label>
                  <button
                    type="button"
                    onClick={() =>
                      setDrafts((d) => ({ ...d, OCR_USER_PROMPT: defaults?.userPrompt ?? "" }))
                    }
                    className="text-[10.5px] text-[var(--accent-primary)] hover:underline"
                  >
                    恢复默认
                  </button>
                </div>
                <input
                  type="text"
                  value={drafts.OCR_USER_PROMPT ?? ""}
                  onChange={(e) => setDrafts((d) => ({ ...d, OCR_USER_PROMPT: e.target.value }))}
                  placeholder={defaults?.userPrompt}
                  className="w-full rounded-md border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2.5 py-1.5 font-mono text-[11px]"
                />
              </div>
            </section>

            {/* Live Preview column */}
            <section className="flex flex-col space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 text-xs lg:col-span-5">
              <div className="flex items-center justify-between border-b border-[var(--border-subtle)] pb-2">
                <div>
                  <h2 className="text-sm font-semibold">最终下发 Prompt 实时预览</h2>
                  <p className="text-[11px] text-[var(--text-muted)]">模拟注入示例 hints (SV2a 205/165) 后的实际系统提示词</p>
                </div>
                <span className="rounded bg-[var(--bg-subtle)] px-2 py-0.5 font-mono text-[10px]">
                  {renderedPromptPreview.length} chars · ~{approxTokens} tok
                </span>
              </div>

              <pre className="max-h-[420px] flex-1 overflow-auto whitespace-pre-wrap rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 font-mono text-[11px] leading-relaxed text-[var(--text-secondary)]">
                {renderedPromptPreview}
              </pre>

              <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5 text-[11px] text-[var(--text-muted)]">
                <strong>JSON 输出契约提醒：</strong>后端 <code>parseStructuredModelJson</code> 依赖{" "}
                <code>status / confidence / identity / candidates / uncertainFields / labelCardMismatch</code>{" "}
                字段名；自定义提示词时请保留该 JSON 结构定义。
              </div>
            </section>
          </div>

          {/* Audit History */}
          <section className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 text-xs">
            <div className="mb-2.5 flex items-center gap-1.5 border-b border-[var(--border-subtle)] pb-2">
              <History className="h-4 w-4 text-[var(--accent-primary)]" />
              <h2 className="text-sm font-semibold">AI 配置与提示词最近变更历史（审计账本）</h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[11px] text-[var(--text-muted)]">
                  <tr>
                    <th className="px-2.5 py-1.5">变更时间</th>
                    <th className="px-2.5 py-1.5">操作人</th>
                    <th className="px-2.5 py-1.5">变更字段</th>
                    <th className="px-2.5 py-1.5">说明</th>
                    <th className="px-2.5 py-1.5 text-right">快照回填</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {history.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="p-4 text-center text-[var(--text-muted)]">
                        暂无 AI 配置或提示词变更记录
                      </td>
                    </tr>
                  ) : (
                    history.map((row) => {
                      const snap = row.after_json ?? {};
                      const hasPromptSnap =
                        typeof snap.OCR_SYSTEM_PROMPT === "string" || typeof snap.OCR_EXTRA_RULES === "string";
                      return (
                        <tr key={row.log_id}>
                          <td className="px-2.5 py-1.5 font-mono text-[11px]">{row.created_at.slice(0, 19)}</td>
                          <td className="px-2.5 py-1.5">{row.actor}</td>
                          <td className="px-2.5 py-1.5 font-mono text-[10.5px]">
                            {(row.changed_fields ?? []).join(", ") || "—"}
                          </td>
                          <td className="px-2.5 py-1.5 text-[11px] text-[var(--text-muted)]">{row.note ?? "—"}</td>
                          <td className="px-2.5 py-1.5 text-right">
                            {hasPromptSnap ? (
                              <button
                                type="button"
                                onClick={() => {
                                  setDrafts((d) => ({
                                    ...d,
                                    ...(typeof snap.OCR_SYSTEM_PROMPT === "string" && snap.OCR_SYSTEM_PROMPT !== "<CLEARED>"
                                      ? { OCR_SYSTEM_PROMPT: snap.OCR_SYSTEM_PROMPT }
                                      : {}),
                                    ...(typeof snap.OCR_EXTRA_RULES === "string" && snap.OCR_EXTRA_RULES !== "<CLEARED>"
                                      ? { OCR_EXTRA_RULES: snap.OCR_EXTRA_RULES }
                                      : {}),
                                    ...(typeof snap.OCR_USER_PROMPT === "string" && snap.OCR_USER_PROMPT !== "<CLEARED>"
                                      ? { OCR_USER_PROMPT: snap.OCR_USER_PROMPT }
                                      : {}),
                                  }));
                                  setToast({ kind: "ok", text: "已将该历史快照载入编辑器（尚未保存，核对后点击保存生效）" });
                                }}
                                className="rounded border border-[var(--border-strong)] px-2 py-0.5 text-[11px] hover:bg-[var(--bg-subtle)]"
                              >
                                载入提示词
                              </button>
                            ) : (
                              <span className="text-[10px] text-[var(--text-muted)]">—</span>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}

      {/* TAB 3: Online OCR Sandbox */}
      {tab === "sandbox" && (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          <section className="space-y-3.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 text-xs lg:col-span-5">
            <div className="border-b border-[var(--border-subtle)] pb-2">
              <h2 className="text-sm font-semibold">上传卡图或无图条件在线试跑</h2>
              <p className="text-[11px] text-[var(--text-muted)]">
                支持传图走 AI 视觉推理，或<strong>不传图直接按「系列 / 编号 / 系列+编号」直查 PG18 主卡库</strong>；试跑记录写入 <code>admin-sandbox</code> 账本
              </p>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <label className="flex cursor-pointer flex-col items-center justify-center rounded-lg border border-dashed border-[var(--border-strong)] bg-[var(--bg-canvas)] p-3 text-center hover:bg-[var(--bg-subtle)]">
                {frontPreview ? (
                  <img src={frontPreview} alt="正面卡图" className="h-44 w-full rounded object-contain" />
                ) : (
                  <div className="py-10 text-[var(--text-muted)]">
                    <Upload className="mx-auto mb-1.5 h-5 w-5" />
                    <div className="font-medium">上传正面卡图</div>
                    <div className="mt-0.5 text-[10px]">JPG / PNG / WebP</div>
                  </div>
                )}
                <input
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={async (e) => {
                    const f = e.target.files?.[0];
                    if (!f) return;
                    try {
                      setFrontPreview(await compressFileToDataUrl(f));
                    } catch (err) {
                      setToast({ kind: "err", text: err instanceof Error ? err.message : "图片读取失败" });
                    }
                  }}
                />
              </label>

              <label className="flex cursor-pointer flex-col items-center justify-center rounded-lg border border-dashed border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 text-center hover:bg-[var(--bg-subtle)]">
                {backPreview ? (
                  <img src={backPreview} alt="背面卡图" className="h-44 w-full rounded object-contain" />
                ) : (
                  <div className="py-10 text-[var(--text-muted)]">
                    <Upload className="mx-auto mb-1.5 h-5 w-5 opacity-60" />
                    <div className="font-medium">上传背面（可选）</div>
                    <div className="mt-0.5 text-[10px]">裸卡/评级壳背面</div>
                  </div>
                )}
                <input
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={async (e) => {
                    const f = e.target.files?.[0];
                    if (!f) return;
                    try {
                      setBackPreview(await compressFileToDataUrl(f));
                    } catch (err) {
                      setToast({ kind: "err", text: err instanceof Error ? err.message : "图片读取失败" });
                    }
                  }}
                />
              </label>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="text-[11px] font-medium text-[var(--text-secondary)]">系列（无图直查 / 视觉 Hint）</label>
                <input
                  value={hintSet}
                  onChange={(e) => setHintSet(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void runSandbox();
                  }}
                  placeholder="例如 SV2a / m2a / OP-05"
                  className="mt-1 w-full rounded-md border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2.5 py-1.5 font-mono text-[11px]"
                />
              </div>
              <div>
                <label className="text-[11px] font-medium text-[var(--text-secondary)]">编号（无图直查 / 视觉 Hint）</label>
                <input
                  value={hintNumber}
                  onChange={(e) => setHintNumber(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void runSandbox();
                  }}
                  placeholder="例如 205/165 / 246 / OP05-119"
                  className="mt-1 w-full rounded-md border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2.5 py-1.5 font-mono text-[11px]"
                />
              </div>
              <div>
                <label className="text-[11px] font-medium text-[var(--text-secondary)]">品牌限定（可选）</label>
                <select
                  value={hintCategory}
                  onChange={(e) => setHintCategory(e.target.value)}
                  className="mt-1 w-full rounded-md border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2 py-1.5 text-[11px]"
                >
                  <option value="">全部品牌</option>
                  <option value="寶可夢">寶可夢 (PTCG)</option>
                  <option value="海賊王">海賊王 (OPCG)</option>
                  <option value="遊戲王">遊戲王 (YGO)</option>
                  <option value="迪士尼洛卡納">迪士尼洛卡納 (LOR)</option>
                  <option value="符文戰場">符文戰場 (RFB)</option>
                  <option value="魔法風雲會">魔法風雲會 (MTG)</option>
                  <option value="黑白雙翼">黑白雙翼 (WS)</option>
                  <option value="Union Arena">Union Arena (UA)</option>
                </select>
              </div>
              <div>
                <label className="text-[11px] font-medium text-[var(--text-secondary)]">语系限定（可选）</label>
                <select
                  value={hintLanguage}
                  onChange={(e) => setHintLanguage(e.target.value)}
                  className="mt-1 w-full rounded-md border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2 py-1.5 text-[11px]"
                >
                  <option value="">全部语系</option>
                  <option value="日文">日文 (JP)</option>
                  <option value="英文">英文 (EN)</option>
                  <option value="繁體中文">繁體中文 (TC)</option>
                  <option value="簡體中文">簡體中文 (SC)</option>
                </select>
              </div>
            </div>

            <label className="flex items-center gap-2 text-[11px]">
              <input
                type="checkbox"
                checked={useDraftOverrides}
                onChange={(e) => setUseDraftOverrides(e.target.checked)}
              />
              使用当前页面未保存的草稿模型参数与提示词试跑（不影响线上 App 流量）
            </label>

            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={runningSandbox || (!frontPreview && !backPreview && !hintSet.trim() && !hintNumber.trim())}
                onClick={() => void runSandbox()}
                className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-md bg-[var(--accent-primary)] px-4 py-2 font-medium text-white hover:bg-[var(--accent-primary-hover)] disabled:opacity-50"
              >
                <FlaskConical className="h-4 w-4" />
                {runningSandbox
                  ? frontPreview || backPreview
                    ? "识卡推理与真库对齐中..."
                    : "无图直查 PG18 主卡库中..."
                  : frontPreview || backPreview
                    ? "立即运行在线识卡"
                    : "无图直查主卡库（系列 / 编号）"}
              </button>
              {(frontPreview || backPreview || hintSet || hintNumber || hintCategory || hintLanguage) && (
                <button
                  type="button"
                  onClick={() => {
                    setFrontPreview("");
                    setBackPreview("");
                    setHintSet("");
                    setHintNumber("");
                    setHintCategory("");
                    setHintLanguage("");
                    setSandboxRes(null);
                  }}
                  className="rounded-md border border-[var(--border-strong)] px-3 py-2 text-[11px]"
                >
                  清空
                </button>
              )}
            </div>
          </section>

          <section className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 text-xs lg:col-span-7">
            <div className="border-b border-[var(--border-subtle)] pb-2">
              <h2 className="text-sm font-semibold">识卡与 PG18 真库对齐结果</h2>
              <p className="text-[11px] text-[var(--text-muted)]">展示模型原始输出、真库对齐卡图、耗时与降级诊断</p>
            </div>

            {!sandboxRes ? (
              <div className="py-16 text-center text-[var(--text-muted)]">
                上传卡图并点击「立即运行在线识卡」查看实时识别与真库对齐结果
              </div>
            ) : (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`rounded-full px-2.5 py-0.5 font-mono text-[11px] font-semibold ${
                      sandboxRes.status === "matched"
                        ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                        : sandboxRes.status === "uncertain"
                          ? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                          : "bg-rose-500/15 text-rose-700 dark:text-rose-300"
                    }`}
                  >
                    status: {sandboxRes.status}
                  </span>
                  <span className="rounded bg-[var(--bg-subtle)] px-2 py-0.5 font-mono text-[11px]">
                    model: {sandboxRes.model}
                  </span>
                  <span className="rounded bg-[var(--bg-subtle)] px-2 py-0.5 font-mono text-[11px]">
                    conf: {Number(sandboxRes.confidence ?? 0).toFixed(2)}
                  </span>
                  <span className="rounded bg-[var(--bg-subtle)] px-2 py-0.5 font-mono text-[11px]">
                    {sandboxRes.latencyMs}ms
                  </span>
                </div>

                {sandboxRes.debugReason && (
                  <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2 font-mono text-[11px] text-amber-800 dark:text-amber-200">
                    {sandboxRes.debugReason}
                  </div>
                )}

                {sandboxRes.catalogMatch && (
                  <div className="flex items-start gap-3 rounded-xl border border-emerald-500/35 bg-emerald-500/8 p-3">
                    <div className="h-28 w-20 shrink-0 overflow-hidden rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
                      <CardArtwork
                        src={sandboxRes.catalogMatch.imageUrl}
                        alt={sandboxRes.catalogMatch.cardName}
                        setCode={sandboxRes.catalogMatch.setCode}
                        cardNumber={sandboxRes.catalogMatch.cardNumber}
                        compact
                      />
                    </div>
                    <div className="space-y-1 text-xs">
                      <div className="text-sm font-semibold">{sandboxRes.catalogMatch.cardName}</div>
                      <div className="font-mono text-[11px] text-[var(--text-secondary)]">
                        {sandboxRes.catalogMatch.setLabel} · #{sandboxRes.catalogMatch.cardNumber}
                        {sandboxRes.catalogMatch.rarity ? ` · ${sandboxRes.catalogMatch.rarity}` : ""}
                      </div>
                      <div className="font-mono text-[10.5px] text-[var(--text-muted)]">
                        canonicalId: {sandboxRes.catalogMatch.canonicalId}
                      </div>
                      <div className="font-mono text-[10.5px] text-emerald-700 dark:text-emerald-300">
                        对齐方式：{sandboxRes.catalogMatch.matchReason}
                      </div>
                      {(() => {
                        const mp = sandboxRes.marketPrice;
                        const matchedHkd = mp?.matchedPriceHKD ?? sandboxRes.catalogMatch.referencePriceHKD ?? null;
                        const matchedLabel = mp?.matchedPriceLabel ?? null;
                        const isGradedUnpriced =
                          sandboxRes.status === "matched" &&
                          sandboxRes.identity?.productType === "graded" &&
                          matchedHkd == null;
                        const unpricedGradeTitle =
                          [sandboxRes.identity?.gradingOrg, sandboxRes.identity?.gradingScore]
                            .filter(Boolean)
                            .join(" ") ||
                          matchedLabel ||
                          "该评级";
                        const hasAnyPriceInfo =
                          Boolean(matchedHkd) ||
                          isGradedUnpriced ||
                          Boolean(sandboxRes.catalogMatch.rawPriceHKD) ||
                          Boolean(sandboxRes.catalogMatch.gradedPriceHKD);
                        if (!hasAnyPriceInfo) return null;
                        return (
                          <div className="flex flex-wrap items-center gap-1.5 pt-0.5 font-mono text-[10.5px]">
                            {matchedHkd ? (
                              <span className="rounded bg-emerald-600/15 px-1.5 py-0.5 font-semibold text-emerald-700 dark:text-emerald-300">
                                匹配行情{matchedLabel ? ` (${matchedLabel})` : ""} HK$
                                {Math.round(matchedHkd).toLocaleString("en-US")}
                              </span>
                            ) : isGradedUnpriced ? (
                              <span className="rounded bg-amber-500/15 px-1.5 py-0.5 font-semibold text-amber-700 dark:text-amber-300">
                                暂无 {unpricedGradeTitle} 近期行情
                              </span>
                            ) : null}
                            {sandboxRes.catalogMatch.rawPriceHKD ? (
                              <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[var(--text-secondary)]">
                                RAW HK${Math.round(sandboxRes.catalogMatch.rawPriceHKD).toLocaleString("en-US")}
                              </span>
                            ) : null}
                            {sandboxRes.catalogMatch.gradedPriceHKD ? (
                              <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[var(--text-secondary)]">
                                {sandboxRes.catalogMatch.gradedLabel ?? "PSA 10"} HK$
                                {Math.round(sandboxRes.catalogMatch.gradedPriceHKD).toLocaleString("en-US")}
                              </span>
                            ) : null}
                          </div>
                        );
                      })()}
                    </div>
                  </div>
                )}

                {sandboxRes.candidates && sandboxRes.candidates.length > 0 && (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <div className="font-semibold text-[var(--text-secondary)]">
                        候选列表（总计 {sandboxRes.pagination?.total ?? sandboxRes.candidates.length} 项 · 本页 {sandboxRes.candidates.length} 项）
                      </div>
                      {sandboxRes.pagination && (
                        <span className="font-mono text-[10.5px] text-[var(--text-muted)]">
                          第 {sandboxRes.pagination.page} / {sandboxRes.pagination.totalPages} 页
                        </span>
                      )}
                    </div>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      {sandboxRes.candidates.map((cand, idx) => (
                        <div
                          key={String(cand.canonicalId ?? idx)}
                          className="flex items-center gap-2.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2"
                        >
                          <div className="h-14 w-10 shrink-0 overflow-hidden rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
                            <CardArtwork
                              src={typeof cand.imageUrl === "string" ? cand.imageUrl : null}
                              alt={String(cand.cardName ?? "")}
                              setCode={String(cand.cardSet ?? "").split(/\s+/)[0]}
                              cardNumber={String(cand.cardNumber ?? "")}
                              compact
                            />
                          </div>
                          <div className="min-w-0 flex-1 text-[11px]">
                            <div className="truncate font-semibold">{String(cand.cardName ?? "—")}</div>
                            <div className="truncate font-mono text-[10px] text-[var(--text-secondary)]">
                              {String(cand.cardSet ?? "—")} · #{String(cand.cardNumber ?? "—")}
                              {cand.rarity ? ` · ${String(cand.rarity)}` : ""}
                            </div>
                            <div className="truncate font-mono text-[10px] text-[var(--text-muted)]">
                              {String(cand.language ?? "")} · {String(cand.canonicalId ?? "")}
                            </div>
                            {(typeof cand.referencePriceHKD === "number" || typeof cand.rawPriceHKD === "number" || typeof cand.gradedPriceHKD === "number") && (
                              <div className="mt-0.5 flex flex-wrap gap-1.5 font-mono text-[10px]">
                                {typeof cand.referencePriceHKD === "number" && cand.referencePriceHKD > 0 && (
                                  <span className="font-semibold text-emerald-700 dark:text-emerald-300">
                                    匹配 HK${Math.round(cand.referencePriceHKD).toLocaleString("en-US")}
                                  </span>
                                )}
                                {typeof cand.rawPriceHKD === "number" && cand.rawPriceHKD > 0 && (
                                  <span className="text-[var(--text-secondary)]">
                                    RAW HK${Math.round(cand.rawPriceHKD).toLocaleString("en-US")}
                                  </span>
                                )}
                                {typeof cand.gradedPriceHKD === "number" && cand.gradedPriceHKD > 0 && (
                                  <span className="text-[var(--text-secondary)]">
                                    {typeof cand.gradedLabel === "string" ? cand.gradedLabel : "PSA 10"} HK$
                                    {Math.round(cand.gradedPriceHKD).toLocaleString("en-US")}
                                  </span>
                                )}
                              </div>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                    {sandboxRes.pagination && sandboxRes.pagination.total > sandboxRes.pagination.pageSize && (
                      <PaginationBar
                        page={sandboxPage}
                        pageSize={sandboxPageSize}
                        total={sandboxRes.pagination.total}
                        loading={runningSandbox}
                        onPageChange={(nextPage) => void runSandbox(nextPage, sandboxPageSize)}
                        onPageSizeChange={(nextSize) => void runSandbox(1, nextSize)}
                        pageSizeOptions={[10, 20, 50]}
                      />
                    )}
                  </div>
                )}

                <div>
                  <div className="mb-1 font-semibold text-[var(--text-secondary)]">完整返回 JSON</div>
                  <pre className="max-h-72 overflow-auto rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5 font-mono text-[10.5px] leading-relaxed">
                    {JSON.stringify(
                      { ...sandboxRes, promptPreview: undefined },
                      null,
                      2,
                    )}
                  </pre>
                </div>
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
