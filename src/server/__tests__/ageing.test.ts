import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { ageStock, daysBetween, type AgeMove } from "../ageing";
import { rangeNames } from "../reportXlsx";

/** qty in units (scale 4), value in money (scale 2). */
const move = (date: string, qty: number, value: number): AgeMove => ({
  date,
  qty: BigInt(Math.round(qty * 10_000)),
  value: BigInt(Math.round(value * 100)),
});
const RANGES = [30, 60, 90, 120];
const shown = (b: { qty: bigint; value: bigint }) => [
  Number(b.qty) / 10_000,
  Number(b.value) / 100,
];

describe("daysBetween", () => {
  it("counts whole days, across months and years", () => {
    expect(daysBetween("2026-12-01", "2026-12-01")).toBe(0);
    expect(daysBetween("2026-11-30", "2027-01-01")).toBe(32);
  });
});

describe("ageStock", () => {
  it("takes the stock on hand from the latest receipts back", () => {
    // 100 in at day −100, 50 in at day −20, 80 out: 70 left, 50 new and 20 old.
    const aged = ageStock(
      [move("2026-08-23", 100, 1000), move("2026-11-11", 50, 600), move("2026-11-20", -80, -880)],
      "2026-12-01",
      RANGES,
    );
    expect(aged && shown({ qty: aged.qty, value: aged.value })).toEqual([70, 720]);
    expect(aged?.buckets.map(shown)).toEqual([
      [50, 514.29],
      [0, 0],
      [0, 0],
      [20, 205.71],
      [0, 0],
    ]);
    expect(aged?.oldestAge).toBe(100);
    // (50 × 20 + 20 × 100) / 70 = 42.857…
    expect(aged?.averageAgeTenths).toBe(429n);
  });

  it("puts stock older than the last range in the last column", () => {
    const aged = ageStock([move("2026-01-01", 5, 50)], "2026-12-01", RANGES);
    expect(aged?.buckets.map(shown).at(-1)).toEqual([5, 50]);
  });

  it("has no row without stock on hand", () => {
    expect(
      ageStock([move("2026-11-01", 5, 50), move("2026-11-02", -5, -50)], "2026-12-01", RANGES),
    ).toBeNull();
    expect(ageStock([], "2026-12-01", RANGES)).toBeNull();
  });

  it("ages what is on hand after stock went below zero by the receipt that made it up", () => {
    // 2 issued with no stock (a warehouse that allows it), then 6 in: 4 on hand.
    const aged = ageStock(
      [move("2026-11-01", -2, -20), move("2026-11-21", 6, 60)],
      "2026-12-01",
      RANGES,
    );
    expect(aged?.buckets.map(shown)[0]).toEqual([4, 40]);
    expect(aged?.oldestAge).toBe(10);
  });

  it("keeps quantity and value whole across the ranges", () => {
    const day = fc.integer({ min: 0, max: 400 }).map((d) => {
      const date = new Date(Date.UTC(2026, 0, 1) + d * 86_400_000);
      return date.toISOString().slice(0, 10);
    });
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            date: day,
            qty: fc.bigInt({ min: -50_000n, max: 100_000n }),
            value: fc.bigInt({ min: -5_000n, max: 10_000n }),
          }),
          { maxLength: 20 },
        ),
        (moves) => {
          moves.sort((a, b) => a.date.localeCompare(b.date));
          const aged = ageStock(moves, "2027-03-01", RANGES);
          if (!aged) return;
          expect(aged.buckets.reduce((s, b) => s + b.qty, 0n)).toBe(aged.qty);
          expect(aged.buckets.reduce((s, b) => s + b.value, 0n)).toBe(aged.value);
          expect(aged.oldestAge).toBeGreaterThanOrEqual(0);
        },
      ),
    );
  });
});

describe("rangeNames", () => {
  it("names each range and the rest", () => {
    expect(rangeNames([30, 60, 90], "Over {{days}}")).toEqual([
      "0–30",
      "31–60",
      "61–90",
      "Over 90",
    ]);
  });
});
