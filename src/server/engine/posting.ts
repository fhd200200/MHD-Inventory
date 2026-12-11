import { format, mulDiv, parse } from "./decimal";
import { InventoryError } from "./errors";
import { dimKeyOf, keyString, normalizeDimensions, type Dimensions, type StockKey } from "./keys";
import {
  applyMove,
  COST_SCALE,
  outflowValue,
  QTY_SCALE,
  valueAt,
  VALUE_SCALE,
  type Balance,
} from "./valuation";

/** The fixed actions; transaction types are defined on top of them. */
export const ACTIONS = ["receive", "issue", "transfer", "adjust", "count"] as const;
export type Action = (typeof ACTIONS)[number];

/** A document line, as read from the document through its profile. */
export interface LineInput {
  lineId: string;
  item: string;
  warehouse: string;
  /** Transfers only: the receiving warehouse. */
  toWarehouse?: string | null;
  /** Stock dimensions: part of the balance key (project stock, later lot or bin). */
  dimensions?: unknown;
  /**
   * Facts about the move that do not split the stock, such as the project or cost
   * code an issue is charged to. Stored on the move and sent with the event.
   */
  attributes?: unknown;
  /**
   * Positive, in the item's base unit; adjustments may be negative (a shortage). A count
   * gives the quantity found, zero or more: the move is the difference from the stock.
   */
  qty: string | number;
  /**
   * Receipts, and positive adjustments and counts (optional: the current average by
   * default).
   */
  unitCost?: string | number | null;
}

export interface PostingRequest {
  action: Action;
  postingDate: string;
  lines: LineInput[];
  /**
   * The document has lines, but none of them moves stock (a profile's line condition
   * left them all out): the posting is recorded with no moves.
   */
  noStockLines?: boolean;
}

/** Stock rules for a warehouse. */
export interface WarehouseRules {
  allowNegative: boolean;
}

export interface Rules {
  /** Postings dated on or before this day ("YYYY-MM-DD") are refused. */
  lockedThrough: string | null;
  warehouse: (warehouse: string) => WarehouseRules;
}

/** One ledger row to write. Amounts are scaled integers; see valuation.ts for scales. */
export interface PlannedMove extends StockKey {
  lineId: string;
  dimensions: Dimensions;
  attributes: Dimensions;
  qty: bigint;
  unitCost: bigint;
  value: bigint;
  variance: bigint;
  qtyAfter: bigint;
  valueAfter: bigint;
  /** Cancels only: the move this one reverses. */
  reversalOf?: string;
}

export interface Plan {
  moves: PlannedMove[];
  /** The new state of every balance the plan touches, by keyString. */
  balances: Map<string, { key: StockKey; dimensions: Dimensions; balance: Balance }>;
}

const present = (v: unknown): boolean =>
  (typeof v === "string" || typeof v === "number") && String(v).trim() !== "";

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** "2026-02-31" has the right shape but is not a day: Date.parse would roll it over. */
function isCalendarDate(value: string): boolean {
  const [y, m, d] = value.split("-").map(Number) as [number, number, number];
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

export function checkDate(value: unknown, label: string): string {
  if (typeof value !== "string" || !DATE.test(value) || !isCalendarDate(value)) {
    throw new InventoryError("INVALID_INPUT", `${label} must be a date (YYYY-MM-DD).`);
  }
  return value;
}

function checkId(value: unknown, label: string): string {
  if (!present(value)) {
    throw new InventoryError("INVALID_INPUT", `${label} is required.`);
  }
  return String(value);
}

/** No value: null, an empty string, or NaN (what an empty quantity maps to). */
function isEmpty(value: unknown): boolean {
  return (
    value === null ||
    value === undefined ||
    (typeof value === "string" && value.trim() === "") ||
    (typeof value === "number" && Number.isNaN(value))
  );
}

function amount(value: unknown, scale: number, label: string): bigint {
  if (typeof value !== "string" && typeof value !== "number") {
    throw new InventoryError("INVALID_INPUT", `${label} must be a number.`);
  }
  try {
    return parse(value, scale);
  } catch {
    throw new InventoryError("INVALID_INPUT", `${label} must be a number.`);
  }
}

/** The balances a request touches, so the caller can lock and load them first. */
export function keysOf(request: PostingRequest): StockKey[] {
  const keys = new Map<string, StockKey>();
  for (const line of Array.isArray(request.lines) ? request.lines : []) {
    // Lines without an item or warehouse are refused by planPosting.
    if (!present(line.item) || !present(line.warehouse)) continue;
    const dimKey = dimKeyOf(normalizeDimensions(line.dimensions));
    for (const warehouse of [
      line.warehouse,
      request.action === "transfer" ? line.toWarehouse : null,
    ]) {
      if (warehouse === null || warehouse === undefined) continue;
      const key = { item: String(line.item), warehouse: String(warehouse), dimKey };
      keys.set(keyString(key), key);
    }
  }
  return [...keys.values()];
}

/**
 * Turns a posting request into ledger moves against the current balances. Pure:
 * the caller loads (and locks) the balances and writes the result.
 *
 * Lines are applied in order, so the same item on two lines is checked against the
 * stock left by the first line.
 */
export function planPosting(
  request: PostingRequest,
  current: (key: StockKey) => Balance,
  rules: Rules,
): Plan {
  if (!ACTIONS.includes(request.action)) {
    throw new InventoryError("INVALID_INPUT", `Unknown action: ${String(request.action)}`);
  }
  const postingDate = checkDate(request.postingDate, "Posting date");
  checkPeriod(postingDate, rules);
  if (!Array.isArray(request.lines)) {
    throw new InventoryError("INVALID_INPUT", "The document has no lines.");
  }
  if (request.lines.length === 0 && !request.noStockLines) {
    throw new InventoryError("INVALID_INPUT", "The document has no lines.");
  }

  const state = new State(current, rules, postingDate);
  // A count: the line that counted each balance, so a balance is counted once.
  const counted = new Map<string, number>();
  request.lines.forEach((line, index) => {
    const label = `Line ${index + 1}`;
    const lineId = checkId(line.lineId, `${label}: line id`);
    const item = checkId(line.item, `${label}: item`);
    const warehouse = checkId(line.warehouse, `${label}: warehouse`);
    const dimensions = normalizeDimensions(line.dimensions);
    const attributes = normalizeDimensions(line.attributes);
    const at = { item, warehouse, dimKey: dimKeyOf(dimensions) };
    // A count line left empty (as "Get items from" fills them) was not counted yet.
    if (request.action === "count" && isEmpty(line.qty)) {
      throw new InventoryError(
        "COUNT_QTY_MISSING",
        `${label}: no counted quantity; write 0 if none was found.`,
        400,
        { line: index + 1, ...at },
      );
    }
    const q = amount(line.qty, QTY_SCALE, `${label}: quantity`);
    const base = { lineId, dimensions, attributes };

    switch (request.action) {
      case "receive": {
        positive(q, label);
        const cost = amount(line.unitCost, COST_SCALE, `${label}: unit cost`);
        if (cost < 0n)
          throw new InventoryError("INVALID_INPUT", `${label}: unit cost is negative.`);
        state.inflow(at, base, q, valueAt(q, cost));
        break;
      }
      case "issue":
        positive(q, label);
        state.outflow(at, base, q);
        break;
      case "transfer": {
        positive(q, label);
        const to = checkId(line.toWarehouse, `${label}: receiving warehouse`);
        if (to === warehouse) {
          throw new InventoryError("INVALID_INPUT", `${label}: transfer to the same warehouse.`);
        }
        const out = state.outflow(at, base, q);
        state.inflow({ ...at, warehouse: to }, base, q, -out.value);
        break;
      }
      case "adjust": {
        if (q === 0n) throw new InventoryError("INVALID_INPUT", `${label}: quantity is zero.`);
        if (q < 0n) {
          state.outflow(at, base, -q);
        } else {
          const given = line.unitCost;
          const cost =
            given === null || given === undefined || given === ""
              ? state.balance(at).unitCost
              : amount(given, COST_SCALE, `${label}: unit cost`);
          if (cost < 0n) {
            throw new InventoryError("INVALID_INPUT", `${label}: unit cost is negative.`);
          }
          state.inflow(at, base, q, valueAt(q, cost));
        }
        break;
      }
      case "count": {
        // As ERPNext's Stock Reconciliation and Odoo's inventory adjustment: the line
        // gives what was found, and the move is the difference from the stock.
        if (q < 0n) {
          throw new InventoryError("INVALID_INPUT", `${label}: counted quantity is negative.`);
        }
        const first = counted.get(keyString(at));
        if (first !== undefined) {
          throw new InventoryError(
            "INVALID_INPUT",
            `${label}: the item is counted on line ${first} too, in the same warehouse.`,
          );
        }
        counted.set(keyString(at), index + 1);
        const before = state.balance(at);
        const difference = q - before.qty;
        if (difference < 0n) {
          // A shortage leaves at the average, as any issue does.
          state.outflow(at, base, -difference);
        } else if (difference > 0n) {
          const given = line.unitCost;
          const cost =
            given === null || given === undefined || given === ""
              ? before.unitCost
              : amount(given, COST_SCALE, `${label}: unit cost`);
          if (cost < 0n) {
            throw new InventoryError("INVALID_INPUT", `${label}: unit cost is negative.`);
          }
          // Found stock of an item never received here has no average to value it at.
          if (cost === 0n && (given === null || given === undefined || given === "")) {
            throw new InventoryError(
              "COUNT_COST_MISSING",
              `${label}: the item has no average cost in this warehouse; give the unit cost of what was found.`,
              400,
              { line: index + 1, ...at },
            );
          }
          state.inflow(at, base, difference, valueAt(difference, cost));
        }
        // A count that matches the stock moves nothing.
        break;
      }
    }
  });
  return state.result();
}

/** A move of an earlier posting, to be reversed. Amounts are scaled integers. */
export interface PostedMove extends StockKey {
  id: string;
  lineId: string;
  dimensions: Dimensions;
  attributes: Dimensions;
  qty: bigint;
  value: bigint;
}

/**
 * Reverses a posting: one opposite move per original move, at its original value,
 * last move first. Dated `postingDate` (the cancel date), with the same rules.
 */
export function planReversal(
  moves: PostedMove[],
  postingDate: string,
  current: (key: StockKey) => Balance,
  rules: Rules,
): Plan {
  checkDate(postingDate, "Cancel date");
  checkPeriod(postingDate, rules);
  const state = new State(current, rules, postingDate);
  for (const move of [...moves].reverse()) {
    const key = { item: move.item, warehouse: move.warehouse, dimKey: move.dimKey };
    const base = {
      lineId: move.lineId,
      dimensions: move.dimensions,
      attributes: move.attributes,
      reversalOf: move.id,
    };
    state.apply(key, base, -move.qty, -move.value);
  }
  return state.result();
}

const abs = (v: bigint): bigint => (v < 0n ? -v : v);

/** Value per unit of one move, at cost scale. */
const unitCostOf = (value: bigint, q: bigint): bigint =>
  mulDiv(
    { value: abs(value), scale: VALUE_SCALE },
    { value: 1n, scale: 0 },
    { value: abs(q), scale: QTY_SCALE },
    COST_SCALE,
  );

function positive(q: bigint, label: string): void {
  if (q <= 0n) throw new InventoryError("INVALID_INPUT", `${label}: quantity must be positive.`);
}

function checkPeriod(postingDate: string, rules: Rules): void {
  if (rules.lockedThrough && postingDate <= rules.lockedThrough) {
    throw new InventoryError(
      "PERIOD_CLOSED",
      `The stock period is closed through ${rules.lockedThrough}.`,
      409,
      { lockedThrough: rules.lockedThrough },
    );
  }
}

type MoveBase = Pick<PlannedMove, "lineId" | "dimensions" | "attributes" | "reversalOf">;

/** Running balances while a plan is built. */
class State {
  private readonly balances: Plan["balances"] = new Map();
  private readonly moves: PlannedMove[] = [];

  constructor(
    private readonly current: (key: StockKey) => Balance,
    private readonly rules: Rules,
    private readonly postingDate: string,
  ) {}

  balance(key: StockKey): Balance {
    const entry = this.balances.get(keyString(key));
    if (entry) return entry.balance;
    const loaded = this.current(key);
    if (loaded.lastPostingDate && this.postingDate < loaded.lastPostingDate) {
      throw new InventoryError(
        "BACKDATED",
        `Item ${key.item} in warehouse ${key.warehouse} has moves dated ${loaded.lastPostingDate}; ` +
          `post on or after that date.`,
        409,
        { ...key, lastPostingDate: loaded.lastPostingDate },
      );
    }
    return loaded;
  }

  outflow(key: StockKey, base: MoveBase, q: bigint) {
    return this.apply(key, base, -q, -outflowValue(this.balance(key), q));
  }

  inflow(key: StockKey, base: MoveBase, q: bigint, value: bigint) {
    return this.apply(key, base, q, value);
  }

  apply(key: StockKey, base: MoveBase, deltaQty: bigint, intendedValue: bigint): PlannedMove {
    const before = this.balance(key);
    if (
      deltaQty < 0n &&
      before.qty + deltaQty < 0n &&
      !this.rules.warehouse(key.warehouse).allowNegative
    ) {
      throw new InventoryError(
        "INSUFFICIENT_STOCK",
        `Not enough stock of item ${key.item} in warehouse ${key.warehouse}: ` +
          `${format(before.qty, QTY_SCALE)} available, ${format(-deltaQty, QTY_SCALE)} needed.`,
        409,
        {
          ...key,
          available: format(before.qty, QTY_SCALE),
          needed: format(-deltaQty, QTY_SCALE),
        },
      );
    }
    const applied = applyMove(before, deltaQty, intendedValue, this.postingDate);
    const unitCost = unitCostOf(applied.value, deltaQty);
    const move: PlannedMove = {
      ...key,
      ...base,
      qty: deltaQty,
      unitCost,
      value: applied.value,
      variance: applied.variance,
      qtyAfter: applied.after.qty,
      valueAfter: applied.after.value,
    };
    this.moves.push(move);
    this.balances.set(keyString(key), {
      key,
      dimensions: base.dimensions,
      balance: applied.after,
    });
    return move;
  }

  result(): Plan {
    return { moves: this.moves, balances: this.balances };
  }
}
