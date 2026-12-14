"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import {
  CheckCircle2,
  Cloud,
  Eye,
  EyeOff,
  KeyRound,
  PlugZap,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldCheck,
  XCircle,
} from "lucide-react";

interface SettingItem {
  key: string;
  category: "oss" | "ebay" | "psa" | "catalog_api" | "media_cache" | "ocr_ai";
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

interface TestResult {
  ok: boolean;
  status?: number;
  message: string;
  latencyMs: number;
}

const SETTINGS_OCR_AI_CORE_KEYS = new Set([
  "OPENROUTER_API_KEY",
  "OPENROUTER_VISION_MODEL",
  "GEMINI_API_KEY",
  "GEMINI_VISION_MODEL",
  "OLLAMA_BASE_URL",
  "OLLAMA_VISION_MODEL",
]);

const GROUPS: Array<{
  id: "oss" | "ebay" | "psa" | "catalog_api" | "ocr_ai";
  title: string;
  subtitle: string;
  categories: Array<SettingItem["category"]>;
  testLabel: string;
}> = [
  {
    id: "ocr_ai",
    title: "AI 视觉识卡引擎（OpenRouter / Gemini / Ollama）",
    subtitle: "为 App 与卡库统一提供 `/api/v1/ocr/recognize` 视觉识卡与 PG18 真库对齐能力；保存后立即热生效且自动记录 OCR 审核日志",
    categories: ["ocr_ai"],
    testLabel: "测试 AI 视觉模型连通性",
  },
  {
    id: "oss",
    title: "阿里云 OSS 对象存储（V4 签名私有桶）",
    subtitle: "管理系列封面与卡图 WebP 直传、V4 签名代理读取及可选本地回退目录；保存后 Web 与本地 4 级缓存立即热生效",
    categories: ["oss", "media_cache"],
    testLabel: "测试 OSS V4 签名连接",
  },
  {
    id: "ebay",
    title: "eBay 官方 API（英文卡分层增量行情）",
    subtitle: "支持 Client Credentials 自动换取 Token 或直填 OAuth Token，由独立 Worker 与日配额守卫热读取",
    categories: ["ebay"],
    testLabel: "测试 eBay OAuth 鉴权",
  },
  {
    id: "psa",
    title: "PSA 官方 Public API（配额驱动 POP 刷新）",
    subtitle: "配合 grading_intel.psa_refresh_queue 与每日 90 次配额账本按优先级精准刷新",
    categories: ["psa"],
    testLabel: "测试 PSA Token 连通性",
  },
  {
    id: "catalog_api",
    title: "第三方目录与行情源（slabx / JustTCG）",
    subtitle: "配置 slabx 目录增量 Feed URL（自动同步至采集编排中心）与可选 API Key",
    categories: ["catalog_api"],
    testLabel: "测试 slabx Feed 连通性",
  },
];

export function IntegrationSettingsClient() {
  const [items, setItems] = useState<SettingItem[]>([]);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [revealed, setRevealed] = useState<Record<string, boolean>>({});
  const [loading, setLoading] = useState(false);
  const [savingGroup, setSavingGroup] = useState<string | null>(null);
  const [testingGroup, setTestingGroup] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, TestResult>>({});
  const [toast, setToast] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/admin/settings/integrations", { cache: "no-store" });
      const json = (await res.json()) as { ok?: boolean; items?: SettingItem[]; error?: string };
      if (!res.ok || !json.ok) {
        setToast({ kind: "err", text: json.error ?? "读取配置失败" });
        return;
      }
      const list = json.items ?? [];
      setItems(list);
      const nextDrafts: Record<string, string> = {};
      for (const it of list) {
        // Secrets always start blank in the input box — plaintext is NEVER fetched to browser
        nextDrafts[it.key] = it.isSecret ? "" : (it.value ?? "");
      }
      setDrafts(nextDrafts);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const saveGroup = async (groupId: string, groupItems: SettingItem[]) => {
    setSavingGroup(groupId);
    setToast(null);
    try {
      const values: Record<string, string> = {};
      for (const it of groupItems) {
        const v = (drafts[it.key] ?? "").trim();
        if (it.isSecret) {
          if (v) values[it.key] = v;
        } else {
          values[it.key] = v;
        }
      }
      const res = await fetch("/api/admin/settings/integrations", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ values }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        savedKeys?: string[];
        clearedKeys?: string[];
        items?: SettingItem[];
        error?: string;
      };
      if (!res.ok || !json.ok) {
        setToast({ kind: "err", text: json.error ?? "保存配置失败" });
        return;
      }
      const updated = json.items ?? [];
      setItems(updated);
      setDrafts((prev) => {
        const next = { ...prev };
        for (const it of updated) {
          next[it.key] = it.isSecret ? "" : (it.value ?? "");
        }
        return next;
      });
      setToast({
        kind: "ok",
        text: `已加密保存并立即热生效（更新 ${json.savedKeys?.length ?? 0} 项，清除 ${json.clearedKeys?.length ?? 0} 项，无需重启服务）`,
      });
    } finally {
      setSavingGroup(null);
    }
  };

  const clearDbOverride = async (key: string, label: string) => {
    if (!window.confirm(`确认清除「${label}」的页面托管覆盖值？（若 .env.local 中有配置将自动回退）`)) {
      return;
    }
    const res = await fetch("/api/admin/settings/integrations", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ values: {}, clearKeys: [key] }),
    });
    const json = (await res.json()) as { ok?: boolean; items?: SettingItem[]; error?: string };
    if (!res.ok || !json.ok) {
      setToast({ kind: "err", text: json.error ?? "清除失败" });
      return;
    }
    const updated = json.items ?? [];
    setItems(updated);
    setDrafts((prev) => {
      const next = { ...prev };
      for (const it of updated) {
        if (it.key === key) next[it.key] = it.isSecret ? "" : (it.value ?? "");
      }
      return next;
    });
    setToast({ kind: "ok", text: `已清除「${label}」的页面覆盖值` });
  };

  const testGroup = async (groupId: "oss" | "ebay" | "psa" | "catalog_api" | "ocr_ai") => {
    setTestingGroup(groupId);
    try {
      const res = await fetch("/api/admin/settings/integrations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ target: groupId }),
      });
      const json = (await res.json()) as { ok?: boolean; result?: TestResult; error?: string };
      if (json.result) {
        setTestResults((prev) => ({ ...prev, [groupId]: json.result! }));
      } else {
        setTestResults((prev) => ({
          ...prev,
          [groupId]: { ok: false, message: json.error ?? "连通性测试异常", latencyMs: 0 },
        }));
      }
    } finally {
      setTestingGroup(null);
    }
  };

  return (
    <div className="mx-auto max-w-6xl space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-xl font-semibold">第三方 API 与阿里云 OSS 密钥配置中心</h1>
          <p className="mt-0.5 text-xs text-[var(--text-muted)]">
            所有密钥经 AES-256-GCM 静态加密存库，绝不向浏览器回传明文或写入审计明文；保存后 Web 管理台与独立 Python Worker 双端实时热生效
          </p>
        </div>
        <div className="flex items-center gap-2 text-xs">
          <Link
            href="/pipelines?tab=alerts"
            className="rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-1.5 font-medium hover:bg-[var(--bg-subtle)]"
          >
            Webhook 告警通道 →
          </Link>
          <button
            type="button"
            onClick={() => void load()}
            className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-1.5 font-medium hover:bg-[var(--bg-subtle)]"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} /> 刷新状态
          </button>
        </div>
      </div>

      {/* Security Notice */}
      <div className="flex items-start gap-2.5 rounded-xl border border-emerald-500/35 bg-emerald-500/8 px-3.5 py-2.5 text-xs text-emerald-800 dark:text-emerald-200">
        <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" />
        <div className="leading-relaxed">
          <strong>优先级与安全机制：</strong>页面加密保存的值优先于 <code>.env.local</code>；密码类字段仅展示脱敏掩码（如{" "}
          <code>LTAI***8k2P</code>），留空提交则保持原密钥不变；点击「清除页面覆盖」可随时回退至 <code>.env.local</code>。
        </div>
      </div>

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

      {/* Integration Groups */}
      {GROUPS.map((group) => {
        const groupItems = items.filter((it) => {
          if (!group.categories.includes(it.category)) return false;
          if (group.id === "ocr_ai" && !SETTINGS_OCR_AI_CORE_KEYS.has(it.key)) return false;
          return true;
        });
        const configuredCount = groupItems.filter((it) => it.configured).length;
        const testRes = testResults[group.id];

        return (
          <section
            key={group.id}
            className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4"
          >
            <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--border-subtle)] pb-3">
              <div>
                <div className="flex items-center gap-2">
                  {group.id === "oss" ? (
                    <Cloud className="h-4 w-4 text-[var(--accent-primary)]" />
                  ) : (
                    <KeyRound className="h-4 w-4 text-[var(--accent-primary)]" />
                  )}
                  <h2 className="text-sm font-semibold">{group.title}</h2>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                      configuredCount === groupItems.length && groupItems.length > 0
                        ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                        : configuredCount > 0
                          ? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                          : "bg-zinc-500/15 text-[var(--text-muted)]"
                    }`}
                  >
                    已配置 {configuredCount} / {groupItems.length}
                  </span>
                </div>
                <p className="mt-1 text-[11px] text-[var(--text-muted)]">{group.subtitle}</p>
              </div>

              <div className="flex flex-wrap items-center gap-2 text-xs">
                {group.id === "ocr_ai" && (
                  <Link
                    href="/ai-ocr"
                    className="inline-flex items-center gap-1 rounded-md border border-[var(--accent-primary)]/50 bg-[var(--accent-soft)] px-2.5 py-1.5 font-medium text-[var(--accent-primary)] hover:opacity-90"
                  >
                    提示词与高级路由维护 →
                  </Link>
                )}
                <button
                  type="button"
                  disabled={testingGroup === group.id}
                  onClick={() => void testGroup(group.id)}
                  className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-2.5 py-1.5 font-medium hover:bg-[var(--bg-subtle)] disabled:opacity-50"
                >
                  <PlugZap className="h-3.5 w-3.5" />
                  {testingGroup === group.id ? "检测中..." : group.testLabel}
                </button>
                <button
                  type="button"
                  disabled={savingGroup === group.id}
                  onClick={() => void saveGroup(group.id, groupItems)}
                  className="inline-flex items-center gap-1.5 rounded-md bg-[var(--accent-primary)] px-3 py-1.5 font-medium text-white hover:bg-[var(--accent-primary-hover)] disabled:opacity-50"
                >
                  <Save className="h-3.5 w-3.5" />
                  {savingGroup === group.id ? "加密保存中..." : "保存并热生效"}
                </button>
              </div>
            </div>

            {testRes && (
              <div
                className={`mt-3 flex items-center justify-between rounded-lg border px-3 py-2 text-xs ${
                  testRes.ok
                    ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                    : "border-rose-500/40 bg-rose-500/10 text-rose-700 dark:text-rose-300"
                }`}
              >
                <span className="flex items-center gap-1.5">
                  {testRes.ok ? (
                    <CheckCircle2 className="h-4 w-4 shrink-0" />
                  ) : (
                    <XCircle className="h-4 w-4 shrink-0" />
                  )}
                  <span>{testRes.message}</span>
                </span>
                <span className="font-mono text-[10px] opacity-80">{testRes.latencyMs}ms</span>
              </div>
            )}

            <div className="mt-3.5 grid grid-cols-1 gap-3.5 md:grid-cols-2">
              {groupItems.map((it) => {
                const isRevealed = Boolean(revealed[it.key]);
                return (
                  <div
                    key={it.key}
                    className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <label htmlFor={`setting-${it.key}`} className="font-semibold">
                        {it.label}
                      </label>
                      <div className="flex items-center gap-1.5">
                        <span
                          className={`rounded px-1.5 py-0.5 font-mono text-[10px] ${
                            it.source === "db"
                              ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                              : it.source === "env"
                                ? "bg-sky-500/15 text-sky-700 dark:text-sky-300"
                                : "bg-zinc-500/15 text-[var(--text-muted)]"
                          }`}
                        >
                          {it.source === "db"
                            ? "页面托管"
                            : it.source === "env"
                              ? ".env.local"
                              : "未配置"}
                        </span>
                        {it.source === "db" && (
                          <button
                            type="button"
                            onClick={() => void clearDbOverride(it.key, it.label)}
                            title="清除页面覆盖值"
                            className="rounded p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] hover:text-rose-600"
                          >
                            <RotateCcw className="h-3 w-3" />
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="mt-0.5 font-mono text-[10px] text-[var(--text-muted)]">{it.key}</div>

                    <div className="relative mt-2">
                      <input
                        id={`setting-${it.key}`}
                        type={it.isSecret && !isRevealed ? "password" : "text"}
                        autoComplete="off"
                        value={drafts[it.key] ?? ""}
                        onChange={(e) => setDrafts((d) => ({ ...d, [it.key]: e.target.value }))}
                        placeholder={
                          it.isSecret && it.hint
                            ? `当前已生效：${it.hint}（留空保持不变）`
                            : it.placeholder
                        }
                        className="w-full rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 py-1.5 pr-8 font-mono text-[11px] focus:border-[var(--accent-primary)] focus:outline-none"
                      />
                      {it.isSecret && (
                        <button
                          type="button"
                          onClick={() => setRevealed((r) => ({ ...r, [it.key]: !r[it.key] }))}
                          title={isRevealed ? "隐藏输入内容" : "显示当前输入内容"}
                          className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                        >
                          {isRevealed ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                        </button>
                      )}
                    </div>

                    <p className="mt-1.5 text-[10.5px] leading-relaxed text-[var(--text-muted)]">
                      {it.description}
                    </p>
                  </div>
                );
              })}
            </div>
          </section>
        );
      })}
    </div>
  );
}
