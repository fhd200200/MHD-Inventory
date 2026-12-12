import type { Database, Model, Transaction } from "@nocobase/database";
import { z } from "zod";
import {
  COST_SCALE,
  format,
  InventoryError,
  mulDiv,
  parse,
  QTY_SCALE,
  VALUE_SCALE,
  type Action,
  type LineInput,
} from "./engine";
import { plain, type Row } from "./input";
import { INTERNAL_PREFIX } from "./schema";

/**
 * A field reference: `"quantity"` is a field of the line, `"doc.warehouse"` a field of
 * the document. A many-to-one field gives the key of the record it points to.
 */
const ref = z.string().regex(/^(doc\.)?[A-Za-z_][A-Za-z0-9_]*$/, "Invalid field reference");
const names = z.record(z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,39}$/), ref);
const fieldName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/, "Invalid field name");

/**
 * Where "Get items from" fills a form's lines (as ERPNext's Get Items From): the stock
 * of the document's warehouse, with the quantity left empty to be counted, or the lines
 * of another document, with what is left of each (as a receipt from a purchase order).
 */
export const getItemsSource = z.discriminatedUnion("from", [
  z
    .object({
      from: z.literal("stock"),
      title: z.string().max(100).nullish(),
    })
    .strict(),
  z
    .object({
      from: z.literal("document"),
      title: z.string().max(100).nullish(),
      /** The source documents, and the one-to-many field that holds their lines. */
      collection: z.string().min(1),
      linesField: fieldName,
      /** A NocoBase filter the source document must match, e.g. an approved order. */
      condition: z.record(z.string(), z.unknown()).nullish(),
      /** Many-to-one field of the document that is set to the source document. */
      link: fieldName.nullish(),
      /** Many-to-one field of the line that points to the source line it came from. */
      lineLink: fieldName,
      /** The source line's quantity: what is left of it is the line's quantity. */
      qty: fieldName,
      /**
       * Line fields copied from the source line (line field: source line field), or from
       * the source document with `doc.` (e.g. a receipt's warehouse, for a landed cost).
       */
      fields: z.record(fieldName, ref),
    })
    .strict(),
]);

export type GetItemsSource = z.infer<typeof getItemsSource>;

/** How a landed cost's charges are spread over its lines. */
export const ALLOCATIONS = ["quantity", "value", "manual"] as const;
export type Allocation = (typeof ALLOCATIONS)[number];

export const profileConfig = z
  .object({
    /** The one-to-many field of the document that holds its lines. */
    linesField: z.string().min(1),
    /** The document's status field, and the values it takes. */
    statusField: z.string().min(1),
    statuses: z
      .object({ draft: z.string().min(1), posted: z.string().min(1), cancelled: z.string().min(1) })
      .strict()
      .refine((s) => new Set([s.draft, s.posted, s.cancelled]).size === 3, {
        message: "The draft, posted and cancelled values must differ.",
      }),
    /** Document field with the posting date; without one, the day of posting. */
    postingDateField: z.string().min(1).nullish(),
    /** Document field with the date on the paper document. */
    documentDateField: z.string().min(1).nullish(),
    /** A NocoBase filter the document must match to be posted, e.g. an approval status. */
    condition: z.record(z.string(), z.unknown()).nullish(),
    line: z
      .object({
        item: ref,
        warehouse: ref,
        toWarehouse: ref.nullish(),
        /** Every action but a revaluation, which changes the value only. */
        qty: ref.nullish(),
        /** Units of the base unit in one unit of the line (e.g. 1000 for t → kg). */
        factor: ref.nullish(),
        unitCost: ref.nullish(),
        /**
         * Base currency per unit of the document's currency (e.g. `doc.fx_rate`): the
         * unit cost is multiplied by it. Without one, the unit cost is in base currency.
         */
        exchangeRate: ref.nullish(),
        /**
         * Landed costs and revaluations: the line's amount, in the document's currency
         * (times the exchange rate, when the profile has one). A landed cost spread by
         * quantity or value writes each line's share here.
         */
        amount: ref.nullish(),
      })
      .strict(),
    /**
     * Landed costs: the document's charges and how they are spread over its lines (as
     * ERPNext's "Distribute Charges Based On" and Odoo's split method). Without it, each
     * line's amount is entered by hand.
     */
    landedCost: z
      .object({
        /** Document field with the total of the charges (e.g. `doc.charges_total`). */
        total: ref.nullish(),
        /** quantity | value (quantity × unit cost) | manual (each line's amount). */
        allocation: z.enum(ALLOCATIONS).default("quantity"),
        /** Document field whose value (quantity, value or manual) chooses per document. */
        allocationField: fieldName.nullish(),
      })
      .strict()
      .nullish(),
    /**
     * Only lines whose field has one of these values move stock (e.g. `stock_mode` is
     * "stocked"); the others are left out, as ERPNext leaves out non-stock items.
     */
    lineCondition: z
      .object({
        field: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/, "Invalid field name"),
        values: z.array(z.string().min(1).max(200)).min(1).max(20),
      })
      .strict()
      .nullish(),
    /** Stock dimensions: they split the balance. */
    dimensions: names.default({}),
    /** Move attributes, such as the project an issue is charged to. */
    attributes: names.default({}),
    /**
     * Fields that receive what the posting used: each line's unit cost and value, and the
     * document's total value (the stock value of its moves). Cancelling leaves them as they
     * are: the reversal is in the ledger, as in SAP and ERPNext.
     */
    writeBack: z
      .object({
        unitCost: z.string().min(1).nullish(),
        value: z.string().min(1).nullish(),
        documentValue: z.string().min(1).nullish(),
      })
      .strict()
      .nullish(),
    /**
     * A return (to the supplier, or from a site): each line links, through `lineLink`, to
     * the line of the posted document it returns, and moves at that line's cost, up to
     * what is left of its quantity (as ERPNext's Return Against and SAP's return with
     * reference).
     */
    returnOf: z.object({ lineLink: fieldName }).strict().nullish(),
    /** The sources of the form's "Get items from" button. */
    getItemsFrom: z.array(getItemsSource).max(5).default([]),
  })
  .strict();

export type ProfileConfig = z.infer<typeof profileConfig>;

export interface Profile {
  collectionName: string;
  title: string;
  transactionType: string;
  config: ProfileConfig;
  enabled: boolean;
}

interface FieldInfo {
  type: string;
  foreignKey?: string;
  target?: string;
  targetKey?: string;
}

function fieldOf(db: Database, collectionName: string, name: string): FieldInfo | null {
  const collection = db.getCollection(collectionName);
  const field = collection?.getField(name);
  if (field) return field.options as FieldInfo;
  // A plain column, such as a foreign key created by a relation.
  return collection?.model.rawAttributes[name] ? { type: "attribute" } : null;
}

const fail = (message: string) => new InventoryError("INVALID_INPUT", message);

/**
 * Checks a profile against the collections as they are now: the lines field is a
 * one-to-many, every reference exists, and each action has what it needs.
 */
export function validateProfile(db: Database, profile: Profile, action: Action): void {
  const { collectionName, config } = profile;
  if (collectionName.startsWith(INTERNAL_PREFIX) || !db.hasCollection(collectionName)) {
    throw fail(`Unknown collection: ${collectionName}`);
  }
  const lines = fieldOf(db, collectionName, config.linesField);
  if (!lines || lines.type !== "hasMany" || !lines.target) {
    throw fail(`${config.linesField} is not a one-to-many field of ${collectionName}.`);
  }
  const lineCollection = lines.target;
  const check = (reference: string | null | undefined, label: string) => {
    if (!reference) return;
    const onDoc = reference.startsWith("doc.");
    const name = onDoc ? reference.slice(4) : reference;
    const owner = onDoc ? collectionName : lineCollection;
    const field = fieldOf(db, owner, name);
    if (!field) throw fail(`${label}: ${owner} has no field ${name}.`);
    if (["hasMany", "belongsToMany", "hasOne"].includes(field.type)) {
      throw fail(`${label}: ${name} must be a value or a many-to-one field.`);
    }
  };
  const docField = (name: string | null | undefined, label: string) => {
    if (name && !fieldOf(db, collectionName, name)) {
      throw fail(`${label}: ${collectionName} has no field ${name}.`);
    }
  };
  docField(config.statusField, "Status field");
  const dateField = (name: string | null | undefined, label: string) => {
    docField(name, label);
    const type = name ? fieldOf(db, collectionName, name)?.type : null;
    if (type && !DATE_TYPES.has(type)) {
      throw fail(`${label}: ${name} must be a date field.`);
    }
  };
  dateField(config.postingDateField, "Posting date field");
  dateField(config.documentDateField, "Document date field");
  const { line } = config;
  check(line.item, "Item");
  check(line.warehouse, "Warehouse");
  check(line.toWarehouse, "Receiving warehouse");
  check(line.qty, "Quantity");
  check(line.factor, "Conversion factor");
  check(line.unitCost, "Unit cost");
  check(line.exchangeRate, "Exchange rate");
  check(line.amount, "Amount");
  const charges = config.landedCost;
  if (charges) {
    check(charges.total, "Charges total");
    if (charges.total && !charges.total.startsWith("doc.")) {
      throw fail("Charges total: it must be a field of the document (doc.…).");
    }
    docField(charges.allocationField, "Allocation field");
  }
  if (config.lineCondition) check(config.lineCondition.field, "Line condition");
  for (const [name, reference] of Object.entries(config.dimensions)) check(reference, name);
  for (const [name, reference] of Object.entries(config.attributes)) check(reference, name);
  for (const target of [config.writeBack?.unitCost, config.writeBack?.value]) {
    if (target && !fieldOf(db, lineCollection, target)) {
      throw fail(`Write-back: ${lineCollection} has no field ${target}.`);
    }
  }
  const total = config.writeBack?.documentValue;
  if (total) {
    const field = fieldOf(db, collectionName, total);
    if (!field) throw fail(`Document total: ${collectionName} has no field ${total}.`);
    if (!NUMBER_TYPES.has(field.type)) {
      throw fail(`Document total: ${total} must be a decimal number field.`);
    }
  }
  config.getItemsFrom.forEach((source, index) =>
    validateSource(db, profile, lineCollection, source, `Get items from ${index + 1}`),
  );
  if (action === "transfer" && !line.toWarehouse) {
    throw fail("A transfer needs the receiving warehouse.");
  }
  if (action === "receive" && !line.unitCost) {
    throw fail("A receipt needs the unit cost.");
  }
  if (action !== "revalue" && !line.qty) throw fail("The quantity is required.");
  if (action === "landedCost" || action === "revalue") {
    if (!onLine(line.amount)) throw fail("A landed cost or revaluation needs the line's amount.");
  }
  if (action === "landedCost") {
    const allocation = charges?.allocation ?? "manual";
    const spread = allocation !== "manual" || !!charges?.allocationField;
    if (spread && !charges?.total) {
      throw fail("Spreading the charges needs the document's charges total.");
    }
    if ((allocation === "value" || charges?.allocationField) && !line.unitCost) {
      throw fail("Spreading the charges by value needs the unit cost.");
    }
  }
}

/** A line field a "Get items from" source fills: a field of the line, not of the document. */
const onLine = (reference: string | null | undefined) =>
  !!reference && !reference.startsWith("doc.");

function validateSource(
  db: Database,
  profile: Profile,
  lineCollection: string,
  source: GetItemsSource,
  label: string,
): void {
  const { line } = profile.config;
  if (!onLine(line.item) || !onLine(line.qty)) {
    throw fail(`${label}: the item and the quantity must be fields of the line.`);
  }
  if (source.from === "stock") {
    if (line.warehouse.startsWith("doc.")) return;
    throw fail(`${label}: the stock needs the warehouse on the document.`);
  }
  if (source.collection.startsWith(INTERNAL_PREFIX) || !db.hasCollection(source.collection)) {
    throw fail(`${label}: unknown collection ${source.collection}.`);
  }
  const lines = fieldOf(db, source.collection, source.linesField);
  if (!lines || lines.type !== "hasMany" || !lines.target) {
    throw fail(
      `${label}: ${source.linesField} is not a one-to-many field of ${source.collection}.`,
    );
  }
  const manyToOne = (owner: string, name: string, target: string, what: string) => {
    const field = fieldOf(db, owner, name);
    if (field?.type !== "belongsTo" || field.target !== target) {
      throw fail(`${label}: ${what} ${name} must be a many-to-one field to ${target}.`);
    }
  };
  if (source.link)
    manyToOne(profile.collectionName, source.link, source.collection, "the document's");
  manyToOne(lineCollection, source.lineLink, lines.target, "the line's");
  if (!fieldOf(db, lines.target, source.qty)) {
    throw fail(`${label}: ${lines.target} has no field ${source.qty}.`);
  }
  for (const [to, from] of Object.entries(source.fields)) {
    if (!fieldOf(db, lineCollection, to))
      throw fail(`${label}: ${lineCollection} has no field ${to}.`);
    const [owner, name] = from.startsWith("doc.")
      ? [source.collection, from.slice(4)]
      : [lines.target, from];
    if (!fieldOf(db, owner, name)) throw fail(`${label}: ${owner} has no field ${name}.`);
  }
  if (!source.fields[line.item]) {
    throw fail(`${label}: the line's item (${line.item}) must be copied from the source line.`);
  }
}

/** A document locked for posting, with its lines and what the engine needs from them. */
export interface LoadedDocument {
  record: Model;
  key: string;
  status: unknown;
  postingDate: string | null;
  documentDate: string | null;
  lineCollection: string;
  lines: Array<MappedLine & { record: Model }>;
  /** Landed costs: the charges total, and how it is spread. */
  charges: { total: unknown; allocation: unknown } | null;
}

/** A document line as the engine takes it. */
export interface MappedLine {
  factor: string | number | null;
  /** The exchange rate the line's amounts are converted with (undefined: none). */
  rate: unknown;
  /** The line's amount as given, in the document's currency (null without the field). */
  amount: unknown;
  /** False for a line the profile's line condition leaves out: it moves no stock. */
  stock: boolean;
  input: LineInput;
}

/** A saved record, or the values of a form that may not be saved yet. */
type Source = Model | Record<string, unknown>;

const isModel = (source: Source): source is Model => typeof (source as Model).get === "function";

/**
 * Turns a document and its lines into engine lines through the profile's mapping.
 * A many-to-one field gives the key it points to: a saved record's foreign key, or in
 * form values the chosen record (`{ id, ... }`), which is newer than the foreign key.
 */
function lineMapper(db: Database, profile: Profile, lineCollection: string) {
  const { collectionName, config } = profile;
  const value = (doc: Source, row: Source, reference: string): unknown => {
    const onDoc = reference.startsWith("doc.");
    const name = onDoc ? reference.slice(4) : reference;
    const owner = onDoc ? collectionName : lineCollection;
    const source = onDoc ? doc : row;
    const field = fieldOf(db, owner, name);
    if (isModel(source)) {
      return field?.type === "belongsTo" && field.foreignKey
        ? source.get(field.foreignKey)
        : source.get(name);
    }
    if (field?.type !== "belongsTo" || !field.foreignKey) return source[name];
    const chosen = source[name];
    if (chosen && typeof chosen === "object") {
      return (chosen as Record<string, unknown>)[field.targetKey ?? "id"];
    }
    if (chosen === null) return null;
    return source[field.foreignKey] ?? chosen;
  };
  const pick = (doc: Source, row: Source, map: Record<string, string>) =>
    Object.fromEntries(Object.entries(map).map(([name, ref]) => [name, value(doc, row, ref)]));
  const { line, lineCondition } = config;
  const stock = (doc: Source, row: Source) => {
    if (!lineCondition) return true;
    const v = value(doc, row, lineCondition.field);
    return v !== null && v !== undefined && lineCondition.values.includes(String(v));
  };
  return (doc: Source, row: Source, lineId: string) => ({
    /** Base units in one line unit (null: 1). */
    factor: line.factor ? numeric(value(doc, row, line.factor)) : null,
    stock: stock(doc, row),
    /** The line's exchange rate, as given (undefined without one). */
    rate: line.exchangeRate ? value(doc, row, line.exchangeRate) : undefined,
    amount: line.amount ? value(doc, row, line.amount) : null,
    input: {
      lineId,
      item: value(doc, row, line.item) as string,
      warehouse: value(doc, row, line.warehouse) as string,
      toWarehouse: line.toWarehouse ? (value(doc, row, line.toWarehouse) as string) : null,
      qty: line.qty
        ? scaled(value(doc, row, line.qty), line.factor ? value(doc, row, line.factor) : null)
        : 0,
      unitCost: line.unitCost
        ? baseUnitCost(
            value(doc, row, line.unitCost),
            line.exchangeRate ? value(doc, row, line.exchangeRate) : undefined,
            line.factor ? value(doc, row, line.factor) : null,
          )
        : null,
      amount: line.amount
        ? baseAmount(
            value(doc, row, line.amount),
            line.exchangeRate ? value(doc, row, line.exchangeRate) : undefined,
          )
        : null,
      dimensions: pick(doc, row, config.dimensions),
      attributes: pick(doc, row, config.attributes),
    } as LineInput,
  });
}

/** The collection that holds a profile's lines. */
function lineCollectionOf(db: Database, profile: Profile): FieldInfo & { target: string } {
  return fieldOf(db, profile.collectionName, profile.config.linesField) as FieldInfo & {
    target: string;
  };
}

/**
 * Reads a document and its lines; under a row lock on the document unless `lock` is
 * false (a read that changes nothing).
 */
export async function loadDocument(
  db: Database,
  profile: Profile,
  key: string | number,
  transaction: Transaction,
  options: { lock?: boolean } = {},
): Promise<LoadedDocument> {
  const { collectionName, config } = profile;
  const collection = db.getCollection(collectionName);
  const pk = collection.model.primaryKeyAttribute;
  const record = await collection.model.findOne({
    where: { [pk]: key },
    transaction,
    ...(options.lock === false ? {} : { lock: transaction.LOCK.UPDATE }),
  });
  if (!record) throw new InventoryError("NOT_FOUND", "The document does not exist.", 404);
  const lines = lineCollectionOf(db, profile);
  const lineCollection = lines.target;
  const lineModel = db.getCollection(lineCollection).model;
  const sourceKey = (lines as { sourceKey?: string }).sourceKey ?? pk;
  const rows = await lineModel.findAll({
    where: { [lines.foreignKey as string]: record.get(sourceKey) },
    order: [[lineModel.primaryKeyAttribute, "ASC"]],
    transaction,
  });
  const map = lineMapper(db, profile, lineCollection);

  return {
    record,
    key: String(record.get(pk)),
    status: record.get(config.statusField),
    postingDate: dateOf(config.postingDateField ? record.get(config.postingDateField) : null),
    documentDate: dateOf(config.documentDateField ? record.get(config.documentDateField) : null),
    lineCollection,
    charges: chargesOf(config, (name) => record.get(name)),
    lines: rows.map((row) => ({
      record: row,
      ...map(record, row, String(row.get(lineModel.primaryKeyAttribute))),
    })),
  };
}

/** A landed cost document's charges total and allocation, as the document gives them. */
function chargesOf(config: ProfileConfig, get: (name: string) => unknown) {
  const charges = config.landedCost;
  if (!charges) return null;
  return {
    total: charges.total ? get(charges.total.slice(4)) : null,
    allocation: charges.allocationField ? get(charges.allocationField) : charges.allocation,
  };
}

/** The most lines read from form values. */
export const MAX_FORM_LINES = 1000;

/**
 * A document as a form holds it, saved or not: its status and its lines, mapped as a
 * Post would map them. A line's id is its key once saved, else "".
 */
export function documentFromValues(
  db: Database,
  profile: Profile,
  values: Record<string, unknown>,
): { status: unknown; lines: MappedLine[] } {
  const lineCollection = lineCollectionOf(db, profile).target;
  const pk = db.getCollection(lineCollection).model.primaryKeyAttribute;
  const raw = values[profile.config.linesField];
  const rows = (Array.isArray(raw) ? raw : []).slice(0, MAX_FORM_LINES);
  const map = lineMapper(db, profile, lineCollection);
  return {
    status: values[profile.config.statusField],
    lines: rows.map((row) => {
      const line = (row && typeof row === "object" ? row : {}) as Record<string, unknown>;
      const id = line[pk];
      return map(values, line, id === null || id === undefined ? "" : String(id));
    }),
  };
}

/** The warehouse a form's document names, when the profile's warehouse is on the document. */
export function formWarehouse(
  db: Database,
  profile: Profile,
  values: Record<string, unknown>,
): string | null {
  const lineCollection = lineCollectionOf(db, profile).target;
  const warehouse = lineMapper(db, profile, lineCollection)(values, {}, "").input.warehouse;
  return warehouse === null || warehouse === undefined || warehouse === ""
    ? null
    : String(warehouse);
}

/** The document-level dimensions in a form's values (`doc.*` references), by name. */
export function formDimensions(
  db: Database,
  profile: Profile,
  values: Record<string, unknown>,
): Record<string, unknown> {
  const lineCollection = lineCollectionOf(db, profile).target;
  const all = lineMapper(db, profile, lineCollection)(values, {}, "").input.dimensions ?? {};
  return Object.fromEntries(
    Object.entries(profile.config.dimensions)
      .filter(([, ref]) => ref.startsWith("doc."))
      .map(([name]) => [name, (all as Record<string, unknown>)[name]]),
  );
}

/** A quantity in a line's unit, in base units (a factor that is not a number counts as 1). */
export function toBase(qty: bigint, factor: unknown): bigint {
  const f = numeric(factor);
  if (isOne(f)) return qty;
  try {
    return mulDiv({ value: qty, scale: QTY_SCALE }, exact(f as string | number), ONE, QTY_SCALE);
  } catch {
    return qty;
  }
}

export { fieldOf, lineCollectionOf };

/** A quantity in base units, in the line's unit (null if the factor is not a number). */
export function inLineUnit(qty: bigint, factor: string | number | null): string | null {
  if (isOne(factor)) return format(qty, QTY_SCALE);
  try {
    return format(
      mulDiv({ value: qty, scale: QTY_SCALE }, ONE, exact(factor as string | number), QTY_SCALE),
      QTY_SCALE,
    );
  } catch {
    return null;
  }
}

/** Date fields a profile may read; a Unix timestamp has no calendar day by itself. */
const NUMBER_TYPES = new Set(["decimal", "float", "double", "real"]);
const DATE_TYPES = new Set(["date", "dateOnly", "datetime", "datetimeTz", "datetimeNoTz"]);

/** "YYYY-MM-DD" from a date-only string or a date-time; null when empty. */
export function dateOf(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).slice(0, 10);
}

const numeric = (v: unknown) => (typeof v === "number" || typeof v === "string" ? v : null);
const ONE = { value: 1n, scale: 0 };
const exact = (v: string | number) => ({ value: parse(v, 8), scale: 8 });
const isOne = (f: string | number | null) => f === null || f === "" || Number(f) === 1;

/** The quantity in the base unit (exact; an invalid number is refused by the engine). */
function scaled(qty: unknown, factor: unknown): string | number {
  const q = numeric(qty);
  const f = numeric(factor);
  if (q === null) return NaN;
  if (isOne(f)) return q;
  try {
    return format(mulDiv(exact(q), exact(f as string | number), ONE, QTY_SCALE), QTY_SCALE);
  } catch {
    return NaN;
  }
}

/** A cost per base unit, turned back into a cost per line unit (for write-back). */
export function perLine(cost: string, factor: string | number | null): string {
  if (isOne(factor)) return cost;
  return format(mulDiv(exact(cost), exact(factor as string | number), ONE, COST_SCALE), COST_SCALE);
}

/**
 * An amount in base currency: times the exchange rate, when the profile has one (an
 * empty, zero or negative rate gives NaN, refused by the engine).
 */
export function baseAmount(amount: unknown, rate: unknown): string | number | null {
  const a = numeric(amount);
  if (a === null || a === "") return null;
  if (rate === undefined) return a;
  const r = numeric(rate);
  if (r === null || r === "" || !(Number(r) > 0)) return NaN;
  if (Number(r) === 1) return a;
  try {
    return format(mulDiv(exact(a), exact(r), ONE, VALUE_SCALE), VALUE_SCALE);
  } catch {
    return NaN;
  }
}

/**
 * A line's unit cost as the engine takes it: in base currency (times the exchange rate,
 * when the profile has one) and per base unit (divided by the conversion factor), in one
 * step so it is rounded once. A profile with an exchange rate refuses an empty, zero or
 * negative rate (NaN), so a cost is never posted in the wrong currency or for free.
 */
export function baseUnitCost(
  cost: unknown,
  rate: unknown,
  factor: unknown,
): string | number | null {
  const c = numeric(cost);
  if (c === null || c === "") return null;
  const r = rate === undefined ? 1 : numeric(rate);
  // A missing, zero or negative rate would post the stock at no cost or below it.
  if (r === null || r === "" || !(Number(r) > 0)) return NaN;
  const f = numeric(factor);
  if (Number(r) === 1 && isOne(f)) return c;
  try {
    const divisor = isOne(f) ? ONE : exact(f as string | number);
    return format(mulDiv(exact(c), exact(r), divisor, COST_SCALE), COST_SCALE);
  } catch {
    return NaN;
  }
}

/** A profile from its saved row. */
export function toProfile(row: Row): Profile {
  return {
    collectionName: String(row.collectionName),
    title: String(row.title),
    transactionType: String(row.transactionType),
    config: profileConfig.parse(row.config),
    enabled: Boolean(row.enabled),
  };
}

/**
 * The enabled profile of a collection (any profile with `any`), and its transaction
 * type's action.
 */
export async function profileOf(
  db: Database,
  collection: string,
  transaction: Transaction,
  options: { any?: boolean } = {},
) {
  // A shared lock: posts run side by side, while a profile edit (which takes the
  // exclusive lock) waits for them and sees their postings.
  const row = await db.getModel("mhdInvDocumentProfiles").findOne({
    where: { collectionName: collection },
    transaction,
    lock: transaction.LOCK.SHARE,
  });
  if (!row || (!options.any && !row.get("enabled"))) {
    throw new InventoryError("NO_PROFILE", `${collection} has no enabled inventory profile.`, 404);
  }
  const profile = toProfile(plain(row));
  const type = await db
    .getRepository("mhdInvTransactionTypes")
    .findOne({ filter: { code: profile.transactionType }, transaction });
  const action = (type?.get("action") ?? "issue") as Action;
  return { profile, action };
}

/** Every profile, with its transaction type's action. */
export async function allProfiles(db: Database, transaction?: Transaction) {
  const [rows, types] = await Promise.all([
    db.getModel("mhdInvDocumentProfiles").findAll({ transaction }),
    db.getModel("mhdInvTransactionTypes").findAll({ transaction }),
  ]);
  const actions = new Map(types.map((t: Model) => [String(t.get("code")), t.get("action")]));
  return rows.map((row: Model) => {
    const profile = toProfile(plain(row));
    return { ...profile, action: (actions.get(profile.transactionType) ?? "issue") as Action };
  });
}
