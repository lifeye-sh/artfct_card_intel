import { Suspense } from "react";
import { PipelinesCenterClient } from "@/components/PipelinesCenterClient";

export const dynamic = "force-dynamic";

export default function PipelinesPage() {
  return (
    <Suspense
      fallback={
        <div className="p-6 text-xs text-[var(--text-muted)]">正在加载采集与迁入中心...</div>
      }
    >
      <PipelinesCenterClient />
    </Suspense>
  );
}
