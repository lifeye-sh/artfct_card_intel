"use client";

import { useEffect, useMemo, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";

export interface PaginationBarProps {
  page: number;
  pageSize: number;
  total: number;
  onPageChange: (nextPage: number) => void;
  onPageSizeChange?: (nextPageSize: number) => void;
  pageSizeOptions?: number[];
  loading?: boolean;
  unitLabel?: string;
  compact?: boolean;
}

export function PaginationBar({
  page,
  pageSize,
  total,
  onPageChange,
  onPageSizeChange,
  pageSizeOptions = [20, 50, 100],
  loading = false,
  unitLabel = "条",
  compact = false,
}: PaginationBarProps) {
  const totalPages = Math.max(1, Math.ceil(total / Math.max(pageSize, 1)));
  const safePage = Math.min(Math.max(page, 1), totalPages);
  const start = total === 0 ? 0 : (safePage - 1) * pageSize + 1;
  const end = Math.min(total, safePage * pageSize);

  const pageNumbers = useMemo(() => {
    const out: Array<number | "ellipsis"> = [];
    if (totalPages <= 7) {
      for (let i = 1; i <= totalPages; i++) out.push(i);
      return out;
    }
    out.push(1);
    const left = Math.max(2, safePage - 1);
    const right = Math.min(totalPages - 1, safePage + 1);
    if (left > 2) out.push("ellipsis");
    for (let i = left; i <= right; i++) out.push(i);
    if (right < totalPages - 1) out.push("ellipsis");
    out.push(totalPages);
    return out;
  }, [totalPages, safePage]);

  if (total === 0) return null;

  return (
    <div
      className={`flex flex-wrap items-center justify-between gap-2 text-xs ${
        compact
          ? "border-t border-[var(--border-subtle)] pt-2.5"
          : "rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2"
      }`}
    >
      <div className="flex flex-wrap items-center gap-2 text-[var(--text-muted)]">
        <span>
          第 <strong className="text-[var(--text-primary)]">{start}–{end}</strong> {unitLabel} / 共{" "}
          <strong className="text-[var(--text-primary)]">{total.toLocaleString("zh-CN")}</strong> {unitLabel} · 第{" "}
          <strong className="text-[var(--text-primary)]">{safePage}</strong> / {totalPages} 页
        </span>
        {onPageSizeChange && (
          <select
            value={pageSize}
            onChange={(e) => onPageSizeChange(Number(e.target.value))}
            aria-label="每页显示条数"
            className="rounded border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[11px] text-[var(--text-primary)] outline-none"
          >
            {pageSizeOptions.map((opt) => (
              <option key={opt} value={opt}>
                每页 {opt} {unitLabel}
              </option>
            ))}
          </select>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-1">
        <button
          type="button"
          disabled={safePage <= 1 || loading}
          onClick={() => onPageChange(1)}
          className="rounded border border-[var(--border-strong)] px-2 py-1 text-[11px] hover:bg-[var(--bg-subtle)] disabled:cursor-not-allowed disabled:opacity-40"
        >
          首页
        </button>
        <button
          type="button"
          disabled={safePage <= 1 || loading}
          onClick={() => onPageChange(Math.max(1, safePage - 1))}
          className="inline-flex items-center gap-0.5 rounded border border-[var(--border-strong)] px-2 py-1 text-[11px] hover:bg-[var(--bg-subtle)] disabled:cursor-not-allowed disabled:opacity-40"
        >
          <ChevronLeft className="h-3.5 w-3.5" />
          上一页
        </button>
        {pageNumbers.map((item, idx) =>
          item === "ellipsis" ? (
            <span key={`e-${idx}`} className="px-1.5 text-[var(--text-muted)]">
              …
            </span>
          ) : (
            <button
              key={item}
              type="button"
              disabled={loading}
              onClick={() => onPageChange(item)}
              className={`min-w-[26px] rounded px-2 py-1 text-[11px] font-medium ${
                item === safePage
                  ? "bg-[var(--accent-primary)] text-white"
                  : "border border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:bg-[var(--bg-subtle)]"
              }`}
            >
              {item}
            </button>
          ),
        )}
        <button
          type="button"
          disabled={safePage >= totalPages || loading}
          onClick={() => onPageChange(Math.min(totalPages, safePage + 1))}
          className="inline-flex items-center gap-0.5 rounded border border-[var(--border-strong)] px-2 py-1 text-[11px] hover:bg-[var(--bg-subtle)] disabled:cursor-not-allowed disabled:opacity-40"
        >
          下一页
          <ChevronRight className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          disabled={safePage >= totalPages || loading}
          onClick={() => onPageChange(totalPages)}
          className="rounded border border-[var(--border-strong)] px-2 py-1 text-[11px] hover:bg-[var(--bg-subtle)] disabled:cursor-not-allowed disabled:opacity-40"
        >
          末页
        </button>
      </div>
    </div>
  );
}

export function useClientPagination<T>(items: readonly T[], initialPageSize = 20) {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(initialPageSize);
  const total = items.length;
  const totalPages = Math.max(1, Math.ceil(total / Math.max(pageSize, 1)));
  const safePage = Math.min(Math.max(page, 1), totalPages);

  useEffect(() => {
    if (page > totalPages) {
      setPage(totalPages);
    }
  }, [page, totalPages]);

  const pageItems = useMemo(() => {
    const start = (safePage - 1) * pageSize;
    return items.slice(start, start + pageSize);
  }, [items, safePage, pageSize]);

  const handlePageSizeChange = (nextSize: number) => {
    setPageSize(nextSize);
    setPage(1);
  };

  return {
    page: safePage,
    setPage,
    pageSize,
    setPageSize: handlePageSizeChange,
    total,
    pageItems,
  };
}
