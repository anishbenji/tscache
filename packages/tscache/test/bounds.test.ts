import { describe, expect, it } from "vitest";
import { CoverageIndex } from "../src/coverage";
import { isAligned, slotOf } from "../src/grid";

// Implementer tests (not contract tests): the supported domain is safe
// integers (architecture §4.1), so every ±1 on a slot is exact.
const MAX = Number.MAX_SAFE_INTEGER;
const unit = { interval: 1, alignmentOffset: 0 };

describe("grid rejects values outside the safe-integer range", () => {
  it.each([2 ** 53, -(2 ** 53), 2 ** 60, 1e300])(
    "treats timestamp %d as unaligned",
    (t) => {
      expect(isAligned(t, unit)).toBe(false);
      expect(() => slotOf(t, unit)).toThrow(RangeError);
    },
  );
});

describe("CoverageIndex at the safe-integer bounds", () => {
  it.each(["add", "subtract", "covered", "gaps"] as const)(
    "%s throws RangeError for a slot beyond the safe range",
    (method) => {
      const index = new CoverageIndex();
      expect(() => index[method]({ start: 2 ** 53, end: 2 ** 53 })).toThrow(
        RangeError,
      );
      expect(() => index[method]({ start: -(2 ** 53), end: 0 })).toThrow(
        RangeError,
      );
    },
  );

  it("partitions exactly at both extremes", () => {
    const index = new CoverageIndex();
    index.add({ start: MAX, end: MAX });
    index.add({ start: -MAX, end: -MAX });
    expect(index.gaps({ start: MAX, end: MAX })).toEqual([]);
    expect(index.gaps({ start: -MAX, end: -MAX })).toEqual([]);
    expect(index.covered({ start: MAX - 1, end: MAX })).toEqual([
      { start: MAX, end: MAX },
    ]);
    expect(index.gaps({ start: MAX - 1, end: MAX })).toEqual([
      { start: MAX - 1, end: MAX - 1 },
    ]);
    index.add({ start: MAX - 1, end: MAX - 1 });
    index.add({ start: -MAX + 1, end: -MAX + 1 });
    expect(index.ranges()).toEqual([
      { start: -MAX, end: -MAX + 1 },
      { start: MAX - 1, end: MAX },
    ]);
    index.subtract({ start: MAX, end: MAX });
    index.subtract({ start: -MAX, end: -MAX });
    expect(index.ranges()).toEqual([
      { start: -MAX + 1, end: -MAX + 1 },
      { start: MAX - 1, end: MAX - 1 },
    ]);
  });
});
