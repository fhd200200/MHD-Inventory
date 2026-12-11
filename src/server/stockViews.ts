import type { Database, Model, Transaction } from "@nocobase/database";
import { linkedFieldGroups } from "./documentPage";

/**
 * Stock balances as ordinary, read-only collections, so they can be linked to items and
 * warehouses, shown in tables and charts and used in workflows: as ERPNext's Bin and
 * Odoo's stock quants. They are database views over the plugin's balances, so they are
 * always the ledger's own figures, with nothing to keep in step.
 */
export const STOCK_BALANCES = "mhd_stock_balances";
/** One row per item: its stock in every warehouse together (Odoo's quantity on hand). */
export const ITEM_STOCK = "mhd_item_stock";

/** Where the item and warehouse records are. */
export interface StockTargets {
  itemsCollection?: string | null;
  warehousesCollection?: string | null;
}

/** A field of a view collection, as the Collection Manager stores it. */
export type FieldOptions = Record<string, unknown> & { name: string; type: string };

const NUMERIC_KEYS = new Set(["bigInt", "integer", "snowflakeId", "unixTimestamp"]);

export const ui = (title: string, component = "InputNumber", extra: object = {}) => ({
  uiSchema: { title, type: "number", "x-component": component, ...extra },
});
export const decimal = (name: string, title: string, scale: number): FieldOptions => ({
  name,
  type: "decimal",
  precision: 20,
  scale,
  interface: "number",
  ...ui(title, "InputNumber", {
    "x-component-props": { step: scale ? `0.${"0".repeat(scale - 1)}1` : "1", stringMode: true },
    "x-read-pretty": true,
  }),
});

/** The key a collection's records are found by, and that key's field type. */
export function keyOf(db: Database, name: string | null | undefined) {
  if (!name || !db.hasCollection(name)) return null;
  const collection = db.getCollection(name);
  const key = collection.model.primaryKeyAttribute || "id";
  const type = collection.getField(key)?.type ?? "bigInt";
  // What a record is shown by: the collection's title field, else its first text field.
  const text = [...collection.fields.values()].find((f) => f.type === "string")?.name;
  const titleField = (collection.options.titleField as string | undefined) ?? text ?? key;
  return { name, key, type, titleField };
}

export type Key = NonNullable<ReturnType<typeof keyOf>>;

/** SQL that turns a stored record key (text) into the target collection's key type. */
export function castKey(db: Database, column: string, target: Key | null): string {
  if (!target || !NUMERIC_KEYS.has(target.type)) return column;
  if (db.inDialect("postgres")) {
    return `CASE WHEN ${column} ~ '^-?[0-9]+$' THEN CAST(${column} AS BIGINT) END`;
  }
  if (db.inDialect("mysql", "mariadb")) {
    return `CASE WHEN ${column} REGEXP '^-?[0-9]+$' THEN CAST(${column} AS SIGNED) END`;
  }
  return `CAST(${column} AS INTEGER)`;
}

/** The type of a view's key column for a target collection (text without one). */
export const keyType = (target: Key | null) =>
  target && NUMERIC_KEYS.has(target.type) ? "bigInt" : "string";

/** A many-to-one field from a view to the items or warehouses. */
export function belongsTo(
  name: string,
  title: string,
  foreignKey: string,
  target: Key,
): FieldOptions {
  return {
    name,
    type: "belongsTo",
    target: target.name,
    foreignKey,
    targetKey: target.key,
    constraints: false,
    interface: "m2o",
    uiSchema: {
      title,
      "x-component": "AssociationField",
      "x-component-props": {
        multiple: false,
        fieldNames: { label: target.titleField, value: target.key },
      },
    },
  };
}

/**
 * Creates or replaces both views and registers them as read-only collections, linked
 * to the item and warehouse collections of the settings. Run when those settings are
 * saved and when the app starts; running it again changes nothing.
 */
export async function syncStockViews(db: Database, targets: StockTargets): Promise<void> {
  const items = keyOf(db, targets.itemsCollection);
  const warehouses = keyOf(db, targets.warehousesCollection);
  const balances = db.getCollection("mhdInvBalances");
  const column = (name: string) =>
    db.sequelize
      .getQueryInterface()
      .quoteIdentifier(balances.model.getAttributes()[name]?.field ?? name);
  const q = (name: string) => db.sequelize.getQueryInterface().quoteIdentifier(name);
  const schema = balances.collectionSchema();
  const viewTable = (name: string) =>
    db.utils.quoteTable(
      db.inDialect("postgres") && schema ? db.utils.addSchema(name, schema) : name,
    );
  const source = balances.quotedTableName();
  const item = castKey(db, column("item"), items);
  const warehouse = castKey(db, column("warehouse"), warehouses);

  const views: Array<[string, string]> = [
    [
      STOCK_BALANCES,
      `SELECT ${column("id")} AS ${q("id")}, ${item} AS ${q("item_id")},
        ${warehouse} AS ${q("warehouse_id")}, ${column("dimensions")} AS ${q("dimensions")},
        ${column("qty")} AS ${q("quantity")}, ${column("value")} AS ${q("value")},
        ${column("unitCost")} AS ${q("unit_cost")},
        ${column("lastPostingDate")} AS ${q("last_posting_date")}
      FROM ${source}`,
    ],
    [
      ITEM_STOCK,
      `SELECT ${item} AS ${q("id")}, ${item} AS ${q("item_id")},
        SUM(${column("qty")}) AS ${q("quantity")}, SUM(${column("value")}) AS ${q("value")},
        ROUND(SUM(${column("value")}) / NULLIF(SUM(${column("qty")}), 0), 6) AS ${q("average_cost")},
        MAX(${column("lastPostingDate")}) AS ${q("last_posting_date")}
      FROM ${source} GROUP BY ${column("item")}`,
    ],
  ];

  const balanceFields: FieldOptions[] = [
    { name: "id", type: "bigInt", primaryKey: true, interface: "id", ...ui("ID") },
    { name: "item_id", type: keyType(items), interface: "input", ...ui("Item ID", "Input") },
    {
      name: "warehouse_id",
      type: keyType(warehouses),
      interface: "input",
      ...ui("Warehouse ID", "Input"),
    },
    ...(items ? [belongsTo("item", "Item", "item_id", items)] : []),
    ...(warehouses ? [belongsTo("warehouse", "Warehouse", "warehouse_id", warehouses)] : []),
    { name: "dimensions", type: "json", interface: "json", ...ui("Dimensions", "Input.JSON") },
    decimal("quantity", "Quantity", 4),
    decimal("value", "Value", 2),
    decimal("unit_cost", "Average cost", 6),
    {
      name: "last_posting_date",
      type: "dateOnly",
      interface: "date",
      uiSchema: { title: "Last move", type: "string", "x-component": "DatePicker" },
    },
  ];
  const itemFields: FieldOptions[] = [
    { name: "id", type: keyType(items), primaryKey: true, interface: "id", ...ui("ID", "Input") },
    { name: "item_id", type: keyType(items), interface: "input", ...ui("Item ID", "Input") },
    ...(items ? [belongsTo("item", "Item", "item_id", items)] : []),
    decimal("quantity", "Quantity", 4),
    decimal("value", "Value", 2),
    decimal("average_cost", "Average cost", 6),
    {
      name: "last_posting_date",
      type: "dateOnly",
      interface: "date",
      uiSchema: { title: "Last move", type: "string", "x-component": "DatePicker" },
    },
  ];

  await db.sequelize.transaction(async (transaction) => {
    for (const [name, sql] of views) {
      // Replaced whole: a column's type changes when the item collection does.
      await db.sequelize.query(`DROP VIEW IF EXISTS ${viewTable(name)}`, { transaction });
      await db.sequelize.query(`CREATE VIEW ${viewTable(name)} AS ${sql}`, { transaction });
    }
    await register(db, STOCK_BALANCES, "Stock balances", balanceFields, schema, transaction);
    await register(db, ITEM_STOCK, "Item stock", itemFields, schema, transaction);
  });
}

/** Adds a view's collection to the Collection Manager, or brings its fields up to date. */
export async function register(
  db: Database,
  name: string,
  title: string,
  fields: FieldOptions[],
  schema: string | undefined,
  transaction: Transaction,
) {
  const collections = db.getRepository("collections");
  const existing = await collections.findOne({ filter: { name }, transaction });
  if (!existing) {
    await collections.create({
      values: {
        name,
        title,
        view: true,
        viewName: name,
        ...(db.inDialect("postgres") && schema ? { schema } : {}),
        writableView: false,
        template: "view",
        filterTargetKey: "id",
        fields: fields.map((f) => ({ ...f, mhdInv: true })),
      },
      context: {},
      transaction,
    });
    return;
  }
  const repo = db.getRepository("fields");
  const kept = new Set(fields.map((f) => f.name));
  const stored = await repo.find({ filter: { collectionName: name }, transaction });
  for (const row of stored) {
    const options = row.get("options") as Record<string, unknown> | undefined;
    const fieldName = String(row.get("name"));
    // Fields of the plugin's that are no longer wanted (a target was unset).
    if (!kept.has(fieldName) && options?.mhdInv) {
      await repo.destroy({ filterByTk: row.get("key") as string, context: {}, transaction });
    }
  }
  for (const field of fields) {
    const row = stored.find((r: Model) => r.get("name") === field.name);
    const values = { ...field, mhdInv: true };
    if (!row) {
      await db
        .getRepository("collections.fields", name)
        .create({ values, context: {}, transaction });
      continue;
    }
    const now = { ...(row.get("options") as object), type: row.get("type") } as Record<
      string,
      unknown
    >;
    const same = (["type", "target", "targetKey", "foreignKey"] as const).every(
      (k) => (now[k] ?? undefined) === (field[k] ?? undefined),
    );
    if (!same) {
      await repo.update({ filterByTk: row.get("key") as string, values, context: {}, transaction });
    }
  }
}

/** The stock fields the plugin adds to the item and warehouse collections, on request. */
export const STOCK_FIELDS = { stock: "stock", onHand: "stock_on_hand" } as const;

/**
 * Adds to the items a Stock field (their balances per warehouse) and an On hand field
 * (their total), and to the warehouses a Stock field: links an administrator could add
 * in the Collection Manager, here in one step. A field of the same name that is not
 * this link is left as it is and reported.
 */
export async function addStockFields(
  db: Database,
  targets: StockTargets,
): Promise<{ added: string[]; kept: string[]; conflicts: string[] }> {
  const items = keyOf(db, targets.itemsCollection);
  const warehouses = keyOf(db, targets.warehousesCollection);
  const wanted: Array<{ on: Key; field: FieldOptions }> = [];
  const many = (on: Key, foreignKey: string): FieldOptions => ({
    name: STOCK_FIELDS.stock,
    type: "hasMany",
    target: STOCK_BALANCES,
    foreignKey,
    sourceKey: on.key,
    constraints: false,
    onDelete: "NO ACTION",
    interface: "o2m",
    uiSchema: {
      title: "Stock",
      "x-component": "AssociationField",
      "x-component-props": { multiple: true, fieldNames: { label: "id", value: "id" } },
    },
  });
  if (items) {
    wanted.push({ on: items, field: many(items, "item_id") });
    wanted.push({
      on: items,
      field: {
        name: STOCK_FIELDS.onHand,
        type: "hasOne",
        target: ITEM_STOCK,
        foreignKey: "item_id",
        sourceKey: items.key,
        constraints: false,
        onDelete: "NO ACTION",
        interface: "oho",
        uiSchema: {
          title: "On hand",
          "x-component": "AssociationField",
          "x-component-props": { multiple: false, fieldNames: { label: "quantity", value: "id" } },
        },
      },
    });
  }
  if (warehouses) wanted.push({ on: warehouses, field: many(warehouses, "warehouse_id") });

  const added: string[] = [];
  const kept: string[] = [];
  const conflicts: string[] = [];
  await db.sequelize.transaction(async (transaction) => {
    for (const { on, field } of wanted) {
      const label = `${on.name}.${field.name}`;
      const existing = db.getCollection(on.name).getField(field.name);
      if (existing) {
        const same = existing.options.target === field.target;
        (same ? kept : conflicts).push(label);
        continue;
      }
      await db
        .getRepository("collections.fields", on.name)
        .create({ values: field, context: {}, transaction });
      added.push(label);
    }
  });
  return { added, kept, conflicts };
}

/**
 * The Stock balances page, as a NocoBase page blueprint (`flowSurfaces:applyBlueprint`):
 * an ordinary table of the Stock balances collection, by item, without the empty
 * balances, with NocoBase's filter, refresh and export. Linked to the items and
 * warehouses when the settings name them, else showing their keys.
 */
export async function stockBalancesBlueprint(
  db: Database,
  targets: StockTargets,
  pageSchemaUid: string,
) {
  const balances = db.getCollection(STOCK_BALANCES);
  const items = keyOf(db, targets.itemsCollection);
  const warehouses = keyOf(db, targets.warehousesCollection);
  const has = (name: string) => !!balances?.getField(name);
  // The item and warehouse open in a popup NocoBase builds itself, which needs field
  // groups when the collection has more than ten fields, as on a document's page.
  const links = ["item", "warehouse"].filter(has);
  const { linked } = await linkedFieldGroups(db, STOCK_BALANCES, links);
  return {
    version: "1",
    mode: "replace",
    target: { pageSchemaUid },
    assets: {},
    ...(Object.keys(linked).length > 0 && { defaults: { collections: linked } }),
    tabs: [
      {
        key: "main",
        blocks: [
          {
            key: "balances",
            type: "table",
            collection: STOCK_BALANCES,
            fields: [
              items && has("item")
                ? { key: "itemColumn", field: "item", titleField: items.titleField }
                : "item_id",
              warehouses && has("warehouse")
                ? { key: "warehouseColumn", field: "warehouse", titleField: warehouses.titleField }
                : "warehouse_id",
              "quantity",
              "unit_cost",
              "value",
              "last_posting_date",
            ],
            settings: {
              pageSize: 50,
              // Stock that is now zero, as the empty bins of ERPNext, is left out.
              dataScope: {
                logic: "$and",
                items: [{ path: "quantity", operator: "$ne", value: 0 }],
              },
            },
            actions: ["filter", "refresh", "export"],
          },
        ],
      },
    ],
  };
}

/**
 * True when a `can()` result for View on the Stock balances collection lets its
 * holder read stock through the plugin's own actions. Those actions show every
 * balance with its value, so the View must cover the same: no data scope, and the
 * value field among its fields (the role screen lists them) or no field list at all.
 */
export function mayViewStock(granted: unknown): boolean {
  if (!granted) return false;
  const params = (granted as { params?: { fields?: unknown; filter?: unknown } }).params;
  const filter = params?.filter;
  if (filter && typeof filter === "object" && Object.keys(filter).length > 0) return false;
  const fields = params?.fields;
  return !Array.isArray(fields) || fields.includes("value");
}
