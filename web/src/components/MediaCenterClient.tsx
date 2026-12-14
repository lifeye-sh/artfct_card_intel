"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { AlertCircle, CheckCircle2, ImagePlus, RefreshCw, Upload } from "lucide-react";
import { PaginationBar } from "@/components/PaginationBar";
import { CardArtwork, SetCoverArtwork } from "@/components/CatalogMediaImage";

interface MediaQueueRow {
  set_id?: string;
  canonical_id?: string;
  sealed_canonical_id?: string;
  product_category?: string;
  packs_count?: number | null;
  game_code: string;
  language: string;
  set_code: string;
  card_number?: string;
  display_name: string;
  card_count?: number;
  release_year?: number | null;
  cover_url?: string | null;
}

export function MediaCenterClient() {
  const [queue, setQueue] = useState<
    "missing_set_covers" | "missing_sealed_covers" | "missing_card_images" | "upgrade_card_art"
  >("missing_set_covers");
  const [game, setGame] = useState("");
  const [lang, setLang] = useState("");
  const [items, setItems] = useState<MediaQueueRow[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(30);
  const [ossConfigured, setOssConfigured] = useState(true);
  const [loading, setLoading] = useState(false);
  const [uploadingId, setUploadingId] = useState<string | null>(null);
  const [batchProgress, setBatchProgress] = useState<string | null>(null);
  const [toast, setToast] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  useEffect(() => {
    setPage(1);
  }, [queue, game, lang, pageSize]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({
        queue,
        limit: String(pageSize),
        offset: String((page - 1) * pageSize),
      });
      if (game) qs.set("game", game);
      if (lang) qs.set("lang", lang);
      const res = await fetch(`/api/admin/media/queue?${qs.toString()}`, { cache: "no-store" });
      const json = (await res.json()) as {
        ok?: boolean;
        ossConfigured?: boolean;
        total?: number;
        items?: MediaQueueRow[];
        error?: string;
      };
      setOssConfigured(Boolean(json.ossConfigured));
      if (!res.ok || !json.ok) {
        setToast({ kind: "err", text: json.error ?? "加载媒体队列失败" });
        setItems([]);
        setTotal(0);
        return;
      }
      setItems(json.items ?? []);
      setTotal(json.total ?? 0);
    } finally {
      setLoading(false);
    }
  }, [queue, game, lang, page, pageSize]);

  useEffect(() => {
    void load();
  }, [load]);

  const uploadSingle = async (
    file: File,
    targetType: "set_cover" | "sealed_cover" | "card",
    targetId: string,
  ): Promise<boolean> => {
    setUploadingId(targetId);
    try {
      const fd = new FormData();
      fd.append("file", file);
      fd.append("targetType", targetType);
      fd.append("targetId", targetId);
      const res = await fetch("/api/admin/media/upload", { method: "POST", body: fd });
      const json = (await res.json()) as { ok?: boolean; relativePath?: string; error?: string };
      if (!res.ok || !json.ok) {
        setToast({ kind: "err", text: `${targetId}: ${json.error ?? "上传失败"}` });
        return false;
      }
      setToast({ kind: "ok", text: `已转 WebP 上传至 ${json.relativePath} 并加人工覆盖锁` });
      return true;
    } finally {
      setUploadingId(null);
    }
  };

  const handleBatchAutoMatch = async (files: FileList) => {
    const fileArr = Array.from(files);
    if (fileArr.length === 0) return;
    let okCount = 0;
    let skipCount = 0;
    for (let i = 0; i < fileArr.length; i += 1) {
      const f = fileArr[i];
      const stem = f.name.replace(/\.[^.]+$/, "").toLowerCase();
      setBatchProgress(`正在匹配上传 ${i + 1}/${fileArr.length}：${f.name}`);
      const match = items.find((item) => {
        if (queue === "missing_card_images") {
          return item.canonical_id?.toLowerCase() === stem;
        }
        if (queue === "missing_sealed_covers") {
          return item.sealed_canonical_id?.toLowerCase() === stem || item.set_code.toLowerCase() === stem;
        }
        return (
          item.set_code.toLowerCase() === stem ||
          item.set_code.toLowerCase().replace(/[^a-z0-9]/g, "") === stem.replace(/[^a-z0-9]/g, "") ||
          item.set_id?.toLowerCase() === stem
        );
      });
      if (!match) {
        skipCount += 1;
        continue;
      }
      const targetId =
        queue === "missing_card_images"
          ? match.canonical_id!
          : queue === "missing_sealed_covers"
            ? match.sealed_canonical_id!
            : match.set_id!;
      const targetKind =
        queue === "missing_card_images"
          ? "card"
          : queue === "missing_sealed_covers"
            ? "sealed_cover"
            : "set_cover";
      const ok = await uploadSingle(f, targetKind, targetId);
      if (ok) okCount += 1;
    }
    setBatchProgress(null);
    setToast({
      kind: "ok",
      text: `批量上传完成：成功 ${okCount} 张，未匹配文件名跳过 ${skipCount} 张`,
    });
    await load();
  };

  return (
    <div className="mx-auto max-w-7xl space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-xl font-semibold">OSS 媒体资产中心（自动转 WebP + _archive 备份）</h1>
          <p className="mt-0.5 text-xs text-[var(--text-muted)]">
            补齐缺失系列封面（212 套）与缺失卡图；上传后服务端经 sharp 转高质 WebP、备份旧图、回写路径并加人工覆盖锁
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <Link
            href="/pipelines"
            className="rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 py-1.5 font-medium hover:bg-[var(--bg-subtle)]"
          >
            缓存预热与采集中心 →
          </Link>
          <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md bg-[var(--accent-primary)] px-3 py-1.5 font-medium text-white hover:bg-[var(--accent-primary-hover)]">
            <Upload className="h-3.5 w-3.5" />
            批量选图自动按文件名匹配上传
            <input
              type="file"
              multiple
              accept="image/png,image/jpeg,image/webp"
              className="hidden"
              onChange={(e) => {
                if (e.target.files) void handleBatchAutoMatch(e.target.files);
              }}
            />
          </label>
          <button
            type="button"
            onClick={() => void load()}
            className="inline-flex items-center gap-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 py-1.5"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} /> 刷新
          </button>
        </div>
      </div>

      {!ossConfigured && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-800 dark:text-amber-200">
          <span className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>未检测到阿里云 OSS 凭据，请在配置中心填写或配置 .env.local 后启用 OSS 直传与签名预览。</span>
          </span>
          <Link
            href="/settings"
            className="rounded bg-[var(--accent-primary)] px-2.5 py-1 text-[11px] font-medium text-white"
          >
            前往 API 与 OSS 配置 →
          </Link>
        </div>
      )}

      {batchProgress && (
        <div className="rounded-lg border border-[var(--accent-primary)]/40 bg-[var(--accent-soft)] px-3.5 py-2 text-xs">
          {batchProgress}
        </div>
      )}

      {toast && (
        <div
          className={`flex items-center gap-2 rounded-lg border px-3.5 py-2 text-xs ${
            toast.kind === "ok"
              ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
              : "border-rose-500/40 bg-rose-500/10 text-rose-700 dark:text-rose-300"
          }`}
        >
          <CheckCircle2 className="h-4 w-4 shrink-0" />
          <span>{toast.text}</span>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-0.5 text-xs">
          {[
            { k: "missing_set_covers" as const, l: "缺失系列封面队列" },
            { k: "missing_sealed_covers" as const, l: "缺失原封卡盒封面" },
            { k: "missing_card_images" as const, l: "缺失主卡图队列" },
            { k: "upgrade_card_art" as const, l: "待升级包封 (card-art)" },
          ].map((t) => (
            <button
              key={t.k}
              type="button"
              onClick={() => setQueue(t.k)}
              className={`rounded-md px-3 py-1.5 font-medium ${queue === t.k ? "bg-[var(--accent-primary)] text-white" : "text-[var(--text-secondary)]"}`}
            >
              {t.l}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2 text-xs">
          <select value={game} onChange={(e) => setGame(e.target.value)} className="rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 py-1">
            <option value="">全部品牌 (8)</option>
            <option value="PTCG">PTCG</option>
            <option value="OPCG">OPCG</option>
            <option value="YGO">YGO</option>
            <option value="LOR">LOR</option>
            <option value="RFB">RFB</option>
            <option value="MTG">MTG</option>
            <option value="WS">WS</option>
            <option value="UA">UA</option>
          </select>
          <select value={lang} onChange={(e) => setLang(e.target.value)} className="rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2 py-1">
            <option value="">全部语种</option>
            <option value="JP">JP</option>
            <option value="EN">EN</option>
            <option value="TC">TC</option>
            <option value="SC">SC</option>
          </select>
          <span className="text-[var(--text-muted)]">当前队列共：{total.toLocaleString("zh-CN")} 条</span>
        </div>
      </div>

      <div className="overflow-x-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[11px] text-[var(--text-muted)]">
            <tr>
              <th className="w-16 px-3 py-2">默认/现图</th>
              <th className="px-3 py-2">游戏 / 语种</th>
              <th className="px-3 py-2">系列码 / 主键</th>
              <th className="px-3 py-2">名称</th>
              <th className="px-3 py-2">卡数 / 年份</th>
              <th className="px-3 py-2 text-right">上传 WebP</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--border-subtle)]">
            {items.length === 0 ? (
              <tr>
                <td colSpan={6} className="p-8 text-center text-[var(--text-muted)]">
                  {loading ? "加载中..." : "当前筛选条件下队列为空"}
                </td>
              </tr>
            ) : (
              items.map((item) => {
                const targetId =
                  queue === "missing_card_images"
                    ? item.canonical_id!
                    : queue === "missing_sealed_covers"
                      ? item.sealed_canonical_id!
                      : item.set_id!;
                const targetKind =
                  queue === "missing_card_images"
                    ? "card"
                    : queue === "missing_sealed_covers"
                      ? "sealed_cover"
                      : "set_cover";
                return (
                  <tr key={targetId} className="hover:bg-[var(--bg-subtle)]/50">
                    <td className="px-3 py-2">
                      {queue === "missing_card_images" ? (
                        <div className="h-11 w-8 overflow-hidden rounded border border-[var(--border-subtle)] bg-[var(--bg-subtle)]">
                          <CardArtwork
                            src={item.cover_url ?? null}
                            alt={item.display_name}
                            cardNumber={item.card_number}
                            setCode={item.set_code}
                            compact
                          />
                        </div>
                      ) : (
                        <div className="h-10 w-14 overflow-hidden rounded border border-[var(--border-subtle)] bg-[var(--bg-subtle)]">
                          <SetCoverArtwork
                            src={item.cover_url ?? null}
                            alt={item.display_name}
                            setCode={item.set_code}
                            gameCode={item.game_code}
                            langCode={item.language}
                            year={item.release_year}
                            compact
                          />
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-2 font-mono">{item.game_code} / {item.language}</td>
                    <td className="px-3 py-2 font-mono">
                      <div className="font-semibold">{item.set_code}{item.card_number ? ` · ${item.card_number}` : ""}</div>
                      <div className="text-[10px] text-[var(--text-muted)]">{targetId}</div>
                    </td>
                    <td className="px-3 py-2 font-medium">{item.display_name}</td>
                    <td className="px-3 py-2 text-[var(--text-muted)]">
                      {item.card_count != null ? `${item.card_count} 卡` : "—"}{item.release_year ? ` · ${item.release_year}` : ""}
                    </td>
                    <td className="px-3 py-2 text-right">
                      <label className="inline-flex cursor-pointer items-center gap-1 rounded border border-[var(--border-strong)] px-2.5 py-1 text-[11px] font-medium hover:bg-[var(--bg-subtle)]">
                        <ImagePlus className="h-3.5 w-3.5" />
                        {uploadingId === targetId ? "上传中..." : "选图上传"}
                        <input
                          type="file"
                          accept="image/png,image/jpeg,image/webp"
                          className="hidden"
                          disabled={uploadingId === targetId}
                          onChange={async (e) => {
                            const f = e.target.files?.[0];
                            if (f) {
                              const ok = await uploadSingle(f, targetKind, targetId);
                              if (ok) await load();
                            }
                          }}
                        />
                      </label>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      <PaginationBar
        page={page}
        pageSize={pageSize}
        total={total}
        loading={loading}
        onPageChange={setPage}
        onPageSizeChange={(sz) => {
          setPageSize(sz);
          setPage(1);
        }}
        pageSizeOptions={[20, 30, 50, 100]}
      />
    </div>
  );
}
