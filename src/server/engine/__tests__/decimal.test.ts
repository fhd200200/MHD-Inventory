import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { DecimalError, divRound, format, mulDiv, parse, rescale } from "../decimal";

describe("parse", () => {
  it.each([
    ["12.5", 4, 125000n],
    ["-0.0001", 4, -1n],
    ["+3", 2, 300n],
    [" 7.10 ", 2, 710n],
    ["0", 0, 0n],
    [12.5, 4, 125000n],
    [-2.675, 2, -268n],
    [1e-7, 8, 10n],
    // Just below half a unit at scale 6: no rounding while expanding the exponent.
    [4.999999999999999e-7, 6, 0n],
    [-4.999999999999999e-7, 6, 0n],
    [1.5e-7, 7, 2n],
    [2.5e-10, 10, 3n],
    [123456789012345680000, 0, 123456789012345680000n],
  ] as const)("%j at scale %i", (input, scale, expected) => {
    expect(parse(input, scale)).toBe(expected);
  });

  it("rounds half away from zero", () => {
    expect(parse("0.125", 2)).toBe(13n);
    expect(parse("-0.125", 2)).toBe(-13n);
    expect(parse("0.124", 2)).toBe(12n);
  });

  it.each(["", "abc", "1.", ".5", "1e3", "1,000", "--1"])("rejects %j", (input) => {
    expect(() => parse(input, 2)).toThrow(DecimalError);
  });

  it("rejects non-finite numbers and bad scales", () => {
    expect(() => parse(Number.NaN, 2)).toThrow(DecimalError);
    expect(() => parse(Number.POSITIVE_INFINITY, 2)).toThrow(DecimalError);
    expect(() => parse(1e21, 0)).toThrow(DecimalError);
    expect(() => parse("1", -1)).toThrow(DecimalError);
    expect(() => parse("1", 1.5)).toThrow(DecimalError);
    expect(() => parse("1", 13)).toThrow(DecimalError);
  });
});

describe("format", () => {
  it.each([
    [125000n, 4, "12.5000"],
    [-1n, 4, "-0.0001"],
    [0n, 2, "0.00"],
    [42n, 0, "42"],
  ] as const)("%s at scale %i", (value, scale, expected) => {
    expect(format(value, scale)).toBe(expected);
  });

  it("round-trips with parse", () => {
    fc.assert(
      fc.property(fc.bigInt({ min: -(10n ** 18n), max: 10n ** 18n }), fc.nat(8), (v, s) => {
        expect(parse(format(v, s), s)).toBe(v);
      }),
    );
  });
});

describe("divRound", () => {
  it("rounds half away from zero for every sign", () => {
    expect(divRound(5n, 2n)).toBe(3n);
    expect(divRound(-5n, 2n)).toBe(-3n);
    expect(divRound(5n, -2n)).toBe(-3n);
    expect(divRound(-5n, -2n)).toBe(3n);
    expect(divRound(4n, 3n)).toBe(1n);
  });

  it("refuses division by zero", () => {
    expect(() => divRound(1n, 0n)).toThrow(DecimalError);
  });
});

describe("rescale", () => {
  it("grows exactly and shrinks with rounding", () => {
    expect(rescale(125n, 2, 4)).toBe(12500n);
    expect(rescale(12345n, 4, 2)).toBe(123n);
    expect(rescale(12350n, 4, 2)).toBe(124n);
    expect(rescale(7n, 3, 3)).toBe(7n);
  });
});

describe("mulDiv", () => {
  const q = (v: string) => ({ value: parse(v, 4), scale: 4 });
  const m = (v: string) => ({ value: parse(v, 2), scale: 2 });

  it("prices an issue from the stock value", () => {
    // 40 t worth 92,000.00 in stock; issuing 15 t takes 34,500.00.
    expect(format(mulDiv(q("15"), m("92000"), q("40"), 2), 2)).toBe("34500.00");
  });

  it("rounds once, at the end", () => {
    // 1 of 3 units worth 100.00 is 33.33; 2 of 3 is 66.67.
    expect(format(mulDiv(q("1"), m("100"), q("3"), 2), 2)).toBe("33.33");
    expect(format(mulDiv(q("2"), m("100"), q("3"), 2), 2)).toBe("66.67");
  });

  it("supports a result scale above the operands", () => {
    // Average cost 100.00 / 3 at 6 decimals.
    expect(format(mulDiv(m("100"), q("1"), q("3"), 6), 6)).toBe("33.333333");
  });

  it("refuses a zero divisor", () => {
    expect(() => mulDiv(q("1"), m("1"), q("0"), 2)).toThrow(DecimalError);
  });
});
