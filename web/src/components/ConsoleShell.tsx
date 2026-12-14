"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import {
  Activity,
  Award,
  BookOpen,
  Database,
  FileClock,
  HardDriveDownload,
  HelpCircle,
  Image as ImageIcon,
  KeyRound,
  Layers,
  LogOut,
  Moon,
  ScanLine,
  Sparkles,
  Sun,
  Tag,
  TrendingUp,
} from "lucide-react";
import { cn } from "@/lib/cn";
import { getHelpTopicForPathname } from "@/lib/help-docs";

interface NavItem {
  href: string;
  label: string;
  badge?: string;
  icon: typeof Activity;
  group: "core" | "catalog" | "ops" | "support";
  exact?: boolean;
}

const NAV_ITEMS: readonly NavItem[] = [
  { href: "/", label: "数据健康总览", icon: Activity, group: "core", exact: true },
  {
    href: "/catalog",
    label: "图鉴所见即所得",
    badge: "5层",
    icon: Layers,
    group: "catalog",
    exact: true,
  },
  { href: "/catalog/games", label: "基础字典", icon: BookOpen, group: "catalog" },
  { href: "/catalog/aliases", label: "俗称与零结果飞轮", icon: Tag, group: "catalog" },
  { href: "/media", label: "OSS 媒体中心", icon: ImageIcon, group: "catalog" },
  { href: "/prices", label: "行情与合作店铺", icon: TrendingUp, group: "ops" },
  { href: "/grading", label: "7 机构 POP / EV", icon: Award, group: "ops" },
  { href: "/ocr", label: "OCR 审核纠偏", icon: ScanLine, group: "ops" },
  { href: "/ai-ocr", label: "AI 识卡与提示词", icon: Sparkles, group: "ops" },
  { href: "/pipelines", label: "采集与迁入中心", badge: "6阶段", icon: Database, group: "ops" },
  { href: "/migrations", label: "数据备份与灾备", badge: "灾备", icon: HardDriveDownload, group: "ops" },
  { href: "/settings", label: "API 与 OSS 配置", icon: KeyRound, group: "ops" },
  { href: "/audit", label: "审计回滚与锁", icon: FileClock, group: "ops" },
  { href: "/help", label: "用户帮助中心", badge: "图文", icon: HelpCircle, group: "support" },
];

const GROUP_LABELS: Record<NavItem["group"], string> = {
  core: "总览",
  catalog: "图鉴与资产维护",
  ops: "引擎与运维治理",
  support: "帮助与操作手册",
};

export function ConsoleShell({
  actor,
  children,
}: {
  actor: string;
  children: ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const [dark, setDark] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);

  useEffect(() => {
    setDark(document.documentElement.classList.contains("dark"));
  }, []);

  const toggleTheme = () => {
    const next = !dark;
    setDark(next);
    document.documentElement.classList.toggle("dark", next);
    try {
      localStorage.setItem("card-intel-theme", next ? "dark" : "light");
    } catch {
      // ignore storage errors
    }
  };

  const handleLogout = async () => {
    setLoggingOut(true);
    try {
      await fetch("/api/auth/logout", { method: "POST" });
      router.replace("/login");
      router.refresh();
    } finally {
      setLoggingOut(false);
    }
  };

  const groups: Array<NavItem["group"]> = ["core", "catalog", "ops", "support"];
  const contextHelpHref = `/help?topic=${encodeURIComponent(getHelpTopicForPathname(pathname))}`;

  return (
    <div className="flex h-screen w-full overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      {/* Fixed Left Sidebar */}
      <aside className="flex w-60 shrink-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-sidebar)]">
        <div className="flex h-14 items-center justify-between border-b border-[var(--border-subtle)] px-4">
          <Link href="/" className="flex items-center gap-2.5">
            <span className="flex h-7 w-7 items-center justify-center rounded-md bg-[var(--accent-primary)] text-xs font-bold text-white">
              CI
            </span>
            <div className="leading-tight">
              <div className="text-sm font-semibold tracking-tight">ARTFCT 卡库中台</div>
              <div className="text-[11px] text-[var(--text-muted)]">PG 18 · v2.2</div>
            </div>
          </Link>
        </div>

        <nav className="flex-1 overflow-y-auto px-2.5 py-3">
          {groups.map((group) => (
            <div key={group} className="mb-4">
              <div className="mb-1.5 px-2.5 text-[11px] font-medium tracking-wide text-[var(--text-muted)]">
                {GROUP_LABELS[group]}
              </div>
              <div className="space-y-0.5">
                {NAV_ITEMS.filter((i) => i.group === group).map((item) => {
                  const Icon = item.icon;
                  const active = item.exact
                    ? pathname === item.href
                    : pathname === item.href || pathname.startsWith(`${item.href}/`);
                  return (
                    <Link
                      key={item.href}
                      href={item.href}
                      className={cn(
                        "flex items-center justify-between rounded-md px-2.5 py-1.5 text-[13px] transition-colors",
                        active
                          ? "bg-[var(--accent-soft)] font-medium text-[var(--accent-primary)]"
                          : "text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]",
                      )}
                    >
                      <span className="flex items-center gap-2.5">
                        <Icon className="h-4 w-4 shrink-0" />
                        <span>{item.label}</span>
                      </span>
                      {item.badge && (
                        <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-muted)]">
                          {item.badge}
                        </span>
                      )}
                    </Link>
                  );
                })}
              </div>
            </div>
          ))}
        </nav>

        <div className="border-t border-[var(--border-subtle)] p-3">
          <div className="flex items-center justify-between text-xs text-[var(--text-secondary)]">
            <span className="truncate font-medium">内网管理员：{actor}</span>
            <div className="flex items-center gap-1">
              {pathname !== "/help" && (
                <Link
                  href={contextHelpHref}
                  title="查看当前页面图文帮助"
                  className="rounded p-1.5 text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--accent-primary)]"
                >
                  <HelpCircle className="h-4 w-4" />
                </Link>
              )}
              <button
                type="button"
                onClick={toggleTheme}
                title={dark ? "切换到浅色主题" : "切换到深色主题"}
                className="rounded p-1.5 text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
              >
                {dark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
              </button>
              <button
                type="button"
                onClick={handleLogout}
                disabled={loggingOut}
                title="退出登录"
                className="rounded p-1.5 text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] hover:text-rose-600 disabled:opacity-50"
              >
                <LogOut className="h-4 w-4" />
              </button>
            </div>
          </div>
        </div>
      </aside>

      {/* Main Content Area */}
      <main className="flex flex-1 flex-col overflow-hidden">
        <div className="flex-1 overflow-y-auto px-6 py-5">{children}</div>
      </main>
    </div>
  );
}
