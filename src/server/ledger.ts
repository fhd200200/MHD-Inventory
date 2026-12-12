import { UniqueConstraintError, type Database } from "@nocobase/database";
import { Op, type Transaction } from "sequelize";
import {
  ACTIONS,
  checkDate,
  compareKeys,
  COST_SCALE,
  format,
  InventoryError,
  keyString,
  keysOf,
  parse,
  planPosting,
  planReversal,
  QTY_SCALE,
  VALUE_SCALE,
  type Action,
  type Balance,
  type Dimensions,
  type LineInput,
  type Plan,
  type PlannedMove,
  type PostedMove,
  type Rules,
  type StockKey,
} from "./engine";

export interface PostInput {
  sourceCollection: string;
  sourceId: string | number;
  /** Code of a transaction type, such as "ISS-PRJ". */
  transactionType: string;
  /** The date stock and periods are counted on. */
  postingDate: string;
  /** The date on the paper document, if different. */
  documentDate?: string | null;
  lines: LineInput[];
  /** See `PostingRequest.noStockLines`. */
  noStockLines?: boolean;
  userId?: string | number | null;
}

export interface CancelInput {
  sourceCollection: string;
  sourceId: string | number;
  /** The date of the reversing moves. */
  postingDate: string;
  reason?: string | null;
  userId?: string | number | null;
}

export interface MoveResult {
  id: string;
  lineId: string;
  item: string;
  warehouse: string;
  dimensions: Dimensions;
  attributes: Dimensions;
  qty: string;
  unitCost: string;
  value: string;
  variance: string;
  qtyAfter: string;
  valueAfter: string;
}

export interface PostingResult {
  postingId: string;
  kind: "post" | "cancel";
  transactionType: string;
  action: Action;
  affectsCost: boolean;
  /** A cancel: the posting it reverses. */
  cancelsPostingId?: string;
  moves: MoveResult[];
}

/** The strictest rules: no closed period, no negative stock. */
export const STRICT_RULES: Rules = {
  lockedThrough: null,
  warehouse: () => ({ allowNegative: false }),
};

const EMPTY: Balance = { qty: 0n, value: 0n, unitCost: 0n, lastPostingDate: null };
const ATTEMPTS = 5;
/** Balances locked by one query. */
const LOCK_PAGE = 200;

type Row = Record<string, unknown>;
const get = (row: unknown): Row => (row as { get: (o: object) => Row }).get({ plain: true });

/**
 * Posts and cancels documents. Each call is one database transaction that claims
 * the document, locks every balance it touches (always in the same order), plans
 * the moves with the engine and writes the ledger and the balances. If anything
 * fails, nothing is written.
 */
export class Ledger {
  constructor(
    private readonly db: Database,
    private readonly rules: (transaction: Transaction) => Promise<Rules> = async () => STRICT_RULES,
  ) {}

  /** Posts in its own transaction. */
  post(input: PostInput): Promise<PostingResult> {
    return this.run((transaction) => this.postIn(transaction, input));
  }

  /** Posts inside the caller's transaction (which must retry deadlocks; see `run`). */
  async postIn(transaction: Transaction, input: PostInput): Promise<PostingResult> {
    const source = sourceOf(input);
    const postingDate = checkDate(input.postingDate, "Posting date");
    const documentDate =
      input.documentDate === null || input.documentDate === undefined || input.documentDate === ""
        ? null
        : checkDate(input.documentDate, "Document date");
    if (typeof input.transactionType !== "string" || !input.transactionType) {
      throw new InventoryError("INVALID_INPUT", "Transaction type is required.");
    }
    const type = await this.type(input.transactionType, transaction);
    const posting = await this.claim(
      {
        kind: "post",
        ...source,
        transactionType: type.code,
        action: type.action,
        postingDate,
        documentDate,
        userId: userOf(input.userId),
      },
      transaction,
    );
    const request = {
      action: type.action,
      postingDate,
      lines: input.lines,
      noStockLines: input.noStockLines === true,
    };
    const balances = await this.lock(keysOf(request), transaction);
    const plan = planPosting(request, lookup(balances), await this.rules(transaction));
    // After the locks: no other posting on these items can slip in before the check.
    if (type.opening) await this.checkOpening(input.lines, postingDate, transaction, true);
    const moves = await this.write(
      plan,
      posting,
      type,
      { postingDate, documentDate, ...source },
      transaction,
    );
    return { postingId: posting, kind: "post", ...typeResult(type), moves };
  }

  /** Cancels in its own transaction. */
  cancel(input: CancelInput): Promise<PostingResult> {
    return this.run((transaction) => this.cancelIn(transaction, input));
  }

  /** Cancels inside the caller's transaction. */
  async cancelIn(transaction: Transaction, input: CancelInput): Promise<PostingResult> {
    const source = sourceOf(input);
    const postingDate = checkDate(input.postingDate, "Cancel date");
    const original = await this.db.getModel("mhdInvPostings").findOne({
      where: { ...source, kind: "post" },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    if (!original) {
      throw new InventoryError("NOT_POSTED", "This document has not been posted.", 409);
    }
    const post = get(original);
    const type = await this.type(String(post.transactionType), transaction, { any: true });
    const posting = await this.claim(
      {
        kind: "cancel",
        ...source,
        transactionType: type.code,
        action: type.action,
        postingDate,
        documentDate: null,
        userId: userOf(input.userId),
        reason: typeof input.reason === "string" ? input.reason.slice(0, 2000) : null,
        cancelsId: post.id,
      },
      transaction,
    );
    const rows = await this.db.getModel("mhdInvMoves").findAll({
      where: { postingId: post.id },
      order: [["id", "ASC"]],
      transaction,
    });
    const moves: PostedMove[] = rows.map((row) => {
      const m = get(row);
      return {
        id: String(m.id),
        lineId: String(m.sourceLineId),
        item: String(m.item),
        warehouse: String(m.warehouse),
        dimKey: String(m.dimKey),
        dimensions: (m.dimensions ?? {}) as Dimensions,
        attributes: (m.attributes ?? {}) as Dimensions,
        qty: parse(String(m.qty), QTY_SCALE),
        value: parse(String(m.value), VALUE_SCALE),
        variance: parse(String(m.variance ?? 0), VALUE_SCALE),
      };
    });
    const balances = await this.lock(moves, transaction);
    const plan = planReversal(moves, postingDate, lookup(balances), await this.rules(transaction));
    const written = await this.write(
      plan,
      posting,
      type,
      { postingDate, documentDate: null, ...source },
      transaction,
    );
    return {
      postingId: posting,
      kind: "cancel",
      ...typeResult(type),
      cancelsPostingId: String(post.id),
      moves: written,
    };
  }

  /**
   * The moves a posting would write, without writing or locking anything: the
   * balances may change before the real Post.
   */
  async preview(input: PostInput): Promise<PostingResult> {
    checkDate(input.postingDate, "Posting date");
    const transaction = await this.db.sequelize.transaction();
    try {
      const type = await this.type(String(input.transactionType), transaction);
      const request = {
        action: type.action,
        postingDate: input.postingDate,
        lines: input.lines,
        noStockLines: input.noStockLines === true,
      };
      const balances = await this.read(keysOf(request), transaction);
      const plan = planPosting(request, lookup(balances), await this.rules(transaction));
      if (type.opening) {
        await this.checkOpening(input.lines, input.postingDate, transaction, false);
      }
      return {
        postingId: "",
        kind: "post",
        ...typeResult(type),
        moves: plan.moves.map((m) => moveResult(m, "")),
      };
    } finally {
      await transaction.rollback();
    }
  }

  /** Runs `work` in a transaction, again if the database broke a deadlock by aborting it. */
  async run<T>(work: (transaction: Transaction) => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.db.sequelize.transaction((transaction) => work(transaction));
      } catch (error) {
        if (attempt >= ATTEMPTS || !isRetryable(error)) throw error;
        // Back off a little, at random, so the same transactions do not collide again.
        await new Promise((resolve) => setTimeout(resolve, Math.random() * 25 * attempt));
      }
    }
  }

  private async type(code: string, transaction: Transaction, options: { any?: boolean } = {}) {
    const row = await this.db
      .getModel("mhdInvTransactionTypes")
      .findOne({ where: { code }, transaction });
    if (!row) {
      throw new InventoryError("UNKNOWN_TRANSACTION_TYPE", `Unknown transaction type: ${code}`);
    }
    const type = get(row);
    if (!options.any && !type.enabled) {
      throw new InventoryError(
        "TRANSACTION_TYPE_DISABLED",
        `Transaction type ${code} is disabled.`,
        409,
      );
    }
    if (!ACTIONS.includes(type.action as Action)) {
      throw new InventoryError("INVALID_INPUT", `Transaction type ${code} has an unknown action.`);
    }
    return {
      code: String(type.code),
      action: type.action as Action,
      affectsCost: Boolean(type.affectsCost),
      opening: Boolean(type.opening),
    };
  }

  /**
   * An opening balance brings stock from before the system: every line has a unit cost
   * above zero (a zero would spoil the average cost after it), and it is the first move
   * of its item in the warehouse, so it cannot be entered twice. Moves of a cancelled
   * posting do not count, so a wrong opening can be cancelled and posted again.
   *
   * `current` reads the latest committed rows (a shared-lock read): under MySQL's
   * REPEATABLE READ a plain read sees the snapshot taken at the transaction's first
   * read, and would miss an opening another user posted while this one waited for
   * the balance lock. Preview locks nothing, so it reads plainly.
   */
  private async checkOpening(
    lines: LineInput[],
    postingDate: string,
    transaction: Transaction,
    current: boolean,
  ) {
    const lock = current ? { lock: transaction.LOCK.SHARE } : {};
    const keys = lines.map((line, index) => {
      const label = `Line ${index + 1}`;
      if (costOf(line.unitCost) <= 0n) {
        throw new InventoryError(
          "OPENING_COST_MISSING",
          `${label}: an opening balance needs a unit cost above zero.`,
          400,
          { line: index + 1 },
        );
      }
      const [key] = keysOf({ action: "receive", postingDate, lines: [line] });
      if (!key) throw new InventoryError("INVALID_INPUT", `${label}: item or warehouse missing.`);
      return key;
    });
    const items = [...new Set(keys.map((k) => k.item))];
    const warehouses = [...new Set(keys.map((k) => k.warehouse))];
    const wanted = new Set(keys.map(keyString));
    const moves = (
      await this.db.getModel("mhdInvMoves").findAll({
        attributes: ["postingId", "item", "warehouse", "dimKey"],
        where: { item: items, warehouse: warehouses, reversalOfId: null },
        transaction,
        ...lock,
      })
    )
      .map(get)
      .filter((m) => wanted.has(keyString(m as unknown as StockKey)));
    if (!moves.length) return;
    const ids = [...new Set(moves.map((m) => String(m.postingId)))];
    const cancelled = new Set(
      (
        await this.db.getModel("mhdInvPostings").findAll({
          attributes: ["cancelsId"],
          where: { kind: "cancel", cancelsId: ids },
          transaction,
          ...lock,
        })
      ).map((r) => String(get(r).cancelsId)),
    );
    const active = moves.find((m) => !cancelled.has(String(m.postingId)));
    if (!active) return;
    const index = keys.findIndex((k) => keyString(k) === keyString(active as unknown as StockKey));
    throw new InventoryError(
      "OPENING_NOT_FIRST",
      `Line ${index + 1}: the item already has stock moves in this warehouse; an opening balance must come first.`,
      409,
      { line: index + 1, item: String(active.item), warehouse: String(active.warehouse) },
    );
  }

  /** Writes the posting row; its unique key refuses a second post or cancel. */
  private async claim(values: Row, transaction: Transaction): Promise<string> {
    try {
      const row = await this.db.getModel("mhdInvPostings").create(values, { transaction });
      return String(get(row).id);
    } catch (error) {
      if (error instanceof UniqueConstraintError) {
        throw values.kind === "post"
          ? new InventoryError("ALREADY_POSTED", "This document is already posted.", 409)
          : new InventoryError("ALREADY_CANCELLED", "This document is already cancelled.", 409);
      }
      throw error;
    }
  }

  /** Current balances, without creating or locking them. */
  private async read(keys: StockKey[], transaction: Transaction): Promise<Map<string, Balance>> {
    const balances = new Map<string, Balance>();
    for (let i = 0; i < keys.length; i += LOCK_PAGE) {
      const page = keys.slice(i, i + LOCK_PAGE);
      const rows = await this.db.getModel("mhdInvBalances").findAll({
        where: {
          [Op.or]: page.map((k) => ({ item: k.item, warehouse: k.warehouse, dimKey: k.dimKey })),
        },
        transaction,
      });
      for (const row of rows) {
        const b = get(row);
        const key = {
          item: String(b.item),
          warehouse: String(b.warehouse),
          dimKey: String(b.dimKey ?? ""),
        };
        balances.set(keyString(key), balanceOf(b));
      }
    }
    return balances;
  }

  /**
   * Locks every balance, creating the ones that do not exist yet: one query for a
   * document's balances (a page of keys at a time, in key order), not one per line.
   *
   * Existing balances are locked with `SELECT ... FOR UPDATE` straight away. Inserting
   * first (`INSERT IGNORE`) would take a shared lock on them in MySQL, and two posts that
   * both hold the shared lock deadlock when each asks for the exclusive one. Only the
   * first post to a new key inserts; a race there is rare and the transaction retries.
   */
  private async lock(keys: StockKey[], transaction: Transaction): Promise<Map<string, Balance>> {
    const model = this.db.getModel("mhdInvBalances");
    const sorted = [...new Map(keys.map((k) => [keyString(k), k])).values()].sort(compareKeys);
    const balances = new Map<string, Balance>();
    const whereOf = (k: StockKey) => ({ item: k.item, warehouse: k.warehouse, dimKey: k.dimKey });
    const find = async (page: StockKey[]) => {
      const rows = await model.findAll({
        where: { [Op.or]: page.map(whereOf) },
        // The same order in every transaction, so two posts do not wait on each other.
        order: [
          ["item", "ASC"],
          ["warehouse", "ASC"],
          ["dimKey", "ASC"],
        ],
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      for (const row of rows) {
        const b = get(row);
        const key = {
          item: String(b.item),
          warehouse: String(b.warehouse),
          dimKey: String(b.dimKey ?? ""),
        };
        balances.set(keyString(key), balanceOf(b));
      }
    };
    for (let i = 0; i < sorted.length; i += LOCK_PAGE) {
      const page = sorted.slice(i, i + LOCK_PAGE);
      await find(page);
      const missing = page.filter((k) => !balances.has(keyString(k)));
      if (!missing.length) continue;
      await model.bulkCreate(missing.map(whereOf), { ignoreDuplicates: true, transaction });
      await find(missing);
      const lost = missing.find((k) => !balances.has(keyString(k)));
      if (lost) throw new Error(`Balance row missing after insert: ${keyString(lost)}`);
    }
    return balances;
  }

  private async write(
    plan: Plan,
    postingId: string,
    type: { code: string; action: Action },
    doc: {
      postingDate: string;
      documentDate: string | null;
      sourceCollection: string;
      sourceId: string;
    },
    transaction: Transaction,
  ): Promise<MoveResult[]> {
    const rows = await this.db.getModel("mhdInvMoves").bulkCreate(
      plan.moves.map((m) => ({
        postingId,
        transactionType: type.code,
        action: type.action,
        item: m.item,
        warehouse: m.warehouse,
        dimKey: m.dimKey,
        dimensions: m.dimensions,
        attributes: m.attributes,
        qty: format(m.qty, QTY_SCALE),
        unitCost: format(m.unitCost, COST_SCALE),
        value: format(m.value, VALUE_SCALE),
        variance: format(m.variance, VALUE_SCALE),
        qtyAfter: format(m.qtyAfter, QTY_SCALE),
        valueAfter: format(m.valueAfter, VALUE_SCALE),
        postingDate: doc.postingDate,
        documentDate: doc.documentDate,
        sourceCollection: doc.sourceCollection,
        sourceId: doc.sourceId,
        sourceLineId: m.lineId,
        reversalOfId: m.reversalOf ?? null,
      })),
      { transaction, returning: true },
    );
    const model = this.db.getModel("mhdInvBalances");
    for (const { key, dimensions, balance } of plan.balances.values()) {
      await model.update(
        {
          dimensions,
          qty: format(balance.qty, QTY_SCALE),
          value: format(balance.value, VALUE_SCALE),
          unitCost: format(balance.unitCost, COST_SCALE),
          lastPostingDate: balance.lastPostingDate,
        },
        { where: { item: key.item, warehouse: key.warehouse, dimKey: key.dimKey }, transaction },
      );
    }
    return plan.moves.map((m, i) => moveResult(m, String(get(rows[i]).id)));
  }
}

const balanceOf = (b: Row): Balance => ({
  qty: parse(String(b.qty), QTY_SCALE),
  value: parse(String(b.value), VALUE_SCALE),
  unitCost: parse(String(b.unitCost), COST_SCALE),
  lastPostingDate: b.lastPostingDate ? String(b.lastPostingDate) : null,
});

const moveResult = (m: PlannedMove, id: string): MoveResult => ({
  id,
  lineId: m.lineId,
  item: m.item,
  warehouse: m.warehouse,
  dimensions: m.dimensions,
  attributes: m.attributes,
  qty: format(m.qty, QTY_SCALE),
  unitCost: format(m.unitCost, COST_SCALE),
  value: format(m.value, VALUE_SCALE),
  variance: format(m.variance, VALUE_SCALE),
  qtyAfter: format(m.qtyAfter, QTY_SCALE),
  valueAfter: format(m.valueAfter, VALUE_SCALE),
});

function sourceOf(input: { sourceCollection: unknown; sourceId: unknown }) {
  const { sourceCollection, sourceId } = input;
  if (typeof sourceCollection !== "string" || !sourceCollection) {
    throw new InventoryError("INVALID_INPUT", "Source collection is required.");
  }
  if ((typeof sourceId !== "string" && typeof sourceId !== "number") || String(sourceId) === "") {
    throw new InventoryError("INVALID_INPUT", "Source record is required.");
  }
  return { sourceCollection, sourceId: String(sourceId) };
}

const userOf = (id: unknown): string | null =>
  typeof id === "string" || typeof id === "number" ? String(id) : null;

const typeResult = (type: { code: string; action: Action; affectsCost: boolean }) => ({
  transactionType: type.code,
  action: type.action,
  affectsCost: type.affectsCost,
});

/** A line's unit cost, or 0 when it is missing or not a number. */
function costOf(value: unknown): bigint {
  if (typeof value !== "string" && typeof value !== "number") return 0n;
  try {
    return parse(value, COST_SCALE);
  } catch {
    return 0n;
  }
}

const lookup = (balances: Map<string, Balance>) => (key: StockKey) =>
  balances.get(keyString(key)) ?? EMPTY;

/** Deadlock or serialization failure: PostgreSQL 40P01/40001, MySQL 1213. */
function isRetryable(error: unknown): boolean {
  const parent = (error as { parent?: { code?: string; errno?: number } })?.parent;
  return parent?.code === "40P01" || parent?.code === "40001" || parent?.errno === 1213;
}
