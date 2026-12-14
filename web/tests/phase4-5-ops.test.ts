import { describe, expect, it } from "vitest";
import { sanitizePopSnapshotPatch } from "@/lib/grading-guard";

describe("Phase 4 anti-zero POP guard", () => {
  it("forces all numeric POP columns and gem_rate to null when status is not available", () => {
    const res = sanitizePopSnapshotPatch({
      pop_availability_status: "official_unreleased",
      total_graded: 0,
      pop_grade_10_pristine: 0,
      pop_grade_10_gem: 0,
      pop_grade_9_5: 0,
      pop_grade_9: 0,
      pop_grade_8_and_below: 0,
      gem_rate: 0,
    });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.patch).toEqual({
        pop_availability_status: "official_unreleased",
        total_graded: null,
        pop_grade_10_pristine: null,
        pop_grade_10_gem: null,
        pop_grade_9_5: null,
        pop_grade_9: null,
        pop_grade_8_and_below: null,
        gem_rate: null,
      });
    }
  });

  it("rejects top > total, negative counts, and out-of-range gem_rate", () => {
    expect(
      sanitizePopSnapshotPatch({
        pop_availability_status: "available",
        total_graded: 10,
        pop_grade_10_pristine: 5,
        pop_grade_10_gem: 8,
      }).ok,
    ).toBe(false);

    expect(
      sanitizePopSnapshotPatch({
        pop_availability_status: "available",
        total_graded: -1,
      }).ok,
    ).toBe(false);

    expect(
      sanitizePopSnapshotPatch({
        pop_availability_status: "available",
        total_graded: 100,
        gem_rate: 125,
      }).ok,
    ).toBe(false);
  });

  it("nullifies gem_rate when available total_graded is 0 and accepts valid numbers", () => {
    const zeroTotal = sanitizePopSnapshotPatch({
      pop_availability_status: "available",
      total_graded: 0,
      gem_rate: 50,
    });
    expect(zeroTotal.ok).toBe(true);
    if (zeroTotal.ok) {
      expect(zeroTotal.patch.gem_rate).toBeNull();
    }

    const valid = sanitizePopSnapshotPatch({
      pop_availability_status: "available",
      total_graded: 200,
      pop_grade_10_pristine: 10,
      pop_grade_10_gem: 110,
      pop_grade_9: 60,
      pop_grade_8_and_below: 20,
      gem_rate: 60,
    });
    expect(valid.ok).toBe(true);
    if (valid.ok) {
      expect(valid.patch.total_graded).toBe(200);
      expect(valid.patch.gem_rate).toBe(60);
    }
  });
});
