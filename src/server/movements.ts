import type { Database } from "@nocobase/database";
import { Op, Transaction, col, fn, literal, type WhereOptions } from "sequelize";
import { z } from "zod";
import {
  checkDate,
  COST_SCALE,
  format,
  InventoryError,
  mulDiv,
  parse,
  QTY_SCALE,
  VALUE_SCALE,
} from "./engine";

type Row = Record<string, unknown>;

export const GROUPINGS = ["itemWarehouse", "item", "warehouse"] as const;
export type Grouping = (typeof GROUPINGS)[number];

const id = z.union([z.string(), z.number()]).nullish();

export const movementSummaryInput = z
  .object({
    /** The period, both days included. */
    fromDate: z.string(),
    toDate: z.string(),
    /** Rows per item and warehouse (default), per item, or per warehouse. */
    groupBy: z.enum(GROUPINGS).default("itemWarehouse"),
    item: id,
    warehouse: id,
    /** Only moves of this transaction type in In and Out; opening and closing stay whole. */
    transactionType: z.string().nullish(),
  })
  .strict();
export type MovementSummaryInput = z.infer<typeof movementSummaryInput>;

/** Rows listed at most; the totals still cover everything. */
export const SUMMARY_ROW_LIMIT = 2000;

/** Quantity and value of one column. */
export interface Amounts {
  qty: string;
  value: string;
}

export interface SummaryRow {
  /** Empty when the grouping leaves it out. */
  item: string;
  warehouse: string;
  itemLabel: string;
  warehouseLabel: string;
  opening: Amounts;
  in: Amounts;
  out: Amounts;
  closing: Amounts;
  /** Closing value ÷ closing quantity, or null without stock. */
  averageCost: string | null;
}

export interface MovementSummary {
  fromDate: string;
  toDate: string;
  groupBy: Grouping;
  /** Transfers between warehouses are left out of In and Out (rows per item, all warehouses). */
  transfersLeftOut: boolean;
  /** In and Out hold only this transaction type. */
  transactionType: string | null;
  items: SummaryRow[];
  totals: Omit<SummaryRow, "item" | "warehouse" | "itemLabel" | "warehouseLabel">;
  /** Rows in all, listed or not. */
  total: number;
  truncated: boolean;
}

type Sums = { qty: bigint; value: bigint };
type Acc = { opening: Sums; in: Sums; out: Sums; closing: Sums };
const zero = (): Sums => ({ qty: 0n, value: 0n });
const newAcc = (): Acc => ({ opening: zero(), in: zero(), out: zero(), closing: zero() });
const num = (v: unknown, scale: number) =>
  v === null || v === undefined || v === "" ? 0n : parse(v as string | number, scale);

/**
 * Which column a move counts in. A move into stock is In and a move out is Out, by its
 * quantity (its value when the quantity is zero). A cancellation's reversing move counts
 * against the column of the move it reverses, as a negative amount: a cancelled receipt
 * lowers In rather than adding to Out (as ERPNext leaves cancelled entries out).
 */
export function columnOf(direction: number, reversal: boolean): "in" | "out" {
  const original = reversal ? -direction : direction;
  return original < 0 ? "out" : "in";
}

const amounts = (s: Sums): Amounts => ({
  qty: format(s.qty, QTY_SCALE),
  value: format(s.value, VALUE_SCALE),
});

function averageCost(s: Sums): string | null {
  if (s.qty === 0n) return null;
  const cost = mulDiv(
    { value: s.value, scale: VALUE_SCALE },
    { value: 1n, scale: 0 },
    { value: s.qty, scale: QTY_SCALE },
    COST_SCALE,
  );
  return format(cost, COST_SCALE);
}

/**
 * The stock movement summary of a period (as SAP's MB5B, ERPNext's Stock Balance and
 * Dynamics 365's Inventory value report): per item and warehouse, the stock at the start,
 * what came in, what went out, and the stock at the end, in quantity and value.
 *
 * In and Out are read from the moves, at their cost when they were posted; the opening
 * stock is counted back from the balances, which the ledger keeps equal to its moves
 * (the stock consistency check shows any difference). Dimensions are added together.
 */
export class MovementSummarizer {
  constructor(
    private readonly db: Database,
    private readonly labels: (rows: Row[]) => Promise<{
      items: Map<string, string>;
      warehouses: Map<string, string>;
    }>,
  ) {}

  async run(values: unknown): Promise<MovementSummary> {
    const parsed = movementSummaryInput.safeParse(values);
    if (!parsed.success) {
      throw new InventoryError("INVALID_INPUT", parsed.error.issues[0]?.message ?? "Bad input");
    }
    const input = parsed.data;
    const fromDate = checkDate(input.fromDate, "From");
    const toDate = checkDate(input.toDate, "To");
    if (fromDate > toDate) {
      throw new InventoryError("INVALID_INPUT", "From must be on or before To.");
    }
    const given = (v: unknown): v is string | number => v !== null && v !== undefined && v !== "";
    const item = given(input.item) ? String(input.item) : null;
    const warehouse = given(input.warehouse) ? String(input.warehouse) : null;
    const type = input.transactionType || null;
    // Across all warehouses a transfer moves nothing in or out of the company's stock.
    const transfersLeftOut = input.groupBy === "item" && warehouse === null;

    // One snapshot: a posting that commits meanwhile is in every part or in none.
    const groups = await this.db.sequelize.transaction(
      { isolationLevel: Transaction.ISOLATION_LEVELS.REPEATABLE_READ },
      (transaction) => this.read(fromDate, toDate, item, warehouse, transaction),
    );

    const byKey = new Map<string, { item: string; warehouse: string; acc: Acc }>();
    const accOf = (r: Row) => {
      const i = input.groupBy === "warehouse" ? "" : String(r.item);
      const w = input.groupBy === "item" ? "" : String(r.warehouse);
      const key = JSON.stringify([i, w]);
      let entry = byKey.get(key);
      if (!entry) byKey.set(key, (entry = { item: i, warehouse: w, acc: newAcc() }));
      return entry.acc;
    };
    for (const r of groups.before) {
      const acc = accOf(r);
      acc.opening.qty += num(r.qty, QTY_SCALE);
      acc.opening.value += num(r.value, VALUE_SCALE);
    }
    for (const r of groups.during) {
      const acc = accOf(r);
      const qty = num(r.qty, QTY_SCALE);
      const value = num(r.value, VALUE_SCALE);
      acc.closing.qty += qty;
      acc.closing.value += value;
      if (transfersLeftOut && r.action === "transfer") continue;
      if (type !== null && r.transactionType !== type) continue;
      const column = columnOf(Number(r.direction), Number(r.reversal) === 1);
      const sign = column === "in" ? 1n : -1n;
      acc[column].qty += sign * qty;
      acc[column].value += sign * value;
    }
    for (const { acc } of byKey.values()) {
      acc.closing.qty += acc.opening.qty;
      acc.closing.value += acc.opening.value;
    }

    const isEmpty = (a: Acc) =>
      [a.opening, a.in, a.out, a.closing].every((s) => s.qty === 0n && s.value === 0n);
    const entries = [...byKey.values()].filter((e) => !isEmpty(e.acc));
    const labels = await this.labels(
      entries.map((e) => ({ item: e.item, warehouse: e.warehouse })),
    );
    const labelled = entries.map((e) => ({
      ...e,
      itemLabel: e.item ? (labels.items.get(e.item) ?? e.item) : "",
      warehouseLabel: e.warehouse ? (labels.warehouses.get(e.warehouse) ?? e.warehouse) : "",
    }));
    labelled.sort(
      (a, b) =>
        a.itemLabel.localeCompare(b.itemLabel) ||
        a.warehouseLabel.localeCompare(b.warehouseLabel) ||
        a.item.localeCompare(b.item) ||
        a.warehouse.localeCompare(b.warehouse),
    );

    const total = newAcc();
    for (const { acc } of labelled) {
      for (const k of ["opening", "in", "out", "closing"] as const) {
        total[k].qty += acc[k].qty;
        total[k].value += acc[k].value;
      }
    }
    const shown = (acc: Acc) => ({
      opening: amounts(acc.opening),
      in: amounts(acc.in),
      out: amounts(acc.out),
      closing: amounts(acc.closing),
      averageCost: averageCost(acc.closing),
    });
    return {
      fromDate,
      toDate,
      groupBy: input.groupBy,
      transfersLeftOut,
      transactionType: type,
      items: labelled.slice(0, SUMMARY_ROW_LIMIT).map((e) => ({
        item: e.item,
        warehouse: e.warehouse,
        itemLabel: e.itemLabel,
        warehouseLabel: e.warehouseLabel,
        ...shown(e.acc),
      })),
      // An average over different items means nothing.
      totals: {
        ...shown(total),
        averageCost:
          input.groupBy !== "warehouse" && new Set(labelled.map((e) => e.item)).size === 1
            ? averageCost(total.closing)
            : null,
      },
      total: labelled.length,
      truncated: labelled.length > SUMMARY_ROW_LIMIT,
    };
  }

  /** Sums of the moves before the period, and of those in it by kind of move. */
  private async read(
    fromDate: string,
    toDate: string,
    item: string | null,
    warehouse: string | null,
    transaction: Transaction,
  ) {
    const model = this.db.getModel("mhdInvMoves");
    const f = (name: string) => model.rawAttributes[name]?.field ?? name;
    const q = (name: string) => this.db.sequelize.getQueryInterface().quoteIdentifier(f(name));
    const where: Row = {};
    if (item !== null) where.item = item;
    if (warehouse !== null) where.warehouse = warehouse;
    const keys = [
      [col(f("item")), "item"],
      [col(f("warehouse")), "warehouse"],
    ] as const;
    const sums = [
      [fn("SUM", col(f("qty"))), "qty"],
      [fn("SUM", col(f("value"))), "value"],
    ] as const;
    const direction = `CASE WHEN ${q("qty")} > 0 THEN 1 WHEN ${q("qty")} < 0 THEN -1 WHEN ${q("value")} > 0 THEN 1 WHEN ${q("value")} < 0 THEN -1 ELSE 0 END`;
    const reversal = `CASE WHEN ${q("reversalOfId")} IS NULL THEN 0 ELSE 1 END`;
    const during = (await model.findAll({
      attributes: [
        ...keys,
        [col(f("action")), "action"],
        [col(f("transactionType")), "transactionType"],
        [literal(direction), "direction"],
        [literal(reversal), "reversal"],
        ...sums,
      ],
      where: {
        ...where,
        postingDate: { [Op.gte]: fromDate, [Op.lte]: toDate },
      } as WhereOptions,
      group: [
        f("item"),
        f("warehouse"),
        f("action"),
        f("transactionType"),
        literal(direction) as unknown as string,
        literal(reversal) as unknown as string,
      ],
      raw: true,
      transaction,
    })) as unknown as Row[];
    // The stock at the start: the balances now, less the moves from the start on (as
    // SAP's MB5B counts back from the current stock). Reading the moves before the
    // period instead would read the whole history every time.
    const balanceModel = this.db.getModel("mhdInvBalances");
    const bf = (name: string) => balanceModel.rawAttributes[name]?.field ?? name;
    const now = (await balanceModel.findAll({
      attributes: [
        [col(bf("item")), "item"],
        [col(bf("warehouse")), "warehouse"],
        [fn("SUM", col(bf("qty"))), "qty"],
        [fn("SUM", col(bf("value"))), "value"],
      ],
      where: where as WhereOptions,
      group: [bf("item"), bf("warehouse")],
      raw: true,
      transaction,
    })) as unknown as Row[];
    const later = (await model.findAll({
      attributes: [...keys, ...sums],
      where: { ...where, postingDate: { [Op.gt]: toDate } } as WhereOptions,
      group: [f("item"), f("warehouse")],
      raw: true,
      transaction,
    })) as unknown as Row[];
    const negate = (r: Row): Row => ({
      ...r,
      qty: format(-num(r.qty, QTY_SCALE), QTY_SCALE),
      value: format(-num(r.value, VALUE_SCALE), VALUE_SCALE),
    });
    const before = [...now, ...later.map(negate), ...during.map(negate)];
    return { before, during };
  }
}
