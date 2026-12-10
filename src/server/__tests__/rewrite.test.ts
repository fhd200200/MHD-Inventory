import { describe, expect, it } from "vitest";
import { sameValue, scaleOf } from "../rewrite";

/** A database with one decimal field of the given scale. */
const db = (scale?: number) =>
  ({
    getCollection: () => ({ getField: () => ({ options: scale === undefined ? {} : { scale } }) }),
  }) as never;

describe("rewrite comparisons", () => {
  it("compare at the field's decimals, at most the engine's", () => {
    expect(scaleOf(db(2), "docs", "total", 6)).toBe(2);
    expect(scaleOf(db(), "docs", "total", 6)).toBe(6);
    // A field of 14 decimals: compared at 12, so a matching value is not listed again.
    const scale = scaleOf(db(14), "lines", "unit_cost", 6);
    expect(scale).toBe(12);
    expect(sameValue("2300.00000000000000", "2300.000000", scale)).toBe(true);
    expect(sameValue("2300.00000000000100", "2300.000000", scale)).toBe(false);
  });

  it("treat an empty value as different, and a number as its decimal", () => {
    expect(sameValue(null, "0.00", 2)).toBe(false);
    expect(sameValue("", "0.00", 2)).toBe(false);
    expect(sameValue(34500, "34500.00", 2)).toBe(true);
    expect(sameValue("34500.004", "34500.00", 2)).toBe(true);
  });
});
