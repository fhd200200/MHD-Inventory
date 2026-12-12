import type { Database, Filter, Model, Transaction } from "@nocobase/database";
import { type Actor, requireLineStock, scopeOf } from "./access";
import { format, InventoryError, parse, QTY_SCALE } from "./engine";
import {
  fieldOf,
  formDimensions,
  formWarehouse,
  inLineUnit,
  lineCollectionOf,
  type GetItemsSource,
  type Profile,
  toBase,
} from "./profiles";
import { RESOURCE } from "./schema";

type Row = Record<string, unknown>;
const plain = (row: Model) => row.toJSON() as Row;

/** The most source documents listed. A fill gives every line: the form's table pages them. */
export const SOURCE_DOCUMENTS_LIMIT = 50;

const forbidden = () =>
  new InventoryError("FORBIDDEN", "The document does not exist or is outside your access.", 403);

/** The scope filter and the source's condition, together. */
function sourceFilter(scope: Filter | undefined, condition: Row | null | undefined): Filter {
  const parts = [scope, condition && Object.keys(condition).length ? condition : undefined].filter(
    (f): f is Filter => !!f,
  );
  if (parts.length === 0) return {};
  return parts.length === 1 ? (parts[0] as Filter) : ({ $and: parts } as Filter);
}

/** A quantity in base units, back in a line's unit (a bad factor leaves it as it is). */
function fromBase(qty: bigint, factor: unknown): bigint {
  const f = typeof factor === "number" || typeof factor === "string" ? factor : null;
  const inUnit = inLineUnit(qty, f);
  return inUnit === null ? qty : parse(inUnit, QTY_SCALE);
}

/** Field types a title can be searched in as text. */
const TEXT_TYPES = new Set([
  "string",
  "text",
  "sequence",
  "uid",
  "uuid",
  "nanoid",
  "email",
  "phone",
  "url",
]);

/** How a line field tells a line is already in the form: its value's key. */
export interface MatchField {
  field: string;
  /** The key of the record a many-to-one field holds (null: a plain value). */
  key: string | null;
  /** Its foreign key, when the form holds that instead of the record. */
  foreignKey: string | null;
}

/** A number as the quantity field takes it: no trailing zeros ("12.5", not "12.5000"). */
const trim = (qty: bigint) => format(qty, QTY_SCALE).replace(/\.?0+$/, "") || "0";

/**
 * Fills a form's lines through a profile's "Get items from" sources. Lines come back
 * as the form holds them: a many-to-one field holds the chosen record.
 */
export class ItemsFetcher {
  constructor(private readonly db: Database) {}

  /** The source documents the user may pick, newest first, matching `q` by title. */
  async documents(
    actor: Actor,
    source: Extract<GetItemsSource, { from: "document" }>,
    q: string | null | undefined,
    transaction: Transaction,
  ) {
    const scope = await scopeOf(actor, this.db, source.collection, "view");
    if (scope === null) throw forbidden();
    const collection = this.db.getCollection(source.collection);
    const pk = collection.model.primaryKeyAttribute;
    const titleField = (collection.options as { titleField?: string }).titleField || pk;
    const filter = sourceFilter(scope, source.condition);
    const search = q?.trim();
    // A text title is searched by part; any other (a numeric key) only as a whole number.
    const text = TEXT_TYPES.has(collection.getField(titleField)?.type ?? "");
    let match: Filter | null = null;
    if (search && text) match = { [titleField]: { $includes: search } } as Filter;
    else if (search && /^-?\d+$/.test(search)) match = { [titleField]: search } as Filter;
    else if (search) return [];
    const rows = await this.db.getRepository(source.collection).find({
      filter: match ? ({ $and: [filter, match] } as Filter) : filter,
      fields: [...new Set([pk, titleField])],
      sort: [`-${pk}`],
      limit: SOURCE_DOCUMENTS_LIMIT,
      transaction,
    });
    return rows.map((row: Model) => ({
      key: row.get(pk) as string | number,
      label: String(row.get(titleField) ?? row.get(pk)),
    }));
  }

  /** The stock of the form's warehouse: one line per balance, the quantity left empty. */
  async fromStock(
    actor: Actor,
    profile: Profile,
    values: Row,
    transaction: Transaction,
  ): Promise<{ lines: Row[]; match: MatchField[] }> {
    await requireLineStock(
      actor,
      this.db,
      profile.collectionName,
      undefined,
      RESOURCE,
      transaction,
    );
    const warehouse = formWarehouse(this.db, profile, values);
    if (!warehouse) {
      throw new InventoryError("INVALID_INPUT", "Choose the warehouse first.");
    }
    const rows = await this.db.getModel("mhdInvBalances").findAll({
      attributes: ["item", "dimensions", "qty"],
      where: { warehouse },
      transaction,
    });
    const { config } = profile;
    // A dimension the line holds is filled too; one on the document picks the balances.
    const dims = Object.entries(config.dimensions).filter(([, ref]) => !ref.startsWith("doc."));
    const onDoc: Array<[string, string]> = Object.entries(
      formDimensions(this.db, profile, values),
    ).map(([name, value]) => [name, value === null || value === undefined ? "" : String(value)]);
    const balances = rows
      .map((row: Model) => plain(row))
      .filter((b) => parse(String(b.qty), QTY_SCALE) !== 0n)
      .filter((b) => {
        const held = (b.dimensions ?? {}) as Row;
        return onDoc.every(([name, value]) => String(held[name] ?? "") === value);
      });
    const items = await this.records(
      profile,
      config.line.item,
      balances.map((b) => b.item),
      transaction,
    );
    // A dimension that is a many-to-one field holds its record, as the item does.
    const dimRecords = await Promise.all(
      dims.map(async ([name, ref]) => ({
        name,
        ref,
        ...(await this.records(
          profile,
          ref,
          balances.map((b) => ((b.dimensions ?? {}) as Row)[name]),
          transaction,
        )),
      })),
    );
    const title = (record: unknown) =>
      String((record as Row | undefined)?.[items.title] ?? record ?? "");
    const lines = balances
      .filter((b) => items.records.has(String(b.item)))
      .map((b) => {
        const dimensions = (b.dimensions ?? {}) as Row;
        return {
          [config.line.item]: items.records.get(String(b.item)),
          ...(config.line.qty ? { [config.line.qty]: null } : {}),
          ...Object.fromEntries(
            dimRecords.map((d) => {
              const value = dimensions[d.name];
              const held = value === null || value === undefined ? null : String(value);
              return [d.ref, held === null ? null : (d.records.get(held) ?? null)];
            }),
          ),
        };
      })
      .sort((a, b) => title(a[config.line.item]).localeCompare(title(b[config.line.item])));
    const lineCollection = lineCollectionOf(this.db, profile).target;
    return {
      lines,
      // A line already in the form is the same item (and dimensions).
      match: [config.line.item, ...dims.map(([, ref]) => ref)].map((f) =>
        this.matchField(lineCollection, f),
      ),
    };
  }

  /**
   * The lines of a source document with what is left of each: its quantity less what
   * posted documents of this profile took from it (as ERPNext's received quantity of a
   * purchase order line). Lines with nothing left are left out. With `whole`, each
   * line's own quantity, as a landed cost spreads its charges over what was received.
   */
  async fromDocument(
    actor: Actor,
    profile: Profile,
    source: Extract<GetItemsSource, { from: "document" }>,
    sourceKey: string | number,
    transaction: Transaction,
    /** The whole quantity of each line, not what is left (a landed cost takes nothing). */
    whole = false,
  ): Promise<{
    lines: Row[];
    match: MatchField[];
    document: { field: string; key: string; value: Row } | null;
  }> {
    const scope = await scopeOf(actor, this.db, source.collection, "view");
    if (scope === null) throw forbidden();
    const sourceCollection = this.db.getCollection(source.collection);
    const pk = sourceCollection.model.primaryKeyAttribute;
    const doc = await this.db.getRepository(source.collection).findOne({
      filterByTk: sourceKey,
      filter: sourceFilter(scope, source.condition),
      transaction,
    });
    if (!doc) throw forbidden();

    const linesField = fieldOf(this.db, source.collection, source.linesField) as {
      target: string;
      foreignKey: string;
      sourceKey?: string;
    };
    const lineModel = this.db.getCollection(linesField.target).model;
    const linePk = lineModel.primaryKeyAttribute;
    const sourceLines = await lineModel.findAll({
      where: { [linesField.foreignKey]: doc.get(linesField.sourceKey ?? pk) },
      order: [[linePk, "ASC"]],
      transaction,
    });
    const taken = whole
      ? new Map<string, bigint>()
      : await this.taken(
          profile,
          source,
          sourceLines.map((l: Model) => l.get(linePk) as string | number),
          transaction,
        );

    // What was taken is in base units; what is left, in the source line's unit: the unit
    // the new line gets when the source gives its conversion factor too.
    const factor = profile.config.line.factor;
    const sourceFactor =
      factor && !factor.startsWith("doc.") ? (source.fields[factor] ?? null) : null;
    const left = sourceLines
      .map((line: Model) => {
        const id = String(line.get(linePk));
        // A factor copied from the source document (`doc.x`) is read from it.
        const f = !sourceFactor
          ? null
          : sourceFactor.startsWith("doc.")
            ? doc.get(sourceFactor.slice(4))
            : line.get(sourceFactor);
        const qty = parse(String(line.get(source.qty) ?? 0), QTY_SCALE);
        const leftBase = toBase(qty, f) - (taken.get(id) ?? 0n);
        const left = leftBase === toBase(qty, f) ? qty : fromBase(leftBase, f);
        return { line, qty: left };
      })
      .filter((l) => l.qty > 0n);

    // Many-to-one fields copied as the records they point to, as a form holds them.
    const lineCollection = lineCollectionOf(this.db, profile).target;
    const copied = await Promise.all(
      Object.entries(source.fields).map(async ([to, from]) => {
        const field = fieldOf(this.db, lineCollection, to);
        // `doc.x`: a field of the source document, the same for each of its lines.
        const onDoc = from.startsWith("doc.");
        const name = onDoc ? from.slice(4) : from;
        const fromField = fieldOf(this.db, onDoc ? source.collection : linesField.target, name);
        const raw = (line: Model) => {
          const record = onDoc ? doc : line;
          return fromField?.type === "belongsTo" && fromField.foreignKey
            ? record.get(fromField.foreignKey)
            : record.get(name);
        };
        const records =
          field?.type === "belongsTo"
            ? (
                await this.records(
                  profile,
                  to,
                  left.map((l) => raw(l.line)),
                  transaction,
                )
              ).records
            : null;
        return {
          to,
          value: (line: Model) => (records ? (records.get(String(raw(line))) ?? null) : raw(line)),
        };
      }),
    );
    const lines = left.map(({ line, qty }) => ({
      ...Object.fromEntries(copied.map((c) => [c.to, c.value(line)])),
      [profile.config.line.qty as string]: trim(qty),
      [source.lineLink]: { [linePk]: line.get(linePk) },
    }));
    return {
      lines,
      // A line already in the form came from the same source line.
      match: [this.matchField(lineCollection, source.lineLink)],
      // A landed cost may take lines from several receipts: it links to none of them.
      document: source.link && !whole ? { field: source.link, key: pk, value: plain(doc) } : null,
    };
  }

  /** What posted documents of the profile took from each source line, in base units. */
  private async taken(
    profile: Profile,
    source: Extract<GetItemsSource, { from: "document" }>,
    sourceLineIds: Array<string | number>,
    transaction: Transaction,
  ): Promise<Map<string, bigint>> {
    const result = new Map<string, bigint>();
    if (sourceLineIds.length === 0) return result;
    const lines = lineCollectionOf(this.db, profile) as {
      target: string;
      foreignKey: string;
      sourceKey?: string;
    };
    const link = fieldOf(this.db, lines.target, source.lineLink) as { foreignKey: string };
    const qtyField = profile.config.line.qty as string;
    const factor = profile.config.line.factor;
    const factorField = factor && !factor.startsWith("doc.") ? factor : null;
    const rows = await this.db.getModel(lines.target).findAll({
      attributes: [
        link.foreignKey,
        lines.foreignKey,
        qtyField,
        ...(factorField ? [factorField] : []),
      ],
      where: { [link.foreignKey]: sourceLineIds },
      transaction,
    });
    if (rows.length === 0) return result;
    const docModel = this.db.getCollection(profile.collectionName).model;
    const docKey = lines.sourceKey ?? docModel.primaryKeyAttribute;
    const posted = await docModel.findAll({
      attributes: [docKey],
      where: {
        [docKey]: [...new Set(rows.map((r: Model) => r.get(lines.foreignKey)))] as never,
        [profile.config.statusField]: profile.config.statuses.posted,
      },
      transaction,
    });
    const postedKeys = new Set(posted.map((d: Model) => String(d.get(docKey))));
    for (const row of rows) {
      if (!postedKeys.has(String(row.get(lines.foreignKey)))) continue;
      const id = String(row.get(link.foreignKey));
      let qty = 0n;
      try {
        qty = toBase(
          parse(String(row.get(qtyField) ?? 0), QTY_SCALE),
          factorField ? row.get(factorField) : null,
        );
      } catch {
        // A quantity that is not a number took nothing.
      }
      result.set(id, (result.get(id) ?? 0n) + qty);
    }
    return result;
  }

  /** The records a line's many-to-one field points to, by key (the item, the unit, ...). */
  private async records(
    profile: Profile,
    lineField: string,
    keys: unknown[],
    transaction: Transaction,
  ): Promise<{ records: Map<string, Row>; title: string }> {
    const lineCollection = lineCollectionOf(this.db, profile).target;
    const field = fieldOf(this.db, lineCollection, lineField);
    const wanted = [...new Set(keys.filter((k) => k !== null && k !== undefined).map(String))];
    const records = new Map<string, Row>();
    if (field?.type !== "belongsTo" || !field.target || wanted.length === 0) {
      for (const k of wanted) records.set(k, k as unknown as Row);
      return { records, title: "" };
    }
    const target = this.db.getCollection(field.target);
    const key = field.targetKey ?? target.model.primaryKeyAttribute;
    const title = (target.options as { titleField?: string }).titleField || key;
    // The key and the title alone: what the form shows, and no field the user may not see.
    const attributes = [...new Set([key, title])];
    const rows = await target.model.findAll({ attributes, where: { [key]: wanted }, transaction });
    for (const row of rows) records.set(String(row.get(key)), plain(row));
    return { records, title };
  }

  /** How a line field's value is compared with the lines already in the form. */
  private matchField(lineCollection: string, field: string): MatchField {
    const info = fieldOf(this.db, lineCollection, field);
    if (info?.type !== "belongsTo" || !info.target) return { field, key: null, foreignKey: null };
    const key = info.targetKey ?? this.db.getCollection(info.target).model.primaryKeyAttribute;
    return { field, key, foreignKey: info.foreignKey ?? null };
  }
}
