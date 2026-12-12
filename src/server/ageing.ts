import type { Database } from "@nocobase/database";
import { Op, Transaction, type WhereOptions } from "sequelize";
import { z } from "zod";
import { checkDate, format, InventoryError, parse, QTY_SCALE, VALUE_SCALE } from "./engine";
import { SUMMARY_ROW_LIMIT, type Amounts } from "./movements";

type Row = Record<string, unknown>;

export const AGEING_GROUPINGS = ["itemWarehouse", "item"] as const;
export const DEFAULT_RANGES = [30, 60, 90, 120];

const id = z.union([z.string(), z.number()]).nullish();

export const stockAgeingInput = z
  .object({
    /** The day the stock is aged on. */
    asOf: z.string(),
    /** The upper ends of the age ranges in days, rising; one more range holds the rest. */
    ranges: z
      .array(z.number().int().min(1).max(3650))
      .min(1)
      .max(6)
      .refine((r) => r.every((d, i) => i === 0 || d > (r[i - 1] ?? 0)), {
        message: "The age ranges must rise.",
      })
      .default(DEFAULT_RANGES),
    /** Rows per item and warehouse (default), or per item across the warehouses. */
    groupBy: z.enum(AGEING_GROUPINGS).default("itemWarehouse"),
    item: id,
    warehouse: id,
    /**
     * Slow-moving: only stock not issued for at least this many days (never issued: held
     * at least that long).
     */
    notIssuedFor: z.number().int().min(1).max(36500).nullish(),
  })
  .strict();

/** A move that stands on the day: posted by then, and not cancelled by then. */
export interface AgeMove {
  date: string;
  qty: bigint;
  value: bigint;
}

export interface Aged {
  qty: bigint;
  value: bigint;
  /** One per range, and one for what is older than the last. */
  buckets: Array<{ qty: bigint; value: bigint }>;
  /** Weighted by quantity, in tenths of a day. */
  averageAgeTenths: bigint;
  oldestAge: number;
}

const DAY = 86_400_000;
/** Whole days from `from` to `to` (both YYYY-MM-DD). */
export const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY);

/** a × b ÷ c, rounded half away from zero (c > 0). */
function mulDivRound(a: bigint, b: bigint, c: bigint): bigint {
  const n = a * b;
  const q = (2n * (n < 0n ? -n : n) + c) / (2n * c);
  return n < 0n ? -q : q;
}

/**
 * The age of the stock on hand (as ERPNext's Stock Ageing and Dynamics 365's inventory
 * aging): the quantity on hand is taken from the latest moves into stock back, so the
 * oldest goes out first, and each part is as old as the move it came in with. The cost
 * stays the moving average: each range's value is its share of the stock value.
 *
 * `moves` are in posting order. Null when there is no stock on hand.
 */
export function ageStock(moves: AgeMove[], asOf: string, ranges: number[]): Aged | null {
  let qty = 0n;
  let value = 0n;
  for (const m of moves) {
    qty += m.qty;
    value += m.value;
  }
  if (qty <= 0n) return null;
  const buckets = Array.from({ length: ranges.length + 1 }, () => ({ qty: 0n, value: 0n }));
  const rangeOf = (age: number) => {
    const i = ranges.findIndex((d) => age <= d);
    return i < 0 ? ranges.length : i;
  };
  let left = qty;
  let weighted = 0n;
  let oldestAge = 0;
  for (let i = moves.length - 1; i >= 0 && left > 0n; i--) {
    const m = moves[i];
    if (!m || m.qty <= 0n) continue;
    const take = m.qty < left ? m.qty : left;
    const age = Math.max(0, daysBetween(m.date, asOf));
    const bucket = buckets[rangeOf(age)];
    if (bucket) bucket.qty += take;
    weighted += BigInt(age) * take;
    oldestAge = age;
    left -= take;
  }
  if (left > 0n) {
    // More on hand than came in (stock that went below zero): as old as the oldest part.
    const bucket = buckets[rangeOf(oldestAge)];
    if (bucket) bucket.qty += left;
    weighted += BigInt(oldestAge) * left;
  }
  // Each range's share of the value; the last range with stock takes what is left.
  let rest = value;
  const last = buckets.map((b) => b.qty > 0n).lastIndexOf(true);
  buckets.forEach((b, i) => {
    if (b.qty === 0n) return;
    b.value = i === last ? rest : mulDivRound(value, b.qty, qty);
    rest -= b.value;
  });
  return {
    qty,
    value,
    buckets,
    averageAgeTenths: mulDivRound(weighted, 10n, qty),
    oldestAge,
  };
}

export interface AgeingRow {
  /** Empty when the grouping leaves it out. */
  item: string;
  warehouse: string;
  itemLabel: string;
  warehouseLabel: string;
  qty: string;
  value: string;
  buckets: Amounts[];
  /** Days, to one decimal. */
  averageAge: string;
  oldestAge: number;
  /** The last issue on or before the day (not a return to the supplier), or null. */
  lastIssue: string | null;
  daysSinceIssue: number | null;
}

export interface StockAgeing {
  asOf: string;
  ranges: number[];
  groupBy: (typeof AGEING_GROUPINGS)[number];
  notIssuedFor: number | null;
  /** Transfers between warehouses are left out (rows per item, all warehouses). */
  transfersLeftOut: boolean;
  items: AgeingRow[];
  totals: { qty: string; value: string; buckets: Amounts[] };
  total: number;
  truncated: boolean;
}

const num = (v: unknown, scale: number) =>
  v === null || v === undefined || v === "" ? 0n : parse(v as string | number, scale);
const amounts = (s: { qty: bigint; value: bigint }): Amounts => ({
  qty: format(s.qty, QTY_SCALE),
  value: format(s.value, VALUE_SCALE),
});
const isSet = (v: unknown) => v !== null && v !== undefined;
const dateOf = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v));

/**
 * The stock ageing report, with the slow-moving stock in it (as SAP's MC46): the last
 * issue of each row and, with `notIssuedFor`, only the stock not issued for that long.
 */
export class StockAgeingReport {
  constructor(
    private readonly db: Database,
    private readonly labels: (rows: Row[]) => Promise<{
      items: Map<string, string>;
      warehouses: Map<string, string>;
    }>,
    /** The collections of return profiles: their issues go back to the supplier, not used. */
    private readonly returnCollections: () => Promise<Set<string>>,
  ) {}

  async run(values: unknown): Promise<StockAgeing> {
    const parsed = stockAgeingInput.safeParse(values);
    if (!parsed.success) {
      throw new InventoryError("INVALID_INPUT", parsed.error.issues[0]?.message ?? "Bad input");
    }
    const input = parsed.data;
    const asOf = checkDate(input.asOf, "As of");
    const given = (v: unknown): v is string | number => v !== null && v !== undefined && v !== "";
    const item = given(input.item) ? String(input.item) : null;
    const warehouse = given(input.warehouse) ? String(input.warehouse) : null;
    // Across all warehouses a transfer moves nothing in or out: the stock keeps its age.
    const transfersLeftOut = input.groupBy === "item" && warehouse === null;
    const returns = await this.returnCollections();

    const moves = await this.db.sequelize.transaction(
      { isolationLevel: Transaction.ISOLATION_LEVELS.REPEATABLE_READ },
      (transaction) => {
        const where: Row = { postingDate: { [Op.lte]: asOf } };
        if (item !== null) where.item = item;
        if (warehouse !== null) where.warehouse = warehouse;
        return this.db.getModel("mhdInvMoves").findAll({
          attributes: [
            "id",
            "item",
            "warehouse",
            "qty",
            "value",
            "postingDate",
            "action",
            "sourceCollection",
            "reversalOfId",
          ],
          where: where as WhereOptions,
          order: [
            ["postingDate", "ASC"],
            ["id", "ASC"],
          ],
          raw: true,
          transaction,
        }) as unknown as Promise<Row[]>;
      },
    );
    // A move cancelled by the day is left out with its reversal.
    const reversed = new Set(
      moves.filter((m) => isSet(m.reversalOfId)).map((m) => String(m.reversalOfId)),
    );

    const byKey = new Map<
      string,
      { item: string; warehouse: string; moves: AgeMove[]; lastIssue: string | null }
    >();
    for (const m of moves) {
      if (isSet(m.reversalOfId) || reversed.has(String(m.id))) continue;
      if (transfersLeftOut && m.action === "transfer") continue;
      const i = String(m.item);
      const w = input.groupBy === "item" ? "" : String(m.warehouse);
      const key = JSON.stringify([i, w]);
      let entry = byKey.get(key);
      if (!entry) byKey.set(key, (entry = { item: i, warehouse: w, moves: [], lastIssue: null }));
      const date = dateOf(m.postingDate);
      const qty = num(m.qty, QTY_SCALE);
      entry.moves.push({ date, qty, value: num(m.value, VALUE_SCALE) });
      if (m.action === "issue" && qty < 0n && !returns.has(String(m.sourceCollection))) {
        // In posting order: the last one seen is the latest.
        entry.lastIssue = date;
      }
    }

    const rows = [];
    for (const e of byKey.values()) {
      const aged = ageStock(e.moves, asOf, input.ranges);
      if (!aged) continue;
      const daysSinceIssue = e.lastIssue === null ? null : daysBetween(e.lastIssue, asOf);
      // Slow-moving: not issued for that long; never issued, held at least that long.
      const idle = daysSinceIssue ?? aged.oldestAge;
      if (isSet(input.notIssuedFor) && idle < (input.notIssuedFor ?? 0)) continue;
      rows.push({ ...e, aged, daysSinceIssue });
    }
    const labels = await this.labels(rows.map((r) => ({ item: r.item, warehouse: r.warehouse })));
    const labelled = rows.map((r) => ({
      ...r,
      itemLabel: labels.items.get(r.item) ?? r.item,
      warehouseLabel: r.warehouse ? (labels.warehouses.get(r.warehouse) ?? r.warehouse) : "",
    }));
    labelled.sort(
      (a, b) =>
        a.itemLabel.localeCompare(b.itemLabel) ||
        a.warehouseLabel.localeCompare(b.warehouseLabel) ||
        a.item.localeCompare(b.item) ||
        a.warehouse.localeCompare(b.warehouse),
    );

    const totals = {
      qty: 0n,
      value: 0n,
      buckets: input.ranges.map(() => ({ qty: 0n, value: 0n })).concat({ qty: 0n, value: 0n }),
    };
    for (const { aged } of labelled) {
      totals.qty += aged.qty;
      totals.value += aged.value;
      aged.buckets.forEach((b, i) => {
        const t = totals.buckets[i];
        if (!t) return;
        t.qty += b.qty;
        t.value += b.value;
      });
    }
    return {
      asOf,
      ranges: input.ranges,
      groupBy: input.groupBy,
      notIssuedFor: input.notIssuedFor ?? null,
      transfersLeftOut,
      items: labelled.slice(0, SUMMARY_ROW_LIMIT).map((r) => ({
        item: r.item,
        warehouse: r.warehouse,
        itemLabel: r.itemLabel,
        warehouseLabel: r.warehouseLabel,
        qty: format(r.aged.qty, QTY_SCALE),
        value: format(r.aged.value, VALUE_SCALE),
        buckets: r.aged.buckets.map(amounts),
        averageAge: format(r.aged.averageAgeTenths, 1),
        oldestAge: r.aged.oldestAge,
        lastIssue: r.lastIssue,
        daysSinceIssue: r.daysSinceIssue,
      })),
      totals: {
        qty: format(totals.qty, QTY_SCALE),
        value: format(totals.value, VALUE_SCALE),
        buckets: totals.buckets.map(amounts),
      },
      total: labelled.length,
      truncated: labelled.length > SUMMARY_ROW_LIMIT,
    };
  }
}
