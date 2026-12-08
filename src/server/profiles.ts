import type { Database, Model, Transaction } from "@nocobase/database";
import { z } from "zod";
import {
  COST_SCALE,
  format,
  InventoryError,
  mulDiv,
  parse,
  QTY_SCALE,
  type Action,
  type LineInput,
} from "./engine";
import { INTERNAL_PREFIX } from "./schema";

/**
 * A field reference: `"quantity"` is a field of the line, `"doc.warehouse"` a field of
 * the document. A many-to-one field gives the key of the record it points to.
 */
const ref = z.string().regex(/^(doc\.)?[A-Za-z_][A-Za-z0-9_]*$/, "Invalid field reference");
const names = z.record(z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,39}$/), ref);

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
        qty: ref,
        /** Units of the base unit in one unit of the line (e.g. 1000 for t → kg). */
        factor: ref.nullish(),
        unitCost: ref.nullish(),
      })
      .strict(),
    /** Stock dimensions: they split the balance. */
    dimensions: names.default({}),
    /** Move attributes, such as the project an issue is charged to. */
    attributes: names.default({}),
    /** Line fields that receive the cost of each line after posting (issues). */
    writeBack: z
      .object({ unitCost: z.string().min(1).nullish(), value: z.string().min(1).nullish() })
      .strict()
      .nullish(),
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
  check(line.factor, "Unit factor");
  check(line.unitCost, "Unit cost");
  for (const [name, reference] of Object.entries(config.dimensions)) check(reference, name);
  for (const [name, reference] of Object.entries(config.attributes)) check(reference, name);
  for (const target of [config.writeBack?.unitCost, config.writeBack?.value]) {
    if (target && !fieldOf(db, lineCollection, target)) {
      throw fail(`Write-back: ${lineCollection} has no field ${target}.`);
    }
  }
  if (action === "transfer" && !line.toWarehouse) {
    throw fail("A transfer needs the receiving warehouse.");
  }
  if (action === "receive" && !line.unitCost) {
    throw fail("A receipt needs the unit cost.");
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
  lines: Array<{ record: Model; factor: string | number | null; input: LineInput }>;
}

/** Reads a document and its lines under a row lock on the document. */
export async function loadDocument(
  db: Database,
  profile: Profile,
  key: string | number,
  transaction: Transaction,
): Promise<LoadedDocument> {
  const { collectionName, config } = profile;
  const collection = db.getCollection(collectionName);
  const pk = collection.model.primaryKeyAttribute;
  const record = await collection.model.findOne({
    where: { [pk]: key },
    transaction,
    lock: transaction.LOCK.UPDATE,
  });
  if (!record) throw new InventoryError("NOT_FOUND", "The document does not exist.", 404);
  const lines = fieldOf(db, collectionName, config.linesField) as FieldInfo;
  const lineCollection = lines.target as string;
  const lineModel = db.getCollection(lineCollection).model;
  const sourceKey = (lines as { sourceKey?: string }).sourceKey ?? pk;
  const rows = await lineModel.findAll({
    where: { [lines.foreignKey as string]: record.get(sourceKey) },
    order: [[lineModel.primaryKeyAttribute, "ASC"]],
    transaction,
  });

  const value = (row: Model, reference: string): unknown => {
    const onDoc = reference.startsWith("doc.");
    const name = onDoc ? reference.slice(4) : reference;
    const owner = onDoc ? collectionName : lineCollection;
    const source = onDoc ? record : row;
    const field = fieldOf(db, owner, name);
    return field?.type === "belongsTo" && field.foreignKey
      ? source.get(field.foreignKey)
      : source.get(name);
  };
  const pick = (row: Model, map: Record<string, string>) =>
    Object.fromEntries(Object.entries(map).map(([name, ref]) => [name, value(row, ref)]));
  const { line } = config;

  return {
    record,
    key: String(record.get(pk)),
    status: record.get(config.statusField),
    postingDate: dateOf(config.postingDateField ? record.get(config.postingDateField) : null),
    documentDate: dateOf(config.documentDateField ? record.get(config.documentDateField) : null),
    lineCollection,
    lines: rows.map((row) => ({
      record: row,
      /** Base units in one line unit (null: 1). */
      factor: line.factor ? numeric(value(row, line.factor)) : null,
      input: {
        lineId: String(row.get(lineModel.primaryKeyAttribute)),
        item: value(row, line.item) as string,
        warehouse: value(row, line.warehouse) as string,
        toWarehouse: line.toWarehouse ? (value(row, line.toWarehouse) as string) : null,
        qty: scaled(value(row, line.qty), line.factor ? value(row, line.factor) : null),
        unitCost: line.unitCost
          ? perBase(value(row, line.unitCost), line.factor ? value(row, line.factor) : null)
          : null,
        dimensions: pick(row, config.dimensions),
        attributes: pick(row, config.attributes),
      } as LineInput,
    })),
  };
}

/** Date fields a profile may read; a Unix timestamp has no calendar day by itself. */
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

/** A cost per line unit, turned into a cost per base unit. */
function perBase(cost: unknown, factor: unknown): string | number | null {
  const c = numeric(cost);
  const f = numeric(factor);
  if (c === null || c === "") return null;
  if (isOne(f)) return c;
  try {
    return format(mulDiv(exact(c), ONE, exact(f as string | number), COST_SCALE), COST_SCALE);
  } catch {
    return NaN;
  }
}
