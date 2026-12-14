"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useState, type FormEvent } from "react";
import { AlertCircle, Languages, Lock, ShieldCheck } from "lucide-react";
import { useAdminLocale } from "@/components/AdminLocaleProvider";

export function LoginForm({
  authConfigured,
  defaultUsername,
}: {
  authConfigured: boolean;
  defaultUsername: string;
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const nextPath = searchParams.get("next") || "/";
  const { adminLocale, toggleAdminLocale } = useAdminLocale();

  const [username, setUsername] = useState(defaultUsername);
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password }),
      });
      const json = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
      if (!res.ok || !json?.ok) {
        setError(json?.error ?? "登录失败，请检查账号与口令");
        return;
      }
      const safeNext = nextPath.startsWith("/") && !nextPath.startsWith("//") ? nextPath : "/";
      router.replace(safeNext);
      router.refresh();
    } catch {
      setError("网络请求异常，请确认服务已启动");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="w-full max-w-md rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-8 shadow-sm">
      <div className="mb-6 flex items-start justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--accent-primary)] text-white">
            <ShieldCheck className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-lg font-semibold">ARTFCT 卡库中台</h1>
            <p className="text-xs text-[var(--text-muted)]">独立内网运维控制台 · PG 18 · v2.6</p>
          </div>
        </div>
        <button
          type="button"
          onClick={toggleAdminLocale}
          data-preserve-locale="true"
          className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1 text-xs font-medium text-[var(--text-secondary)] hover:border-[var(--accent-primary)] hover:text-[var(--text-primary)]"
        >
          <Languages className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
          <span>{adminLocale === "zh-HK" ? "繁中" : "简中"}</span>
        </button>
      </div>

      {!authConfigured && (
        <div className="mb-5 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs leading-relaxed text-amber-700 dark:text-amber-300">
          <div className="flex items-center gap-1.5 font-semibold">
            <AlertCircle className="h-4 w-4 shrink-0" />
            未检测到管理员口令环境变量
          </div>
          <p className="mt-1">
            请复制 <code className="font-mono">.env.local.example</code> 为{" "}
            <code className="font-mono">.env.local</code>，配置{" "}
            <code className="font-mono">CARD_INTEL_ADMIN_PASSWORD</code> 后重启服务。
          </p>
        </div>
      )}

      <form onSubmit={onSubmit} className="space-y-4">
        <div>
          <label className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">
            管理员账号
          </label>
          <input
            type="text"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            autoComplete="username"
            required
            className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-3 py-2 text-sm outline-none focus:border-[var(--accent-primary)]"
          />
        </div>

        <div>
          <label className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">
            内网登录口令
          </label>
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="current-password"
            placeholder="输入 CARD_INTEL_ADMIN_PASSWORD"
            required
            className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-3 py-2 text-sm outline-none focus:border-[var(--accent-primary)]"
          />
        </div>

        {error && (
          <div className="flex items-center gap-2 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <button
          type="submit"
          disabled={submitting || !authConfigured}
          className="flex w-full items-center justify-center gap-2 rounded-lg bg-[var(--accent-primary)] px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-[var(--accent-primary-hover)] disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Lock className="h-4 w-4" />
          <span>{submitting ? "正在校验..." : "进入卡库工作台"}</span>
        </button>
      </form>
    </div>
  );
}
