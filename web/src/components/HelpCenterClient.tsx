"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  Compass,
  ExternalLink,
  Eye,
  EyeOff,
  HelpCircle,
  Info,
  Lightbulb,
  Maximize2,
  Printer,
  Search,
  ShieldAlert,
  Users,
  X,
} from "lucide-react";
import {
  HELP_ARTICLES,
  HELP_CATEGORIES,
  getHelpArticleBySlug,
  searchHelpArticles,
  type HelpArticle,
  type HelpCallout,
  type HelpCategory,
  type HelpFigure,
} from "@/lib/help-docs";
import { HelpDiagram } from "@/components/HelpDiagrams";
import { cn } from "@/lib/cn";

interface GalleryItem {
  figure: HelpFigure;
  articleTitle: string;
  articleSlug: string;
}

export function HelpCenterClient() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const topicParam = searchParams.get("topic");

  const [selectedSlug, setSelectedSlug] = useState<string>(() =>
    getHelpArticleBySlug(topicParam).slug,
  );
  const [searchQuery, setSearchQuery] = useState("");
  const [categoryFilter, setCategoryFilter] = useState<HelpCategory | "all">("all");
  const [showHotspots, setShowHotspots] = useState(true);
  const [lightboxIdx, setLightboxIdx] = useState<number | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const contentTopRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (topicParam) {
      const matched = getHelpArticleBySlug(topicParam);
      setSelectedSlug(matched.slug);
    }
  }, [topicParam]);

  // Global keyboard shortcuts: "/" focuses search, Esc / Arrows control Lightbox
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (lightboxIdx !== null) {
        if (e.key === "Escape") {
          setLightboxIdx(null);
        } else if (e.key === "ArrowLeft") {
          setLightboxIdx((prev) =>
            prev === null ? null : (prev - 1 + allFigures.length) % allFigures.length,
          );
        } else if (e.key === "ArrowRight") {
          setLightboxIdx((prev) => (prev === null ? null : (prev + 1) % allFigures.length));
        }
        return;
      }
      if (
        e.key === "/" &&
        document.activeElement?.tagName !== "INPUT" &&
        document.activeElement?.tagName !== "TEXTAREA"
      ) {
        e.preventDefault();
        searchInputRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  const allFigures = useMemo<GalleryItem[]>(() => {
    const list: GalleryItem[] = [];
    for (const art of HELP_ARTICLES) {
      for (const sec of art.sections) {
        if (sec.figure) {
          list.push({
            figure: sec.figure,
            articleTitle: art.shortTitle,
            articleSlug: art.slug,
          });
        }
      }
    }
    return list;
  }, []);

  const totalDiagrams = useMemo(() => {
    let count = 0;
    for (const art of HELP_ARTICLES) {
      for (const sec of art.sections) {
        if (sec.diagram) count += 1;
      }
    }
    return count;
  }, []);

  const searchHits = useMemo(() => {
    const hits = searchHelpArticles(searchQuery);
    if (categoryFilter === "all") return hits;
    return hits.filter((h) => h.article.category === categoryFilter);
  }, [searchQuery, categoryFilter]);

  const activeArticle: HelpArticle = useMemo(
    () => getHelpArticleBySlug(selectedSlug),
    [selectedSlug],
  );

  const activeIndex = useMemo(
    () => HELP_ARTICLES.findIndex((a) => a.slug === activeArticle.slug),
    [activeArticle.slug],
  );
  const prevArticle = activeIndex > 0 ? HELP_ARTICLES[activeIndex - 1] : null;
  const nextArticle =
    activeIndex >= 0 && activeIndex < HELP_ARTICLES.length - 1
      ? HELP_ARTICLES[activeIndex + 1]
      : null;

  const selectArticle = (slug: string) => {
    setSelectedSlug(slug);
    router.replace(`/help?topic=${encodeURIComponent(slug)}`, { scroll: false });
    contentTopRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const openLightboxForFigure = (figureId: string) => {
    const idx = allFigures.findIndex((item) => item.figure.id === figureId);
    if (idx >= 0) setLightboxIdx(idx);
  };

  const activeCategoryMeta = HELP_CATEGORIES.find((c) => c.id === activeArticle.category);

  return (
    <div ref={contentTopRef} className="mx-auto max-w-[1400px] space-y-5 pb-10">
      {/* Top Hero & Search Header */}
      <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 shadow-xs">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--accent-soft)] px-2.5 py-0.5 text-xs font-semibold text-[var(--accent-primary)]">
                <BookOpen className="h-3.5 w-3.5" />
                图文操作帮助中心
              </span>
              <span className="text-xs text-[var(--text-muted)]">
                {HELP_ARTICLES.length} 篇全模块指南 · {allFigures.length} 张实景标注截图 ·{" "}
                {totalDiagrams} 张核心流程图
              </span>
            </div>
            <h1 className="text-xl font-bold tracking-tight text-[var(--text-primary)]">
              ARTFCT 卡库管理系统 · 用户操作手册
            </h1>
            <p className="max-w-3xl text-xs leading-relaxed text-[var(--text-secondary)]">
              覆盖图鉴所见即所得维护、基础字典与俗称飞轮、OSS 媒体批量补图、合作店匿名行情、7 机构 POP/EV、AI 视觉识卡与纠偏、6 阶段采集编排以及纯库备份与异地灾备全流程。
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 print:hidden">
            <button
              type="button"
              onClick={() => setShowHotspots((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
            >
              {showHotspots ? <Eye className="h-3.5 w-3.5 text-[var(--accent-primary)]" /> : <EyeOff className="h-3.5 w-3.5" />}
              {showHotspots ? "界面标注：开启" : "界面标注：隐藏"}
            </button>
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
            >
              <Printer className="h-3.5 w-3.5" />
              打印当前章节
            </button>
          </div>
        </div>

        {/* Search & Category Pills */}
        <div className="mt-4 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between print:hidden">
          <div className="relative flex-1 max-w-xl">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--text-muted)]" />
            <input
              ref={searchInputRef}
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="搜索功能名称、路由或问题（例如：俗称、人工锁、PSA、Ollama、异地恢复、回滚...） 按 / 聚焦"
              className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] py-2 pl-9 pr-8 text-xs text-[var(--text-primary)] outline-none transition-colors focus:border-[var(--accent-primary)]"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                aria-label="清空搜索"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setCategoryFilter("all")}
              className={cn(
                "rounded-full px-3 py-1 text-xs font-medium transition-colors",
                categoryFilter === "all"
                  ? "bg-[var(--accent-primary)] text-white"
                  : "border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]",
              )}
            >
              全部分类 ({HELP_ARTICLES.length})
            </button>
            {HELP_CATEGORIES.map((cat) => {
              const cnt = HELP_ARTICLES.filter((a) => a.category === cat.id).length;
              return (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => setCategoryFilter(cat.id)}
                  className={cn(
                    "rounded-full px-3 py-1 text-xs font-medium transition-colors",
                    categoryFilter === cat.id
                      ? "bg-[var(--accent-primary)] text-white"
                      : "border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]",
                  )}
                >
                  {cat.label.replace(/^[一二三四]、/, "")} ({cnt})
                </button>
              );
            })}
          </div>
        </div>

        {/* Search Result Strip when searching */}
        {searchQuery.trim() && (
          <div className="mt-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 print:hidden">
            <div className="mb-2 flex items-center justify-between text-xs">
              <span className="font-medium text-[var(--text-secondary)]">
                搜索「{searchQuery.trim()}」找到{" "}
                <strong className="text-[var(--accent-primary)]">{searchHits.length}</strong> 篇相关文档
              </span>
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                className="text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              >
                收起搜索结果
              </button>
            </div>
            {searchHits.length === 0 ? (
              <div className="py-2 text-xs text-[var(--text-muted)]">
                未找到完全匹配的内容，请尝试更短的关键词（如「封面」「汇率」「备份」「回滚」「提示词」）。
              </div>
            ) : (
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {searchHits.map(({ article, snippets }) => (
                  <button
                    key={article.slug}
                    type="button"
                    onClick={() => selectArticle(article.slug)}
                    className={cn(
                      "flex flex-col items-start rounded-lg border p-2.5 text-left transition-colors",
                      article.slug === activeArticle.slug
                        ? "border-[var(--accent-primary)] bg-[var(--accent-soft)]"
                        : "border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-[var(--border-strong)]",
                    )}
                  >
                    <div className="flex w-full items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-[var(--text-primary)]">
                        {article.shortTitle}
                      </span>
                      {article.route && (
                        <code className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-muted)]">
                          {article.route}
                        </code>
                      )}
                    </div>
                    {snippets[0] && (
                      <p className="mt-1 line-clamp-2 text-[11px] text-[var(--text-secondary)]">
                        {snippets[0]}
                      </p>
                    )}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </section>

      {/* Main Two-Column Handbook Layout */}
      <div className="grid gap-5 lg:grid-cols-[280px_minmax(0,1fr)]">
        {/* Left Navigation Tree */}
        <aside className="space-y-4 lg:sticky lg:top-0 lg:self-start print:hidden">
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3">
            <div className="mb-2 flex items-center gap-1.5 px-2 text-xs font-semibold text-[var(--text-primary)]">
              <Compass className="h-3.5 w-3.5 text-[var(--accent-primary)]" />
              文档目录
            </div>
            <div className="space-y-3.5">
              {HELP_CATEGORIES.filter(
                (cat) => categoryFilter === "all" || categoryFilter === cat.id,
              ).map((cat) => {
                const items = HELP_ARTICLES.filter((a) => a.category === cat.id);
                return (
                  <div key={cat.id}>
                    <div className="mb-1 px-2 text-[11px] font-semibold text-[var(--text-muted)]">
                      {cat.label}
                    </div>
                    <div className="space-y-0.5">
                      {items.map((item) => {
                        const isActive = item.slug === activeArticle.slug;
                        const figCount = item.sections.filter((s) => Boolean(s.figure)).length;
                        return (
                          <button
                            key={item.slug}
                            type="button"
                            onClick={() => selectArticle(item.slug)}
                            className={cn(
                              "flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition-colors",
                              isActive
                                ? "bg-[var(--accent-soft)] font-semibold text-[var(--accent-primary)]"
                                : "text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]",
                            )}
                          >
                            <span className="truncate">{item.shortTitle}</span>
                            <span className="flex shrink-0 items-center gap-1 text-[10px] text-[var(--text-muted)]">
                              {figCount > 0 && (
                                <span className="rounded bg-[var(--bg-subtle)] px-1 py-0.5">
                                  {figCount}图
                                </span>
                              )}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Quick Screenshot Gallery Trigger */}
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3.5">
            <div className="text-xs font-semibold text-[var(--text-primary)]">全站实景截图画廊</div>
            <p className="mt-1 text-[11px] leading-relaxed text-[var(--text-muted)]">
              收录全系统 {allFigures.length} 张 1440×900 真实界面截图，支持全屏缩放与键盘左右切换预览。
            </p>
            <button
              type="button"
              onClick={() => setLightboxIdx(0)}
              className="mt-2.5 inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--accent-primary)] hover:text-[var(--accent-primary)]"
            >
              <Maximize2 className="h-3.5 w-3.5" />
              浏览全部实景图 ({allFigures.length})
            </button>
          </div>
        </aside>

        {/* Right Article Content */}
        <article className="min-w-0 space-y-5">
          {/* Article Header Card */}
          <header className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--text-muted)]">
                <span>{activeCategoryMeta?.label}</span>
                <span>·</span>
                <span className="inline-flex items-center gap-1">
                  <Clock className="h-3.5 w-3.5" />约 {activeArticle.readMinutes} 分钟阅读
                </span>
                {activeArticle.badges.map((badge) => (
                  <span
                    key={badge}
                    className="rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--accent-primary)]"
                  >
                    {badge}
                  </span>
                ))}
              </div>

              {activeArticle.route && (
                <Link
                  href={activeArticle.route}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent-primary)] px-3.5 py-1.5 text-xs font-medium text-white transition-colors hover:bg-[var(--accent-primary-hover)] print:hidden"
                >
                  <span>{activeArticle.routeLabel ?? "打开该功能页面"}</span>
                  <ExternalLink className="h-3.5 w-3.5" />
                </Link>
              )}
            </div>

            <h2 className="mt-3 text-2xl font-bold tracking-tight text-[var(--text-primary)]">
              {activeArticle.title}
            </h2>
            <p className="mt-1.5 text-sm text-[var(--text-secondary)]">{activeArticle.subtitle}</p>

            <div className="mt-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3.5 text-xs leading-relaxed text-[var(--text-secondary)]">
              <strong className="text-[var(--text-primary)]">本篇导读：</strong>
              {activeArticle.summary}
            </div>

            <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-subtle)] pt-3.5">
              <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
                <Users className="h-3.5 w-3.5" />
                <span>适用角色：</span>
                {activeArticle.audience.map((role) => (
                  <span
                    key={role}
                    className="rounded bg-[var(--bg-subtle)] px-2 py-0.5 text-[var(--text-secondary)]"
                  >
                    {role}
                  </span>
                ))}
              </div>

              {/* In-page Section Quick Jump */}
              <div className="flex flex-wrap items-center gap-1.5 print:hidden">
                {activeArticle.sections.map((sec) => (
                  <a
                    key={sec.id}
                    href={`#sec-${sec.id}`}
                    className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-1 text-[11px] text-[var(--text-secondary)] transition-colors hover:border-[var(--accent-primary)] hover:text-[var(--accent-primary)]"
                  >
                    {sec.heading}
                  </a>
                ))}
              </div>
            </div>
          </header>

          {/* Article Sections */}
          <div className="space-y-5">
            {activeArticle.sections.map((sec) => (
              <section
                key={sec.id}
                id={`sec-${sec.id}`}
                className="scroll-mt-4 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6"
              >
                <h3 className="text-base font-bold text-[var(--text-primary)]">{sec.heading}</h3>

                {sec.paragraphs && sec.paragraphs.length > 0 && (
                  <div className="mt-3 space-y-2.5 text-[13px] leading-relaxed text-[var(--text-secondary)]">
                    {sec.paragraphs.map((p, i) => (
                      <p key={i}>{p}</p>
                    ))}
                  </div>
                )}

                {sec.diagram && <HelpDiagram id={sec.diagram} />}

                {sec.figure && (
                  <HelpFigureCard
                    figure={sec.figure}
                    showHotspots={showHotspots}
                    onExpand={() => openLightboxForFigure(sec.figure!.id)}
                  />
                )}

                {sec.bullets && sec.bullets.length > 0 && (
                  <ul className="mt-3 space-y-2 text-[13px] leading-relaxed text-[var(--text-secondary)]">
                    {sec.bullets.map((b, i) => (
                      <li key={i} className="flex items-start gap-2">
                        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent-primary)]" />
                        <span>{b}</span>
                      </li>
                    ))}
                  </ul>
                )}

                {sec.steps && sec.steps.length > 0 && (
                  <ol className="mt-4 space-y-3">
                    {sec.steps.map((step, idx) => (
                      <li
                        key={step.title}
                        className="flex gap-3.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3.5"
                      >
                        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[var(--accent-primary)] text-xs font-bold text-white">
                          {idx + 1}
                        </span>
                        <div className="min-w-0 flex-1 space-y-1.5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="text-[13px] font-semibold text-[var(--text-primary)]">
                              {step.title}
                            </div>
                            {step.uiPath && (
                              <code className="rounded bg-[var(--bg-surface)] px-2 py-0.5 font-mono text-[11px] text-[var(--accent-primary)] border border-[var(--border-subtle)]">
                                {step.uiPath}
                              </code>
                            )}
                          </div>
                          <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
                            {step.detail}
                          </p>
                          {step.result && (
                            <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/8 px-2.5 py-1.5 text-[11.5px] text-emerald-800 dark:text-emerald-300">
                              <span className="font-semibold">预期结果：</span>
                              {step.result}
                            </div>
                          )}
                        </div>
                      </li>
                    ))}
                  </ol>
                )}

                {sec.table && (
                  <div className="mt-4 overflow-x-auto rounded-xl border border-[var(--border-subtle)]">
                    <table className="w-full border-collapse text-left text-xs">
                      <thead>
                        <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)]/70">
                          {sec.table.headers.map((h) => (
                            <th
                              key={h}
                              className="px-3.5 py-2.5 font-semibold text-[var(--text-primary)]"
                            >
                              {h}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--border-subtle)]">
                        {sec.table.rows.map((row, rIdx) => (
                          <tr key={rIdx} className="hover:bg-[var(--bg-canvas)]/70">
                            {row.map((cell, cIdx) => (
                              <td
                                key={cIdx}
                                className={cn(
                                  "px-3.5 py-2.5 align-top leading-relaxed",
                                  cIdx === 0
                                    ? "font-medium text-[var(--text-primary)] whitespace-nowrap"
                                    : "text-[var(--text-secondary)]",
                                )}
                              >
                                {cell}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                {sec.callout && <CalloutBox callout={sec.callout} />}
              </section>
            ))}

            {/* FAQs Section if present */}
            {activeArticle.faqs && activeArticle.faqs.length > 0 && (
              <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6">
                <div className="mb-3 flex items-center gap-2">
                  <HelpCircle className="h-4 w-4 text-[var(--accent-primary)]" />
                  <h3 className="text-base font-bold text-[var(--text-primary)]">常见问题解答（FAQ）</h3>
                </div>
                <div className="space-y-2.5">
                  {activeArticle.faqs.map((item) => (
                    <FaqAccordion key={item.q} q={item.q} a={item.a} />
                  ))}
                </div>
              </section>
            )}
          </div>

          {/* Bottom Prev / Next Chapter Navigation */}
          <nav className="grid gap-3 sm:grid-cols-2 print:hidden">
            {prevArticle ? (
              <button
                type="button"
                onClick={() => selectArticle(prevArticle.slug)}
                className="flex items-center gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 text-left transition-colors hover:border-[var(--accent-primary)]"
              >
                <ArrowLeft className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
                <div className="min-w-0">
                  <div className="text-[11px] text-[var(--text-muted)]">上一篇</div>
                  <div className="truncate text-xs font-semibold text-[var(--text-primary)]">
                    {prevArticle.title}
                  </div>
                </div>
              </button>
            ) : (
              <div />
            )}

            {nextArticle ? (
              <button
                type="button"
                onClick={() => selectArticle(nextArticle.slug)}
                className="flex items-center justify-end gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 text-right transition-colors hover:border-[var(--accent-primary)]"
              >
                <div className="min-w-0">
                  <div className="text-[11px] text-[var(--text-muted)]">下一篇</div>
                  <div className="truncate text-xs font-semibold text-[var(--text-primary)]">
                    {nextArticle.title}
                  </div>
                </div>
                <ArrowRight className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
              </button>
            ) : (
              <div />
            )}
          </nav>
        </article>
      </div>

      {/* Fullscreen Lightbox Modal */}
      {lightboxIdx !== null && allFigures[lightboxIdx] && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-xs"
          onClick={() => setLightboxIdx(null)}
        >
          <div
            className="relative flex max-h-[92vh] w-full max-w-6xl flex-col overflow-hidden rounded-2xl border border-white/15 bg-[var(--bg-surface)] shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-4 py-3">
              <div className="min-w-0">
                <div className="truncate text-xs font-semibold text-[var(--text-primary)]">
                  {allFigures[lightboxIdx].figure.caption}
                </div>
                <div className="text-[11px] text-[var(--text-muted)]">
                  所属章节：{allFigures[lightboxIdx].articleTitle} · 第 {lightboxIdx + 1} /{" "}
                  {allFigures.length} 张（支持键盘 ← / → 切换，ESC 关闭）
                </div>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() =>
                    setLightboxIdx((lightboxIdx - 1 + allFigures.length) % allFigures.length)
                  }
                  className="rounded-lg border border-[var(--border-strong)] p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
                  title="上一张"
                >
                  <ChevronLeft className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setLightboxIdx((lightboxIdx + 1) % allFigures.length)}
                  className="rounded-lg border border-[var(--border-strong)] p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
                  title="下一张"
                >
                  <ChevronRight className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setLightboxIdx(null)}
                  className="rounded-lg border border-[var(--border-strong)] p-1.5 text-[var(--text-secondary)] hover:bg-rose-500/10 hover:text-rose-600"
                  title="关闭"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-auto bg-[var(--bg-canvas)] p-4">
              <div className="relative mx-auto max-w-5xl overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-white shadow-sm">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={allFigures[lightboxIdx].figure.src}
                  alt={allFigures[lightboxIdx].figure.alt}
                  className="block h-auto w-full"
                />
                {showHotspots &&
                  allFigures[lightboxIdx].figure.hotspots?.map((spot) => (
                    <span
                      key={spot.num}
                      style={{ left: `${spot.x}%`, top: `${spot.y}%` }}
                      className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 flex h-7 w-7 items-center justify-center rounded-full border-2 border-white bg-[var(--accent-primary)] text-xs font-bold text-white shadow-md"
                    >
                      {spot.num}
                    </span>
                  ))}
              </div>

              {allFigures[lightboxIdx].figure.hotspots &&
                allFigures[lightboxIdx].figure.hotspots!.length > 0 && (
                  <div className="mx-auto mt-3 grid max-w-5xl gap-2 sm:grid-cols-2 lg:grid-cols-4">
                    {allFigures[lightboxIdx].figure.hotspots!.map((spot) => (
                      <div
                        key={spot.num}
                        className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5 text-xs"
                      >
                        <div className="flex items-center gap-1.5 font-semibold text-[var(--text-primary)]">
                          <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--accent-primary)] text-[10px] font-bold text-white">
                            {spot.num}
                          </span>
                          <span>{spot.title}</span>
                        </div>
                        <p className="mt-1 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                          {spot.desc}
                        </p>
                      </div>
                    ))}
                  </div>
                )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function HelpFigureCard({
  figure,
  showHotspots,
  onExpand,
}: {
  figure: HelpFigure;
  showHotspots: boolean;
  onExpand: () => void;
}) {
  const [activePin, setActivePin] = useState<number | null>(null);

  return (
    <figure className="my-4 overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)]/60 px-3.5 py-2">
        <figcaption className="text-xs font-medium text-[var(--text-primary)]">
          {figure.caption}
        </figcaption>
        <button
          type="button"
          onClick={onExpand}
          className="inline-flex items-center gap-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 py-1 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--accent-primary)] hover:text-[var(--accent-primary)] print:hidden"
        >
          <Maximize2 className="h-3 w-3" />
          放大查看
        </button>
      </div>

      <div className="p-3">
        <div
          className="group relative cursor-zoom-in overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-white shadow-xs"
          onClick={onExpand}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={figure.src}
            alt={figure.alt}
            className="block h-auto w-full transition-transform duration-200 group-hover:scale-[1.005]"
          />

          {showHotspots &&
            figure.hotspots?.map((spot) => {
              const isHighlighted = activePin === spot.num;
              return (
                <button
                  key={spot.num}
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setActivePin((prev) => (prev === spot.num ? null : spot.num));
                  }}
                  onMouseEnter={() => setActivePin(spot.num)}
                  onMouseLeave={() => setActivePin(null)}
                  style={{ left: `${spot.x}%`, top: `${spot.y}%` }}
                  title={`${spot.num}. ${spot.title}`}
                  className={cn(
                    "absolute -translate-x-1/2 -translate-y-1/2 flex h-7 w-7 items-center justify-center rounded-full border-2 border-white text-xs font-bold text-white shadow-md transition-transform",
                    isHighlighted
                      ? "scale-125 bg-rose-600 ring-4 ring-rose-500/30 z-20"
                      : "bg-[var(--accent-primary)] hover:scale-110 z-10",
                  )}
                >
                  {spot.num}
                </button>
              );
            })}
        </div>

        {/* Numbered Legend Cards */}
        {figure.hotspots && figure.hotspots.length > 0 && (
          <div className="mt-3 grid gap-2 sm:grid-cols-2">
            {figure.hotspots.map((spot) => {
              const isHighlighted = activePin === spot.num;
              return (
                <div
                  key={spot.num}
                  onMouseEnter={() => setActivePin(spot.num)}
                  onMouseLeave={() => setActivePin(null)}
                  className={cn(
                    "rounded-lg border p-2.5 text-xs transition-colors",
                    isHighlighted
                      ? "border-[var(--accent-primary)] bg-[var(--accent-soft)]"
                      : "border-[var(--border-subtle)] bg-[var(--bg-surface)]",
                  )}
                >
                  <div className="flex items-center gap-2 font-semibold text-[var(--text-primary)]">
                    <span
                      className={cn(
                        "flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[10px] font-bold text-white",
                        isHighlighted ? "bg-rose-600" : "bg-[var(--accent-primary)]",
                      )}
                    >
                      {spot.num}
                    </span>
                    <span>{spot.title}</span>
                  </div>
                  <p className="mt-1 pl-7 text-[11.5px] leading-relaxed text-[var(--text-secondary)]">
                    {spot.desc}
                  </p>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </figure>
  );
}

function CalloutBox({ callout }: { callout: HelpCallout }) {
  const styles: Record<
    HelpCallout["tone"],
    { wrap: string; icon: typeof Info; titleClass: string }
  > = {
    info: {
      wrap: "border-sky-500/35 bg-sky-500/8 text-sky-900 dark:text-sky-200",
      icon: Info,
      titleClass: "text-sky-800 dark:text-sky-200",
    },
    tip: {
      wrap: "border-emerald-500/35 bg-emerald-500/8 text-emerald-900 dark:text-emerald-200",
      icon: Lightbulb,
      titleClass: "text-emerald-800 dark:text-emerald-200",
    },
    warning: {
      wrap: "border-amber-500/40 bg-amber-500/10 text-amber-900 dark:text-amber-200",
      icon: AlertTriangle,
      titleClass: "text-amber-800 dark:text-amber-200",
    },
    danger: {
      wrap: "border-rose-500/40 bg-rose-500/10 text-rose-900 dark:text-rose-200",
      icon: ShieldAlert,
      titleClass: "text-rose-800 dark:text-rose-200",
    },
  };
  const cfg = styles[callout.tone];
  const Icon = cfg.icon;
  return (
    <div className={cn("mt-4 flex items-start gap-3 rounded-xl border p-3.5 text-xs", cfg.wrap)}>
      <Icon className="mt-0.5 h-4 w-4 shrink-0" />
      <div className="space-y-1">
        <div className={cn("font-semibold", cfg.titleClass)}>{callout.title}</div>
        <p className="leading-relaxed opacity-90">{callout.body}</p>
      </div>
    </div>
  );
}

function FaqAccordion({ q, a }: { q: string; a: string }) {
  const [open, setOpen] = useState(true);
  return (
    <div className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]/60"
      >
        <span>{q}</span>
        <ChevronDown
          className={cn(
            "h-4 w-4 shrink-0 text-[var(--text-muted)] transition-transform",
            open && "rotate-180",
          )}
        />
      </button>
      {open && (
        <div className="border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3 text-xs leading-relaxed text-[var(--text-secondary)]">
          {a}
        </div>
      )}
    </div>
  );
}
