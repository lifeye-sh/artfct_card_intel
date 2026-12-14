import Link from "next/link";
import { ArrowLeft, Wrench } from "lucide-react";

export function ModulePlannedPlaceholder({
  title,
  phase,
  summary,
  highlights,
}: {
  title: string;
  phase: string;
  summary: string;
  highlights: string[];
}) {
  return (
    <div className="mx-auto max-w-3xl space-y-5 py-6">
      <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-[var(--accent-soft)] text-[var(--accent-primary)]">
            <Wrench className="h-5 w-5" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-lg font-semibold">{title}</h1>
              <span className="rounded-full bg-[var(--accent-soft)] px-2.5 py-0.5 text-xs font-medium text-[var(--accent-primary)]">
                {phase}
              </span>
            </div>
            <p className="mt-0.5 text-sm text-[var(--text-secondary)]">{summary}</p>
          </div>
        </div>

        <div className="mt-5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-4">
          <div className="text-xs font-medium text-[var(--text-muted)]">已定稿规格要点</div>
          <ul className="mt-2 list-disc space-y-1.5 pl-5 text-sm text-[var(--text-secondary)]">
            {highlights.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </div>

        <div className="mt-5 flex items-center gap-3">
          <Link
            href="/"
            className="inline-flex items-center gap-1.5 rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium hover:bg-[var(--bg-subtle)]"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            返回数据健康总览
          </Link>
          <Link
            href="/audit"
            className="inline-flex items-center rounded-md bg-[var(--accent-primary)] px-3 py-1.5 text-xs font-medium text-white hover:bg-[var(--accent-primary-hover)]"
          >
            查看审计与人工锁中心
          </Link>
        </div>
      </div>
    </div>
  );
}
