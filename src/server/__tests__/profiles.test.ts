import { describe, expect, it } from "vitest";
import { baseUnitCost } from "../profiles";

describe("baseUnitCost", () => {
  it("keeps a cost in base currency and base unit as it is", () => {
    expect(baseUnitCost("2480", undefined, null)).toBe("2480");
    expect(baseUnitCost("2480", "1", "1")).toBe("2480");
    expect(baseUnitCost("", "3.6725", null)).toBeNull();
  });

  it("converts the currency and the unit in one step, rounded once", () => {
    // 6141.9617 × 1.173482 ÷ 1000 = 7.2074814996…: rounding after the rate first would
    // give 7.207482.
    expect(baseUnitCost("6141.9617", "1.173482", "1000")).toBe("7.207481");
    expect(baseUnitCost("544.5", "3.6725", null)).toBe("1999.676250");
    expect(baseUnitCost("2300", undefined, "1000")).toBe("2.300000");
  });

  it("refuses an empty, zero or negative exchange rate when the profile has one", () => {
    expect(baseUnitCost("2480", null, null)).toBeNaN();
    expect(baseUnitCost("2480", "", null)).toBeNaN();
    expect(baseUnitCost("2480", "0", null)).toBeNaN();
    expect(baseUnitCost("2480", 0, "1000")).toBeNaN();
    expect(baseUnitCost("2480", "-3.6725", null)).toBeNaN();
  });
});
