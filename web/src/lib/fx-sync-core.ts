export type FxSourceProvider = "auto" | "hkma" | "ecb_frankfurter" | "open_er";

export const SUPPORTED_FX_CURRENCIES = ["USD", "JPY", "TWD", "CNY", "EUR", "GBP", "HKD"] as const;
export type SupportedFxCurrency = (typeof SUPPORTED_FX_CURRENCIES)[number];

export const FX_SOURCE_PROVIDERS: ReadonlyArray<{
  id: FxSourceProvider;
  label: string;
  description: string;
}> = [
  {
    id: "auto",
    label: "官方多源优选（推荐）",
    description: "优先拉取欧洲央行 ECB 官方参考汇率 + Open ER-API 补全 TWD，异常时自动回退香港金管局官网 HKMA",
  },
  {
    id: "hkma",
    label: "香港金融管理局官网 (HKMA)",
    description: "直连 api.hkma.gov.hk 每日汇率公告（港币官方基准，按工作日发布）",
  },
  {
    id: "ecb_frankfurter",
    label: "欧洲央行参考汇率 (ECB / Frankfurter)",
    description: "直连 api.frankfurter.dev 欧洲央行官方每日参考汇率（TWD 自动由 Open ER 补齐）",
  },
  {
    id: "open_er",
    label: "Open ER-API 实时全币种",
    description: "直连 open.er-api.com 每日更新全币种实时基准汇率（含 TWD）",
  },
];

export const FX_TIMEZONE_OPTIONS = [
  { value: "Asia/Hong_Kong", label: "香港 / 台北时间 (Asia/Hong_Kong, UTC+8)" },
  { value: "Asia/Shanghai", label: "北京时间 (Asia/Shanghai, UTC+8)" },
  { value: "Asia/Tokyo", label: "东京时间 (Asia/Tokyo, UTC+9)" },
  { value: "UTC", label: "世界协调时间 (UTC)" },
] as const;

export interface FxScheduleRecord {
  enabled: boolean;
  runTimeHhmm: string;
  timezone: string;
  sourceProvider: FxSourceProvider;
  currencies: string[];
  autoRefreshSummary: boolean;
  lastRunAt: string | null;
  lastRunLocalDate: string | null;
  lastRunStatus: string | null;
  lastRunSource: string | null;
  lastRunMessage: string | null;
  updatedBy: string;
  updatedAt: string | null;
}

export interface ParsedOfficialFxRate {
  baseCurrency: string;
  quoteCurrency: "HKD";
  rate: number;
  rateDate: string;
  sourceCode: string;
}

export function roundRate6(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

export function isValidHhmm(raw: string): boolean {
  return /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(raw.trim());
}

export function isValidTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

export function getZonedDateAndTime(
  now: Date,
  timeZone: string,
): { localDate: string; localHHMM: string } {
  const safeTz = isValidTimezone(timeZone) ? timeZone : "Asia/Hong_Kong";
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: safeTz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(now);

  const map: Record<string, string> = {};
  for (const p of parts) {
    if (p.type !== "literal") map[p.type] = p.value;
  }
  const hour = map.hour === "24" ? "00" : map.hour;
  return {
    localDate: `${map.year}-${map.month}-${map.day}`,
    localHHMM: `${hour}:${map.minute}`,
  };
}

/**
 * Decides whether the daily FX sync should trigger at `now`.
 * Fires once per local calendar day once local HH:MM reaches or passes `runTimeHhmm`.
 */
export function shouldTriggerScheduledFxSync(
  schedule: Pick<FxScheduleRecord, "enabled" | "runTimeHhmm" | "timezone" | "lastRunLocalDate">,
  now: Date = new Date(),
): boolean {
  if (!schedule.enabled) return false;
  if (!isValidHhmm(schedule.runTimeHhmm)) return false;
  const { localDate, localHHMM } = getZonedDateAndTime(now, schedule.timezone);
  if (schedule.lastRunLocalDate === localDate) return false;
  return localHHMM >= schedule.runTimeHhmm;
}

export function computeNextFxRunDisplay(
  schedule: Pick<FxScheduleRecord, "enabled" | "runTimeHhmm" | "timezone" | "lastRunLocalDate">,
  now: Date = new Date(),
): string {
  if (!schedule.enabled) return "已暂停自动更新";
  const { localDate, localHHMM } = getZonedDateAndTime(now, schedule.timezone);
  const alreadyRanToday = schedule.lastRunLocalDate === localDate;
  if (!alreadyRanToday && localHHMM < schedule.runTimeHhmm) {
    return `今日 ${schedule.runTimeHhmm} (${schedule.timezone})`;
  }
  if (!alreadyRanToday && localHHMM >= schedule.runTimeHhmm) {
    return `即将执行（今日计划 ${schedule.runTimeHhmm} 待补跑）`;
  }
  return `明日 ${schedule.runTimeHhmm} (${schedule.timezone})`;
}

/**
 * Parses HKMA official daily exchange rate JSON (`er-eeri-daily`).
 * HKMA quotes directly as `1 unit foreign currency = X HKD`.
 */
export function parseHkmaOfficialRates(
  payload: unknown,
  currencies: readonly string[],
): { rates: ParsedOfficialFxRate[]; rateDate: string | null } {
  const rec = (
    payload as { result?: { records?: Array<Record<string, unknown>> } } | null
  )?.result?.records?.[0];
  if (!rec) return { rates: [], rateDate: null };

  const rawDate = String(rec.end_of_day ?? "").trim();
  const rateDate = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : null;
  if (!rateDate) return { rates: [], rateDate: null };

  const out: ParsedOfficialFxRate[] = [];
  for (const rawCur of currencies) {
    const cur = rawCur.trim().toUpperCase();
    if (cur === "HKD") {
      out.push({ baseCurrency: "HKD", quoteCurrency: "HKD", rate: 1, rateDate, sourceCode: "hkma_official" });
      continue;
    }
    const val = Number(rec[cur.toLowerCase()]);
    if (Number.isFinite(val) && val > 0 && val < 1000) {
      out.push({
        baseCurrency: cur,
        quoteCurrency: "HKD",
        rate: roundRate6(val),
        rateDate,
        sourceCode: "hkma_official",
      });
    }
  }
  return { rates: out, rateDate };
}

/**
 * Parses base=HKD JSON maps (`1 HKD = X foreign currency`, e.g. ECB Frankfurter & Open ER-API)
 * and inverts cleanly to `1 unit foreign currency = (1 / X) HKD`.
 */
export function parseInvertedBaseHkdRates(
  ratesMap: Record<string, unknown> | null | undefined,
  rateDate: string,
  sourceCode: string,
  currencies: readonly string[],
): ParsedOfficialFxRate[] {
  if (!ratesMap || !/^\d{4}-\d{2}-\d{2}$/.test(rateDate)) return [];
  const out: ParsedOfficialFxRate[] = [];
  for (const rawCur of currencies) {
    const cur = rawCur.trim().toUpperCase();
    if (cur === "HKD") {
      out.push({ baseCurrency: "HKD", quoteCurrency: "HKD", rate: 1, rateDate, sourceCode });
      continue;
    }
    const perHkd = Number(ratesMap[cur]);
    if (Number.isFinite(perHkd) && perHkd > 0) {
      const toHkd = roundRate6(1 / perHkd);
      if (toHkd > 0 && toHkd < 1000) {
        out.push({
          baseCurrency: cur,
          quoteCurrency: "HKD",
          rate: toHkd,
          rateDate,
          sourceCode,
        });
      }
    }
  }
  return out;
}
