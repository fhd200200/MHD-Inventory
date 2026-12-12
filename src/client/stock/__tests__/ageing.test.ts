import { describe, expect, it } from "vitest";
import { parseRanges, rangeNames } from "../StockAgeing";

describe("parseRanges", () => {
  it("reads rising whole days, with commas or spaces", () => {
    expect(parseRanges("30, 60, 90, 120")).toEqual([30, 60, 90, 120]);
    expect(parseRanges("7 14،30")).toEqual([7, 14, 30]);
  });

  it("refuses what is not rising whole days, or more than six", () => {
    for (const text of ["", "60, 30", "30, 30", "0, 30", "1.5", "a", "1,2,3,4,5,6,7"]) {
      expect(parseRanges(text)).toBeNull();
    }
  });
});

describe("rangeNames", () => {
  it("names each range and the rest", () => {
    expect(rangeNames([30, 60], "Over {{days}}")).toEqual(["0–30", "31–60", "Over 60"]);
  });
});
