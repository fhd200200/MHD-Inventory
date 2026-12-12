import type { Database, Filter, Model } from "@nocobase/database";
import { Op, Transaction, fn, col } from "sequelize";
import { z } from "zod";
import { type Actor, scopeOf } from "./access";
import { checkDate, format, InventoryError, parse, QTY_SCALE, VALUE_SCALE } from "./engine";
import { INTERNAL_PREFIX } from "./schema";

type Row = Record<string, unknown>;

/**
 * Where a cost entry's other fields come from when the plugin writes it (Cost posting):
 * a move's attribute (such as the project), a field of the document, or a fixed value.
 */
export const costValue = z
  .object({
    /** The cost collection's field. */
    field: z.string().min(1),
    from: z.enum(["attribute", "document", "fixed"]),
    /** The attribute's name, the document's field, or the value itself. */
    value: z.string().max(500),
  })
  .strict();
export type CostValue = z.infer<typeof costValue>;

/**
 * Cost posting: the plugin writes one cost entry per stock move of the types set to
 * post, inside the posting (as SAP's account determination, Odoo's automated valuation
 * and ERPNext's perpetual inventory do), and the reversing entry when it is cancelled.
 */
export const costPosting = z
  .object({
    /** Its field holding the stock move's id: one entry per move, never two. */
    moveField: z.string().min(1),
    /** Its yes/no field set on the entries of a cancel. */
    reversalField: z.string().min(1).nullish(),
    values: z.array(costValue).max(50).default([]),
  })
  .strict();
export type CostPosting = z.infer<typeof costPosting>;

/**
 * Where the cost entries of stock documents are, for the cost check and for cost
 * posting. Cost control is the customer's own collection, so every part is mapped.
 */
export const costSource = z
  .object({
    /** The cost collection, such as `cost_ledger`. */
    collection: z.string().min(1),
    /** Its field holding the name of the stock document's collection. */
    documentCollectionField: z.string().min(1),
    /** Its field holding the key of the stock document (a plain field or a many-to-one). */
    documentIdField: z.string().min(1),
    /** Its amount field. */
    amountField: z.string().min(1),
    /** Its date field, for the "as of" date; without one, every entry counts. */
    dateField: z.string().min(1).nullish(),
    /** A NocoBase filter on cost entries, such as `{ entry_type: "actual" }`. */
    filter: z.record(z.string(), z.unknown()).nullish(),
    /**
     * The transaction types to compare, and how their stock value shows in cost:
     * `opposite` when an issue (negative in stock) is a positive cost.
     */
    types: z.record(z.string().min(1), z.enum(["same", "opposite"])),
    /** The plugin writes the entries itself; without it, a workflow does. */
    posting: costPosting.nullish(),
  })
  .strict();
export type CostSource = z.infer<typeof costSource>;

export const reconciliationSettings = z.object({ cost: costSource.nullish() }).strict();
export type ReconciliationSettings = z.infer<typeof reconciliationSettings>;

export const reconcileInput = z
  .object({
    /** The day to reconcile up to (included); today without one. */
    asOf: z.string().nullish(),
    /** List matching rows too, not only differences. */
    all: z.boolean().default(false),
  })
  .strict();

/** Rows listed per check at most; the counts still cover everything. */
export const ROW_LIMIT = 2000;
const NUMERIC = new Set(["decimal", "double", "float", "real", "integer", "bigInt", "formula"]);
const IN_CHUNK = 1000;

const fail = (message: string) => new InventoryError("INVALID_INPUT", message);

/** Checks a cost source against the collections as they are now. */
export function validateCostSource(db: Database, source: CostSource): void {
  const { collection } = source;
  if (collection.startsWith(INTERNAL_PREFIX) || !db.hasCollection(collection)) {
    throw fail(`Unknown collection: ${collection}`);
  }
  const c = db.getCollection(collection);
  const field = (name: string, label: string) => {
    const f = c.getField(name);
    if (!f && !c.model.rawAttributes[name])
      throw fail(`${label}: ${collection} has no field ${name}.`);
    return (f?.options ?? { type: "attribute" }) as { type: string; foreignKey?: string };
  };
  const docCollection = field(source.documentCollectionField, "Document collection field");
  if (!["string", "attribute", "text"].includes(docCollection.type)) {
    throw fail("Document collection field: use a text field.");
  }
  const docId = field(source.documentIdField, "Document field");
  if (
    ![
      "belongsTo",
      "string",
      "attribute",
      "bigInt",
      "integer",
      "text",
      "snowflakeId",
      "uuid",
      "nanoid",
    ].includes(docId.type)
  ) {
    throw fail("Document field: use a text, number or many-to-one field.");
  }
  const amount = field(source.amountField, "Amount field");
  if (!NUMERIC.has(amount.type) && amount.type !== "attribute") {
    throw fail("Amount field: use a number field.");
  }
  if (source.dateField) {
    const date = field(source.dateField, "Date field");
    if (
      ![
        "date",
        "dateOnly",
        "datetime",
        "datetimeNoTz",
        "datetimeTz",
        "unixTimestamp",
        "attribute",
      ].includes(date.type)
    ) {
      throw fail("Date field: use a date field.");
    }
  }
  if (source.posting) validatePosting(c, source, source.posting);
}

const WRITABLE_KEY = new Set(["string", "text", "bigInt", "integer", "attribute"]);

/** Checks what Cost posting writes: every field exists and can take its value. */
function validatePosting(
  c: ReturnType<Database["getCollection"]>,
  source: CostSource,
  posting: CostPosting,
) {
  const typeOf = (name: string, label: string) => {
    const f = c.getField(name);
    if (!f && !c.model.rawAttributes[name]) {
      throw fail(`${label}: ${source.collection} has no field ${name}.`);
    }
    const options = f?.options as { type?: string; interface?: string } | undefined;
    // A formula field keeps its result type under some setups; its interface says formula.
    return options?.interface === "formula" ? "formula" : String(options?.type ?? "attribute");
  };
  if (typeOf(source.amountField, "Amount field") === "formula") {
    throw fail("Amount field: cost posting writes it, so it cannot be a formula.");
  }
  if (!WRITABLE_KEY.has(typeOf(posting.moveField, "Stock move field"))) {
    throw fail("Stock move field: use a text or number field.");
  }
  if (posting.reversalField && typeOf(posting.reversalField, "Reversal field") !== "boolean") {
    throw fail("Reversal field: use a yes/no field.");
  }
  const taken = new Set(
    [
      source.documentCollectionField,
      source.documentIdField,
      source.amountField,
      source.dateField,
      posting.moveField,
      posting.reversalField,
    ].filter(Boolean),
  );
  for (const v of posting.values) {
    const type = typeOf(v.field, "Field");
    if (taken.has(v.field)) throw fail(`Field ${v.field} is set twice.`);
    taken.add(v.field);
    if (type === "formula" || type === "hasMany" || type === "belongsToMany") {
      throw fail(`Field ${v.field}: cost posting cannot write it.`);
    }
    if (v.from !== "fixed" && !v.value.trim()) {
      throw fail(`Field ${v.field}: choose where its value comes from.`);
    }
  }
}

/** The column of a cost field (a many-to-one gives its foreign key). */
export function costColumn(db: Database, source: CostSource, name: string): string {
  const c = db.getCollection(source.collection);
  const options = c.getField(name)?.options as { type?: string; foreignKey?: string } | undefined;
  return options?.type === "belongsTo" && options.foreignKey ? options.foreignKey : name;
}

export interface StockRow {
  item: string;
  warehouse: string;
  dimKey: string;
  dimensions: Record<string, string>;
  itemLabel?: string;
  warehouseLabel?: string;
  /** Sum of the moves up to the date. */
  movesQty: string;
  movesValue: string;
  moveCount: number;
  /** The running balance on the last move up to the date. */
  runningQty: string;
  runningValue: string;
  /** The balance at the date: today's balance less the moves after the date. */
  balanceQty: string;
  balanceValue: string;
  ok: boolean;
}

export interface CostRow {
  sourceCollection: string;
  sourceCollectionTitle: string;
  sourceId: string;
  transactionType: string | null;
  /** The stock value turned to cost (its sign per the type's setting). */
  stockValue: string;
  moveCount: number;
  costValue: string;
  costCount: number;
  difference: string;
  /** False for cost entries of a document that was never posted. */
  posted: boolean;
  ok: boolean;
}

export interface Reconciliation {
  asOf: string;
  stock: { checked: number; differences: number; rows: StockRow[]; truncated: boolean };
  cost:
    | { status: "notConfigured" | "forbidden" }
    | {
        status: "done";
        /** The cost entries were limited to the user's data scope. */
        scoped: boolean;
        collection: string;
        checked: number;
        differences: number;
        rows: CostRow[];
        truncated: boolean;
      };
}

type Sum = { qty: bigint; value: bigint; count: number };
const ZERO: Sum = { qty: 0n, value: 0n, count: 0 };
const num = (v: unknown, scale: number) =>
  v === null || v === undefined || v === "" ? 0n : parse(v as string | number, scale);

/**
 * The reconciliation report. It only reads and reports; nothing is corrected (as in
 * SAP's and ERPNext's stock-to-ledger reports), so every fix stays a visible entry.
 *
 * - Stock: per item, warehouse and dimensions, the sum of the moves = the running
 *   balance on the last move = the balance.
 * - Cost: per stock document of the compared types, its stock value = the sum of its
 *   cost entries.
 */
export class Reconciler {
  constructor(
    private readonly db: Database,
    private readonly labels: (rows: Row[]) => Promise<{
      items: Map<string, string>;
      warehouses: Map<string, string>;
    }>,
  ) {}

  async run(
    actor: Actor,
    input: z.infer<typeof reconcileInput>,
    settings: ReconciliationSettings,
    today: string,
  ): Promise<Reconciliation> {
    const asOf = input.asOf ? checkDate(input.asOf, "As of") : today;
    // Every read sees one snapshot of the database: a posting that commits meanwhile
    // must not show in the balances but not in the moves (or the other way round).
    // Plain reads take no locks, so postings are not held up.
    return this.db.sequelize.transaction(
      { isolationLevel: Transaction.ISOLATION_LEVELS.REPEATABLE_READ },
      async (transaction) => {
        const stock = await this.stock(asOf, input.all, transaction);
        const cost = settings.cost
          ? await this.cost(actor, settings.cost, asOf, input.all, transaction)
          : ({ status: "notConfigured" } as const);
        return { asOf, stock, cost };
      },
    );
  }

  private moves() {
    const model = this.db.getModel("mhdInvMoves");
    const f = (name: string) => model.rawAttributes[name]?.field ?? name;
    return { model, f };
  }

  /** Sums of moves per stock key, on or before the date or after it. */
  private async moveSums(after: boolean, asOf: string, transaction: Transaction) {
    const { model, f } = this.moves();
    const rows = (await model.findAll({
      attributes: [
        [col(f("item")), "item"],
        [col(f("warehouse")), "warehouse"],
        [col(f("dimKey")), "dimKey"],
        [fn("SUM", col(f("qty"))), "qty"],
        [fn("SUM", col(f("value"))), "value"],
        [fn("COUNT", col(f("id"))), "count"],
        [fn("MAX", col(f("id"))), "lastId"],
      ],
      where: { postingDate: after ? { [Op.gt]: asOf } : { [Op.lte]: asOf } },
      group: [f("item"), f("warehouse"), f("dimKey")],
      raw: true,
      transaction,
    })) as unknown as Row[];
    const map = new Map<string, Sum & { lastId: string }>();
    for (const r of rows) {
      map.set(keyOf(r), {
        qty: num(r.qty, QTY_SCALE),
        value: num(r.value, VALUE_SCALE),
        count: Number(r.count),
        lastId: String(r.lastId),
      });
    }
    return map;
  }

  private async stock(
    asOf: string,
    all: boolean,
    transaction: Transaction,
  ): Promise<Reconciliation["stock"]> {
    const before = await this.moveSums(false, asOf, transaction);
    const after = await this.moveSums(true, asOf, transaction);
    const { model } = this.moves();
    // The running balance on the last move of each key up to the date.
    const running = new Map<string, { qty: bigint; value: bigint; dimensions: unknown }>();
    const lastIds = [...before.values()].map((s) => s.lastId);
    for (let i = 0; i < lastIds.length; i += IN_CHUNK) {
      const found = (await model.findAll({
        attributes: ["item", "warehouse", "dimKey", "dimensions", "qtyAfter", "valueAfter"],
        where: { id: lastIds.slice(i, i + IN_CHUNK) },
        raw: true,
        transaction,
      })) as unknown as Row[];
      for (const r of found) {
        running.set(keyOf(r), {
          qty: num(r.qtyAfter, QTY_SCALE),
          value: num(r.valueAfter, VALUE_SCALE),
          dimensions: r.dimensions,
        });
      }
    }
    const balances = (await this.db.getModel("mhdInvBalances").findAll({
      attributes: ["item", "warehouse", "dimKey", "dimensions", "qty", "value"],
      raw: true,
      transaction,
    })) as unknown as Row[];
    const balanceOf = new Map(balances.map((b) => [keyOf(b), b]));
    const keys = new Set([...before.keys(), ...balanceOf.keys()]);

    const rows: StockRow[] = [];
    let differences = 0;
    let checked = 0;
    for (const key of [...keys].sort()) {
      const sum = before.get(key) ?? { ...ZERO, lastId: "" };
      const later = after.get(key) ?? ZERO;
      const b = balanceOf.get(key);
      const run = running.get(key) ?? { qty: 0n, value: 0n, dimensions: b?.dimensions };
      // A key whose first move is after the date did not exist yet.
      if (!sum.count && !b) continue;
      const balanceQty = num(b?.qty, QTY_SCALE) - later.qty;
      const balanceValue = num(b?.value, VALUE_SCALE) - later.value;
      if (!sum.count && balanceQty === 0n && balanceValue === 0n) continue;
      checked++;
      const ok =
        sum.qty === run.qty &&
        sum.value === run.value &&
        sum.qty === balanceQty &&
        sum.value === balanceValue;
      if (!ok) differences++;
      if (ok && !all) continue;
      if (rows.length >= ROW_LIMIT) continue;
      const [item, warehouse, dimKey] = JSON.parse(key) as [string, string, string];
      rows.push({
        item,
        warehouse,
        dimKey,
        dimensions: dims(run.dimensions ?? b?.dimensions),
        movesQty: format(sum.qty, QTY_SCALE),
        movesValue: format(sum.value, VALUE_SCALE),
        moveCount: sum.count,
        runningQty: format(run.qty, QTY_SCALE),
        runningValue: format(run.value, VALUE_SCALE),
        balanceQty: format(balanceQty, QTY_SCALE),
        balanceValue: format(balanceValue, VALUE_SCALE),
        ok,
      });
    }
    const labels = await this.labels(rows as unknown as Row[]);
    for (const r of rows) {
      r.itemLabel = labels.items.get(r.item) ?? r.item;
      r.warehouseLabel = labels.warehouses.get(r.warehouse) ?? r.warehouse;
    }
    return { checked, differences, rows, truncated: (all ? checked : differences) > rows.length };
  }

  private async cost(
    actor: Actor,
    source: CostSource,
    asOf: string,
    all: boolean,
    transaction: Transaction,
  ): Promise<Reconciliation["cost"]> {
    if (!this.db.hasCollection(source.collection)) return { status: "notConfigured" };
    // Cost totals are cost data: shown only to who may read the cost entries.
    const scope = await scopeOf(actor, this.db, source.collection, "view");
    if (scope === null) return { status: "forbidden" };
    const types = Object.keys(source.types);
    const sign = (type: string) => (source.types[type] === "opposite" ? -1n : 1n);

    // Stock value per document of the compared types.
    const { model, f } = this.moves();
    const stockRows = types.length
      ? ((await model.findAll({
          attributes: [
            [col(f("sourceCollection")), "sourceCollection"],
            [col(f("sourceId")), "sourceId"],
            [col(f("transactionType")), "transactionType"],
            [fn("SUM", col(f("value"))), "value"],
            [fn("COUNT", col(f("id"))), "count"],
          ],
          where: { transactionType: types, postingDate: { [Op.lte]: asOf } },
          group: [f("sourceCollection"), f("sourceId"), f("transactionType")],
          raw: true,
          transaction,
        })) as unknown as Row[])
      : [];
    type Doc = { type: string | null; stock: bigint; moves: number; cost: bigint; entries: number };
    const docs = new Map<string, Doc>();
    const docOf = (collection: string, id: string) => {
      const key = JSON.stringify([collection, id]);
      let d = docs.get(key);
      if (!d) docs.set(key, (d = { type: null, stock: 0n, moves: 0, cost: 0n, entries: 0 }));
      return d;
    };
    for (const r of stockRows) {
      const d = docOf(String(r.sourceCollection), String(r.sourceId));
      const type = String(r.transactionType);
      d.type = d.type && d.type !== type ? `${d.type}, ${type}` : type;
      d.stock += sign(type) * num(r.value, VALUE_SCALE);
      d.moves += Number(r.count);
    }

    // The collections whose documents are compared: any that ever posted those types.
    const collections = types.length
      ? (
          (await this.db.getModel("mhdInvPostings").findAll({
            attributes: ["sourceCollection"],
            where: { transactionType: types },
            group: [
              this.db.getModel("mhdInvPostings").rawAttributes.sourceCollection?.field ??
                "sourceCollection",
            ],
            raw: true,
            transaction,
          })) as unknown as Row[]
        ).map((r) => String(r.sourceCollection))
      : [];

    // Every posted document of those collections. A cost entry of a document that is not
    // among the stock documents above is left out when the document was posted (under a
    // type not compared, as after a profile's type changed, or after the date: a timing
    // difference). Never posted, it stays: cost without stock is a difference.
    const posted = new Set(
      collections.length
        ? (
            (await this.db.getModel("mhdInvPostings").findAll({
              attributes: ["sourceCollection", "sourceId"],
              where: { kind: "post", sourceCollection: collections },
              raw: true,
              transaction,
            })) as unknown as Row[]
          ).map((r) => JSON.stringify([String(r.sourceCollection), String(r.sourceId)]))
        : [],
    );

    // Cost per document, through the repository so the filter and the scope apply.
    if (collections.length) {
      const idColumn = costColumn(this.db, source, source.documentIdField);
      const parts: Filter[] = [
        { [source.documentCollectionField]: { $in: collections } } as Filter,
      ];
      if (source.filter && Object.keys(source.filter).length) parts.push(source.filter as Filter);
      if (scope) parts.push(scope);
      if (source.dateField) {
        parts.push({ [source.dateField]: { $dateNotAfter: asOf } } as Filter);
      }
      const repo = this.db.getRepository(source.collection);
      const pk = this.db.getCollection(source.collection).model.primaryKeyAttribute;
      await repo.chunk({
        filter: { $and: parts } as Filter,
        fields: [pk, source.documentCollectionField, idColumn, source.amountField],
        chunkSize: 2000,
        transaction,
        callback: async (found: Model[]) => {
          for (const row of found) {
            const id = row.get(idColumn);
            if (id === null || id === undefined || id === "") continue;
            const collection = String(row.get(source.documentCollectionField));
            const key = JSON.stringify([collection, String(id)]);
            if (!docs.has(key) && posted.has(key)) continue;
            const d = docOf(collection, String(id));
            d.cost += num(row.get(source.amountField), VALUE_SCALE);
            d.entries++;
          }
        },
      } as never);
    }

    const rows: CostRow[] = [];
    let differences = 0;
    for (const [key, d] of [...docs.entries()].sort(byDocument)) {
      const ok = d.stock === d.cost;
      if (!ok) differences++;
      if ((ok && !all) || rows.length >= ROW_LIMIT) continue;
      const [sourceCollection, sourceId] = JSON.parse(key) as [string, string];
      rows.push({
        sourceCollection,
        sourceCollectionTitle: titleOf(this.db, sourceCollection),
        sourceId,
        transactionType: d.type,
        stockValue: format(d.stock, VALUE_SCALE),
        moveCount: d.moves,
        costValue: format(d.cost, VALUE_SCALE),
        costCount: d.entries,
        difference: format(d.cost - d.stock, VALUE_SCALE),
        posted: d.moves > 0,
        ok,
      });
    }
    return {
      status: "done",
      scoped: !!scope,
      collection: source.collection,
      checked: docs.size,
      differences,
      rows,
      truncated: (all ? docs.size : differences) > rows.length,
    };
  }
}

const keyOf = (r: Row) =>
  JSON.stringify([String(r.item), String(r.warehouse), String(r.dimKey ?? "")]);

function dims(value: unknown): Record<string, string> {
  if (typeof value === "string") {
    try {
      return JSON.parse(value) as Record<string, string>;
    } catch {
      return {};
    }
  }
  return (value ?? {}) as Record<string, string>;
}

/** Documents in collection order, then by key (numerically when both are numbers). */
function byDocument(a: [string, unknown], b: [string, unknown]): number {
  const [ca, ia] = JSON.parse(a[0]) as [string, string];
  const [cb, ib] = JSON.parse(b[0]) as [string, string];
  if (ca !== cb) return ca < cb ? -1 : 1;
  if (/^\d+$/.test(ia) && /^\d+$/.test(ib)) {
    return ia.length - ib.length || (ia < ib ? -1 : ia > ib ? 1 : 0);
  }
  return ia < ib ? -1 : ia > ib ? 1 : 0;
}

function titleOf(db: Database, name: string): string {
  if (!db.hasCollection(name)) return name;
  const options = db.getCollection(name).options as Row;
  return String(
    (options.uiSchema as { title?: string } | undefined)?.title ?? options.title ?? name,
  );
}
