/**
 * Exact fixed-point arithmetic for quantities, costs and values.
 *
 * A number with `scale` decimals is held as a bigint of its value times 10^scale,
 * so 12.5 at scale 4 is 125000n. Floating point is never used: stock values must
 * add up to the cent after thousands of moves.
 */

export class DecimalError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DecimalError";
  }
}

export const MAX_SCALE = 12;

function checkScale(scale: number): void {
  if (!Number.isInteger(scale) || scale < 0 || scale > MAX_SCALE) {
    throw new DecimalError(`Scale must be an integer from 0 to ${MAX_SCALE}: ${scale}`);
  }
}

const pow10 = (n: number): bigint => 10n ** BigInt(n);

/** Divides with rounding half away from zero. */
export function divRound(numerator: bigint, denominator: bigint): bigint {
  if (denominator === 0n) throw new DecimalError("Division by zero");
  const negative = numerator < 0n !== denominator < 0n;
  const n = numerator < 0n ? -numerator : numerator;
  const d = denominator < 0n ? -denominator : denominator;
  const q = (n * 2n + d) / (d * 2n);
  return negative ? -q : q;
}

const PATTERN = /^([+-])?(\d+)(?:\.(\d+))?$/;

/**
 * Parses a decimal string or a finite number to a scaled bigint, rounding half
 * away from zero when it has more decimals than `scale`.
 */
export function parse(input: string | number, scale: number): bigint {
  checkScale(scale);
  let text: string;
  if (typeof input === "number") {
    // Quantities and amounts never come near 1e21; larger numbers have lost precision.
    if (!Number.isFinite(input) || Math.abs(input) >= 1e21) {
      throw new DecimalError(`Number out of range: ${input}`);
    }
    text = toPlain(input);
  } else {
    text = input.trim();
  }
  const match = PATTERN.exec(text);
  if (!match) throw new DecimalError(`Not a decimal number: ${JSON.stringify(input)}`);
  const [, sign, whole, fraction = ""] = match;
  const digits = BigInt(whole + fraction);
  const value =
    fraction.length <= scale
      ? digits * pow10(scale - fraction.length)
      : divRound(digits, pow10(fraction.length - scale));
  return sign === "-" ? -value : value;
}

/**
 * A number without exponent notation, from its shortest exact form ("4.9e-7" →
 * "0.00000049"): moving the decimal point by hand, so nothing is rounded here.
 */
function toPlain(n: number): string {
  const text = String(n);
  const match = /^(-?)(\d+)(?:\.(\d+))?e([+-]\d+)$/i.exec(text);
  if (!match) return text;
  const [, sign = "", whole = "", fraction = "", exp = "0"] = match;
  const digits = whole + fraction;
  const point = whole.length + Number(exp);
  const plain =
    point <= 0
      ? `0.${"0".repeat(-point)}${digits}`
      : point >= digits.length
        ? digits + "0".repeat(point - digits.length)
        : `${digits.slice(0, point)}.${digits.slice(point)}`;
  return sign + plain;
}

/** Formats a scaled bigint with exactly `scale` decimals. */
export function format(value: bigint, scale: number): string {
  checkScale(scale);
  const negative = value < 0n;
  const digits = (negative ? -value : value).toString().padStart(scale + 1, "0");
  const whole = digits.slice(0, digits.length - scale);
  const fraction = digits.slice(digits.length - scale);
  return `${negative ? "-" : ""}${whole}${scale ? `.${fraction}` : ""}`;
}

/** Changes the scale of a value, rounding half away from zero when it shrinks. */
export function rescale(value: bigint, from: number, to: number): bigint {
  checkScale(from);
  checkScale(to);
  return to >= from ? value * pow10(to - from) : divRound(value, pow10(from - to));
}

/**
 * a × b ÷ c with one rounding at the end, each operand and the result at its own
 * scale. Used for "value of the quantity issued = quantity × stock value ÷ stock
 * quantity", so no precision is lost in between.
 */
export function mulDiv(
  a: { value: bigint; scale: number },
  b: { value: bigint; scale: number },
  c: { value: bigint; scale: number },
  resultScale: number,
): bigint {
  checkScale(resultScale);
  // a·b/c at scale (sa + sb − sc); shift to the result scale before dividing.
  const shift = resultScale - (a.scale + b.scale - c.scale);
  const numerator = a.value * b.value * (shift > 0 ? pow10(shift) : 1n);
  const denominator = c.value * (shift < 0 ? pow10(-shift) : 1n);
  return divRound(numerator, denominator);
}
