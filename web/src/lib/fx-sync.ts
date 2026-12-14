import { recordAuditLog } from "./audit";
import { dbQuery, withTransaction } from "./db";
import {
  computeNextFxRunDisplay,
  getZonedDateAndTime,
  isValidHhmm,
  isValidTimezone,
  parseHkmaOfficialRates,
  parseInvertedBaseHkdRates,
  shouldTriggerScheduledFxSync,
  SUPPORTED_FX_CURRENCIES,
  type FxScheduleRecord,
  type FxSourceProvider,
  type ParsedOfficialFxRate,
} from "./fx-sync-core";

const HKMA_API_URL =
  "https://api.hkma.gov.hk/public/market-data-and-statistics/monthly-statistical-bulletin/er-ir/er-eeri-daily?pagesize=1";
const FRANKFURTER_API_URL = "https://api.frankfurter.dev/v1/latest?base=HKD";
const OPEN_ER_API_URL = "https://open.er-api.com/v6/latest/HKD";
const FX_SCHEDULER_ADVISORY_LOCK_KEY = 904821;
const SCHEDULER_TICK_MS = 30_000;

interface FxSchedulerRuntime {
  started: boolean;
  running: boolean;
  timer: ReturnType<typeof setInterval> | null;
  tableEnsured: boolean;
}

const globalForFx = globalThis as unknown as { __cardIntelFxScheduler?: FxSchedulerRuntime };

function getSchedulerRuntime(): FxSchedulerRuntime {
  if (!globalForFx.__cardIntelFxScheduler) {
    globalForFx.__cardIntelFxScheduler = {
      started: false,
      running: false,
      timer: null,
      tableEnsured: false,
    };
  }
  return globalForFx.__cardIntelFxScheduler;
}

export async function ensureFxScheduleTable(): Promise<void> {
  const rt = getSchedulerRuntime();
  if (rt.tableEnsured) return;
  await dbQuery(`
    CREATE TABLE IF NOT EXISTS admin_ops.fx_sync_schedules (
      schedule_id          SMALLINT PRIMARY KEY DEFAULT 1 CHECK (schedule_id = 1),
      enabled              BOOLEAN NOT NULL DEFAULT TRUE,
      run_time_hhmm        VARCHAR(5) NOT NULL DEFAULT '09:30'
                           CHECK (run_time_hhmm ~ '^(?:[01][0-9]|2[0-3]):[0-5][0-9]$'),
      timezone             VARCHAR(64) NOT NULL DEFAULT 'Asia/Hong_Kong',
      source_provider      VARCHAR(32) NOT NULL DEFAULT 'auto'
                           CHECK (source_provider IN ('auto', 'hkma', 'ecb_frankfurter', 'open_er')),
      currencies           TEXT[] NOT NULL DEFAULT ARRAY['USD','JPY','TWD','CNY','EUR','GBP','HKD'],
      auto_refresh_summary BOOLEAN NOT NULL DEFAULT TRUE,
      last_run_at          TIMESTAMPTZ,
      last_run_local_date  VARCHAR(10),
      last_run_status      VARCHAR(24),
      last_run_source      VARCHAR(64),
      last_run_message     TEXT,
      updated_by           VARCHAR(64) NOT NULL DEFAULT 'system',
      updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await dbQuery(`
    INSERT INTO admin_ops.fx_sync_schedules (
      schedule_id, enabled, run_time_hhmm, timezone, source_provider,
      currencies, auto_refresh_summary, updated_by
    )
    VALUES (
      1, TRUE, '09:30', 'Asia/Hong_Kong', 'auto',
      ARRAY['USD','JPY','TWD','CNY','EUR','GBP','HKD'], TRUE, 'system_seed'
    )
    ON CONFLICT (schedule_id) DO NOTHING
  `);
  rt.tableEnsured = true;
}

function mapScheduleRow(r: Record<string, unknown>): FxScheduleRecord {
  return {
    enabled: Boolean(r.enabled),
    runTimeHhmm: String(r.run_time_hhmm ?? "09:30"),
    timezone: String(r.timezone ?? "Asia/Hong_Kong"),
    sourceProvider: (r.source_provider as FxSourceProvider) ?? "auto",
    currencies: Array.isArray(r.currencies)
      ? (r.currencies as string[])
      : [...SUPPORTED_FX_CURRENCIES],
    autoRefreshSummary: Boolean(r.auto_refresh_summary),
    lastRunAt: (r.last_run_at as string | null) ?? null,
    lastRunLocalDate: (r.last_run_local_date as string | null) ?? null,
    lastRunStatus: (r.last_run_status as string | null) ?? null,
    lastRunSource: (r.last_run_source as string | null) ?? null,
    lastRunMessage: (r.last_run_message as string | null) ?? null,
    updatedBy: String(r.updated_by ?? "system"),
    updatedAt: (r.updated_at as string | null) ?? null,
  };
}

export async function getFxSyncSchedule(): Promise<
  FxScheduleRecord & { nextRunLabel: string; schedulerActive: boolean }
> {
  await ensureFxScheduleTable();
  const res = await dbQuery<Record<string, unknown>>(
    `
    SELECT enabled, run_time_hhmm, timezone, source_provider, currencies,
           auto_refresh_summary, last_run_at::text, last_run_local_date,
           last_run_status, last_run_source, last_run_message,
           updated_by, updated_at::text
    FROM admin_ops.fx_sync_schedules
    WHERE schedule_id = 1
    `,
  );
  const rec = res.rows[0]
    ? mapScheduleRow(res.rows[0])
    : {
        enabled: true,
        runTimeHhmm: "09:30",
        timezone: "Asia/Hong_Kong",
        sourceProvider: "auto" as FxSourceProvider,
        currencies: [...SUPPORTED_FX_CURRENCIES],
        autoRefreshSummary: true,
        lastRunAt: null,
        lastRunLocalDate: null,
        lastRunStatus: null,
        lastRunSource: null,
        lastRunMessage: null,
        updatedBy: "system",
        updatedAt: null,
      };
  return {
    ...rec,
    nextRunLabel: computeNextFxRunDisplay(rec, new Date()),
    schedulerActive: getSchedulerRuntime().started,
  };
}

export async function updateFxSyncSchedule(
  patch: {
    enabled?: boolean;
    runTimeHhmm?: string;
    timezone?: string;
    sourceProvider?: FxSourceProvider;
    currencies?: string[];
    autoRefreshSummary?: boolean;
  },
  actor: string,
): Promise<FxScheduleRecord & { nextRunLabel: string; schedulerActive: boolean }> {
  await ensureFxScheduleTable();

  if (patch.runTimeHhmm !== undefined && !isValidHhmm(patch.runTimeHhmm)) {
    throw new Error("定时更新时间格式须为 HH:MM（例如 09:30）");
  }
  if (patch.timezone !== undefined && !isValidTimezone(patch.timezone)) {
    throw new Error("无效的 IANA 时区标识");
  }

  await withTransaction(async (client) => {
    const prevRes = await client.query<Record<string, unknown>>(
      `SELECT * FROM admin_ops.fx_sync_schedules WHERE schedule_id = 1 FOR UPDATE`,
    );
    const prev = prevRes.rows[0] ?? {};
    const nextEnabled = patch.enabled ?? Boolean(prev.enabled ?? true);
    const nextTime = patch.runTimeHhmm?.trim() ?? String(prev.run_time_hhmm ?? "09:30");
    const nextTz = patch.timezone?.trim() ?? String(prev.timezone ?? "Asia/Hong_Kong");
    const nextProvider = patch.sourceProvider ?? (prev.source_provider as FxSourceProvider) ?? "auto";
    const nextCurrencies =
      patch.currencies && patch.currencies.length > 0
        ? Array.from(new Set(patch.currencies.map((c) => c.trim().toUpperCase())))
        : Array.isArray(prev.currencies)
          ? (prev.currencies as string[])
          : [...SUPPORTED_FX_CURRENCIES];
    const nextAutoRefresh = patch.autoRefreshSummary ?? Boolean(prev.auto_refresh_summary ?? true);

    // If admin moved run_time_hhmm to a later time today, keep last_run_local_date as-is unless explicitly changed;
    // actually if they change run_time_hhmm to a FUTURE time today, clear last_run_local_date so the new time fires today!
    const { localDate, localHHMM } = getZonedDateAndTime(new Date(), nextTz);
    const timeChangedToFutureToday =
      patch.runTimeHhmm !== undefined &&
      patch.runTimeHhmm.trim() !== String(prev.run_time_hhmm ?? "") &&
      nextTime > localHHMM;
    const nextLastLocalDate = timeChangedToFutureToday
      ? null
      : ((prev.last_run_local_date as string | null) ?? null);

    const upd = await client.query<Record<string, unknown>>(
      `
      UPDATE admin_ops.fx_sync_schedules
      SET enabled = $1,
          run_time_hhmm = $2,
          timezone = $3,
          source_provider = $4,
          currencies = $5::text[],
          auto_refresh_summary = $6,
          last_run_local_date = $7,
          updated_by = $8,
          updated_at = NOW()
      WHERE schedule_id = 1
      RETURNING *
      `,
      [
        nextEnabled,
        nextTime,
        nextTz,
        nextProvider,
        nextCurrencies,
        nextAutoRefresh,
        nextLastLocalDate,
        actor,
      ],
    );

    await client
      .query(
        `
        UPDATE admin_ops.pipeline_sources
        SET schedule_enabled = $1,
            run_time_hhmm = $2,
            timezone = $3,
            source_config_json = source_config_json || jsonb_build_object(
              'source_provider', $4::text,
              'auto_refresh_summary', $5::boolean
            ),
            updated_by = $6,
            updated_at = NOW()
        WHERE source_key = 'fx_official'
        `,
        [nextEnabled, nextTime, nextTz, nextProvider, nextAutoRefresh, actor],
      )
      .catch(() => undefined);

    await recordAuditLog(client, {
      actor,
      action: "update",
      schemaName: "admin_ops",
      tableName: "fx_sync_schedules",
      recordPk: "1",
      beforeJson: prev,
      afterJson: upd.rows[0] ?? null,
      changedFields: Object.keys(patch),
      note: `更新每日汇率自动更新配置 (${nextEnabled ? `开启 ${nextTime} ${nextTz}` : "已暂停"}, 源=${nextProvider})`,
    });
  });

  ensureFxSchedulerStarted();
  return getFxSyncSchedule();
}

async function fetchJsonWithTimeout(url: string, timeoutMs = 10_000): Promise<unknown> {
  const res = await fetch(url, {
    headers: { "User-Agent": "ARTFCT-CardIntel-FX-Sync/1.0", Accept: "application/json" },
    cache: "no-store",
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} from ${new URL(url).hostname}`);
  }
  return res.json();
}

async function fetchFromFrankfurter(currencies: readonly string[]): Promise<ParsedOfficialFxRate[]> {
  const data = (await fetchJsonWithTimeout(FRANKFURTER_API_URL)) as {
    date?: string;
    rates?: Record<string, unknown>;
  };
  const rateDate = typeof data.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(data.date)
    ? data.date
    : new Date().toISOString().slice(0, 10);
  return parseInvertedBaseHkdRates(data.rates, rateDate, "ecb_frankfurter", currencies);
}

async function fetchFromOpenEr(currencies: readonly string[]): Promise<ParsedOfficialFxRate[]> {
  const data = (await fetchJsonWithTimeout(OPEN_ER_API_URL)) as {
    time_last_update_utc?: string;
    rates?: Record<string, unknown>;
  };
  const parsedDate = data.time_last_update_utc ? new Date(data.time_last_update_utc) : new Date();
  const rateDate = Number.isNaN(parsedDate.getTime())
    ? new Date().toISOString().slice(0, 10)
    : parsedDate.toISOString().slice(0, 10);
  return parseInvertedBaseHkdRates(data.rates, rateDate, "open_er_api", currencies);
}

async function fetchFromHkma(currencies: readonly string[]): Promise<ParsedOfficialFxRate[]> {
  const data = await fetchJsonWithTimeout(HKMA_API_URL);
  return parseHkmaOfficialRates(data, currencies).rates;
}

export async function fetchOfficialFxRates(
  provider: FxSourceProvider,
  currencies: readonly string[] = SUPPORTED_FX_CURRENCIES,
): Promise<{
  rates: ParsedOfficialFxRate[];
  sourcesUsed: string[];
  errors: string[];
}> {
  const targetCurs = Array.from(
    new Set([...currencies.map((c) => c.trim().toUpperCase()), "HKD"]),
  );
  const byCur = new Map<string, ParsedOfficialFxRate>();
  const sourcesUsed: string[] = [];
  const errors: string[] = [];

  const mergeMissing = (rows: ParsedOfficialFxRate[], label: string) => {
    let added = 0;
    for (const r of rows) {
      if (!byCur.has(r.baseCurrency)) {
        byCur.set(r.baseCurrency, r);
        added += 1;
      }
    }
    if (added > 0 && !sourcesUsed.includes(label)) {
      sourcesUsed.push(label);
    }
  };

  const plan: Array<{ name: string; fn: () => Promise<ParsedOfficialFxRate[]> }> =
    provider === "hkma"
      ? [
          { name: "hkma_official", fn: () => fetchFromHkma(targetCurs) },
          { name: "open_er_api", fn: () => fetchFromOpenEr(targetCurs) },
        ]
      : provider === "open_er"
        ? [
            { name: "open_er_api", fn: () => fetchFromOpenEr(targetCurs) },
            { name: "hkma_official", fn: () => fetchFromHkma(targetCurs) },
          ]
        : provider === "ecb_frankfurter"
          ? [
              { name: "ecb_frankfurter", fn: () => fetchFromFrankfurter(targetCurs) },
              { name: "open_er_api", fn: () => fetchFromOpenEr(targetCurs) },
              { name: "hkma_official", fn: () => fetchFromHkma(targetCurs) },
            ]
          : [
              // auto: ECB Frankfurter official daily reference + Open ER for TWD + HKMA fallback
              { name: "ecb_frankfurter", fn: () => fetchFromFrankfurter(targetCurs) },
              { name: "open_er_api", fn: () => fetchFromOpenEr(targetCurs) },
              { name: "hkma_official", fn: () => fetchFromHkma(targetCurs) },
            ];

  for (const step of plan) {
    const missing = targetCurs.filter((c) => !byCur.has(c));
    if (missing.length === 0) break;
    try {
      const rows = await step.fn();
      mergeMissing(rows, step.name);
    } catch (err) {
      errors.push(`${step.name}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // Always guarantee HKD = 1.000000
  if (!byCur.has("HKD")) {
    byCur.set("HKD", {
      baseCurrency: "HKD",
      quoteCurrency: "HKD",
      rate: 1,
      rateDate: new Date().toISOString().slice(0, 10),
      sourceCode: sourcesUsed[0] ?? "system_anchor",
    });
  }

  return {
    rates: targetCurs
      .map((c) => byCur.get(c))
      .filter((r): r is ParsedOfficialFxRate => Boolean(r)),
    sourcesUsed,
    errors,
  };
}

export async function executeFxSyncNow(params: {
  actor: string;
  trigger: "manual" | "scheduled";
  providerOverride?: FxSourceProvider;
  refreshSummaryOverride?: boolean;
}): Promise<{
  ok: boolean;
  trigger: "manual" | "scheduled";
  updatedCount: number;
  rates: ParsedOfficialFxRate[];
  sourcesUsed: string[];
  summaryRefreshed: { cardsSummarized: number; setsUpdated: number } | null;
  message: string;
}> {
  await ensureFxScheduleTable();
  const schedule = await getFxSyncSchedule();
  const provider = params.providerOverride ?? schedule.sourceProvider;
  const shouldRefreshSummary = params.refreshSummaryOverride ?? schedule.autoRefreshSummary;
  const { localDate } = getZonedDateAndTime(new Date(), schedule.timezone);

  try {
    const fetched = await fetchOfficialFxRates(provider, schedule.currencies);
    const foreignCount = fetched.rates.filter((r) => r.baseCurrency !== "HKD").length;
    if (foreignCount === 0) {
      throw new Error(`所有官方汇率源均拉取失败：${fetched.errors.join("; ")}`);
    }

    const sourceSummary = fetched.sourcesUsed.join(" + ");

    await withTransaction(async (client) => {
      for (const r of fetched.rates) {
        await client.query(
          `
          INSERT INTO price_engine.fx_daily_rates (
            rate_date, base_currency, quote_currency, rate, source_code, captured_at
          )
          VALUES ($1::date, $2, 'HKD', $3, $4, NOW())
          ON CONFLICT (rate_date, base_currency, quote_currency) DO UPDATE SET
            rate = EXCLUDED.rate,
            source_code = EXCLUDED.source_code,
            captured_at = NOW()
          `,
          [r.rateDate, r.baseCurrency, r.rate, r.sourceCode],
        );
      }

      await recordAuditLog(client, {
        actor: params.actor,
        action: "update",
        schemaName: "price_engine",
        tableName: "fx_daily_rates",
        recordPk: localDate,
        beforeJson: null,
        afterJson: {
          trigger: params.trigger,
          provider,
          sourcesUsed: fetched.sourcesUsed,
          rates: fetched.rates,
        },
        changedFields: fetched.rates.map((r) => r.baseCurrency),
        note: `${params.trigger === "scheduled" ? "定时任务" : "手工触发"}从官网拉取更新 ${fetched.rates.length} 组汇率 (${sourceSummary})`,
      });
    });

    let summaryRefreshed: { cardsSummarized: number; setsUpdated: number } | null = null;
    if (shouldRefreshSummary) {
      const refRes = await dbQuery<{ cards_summarized: string; sets_updated: string }>(
        `SELECT cards_summarized, sets_updated FROM price_engine.refresh_card_price_summary()`,
      );
      const row = refRes.rows[0];
      summaryRefreshed = {
        cardsSummarized: Number(row?.cards_summarized ?? 0),
        setsUpdated: Number(row?.sets_updated ?? 0),
      };
    }

    const msg =
      `已更新 ${fetched.rates.length} 组官方汇率（源：${sourceSummary}）` +
      (summaryRefreshed ? `，并刷新 ${summaryRefreshed.cardsSummarized.toLocaleString("zh-CN")} 张卡牌港币参考价` : "");

    await dbQuery(
      `
      UPDATE admin_ops.fx_sync_schedules
      SET last_run_at = NOW(),
          last_run_local_date = $1,
          last_run_status = 'success',
          last_run_source = $2,
          last_run_message = $3
      WHERE schedule_id = 1
      `,
      [localDate, sourceSummary.slice(0, 64), msg],
    );

    return {
      ok: true,
      trigger: params.trigger,
      updatedCount: fetched.rates.length,
      rates: fetched.rates,
      sourcesUsed: fetched.sourcesUsed,
      summaryRefreshed,
      message: msg,
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    await dbQuery(
      `
      UPDATE admin_ops.fx_sync_schedules
      SET last_run_at = NOW(),
          last_run_status = 'failed',
          last_run_message = $1
      WHERE schedule_id = 1
      `,
      [errMsg.slice(0, 400)],
    ).catch(() => undefined);
    throw err;
  }
}

async function runScheduledTick(): Promise<void> {
  const rt = getSchedulerRuntime();
  if (rt.running) return;
  rt.running = true;
  try {
    // Yield to standalone card-intel-worker when an online worker heartbeat is active (prevents double-run)
    const workerRes = await dbQuery<{ online_cnt: number }>(
      `
      SELECT COUNT(*)::int AS online_cnt
      FROM admin_ops.worker_nodes
      WHERE status = 'online'
        AND last_heartbeat_at >= NOW() - INTERVAL '60 seconds'
      `,
    ).catch(() => ({ rows: [{ online_cnt: 0 }] }));
    if ((workerRes.rows[0]?.online_cnt ?? 0) > 0) {
      return;
    }

    await ensureFxScheduleTable();
    const schedule = await getFxSyncSchedule();
    if (!shouldTriggerScheduledFxSync(schedule, new Date())) {
      return;
    }

    // Acquire PostgreSQL advisory lock so concurrent workers never double-execute
    const lockRes = await dbQuery<{ locked: boolean }>(
      `SELECT pg_try_advisory_lock($1) AS locked`,
      [FX_SCHEDULER_ADVISORY_LOCK_KEY],
    );
    if (!lockRes.rows[0]?.locked) return;

    try {
      const fresh = await getFxSyncSchedule();
      if (!shouldTriggerScheduledFxSync(fresh, new Date())) {
        return;
      }
      await executeFxSyncNow({
        actor: "system_fx_scheduler",
        trigger: "scheduled",
      });
    } finally {
      await dbQuery(`SELECT pg_advisory_unlock($1)`, [FX_SCHEDULER_ADVISORY_LOCK_KEY]).catch(() => undefined);
    }
  } catch (err) {
    console.error("[card-intel:fx-scheduler] scheduled FX tick failed:", err instanceof Error ? err.message : err);
  } finally {
    rt.running = false;
  }
}

export function ensureFxSchedulerStarted(): void {
  const rt = getSchedulerRuntime();
  if (rt.started) return;
  rt.started = true;
  // Delay initial tick slightly so Next.js boot finishes cleanly
  const initial = setTimeout(() => {
    void runScheduledTick();
  }, 5_000);
  if (typeof initial.unref === "function") initial.unref();

  rt.timer = setInterval(() => {
    void runScheduledTick();
  }, SCHEDULER_TICK_MS);
  if (typeof rt.timer.unref === "function") rt.timer.unref();
}
