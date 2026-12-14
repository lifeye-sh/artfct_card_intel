import { describe, expect, it } from "vitest";
import {
  computeNextFxRunDisplay,
  getZonedDateAndTime,
  isValidHhmm,
  parseHkmaOfficialRates,
  parseInvertedBaseHkdRates,
  shouldTriggerScheduledFxSync,
} from "../src/lib/fx-sync-core";

describe("fx-sync-core official parsers and daily scheduler logic", () => {
  it("validates HH:MM time strings strictly", () => {
    expect(isValidHhmm("00:00")).toBe(true);
    expect(isValidHhmm("09:30")).toBe(true);
    expect(isValidHhmm("23:59")).toBe(true);
    expect(isValidHhmm("24:00")).toBe(false);
    expect(isValidHhmm("9:30")).toBe(false);
    expect(isValidHhmm("12:60")).toBe(false);
  });

  it("parses HKMA direct HKD quotes accurately", () => {
    const parsed = parseHkmaOfficialRates(
      {
        result: {
          records: [
            { end_of_day: "2026-12-07", usd: 7.831, jpy: 0.04901, cny: 1.17695, twd: 0.251 },
          ],
        },
      },
      ["USD", "JPY", "TWD", "HKD"],
    );
    expect(parsed.rateDate).toBe("2026-12-07");
    expect(parsed.rates.find((r) => r.baseCurrency === "USD")?.rate).toBe(7.831);
    expect(parsed.rates.find((r) => r.baseCurrency === "JPY")?.rate).toBe(0.04901);
    expect(parsed.rates.find((r) => r.baseCurrency === "HKD")?.rate).toBe(1);
  });

  it("inverts base=HKD ECB/OpenER quotes to 1 unit CCY = X HKD", () => {
    const rows = parseInvertedBaseHkdRates(
      { USD: 0.12765, JPY: 20.479, TWD: 4.20772 },
      "2026-12-08",
      "ecb_frankfurter",
      ["USD", "JPY", "TWD", "HKD"],
    );
    expect(rows.find((r) => r.baseCurrency === "USD")?.rate).toBeCloseTo(7.833921, 5);
    expect(rows.find((r) => r.baseCurrency === "JPY")?.rate).toBeCloseTo(0.048831, 5);
    expect(rows.find((r) => r.baseCurrency === "TWD")?.rate).toBeCloseTo(0.237658, 5);
    expect(rows.find((r) => r.baseCurrency === "HKD")?.rate).toBe(1);
  });

  it("triggers exactly once per local calendar day once HH:MM is reached", () => {
    // 2026-12-08 09:30 HKT == 2026-12-08T01:30:00Z
    const before = new Date("2026-12-08T01:29:00Z");
    const exact = new Date("2026-12-08T01:30:00Z");
    const after = new Date("2026-12-08T02:15:00Z");

    expect(getZonedDateAndTime(exact, "Asia/Hong_Kong")).toEqual({
      localDate: "2026-12-08",
      localHHMM: "09:30",
    });

    const baseSched = {
      enabled: true,
      runTimeHhmm: "09:30",
      timezone: "Asia/Hong_Kong",
      lastRunLocalDate: "2026-12-07",
    };

    expect(shouldTriggerScheduledFxSync(baseSched, before)).toBe(false);
    expect(shouldTriggerScheduledFxSync(baseSched, exact)).toBe(true);
    expect(shouldTriggerScheduledFxSync(baseSched, after)).toBe(true);
    expect(
      shouldTriggerScheduledFxSync({ ...baseSched, lastRunLocalDate: "2026-12-08" }, after),
    ).toBe(false);
    expect(
      shouldTriggerScheduledFxSync({ ...baseSched, enabled: false }, after),
    ).toBe(false);

    expect(computeNextFxRunDisplay(baseSched, before)).toContain("今日 09:30");
    expect(
      computeNextFxRunDisplay({ ...baseSched, lastRunLocalDate: "2026-12-08" }, after),
    ).toContain("明日 09:30");
  });
});
