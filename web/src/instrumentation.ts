export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { ensureIntegrationSettingsLoaded } = await import("@/lib/integration-settings");
    await ensureIntegrationSettingsLoaded().catch(() => undefined);
    const { ensureFxSchedulerStarted } = await import("@/lib/fx-sync");
    ensureFxSchedulerStarted();
  }
}
