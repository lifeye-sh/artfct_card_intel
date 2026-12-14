import { getDataHealthSnapshot } from "@/lib/health";
import { HealthDashboardClient } from "@/components/HealthDashboardClient";

export const dynamic = "force-dynamic";

export default async function HealthOverviewPage() {
  const snapshot = await getDataHealthSnapshot();
  return <HealthDashboardClient initial={snapshot} />;
}
