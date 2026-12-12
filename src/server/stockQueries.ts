import { type Database, type Filter, type Model, Op } from "@nocobase/database";
import { z } from "zod";
import { checkDate, InventoryError } from "./engine";
import { parse, plain, type Row } from "./input";
import type { SettingsStore } from "./settings";

/**
 * Reading the stock: balances, the stock ledger and its filters, the names of items,
 * warehouses and documents, and the collections for the profile editor.
 */
export class StockQueries {
  constructor(
    private readonly db: Database,
    private readonly settings: SettingsStore,
  ) {}

  /** Stock balances with item and warehouse labels, newest change first. */
  async balances(values: unknown) {
    const input = parse(
      z
        .object({
          item: z.union([z.string(), z.number()]).nullish(),
          warehouse: z.union([z.string(), z.number()]).nullish(),
          nonZero: z.boolean().default(true),
          page: z.number().int().min(1).default(1),
          pageSize: z.number().int().min(1).max(200).default(50),
        })
        .strict(),
      values,
    );
    const filter: Row = {};
    if (input.item !== null && input.item !== undefined) filter.item = String(input.item);
    if (input.warehouse !== null && input.warehouse !== undefined) {
      filter.warehouse = String(input.warehouse);
    }
    if (input.nonZero) filter.qty = { $ne: 0 };
    const repo = this.db.getRepository("mhdInvBalances");
    const [rows, count] = await repo.findAndCount({
      filter: filter as Filter,
      sort: ["item", "warehouse", "dimKey"],
      offset: (input.page - 1) * input.pageSize,
      limit: input.pageSize,
    });
    const list = rows.map(plain);
    const labels = await this.labels(list);
    return {
      items: list.map((r) => ({
        ...r,
        itemLabel: labels.items.get(String(r.item)) ?? String(r.item),
        warehouseLabel: labels.warehouses.get(String(r.warehouse)) ?? String(r.warehouse),
      })),
      total: count,
    };
  }

  /**
   * The stock ledger: moves, newest first. Those of one document (`sourceCollection` and
   * `sourceId`), or of all documents narrowed by item, warehouse, transaction type,
   * document collection and posting dates.
   */
  async moves(values: unknown) {
    const id = z.union([z.string(), z.number()]).nullish();
    const input = parse(
      z
        .object({
          sourceCollection: z.string().nullish(),
          sourceId: id,
          item: id,
          warehouse: id,
          transactionType: z.string().nullish(),
          fromDate: z.string().nullish(),
          toDate: z.string().nullish(),
          page: z.number().int().min(1).default(1),
          pageSize: z.number().int().min(1).max(200).default(50),
        })
        .strict(),
      values,
    );
    const given = (v: unknown): v is string | number => v !== null && v !== undefined && v !== "";
    if (given(input.sourceId) && !input.sourceCollection) {
      throw new InventoryError("INVALID_INPUT", "A document needs its collection.");
    }
    const where: Row = {};
    if (input.sourceCollection) where.sourceCollection = input.sourceCollection;
    if (given(input.sourceId)) where.sourceId = String(input.sourceId);
    if (given(input.item)) where.item = String(input.item);
    if (given(input.warehouse)) where.warehouse = String(input.warehouse);
    if (input.transactionType) where.transactionType = input.transactionType;
    if (input.fromDate || input.toDate) {
      where.postingDate = {
        ...(input.fromDate ? { [Op.gte]: checkDate(input.fromDate, "From") } : {}),
        ...(input.toDate ? { [Op.lte]: checkDate(input.toDate, "To") } : {}),
      };
    }
    const { rows, count } = await this.db.getModel("mhdInvMoves").findAndCountAll({
      where,
      order: [["id", "DESC"]],
      offset: (input.page - 1) * input.pageSize,
      limit: input.pageSize,
    });
    const list = rows.map(plain);
    const labels = await this.labels(list);
    const documents = await this.documentLabels(list);
    return {
      items: list.map((r) => ({
        ...r,
        itemLabel: labels.items.get(String(r.item)) ?? String(r.item),
        warehouseLabel: labels.warehouses.get(String(r.warehouse)) ?? String(r.warehouse),
        documentLabel:
          documents.get(`${String(r.sourceCollection)}:${String(r.sourceId)}`) ??
          String(r.sourceId),
      })),
      total: count,
    };
  }

  /**
   * What the stock ledger can be narrowed by: the items and warehouses that have stock
   * (or had), and the transaction types, with their names.
   */
  async ledgerFilters() {
    const model = this.db.getModel("mhdInvBalances");
    const distinct = async (column: "item" | "warehouse") =>
      (
        (await model.findAll({
          attributes: [column],
          group: [column],
          raw: true,
        })) as unknown as Row[]
      ).map((r) => String(r[column]));
    const items = await distinct("item");
    const warehouses = await distinct("warehouse");
    const labels = await this.labels([
      ...items.map((item) => ({ item, warehouse: "" })),
      ...warehouses.map((warehouse) => ({ item: "", warehouse })),
    ]);
    const options = (keys: string[], names: Map<string, string>) =>
      keys
        .map((value) => ({ value, label: names.get(value) ?? value }))
        .sort((a, b) => a.label.localeCompare(b.label));
    const types = await this.db
      .getRepository("mhdInvTransactionTypes")
      .find({ fields: ["code", "title"], sort: ["code"] });
    return {
      items: options(items, labels.items),
      warehouses: options(warehouses, labels.warehouses),
      types: types.map((t: Model) => ({
        value: String(t.get("code")),
        label: `${String(t.get("code"))} · ${String(t.get("title"))}`,
      })),
    };
  }

  /** The title of each move's document (its collection's title field), by "collection:id". */
  private async documentLabels(rows: Row[]) {
    const map = new Map<string, string>();
    const byCollection = new Map<string, Set<string>>();
    for (const r of rows) {
      const name = String(r.sourceCollection);
      byCollection.set(name, (byCollection.get(name) ?? new Set()).add(String(r.sourceId)));
    }
    for (const [name, ids] of byCollection) {
      if (!this.db.hasCollection(name)) continue;
      const c = this.db.getCollection(name);
      const pk = c.model.primaryKeyAttribute;
      const titleField = c.options.titleField;
      if (typeof titleField !== "string" || !c.model.rawAttributes[titleField]) continue;
      const found = await c.model.findAll({
        where: { [pk]: [...ids] },
        attributes: [pk, titleField],
      });
      for (const f of found) {
        const title = f.get(titleField);
        if (title !== null && title !== undefined && title !== "") {
          map.set(`${name}:${String(f.get(pk))}`, String(title));
        }
      }
    }
    return map;
  }

  /**
   * Adds the names of the item and warehouse an error is about (`itemLabel`,
   * `warehouseLabel`), so the message shows them rather than their keys.
   */
  async labelError(error: InventoryError) {
    const d = error.details;
    if (d.item === undefined && d.warehouse === undefined) return;
    try {
      const row = { item: String(d.item ?? ""), warehouse: String(d.warehouse ?? "") };
      const labels = await this.labels([row]);
      if (d.item !== undefined) d.itemLabel = labels.items.get(row.item) ?? row.item;
      if (d.warehouse !== undefined) {
        d.warehouseLabel = labels.warehouses.get(row.warehouse) ?? row.warehouse;
      }
    } catch {
      // The keys are enough when the names cannot be read.
    }
  }

  /** Titles of the items and warehouses in these rows, from the collections in the settings. */
  async labels(rows: Row[]) {
    const settings = (await this.settings.getSettings()) as Row;
    const lookup = async (collection: unknown, all: string[]) => {
      const map = new Map<string, string>();
      const keys = all.filter((k) => k !== "");
      if (typeof collection !== "string" || !this.db.hasCollection(collection) || !keys.length) {
        return map;
      }
      const c = this.db.getCollection(collection);
      const pk = c.model.primaryKeyAttribute;
      const titleField = [c.options.titleField, "name", "title", "code"].find(
        (f): f is string => typeof f === "string" && !!c.model.rawAttributes[f],
      );
      if (!titleField) return map;
      const found = await c.model.findAll({
        where: { [pk]: [...new Set(keys)] },
        attributes: [pk, titleField],
      });
      for (const r of found) map.set(String(r.get(pk)), String(r.get(titleField) ?? ""));
      return map;
    };
    return {
      items: await lookup(
        settings.itemsCollection,
        rows.map((r) => String(r.item)),
      ),
      warehouses: await lookup(
        settings.warehousesCollection,
        rows.map((r) => String(r.warehouse)),
      ),
    };
  }

  /** Collections and fields, for the profile editor. */
  async metadata() {
    const names: string[] = (
      await this.db.getRepository("collections").find({ fields: ["name"] })
    ).map((r: Model) => String(r.get("name")));
    const titleOf = (options: Row) =>
      String(
        (options.uiSchema as { title?: string } | undefined)?.title ??
          options.title ??
          options.name,
      );
    const fieldTypes = await this.db
      .getRepository("mhdInvTransactionTypes")
      .find({ sort: ["code"] });
    return {
      collections: names
        .filter((n) => this.db.hasCollection(n) && !n.startsWith("mhdInv"))
        .sort()
        .map((name) => {
          const c = this.db.getCollection(name);
          return {
            name,
            title: titleOf(c.options as Row),
            fields: [...c.fields.values()].map((f) => {
              const o = f.options as Row;
              return {
                name: String(o.name),
                title: titleOf(o),
                type: String(o.type),
                interface: o.interface ? String(o.interface) : null,
                target: o.target ? String(o.target) : null,
              };
            }),
          };
        }),
      transactionTypes: fieldTypes.map(plain),
    };
  }
}
