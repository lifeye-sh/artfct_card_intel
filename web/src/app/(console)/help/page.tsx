import { Suspense } from "react";
import { HelpCenterClient } from "@/components/HelpCenterClient";

export const dynamic = "force-dynamic";

export default function HelpCenterPage() {
  return (
    <Suspense
      fallback={
        <div className="mx-auto max-w-6xl rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 text-xs text-[var(--text-muted)]">
          正在加载图文帮助中心...
        </div>
      }
    >
      <HelpCenterClient />
    </Suspense>
  );
}
