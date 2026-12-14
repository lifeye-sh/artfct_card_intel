"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { GitBranch, RefreshCw } from "lucide-react";

interface LineagePayload {
  card_record: {
    card_run_id: string | null;
    card_run_source: string | null;
    card_run_finished_at: string | null;
    card_run_status: string | null;
    updated_at: string | null;
  } | null;
  sales_lineage: Array<{
    source_platform: string;
    run_id: string | null;
    rows_count: number;
    last_ingested_at: string | null;
    run_status: string | null;
  }>;
  pop_lineage: Array<{
    grading_company: string;
    data_origin: string;
    run_id: string | null;
    last_fetched_at: string | null;
    run_status: string | null;
  }>;
  recent_pipeline_events: Array<{
    item_id: number;
    run_id: string;
    target_table: string;
    item_type: string;
    reason: string | null;
    created_at: string;
  }>;
}

export function CardLineagePanel({ canonicalId }: { canonicalId: string }) {
  const [data, setData] = useState<LineagePayload | null>(null);
  const [loading, setLoading] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const res = await fetch(`/api/admin/cards/${encodeURIComponent(canonicalId)}/lineage`, {
        cache: "no-store",
      });
      const json = (await res.json()) as { ok?: boolean } & Partial<LineagePayload>;
      if (json.ok) {
        setData({
          card_record: json.card_record ?? null,
          sales_lineage: json.sales_lineage ?? [],
          pop_lineage: json.pop_lineage ?? [],
          recent_pipeline_events: json.recent_pipeline_events ?? [],
        });
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canonicalId]);

  return (
    <div className="mt-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 text-xs">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-1.5 font-semibold">
          <GitBranch className="h-4 w-4 text-[var(--accent-primary)]" />
          <span>L4 单卡数据血缘溯源（run_id）</span>
        </div>
        <div className="flex items-center gap-2">
          <Link href="/pipelines" className="text-[11px] text-[var(--accent-primary)] hover:underline">
            前往采集与迁入中心 →
          </Link>
          <button
            type="button"
            onClick={() => void load()}
            className="rounded border border-[var(--border-strong)] p-1 hover:bg-[var(--bg-subtle)]"
            title="刷新血缘"
          >
            <RefreshCw className={`h-3 w-3 ${loading ? "animate-spin" : ""}`} />
          </button>
        </div>
      </div>

      {!data ? (
        <div className="py-3 text-[var(--text-muted)]">正在加载单卡溯源信息...</div>
      ) : (
        <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-3">
          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5">
            <div className="text-[11px] font-medium text-[var(--text-muted)]">基础档案最新批次</div>
            {data.card_record?.card_run_id ? (
              <Link
                href={`/pipelines?tab=runs&runId=${encodeURIComponent(data.card_record.card_run_id)}`}
                className="mt-1 block font-mono text-[11px] text-[var(--accent-primary)] hover:underline"
              >
                {data.card_record.card_run_source ?? "pipeline"} · {data.card_record.card_run_id.slice(0, 8)}
              </Link>
            ) : (
              <div className="mt-1 text-[11px] text-[var(--text-secondary)]">基线全量导入 / 手工维护</div>
            )}
            <div className="mt-0.5 font-mono text-[10px] text-[var(--text-muted)]">
              更新：{data.card_record?.updated_at?.slice(0, 19).replace("T", " ") ?? "—"}
            </div>
          </div>

          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5">
            <div className="text-[11px] font-medium text-[var(--text-muted)]">
              外部成交血缘（{data.sales_lineage.length} 组）
            </div>
            {data.sales_lineage.length === 0 ? (
              <div className="mt-1 text-[11px] text-[var(--text-muted)]">暂无外部成交记录</div>
            ) : (
              <div className="mt-1 space-y-1">
                {data.sales_lineage.slice(0, 3).map((s, idx) => (
                  <div key={idx} className="flex items-center justify-between font-mono text-[10px]">
                    <span>
                      {s.source_platform} ({s.rows_count}条)
                    </span>
                    {s.run_id ? (
                      <Link
                        href={`/pipelines?tab=runs&runId=${encodeURIComponent(s.run_id)}`}
                        className="text-[var(--accent-primary)] hover:underline"
                      >
                        {s.run_id.slice(0, 8)}
                      </Link>
                    ) : (
                      <span className="text-[var(--text-muted)]">基线导入</span>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5">
            <div className="text-[11px] font-medium text-[var(--text-muted)]">
              评级 POP 血缘（{data.pop_lineage.length} 机构）
            </div>
            {data.pop_lineage.length === 0 ? (
              <div className="mt-1 text-[11px] text-[var(--text-muted)]">暂无 POP 快照</div>
            ) : (
              <div className="mt-1 space-y-1">
                {data.pop_lineage.slice(0, 3).map((p, idx) => (
                  <div key={idx} className="flex items-center justify-between font-mono text-[10px]">
                    <span>
                      {p.grading_company} ({p.data_origin})
                    </span>
                    {p.run_id ? (
                      <Link
                        href={`/pipelines?tab=runs&runId=${encodeURIComponent(p.run_id)}`}
                        className="text-[var(--accent-primary)] hover:underline"
                      >
                        {p.run_id.slice(0, 8)}
                      </Link>
                    ) : (
                      <span className="text-[var(--text-muted)]">基线导入</span>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
