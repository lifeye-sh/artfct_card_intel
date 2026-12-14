import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  HELP_ARTICLES,
  HELP_CATEGORIES,
  getHelpArticleBySlug,
  getHelpTopicForPathname,
  searchHelpArticles,
} from "./help-docs";

describe("help-docs integrity and search", () => {
  it("contains unique slugs, valid categories, and existing screenshot assets", () => {
    const categoryIds = new Set(HELP_CATEGORIES.map((c) => c.id));
    const slugs = new Set<string>();
    const publicDir = path.resolve(process.cwd(), "public");
    let figureCount = 0;

    for (const article of HELP_ARTICLES) {
      expect(slugs.has(article.slug)).toBe(false);
      slugs.add(article.slug);
      expect(categoryIds.has(article.category)).toBe(true);
      expect(article.sections.length).toBeGreaterThan(0);

      for (const sec of article.sections) {
        if (sec.figure) {
          figureCount += 1;
          expect(sec.figure.src.startsWith("/help/")).toBe(true);
          const absPath = path.join(publicDir, sec.figure.src.replace(/^\//, ""));
          expect(fs.existsSync(absPath), `Missing screenshot: ${absPath}`).toBe(true);
          expect(fs.statSync(absPath).size).toBeGreaterThan(5_000);
        }
      }
    }

    expect(figureCount).toBeGreaterThanOrEqual(19);
  });

  it("maps every console route to a valid help article", () => {
    const routes = [
      "/",
      "/catalog",
      "/catalog/cards/ARTFCT-PTCG-JP-M7-1FD24C6BF11A",
      "/catalog/games",
      "/catalog/aliases",
      "/media",
      "/prices",
      "/grading",
      "/ocr",
      "/ai-ocr",
      "/pipelines",
      "/migrations",
      "/settings",
      "/audit",
    ];
    const validSlugs = new Set(HELP_ARTICLES.map((a) => a.slug));
    for (const route of routes) {
      const slug = getHelpTopicForPathname(route);
      expect(validSlugs.has(slug), `Unmapped route: ${route} -> ${slug}`).toBe(true);
      expect(getHelpArticleBySlug(slug).slug).toBe(slug);
    }
  });

  it("supports multi-keyword search across modules and FAQs", () => {
    expect(searchHelpArticles("异地恢复").some((h) => h.article.slug === "db-ops-backup-dr")).toBe(
      true,
    );
    expect(searchHelpArticles("Ollama").some((h) => h.article.slug === "ai-ocr-flywheel")).toBe(
      true,
    );
    expect(searchHelpArticles("匿名红线").some((h) => h.article.slug === "prices-and-stores")).toBe(
      true,
    );
    expect(searchHelpArticles("人工覆盖锁").length).toBeGreaterThanOrEqual(2);
  });
});
