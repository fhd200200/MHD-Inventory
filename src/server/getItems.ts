import type { Database, Filter, Model, Transaction } from "@nocobase/database";
import { type Actor, requireLineStock, scopeOf } from "./access";
import { format, InventoryError, parse, QTY_SCALE } from "./engine";
import {
  fieldOf,
  formWarehouse,
  lineCollectionOf,
  type GetItemsSource,
  type Profile,
} from "./profiles";
import { RESOURCE } from "./schema";

type Row = Record<string, unknown>;
const plain = (row: Model) => row.toJSON() as Row;

/** The most source documents listed, and the most lines one fill gives. */
export const SOURCE_DOCUMENTS_LIMIT = 50;
export const GET_ITEMS_LIMIT = 1000;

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
    const rows = await this.db.getRepository(source.collection).find({
      filter: search
        ? ({ $and: [filter, { [titleField]: { $includes: search } }] } as Filter)
        : filter,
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
  ): Promise<{ lines: Row[]; match: string[] }> {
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
    // A dimension the line holds is filled too (one on the document is already there).
    const dims = Object.entries(config.dimensions).filter(([, ref]) => !ref.startsWith("doc."));
    const balances = rows
      .map((row: Model) => plain(row))
      .filter((b) => parse(String(b.qty), QTY_SCALE) !== 0n);
    const items = await this.records(
      profile,
      config.line.item,
      balances.map((b) => b.item),
      transaction,
    );
    const title = (record: unknown) =>
      String((record as Row | undefined)?.[items.title] ?? record ?? "");
    const lines = balances
      .filter((b) => items.records.has(String(b.item)))
      .map((b) => {
        const dimensions = (b.dimensions ?? {}) as Row;
        return {
          [config.line.item]: items.records.get(String(b.item)),
          [config.line.qty]: null,
          ...Object.fromEntries(dims.map(([name, ref]) => [ref, dimensions[name] ?? null])),
        };
      })
      .sort((a, b) => title(a[config.line.item]).localeCompare(title(b[config.line.item])));
    return {
      lines: lines.slice(0, GET_ITEMS_LIMIT),
      // A line already in the form is the same item (and dimensions).
      match: [config.line.item, ...dims.map(([, ref]) => ref)],
    };
  }

  /**
   * The lines of a source document with what is left of each: its quantity less what
   * posted documents of this profile took from it (as ERPNext's received quantity of a
   * purchase order line). Lines with nothing left are left out.
   */
  async fromDocument(
    actor: Actor,
    profile: Profile,
    source: Extract<GetItemsSource, { from: "document" }>,
    sourceKey: string | number,
    transaction: Transaction,
  ): Promise<{ lines: Row[]; match: string[]; document: { field: string; value: Row } | null }> {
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
    const taken = await this.taken(
      profile,
      source,
      sourceLines.map((l: Model) => l.get(linePk) as string | number),
      transaction,
    );

    const left = sourceLines
      .map((line: Model) => {
        const id = String(line.get(linePk));
        const qty = parse(String(line.get(source.qty) ?? 0), QTY_SCALE) - (taken.get(id) ?? 0n);
        return { line, qty };
      })
      .filter((l) => l.qty > 0n)
      .slice(0, GET_ITEMS_LIMIT);

    // Many-to-one fields copied as the records they point to, as a form holds them.
    const lineCollection = lineCollectionOf(this.db, profile).target;
    const copied = await Promise.all(
      Object.entries(source.fields).map(async ([to, from]) => {
        const field = fieldOf(this.db, lineCollection, to);
        const fromField = fieldOf(this.db, linesField.target, from);
        const raw = (line: Model) =>
          fromField?.type === "belongsTo" && fromField.foreignKey
            ? line.get(fromField.foreignKey)
            : line.get(from);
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
      [profile.config.line.qty]: trim(qty),
      [source.lineLink]: { [linePk]: line.get(linePk) },
    }));
    return {
      lines,
      // A line already in the form came from the same source line.
      match: [source.lineLink],
      document: source.link ? { field: source.link, value: plain(doc) } : null,
    };
  }

  /** What posted documents of the profile took from each source line, in its quantity. */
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
    const qtyField = profile.config.line.qty;
    const rows = await this.db.getModel(lines.target).findAll({
      attributes: [link.foreignKey, lines.foreignKey, qtyField],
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
        qty = parse(String(row.get(qtyField) ?? 0), QTY_SCALE);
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
    const rows = await target.model.findAll({ where: { [key]: wanted }, transaction });
    for (const row of rows) records.set(String(row.get(key)), plain(row));
    return { records, title };
  }
}
