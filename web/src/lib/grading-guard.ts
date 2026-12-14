export type PopStatus = "available" | "official_unreleased" | "pending";

export interface PopPatchInput {
  pop_availability_status: PopStatus;
  total_graded?: number | null;
  pop_grade_10_pristine?: number | null;
  pop_grade_10_gem?: number | null;
  pop_grade_9_5?: number | null;
  pop_grade_9?: number | null;
  pop_grade_8_and_below?: number | null;
  gem_rate?: number | null;
}

/**
 * Enforces the universal Anti-Zero POP & math integrity rules before DB write:
 *   - Non-`available` status MUST nullify all numeric POP fields & `gem_rate` (zero fake `0`s).
 *   - `available` status validates non-negative ints, top <= total, and 0 <= gem_rate <= 100.
 */
export function sanitizePopSnapshotPatch(
  input: PopPatchInput,
): { ok: true; patch: Record<string, unknown> } | { ok: false; error: string } {
  const status = input.pop_availability_status;
  if (status !== "available") {
    return {
      ok: true,
      patch: {
        pop_availability_status: status,
        total_graded: null,
        pop_grade_10_pristine: null,
        pop_grade_10_gem: null,
        pop_grade_9_5: null,
        pop_grade_9: null,
        pop_grade_8_and_below: null,
        gem_rate: null,
      },
    };
  }

  const numOrNull = (v: number | null | undefined): number | null => {
    if (v === null || v === undefined) return null;
    if (!Number.isFinite(v) || v < 0) return -1;
    return Math.round(v);
  };

  const total = numOrNull(input.total_graded);
  const p10p = numOrNull(input.pop_grade_10_pristine);
  const p10g = numOrNull(input.pop_grade_10_gem);
  const p95 = numOrNull(input.pop_grade_9_5);
  const p9 = numOrNull(input.pop_grade_9);
  const p8 = numOrNull(input.pop_grade_8_and_below);

  if ([total, p10p, p10g, p95, p9, p8].some((n) => n !== null && n < 0)) {
    return { ok: false, error: "POP 存量数值不可为负数" };
  }
  const topSum = (p10p ?? 0) + (p10g ?? 0);
  if (total !== null && topSum > total) {
    return { ok: false, error: "10 分顶分总数不可大于总评级数 (total_graded)" };
  }

  let gemRate: number | null =
    input.gem_rate !== null && input.gem_rate !== undefined && Number.isFinite(input.gem_rate)
      ? Math.round(input.gem_rate * 10000) / 10000
      : null;

  if (total === 0) {
    gemRate = null;
  } else if (gemRate !== null && (gemRate < 0 || gemRate > 100)) {
    return { ok: false, error: "gem_rate 必须在 0 至 100 之间" };
  }

  return {
    ok: true,
    patch: {
      pop_availability_status: "available",
      total_graded: total,
      pop_grade_10_pristine: p10p,
      pop_grade_10_gem: p10g,
      pop_grade_9_5: p95,
      pop_grade_9: p9,
      pop_grade_8_and_below: p8,
      gem_rate: gemRate,
    },
  };
}
