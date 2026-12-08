import { InventoryError } from "./errors";

/** Named values, such as `{ project: "12" }`: stock dimensions or move attributes. */
export type Dimensions = Record<string, string>;

/** Identifies one balance row: an item in a warehouse with its dimension values. */
export interface StockKey {
  item: string;
  warehouse: string;
  dimKey: string;
}

const NAME = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;

/**
 * Cleans raw dimension values: names must be identifiers, values become strings, and
 * empty values (null, undefined, "") are dropped, so "no project" and a missing
 * project are the same balance.
 */
export function normalizeDimensions(raw: unknown): Dimensions {
  if (raw === null || raw === undefined) return {};
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new InventoryError("INVALID_INPUT", "Dimensions and attributes must be objects.");
  }
  const out: Dimensions = {};
  for (const [name, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!NAME.test(name)) {
      throw new InventoryError("INVALID_INPUT", `Invalid dimension name: ${name}`);
    }
    if (value === null || value === undefined || value === "") continue;
    if (typeof value !== "string" && typeof value !== "number" && typeof value !== "bigint") {
      throw new InventoryError("INVALID_INPUT", `Dimension ${name} must be a string or a number.`);
    }
    out[name] = String(value);
  }
  return out;
}

/**
 * A stable text form of the dimensions, used in the balance's unique key:
 * sorted `name=value` pairs joined by "|", values URI-encoded. No dimensions: "".
 */
export function dimKeyOf(dimensions: Dimensions): string {
  return Object.keys(dimensions)
    .sort()
    .map((name) => `${name}=${encodeURIComponent(dimensions[name] as string)}`)
    .join("|");
}

/** One string per balance, for maps and for the lock order. */
export const keyString = (key: StockKey): string =>
  JSON.stringify([key.item, key.warehouse, key.dimKey]);

/** The order in which balances are locked, the same in every transaction (no deadlocks). */
export function compareKeys(a: StockKey, b: StockKey): number {
  const x = keyString(a);
  const y = keyString(b);
  return x < y ? -1 : x > y ? 1 : 0;
}
