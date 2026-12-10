import { format, mulDiv, parse } from "./decimal";

/** Decimals kept for quantities, values (base currency) and unit costs. */
export const QTY_SCALE = 4;
export const VALUE_SCALE = 2;
export const COST_SCALE = 6;

/** A balance as the engine sees it: scaled integers (see decimal.ts). */
export interface Balance {
  qty: bigint;
  value: bigint;
  /** The last moving-average unit cost; kept when the quantity drops to zero or below. */
  unitCost: bigint;
  /** "YYYY-MM-DD" of the latest move, or null for a new balance. */
  lastPostingDate: string | null;
}

/** The effect of one move on a balance. */
export interface Applied {
  /** Signed value added to (or taken from) the stock. */
  value: bigint;
  /** intended − applied: a price difference for the cost side to book. Usually 0. */
  variance: bigint;
  after: Balance;
}

const qty = (v: bigint) => ({ value: v, scale: QTY_SCALE });
const money = (v: bigint) => ({ value: v, scale: VALUE_SCALE });
const one = { value: 1n, scale: 0 };

/** Value of `q` units taken out of a balance, at its moving average. */
export function outflowValue(balance: Balance, q: bigint): bigint {
  // The last units carry whatever value is left: no cents stay behind.
  if (q === balance.qty) return balance.value;
  if (balance.qty > 0n) return mulDiv(qty(q), money(balance.value), qty(balance.qty), VALUE_SCALE);
  // Stock is already zero or negative (only when negative stock is allowed).
  return mulDiv(qty(q), { value: balance.unitCost, scale: COST_SCALE }, one, VALUE_SCALE);
}

/** Value of `q` units at a unit cost (cost scale). */
export const valueAt = (q: bigint, unitCost: bigint): bigint =>
  mulDiv(qty(q), { value: unitCost, scale: COST_SCALE }, one, VALUE_SCALE);

/**
 * Applies a signed quantity and its intended signed value to a balance.
 *
 * Stock value follows the quantity (SAP keeps total value and derives the average):
 * - at zero quantity the value is zero;
 * - with stock on hand the value never goes negative.
 * When the intended value would break that (a receipt cancelled after cheaper
 * receipts, for example), the applied value is adjusted and the difference is
 * returned as `variance`.
 */
export function applyMove(
  balance: Balance,
  deltaQty: bigint,
  intendedValue: bigint,
  postingDate: string,
): Applied {
  const qtyAfter = balance.qty + deltaQty;
  let value = intendedValue;
  if (qtyAfter === 0n) value = -balance.value;
  else if (qtyAfter > 0n && balance.value + value < 0n) value = -balance.value;
  const valueAfter = balance.value + value;
  const unitCost =
    qtyAfter > 0n ? mulDiv(money(valueAfter), one, qty(qtyAfter), COST_SCALE) : balance.unitCost;
  return {
    value,
    variance: intendedValue - value,
    after: { qty: qtyAfter, value: valueAfter, unitCost, lastPostingDate: postingDate },
  };
}

/**
 * A document's total value: the sum of its moves' values without their sign, as each
 * line shows its value, so an adjustment's ins and outs do not cancel out.
 */
export function documentTotal(values: string[]): string {
  const total = values.reduce((sum, v) => {
    const value = parse(v, VALUE_SCALE);
    return sum + (value < 0n ? -value : value);
  }, 0n);
  return format(total, VALUE_SCALE);
}
