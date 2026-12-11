import type { Database, Model, Transaction } from "@nocobase/database";
import { linkedFieldGroups } from "./documentPage";
import { format, InventoryError, parse, QTY_SCALE } from "./engine";
import type { PostingResult } from "./ledger";
import {
  belongsTo,
  castKey,
  decimal,
  type FieldOptions,
  keyOf,
  keyType,
  register,
  type StockTargets,
  syncStockViews,
  ui,
} from "./stockViews";

/**
 * Reorder levels, as ERPNext's Item Reorder and Odoo's reordering rules: per item and
 * warehouse, a minimum (the reorder level) and an optional maximum. An ordinary
 * collection, so it is edited, imported and exported as any other, and a view lists
 * what is below its level with the quantity to order. The plugin orders nothing: a
 * workflow ("Reorder level reached") or a person does.
 */
export const REORDER_LEVELS = "mhd_reorder_levels";
/** What is below its reorder level now, with the quantity to order. */
export const REORDER_SUGGESTIONS = "mhd_reorder_suggestions";

/** The stock collections and the reorder ones, made or brought up to date. */
export async function syncCollections(db: Database, targets: StockTargets): Promise<void> {
  await syncStockViews(db, targets);
  await syncReorder(db, targets);
}

/**
 * Whether the levels collection links to other item or warehouse collections than
 * these, so it would have to be made again for them.
 */
function linksChanged(db: Database, targets: StockTargets): boolean {
  if (!db.hasCollection(REORDER_LEVELS)) return false;
  const levels = db.getCollection(REORDER_LEVELS);
  const target = (name: string) =>
    (levels.getField(name) as { target?: string } | undefined)?.target;
  return (
    (!!targets.itemsCollection && target("item") !== targets.itemsCollection) ||
    (!!targets.warehousesCollection && target("warehouse") !== targets.warehousesCollection)
  );
}

/**
 * Refuses other item or warehouse collections while reorder levels are set: they name
 * items and warehouses of the ones before. Called before the settings are saved.
 */
export async function checkReorderTargets(db: Database, targets: StockTargets): Promise<void> {
  if (!linksChanged(db, targets)) return;
  if ((await db.getRepository(REORDER_LEVELS).count()) === 0) return;
  throw new InventoryError(
    "REORDER_LEVELS_IN_USE",
    "Reorder levels are set for the current items and warehouses. Delete them before choosing other collections.",
    409,
  );
}

/** Makes the levels collection and the view; needs the items and warehouses settings. */
export async function syncReorder(db: Database, targets: StockTargets): Promise<void> {
  const items = keyOf(db, targets.itemsCollection);
  const warehouses = keyOf(db, targets.warehousesCollection);
  if (!items || !warehouses) return;

  const collections = db.getRepository("collections");
  const balances = db.getCollection("mhdInvBalances");
  const schema = balances.collectionSchema();
  const viewTable = db.utils.quoteTable(
    db.inDialect("postgres") && schema
      ? db.utils.addSchema(REORDER_SUGGESTIONS, schema)
      : REORDER_SUGGESTIONS,
  );
  // Other item or warehouse collections, and no level set yet: made again for them.
  if (linksChanged(db, targets) && (await db.getRepository(REORDER_LEVELS).count()) === 0) {
    await db.sequelize.query(`DROP VIEW IF EXISTS ${viewTable}`);
    await collections.destroy({ filter: { name: REORDER_LEVELS }, context: {} });
  }
  if (!(await collections.findOne({ filter: { name: REORDER_LEVELS } }))) {
    const fields: FieldOptions[] = [
      { name: "item_id", type: keyType(items), interface: "input", ...ui("Item ID", "Input") },
      {
        name: "warehouse_id",
        type: keyType(warehouses),
        interface: "input",
        ...ui("Warehouse ID", "Input"),
      },
      belongsTo("item", "Item", "item_id", items),
      belongsTo("warehouse", "Warehouse", "warehouse_id", warehouses),
      editable(decimal("min_qty", "Reorder level", 4)),
      editable(decimal("max_qty", "Maximum stock", 4)),
    ];
    await collections.create({
      values: {
        name: REORDER_LEVELS,
        title: "Reorder levels",
        autoGenId: true,
        createdAt: true,
        updatedAt: true,
        fields: fields.map((f) => ({ ...f, mhdInv: true })),
      },
      context: {},
    });
  }
  const levels = db.getCollection(REORDER_LEVELS);
  if (!levels) return;
  await uniquePair(db, levels);

  const qi = db.sequelize.getQueryInterface();
  const q = (name: string) => qi.quoteIdentifier(name);
  const col = (collection: typeof levels, name: string) =>
    q(collection.model.getAttributes()[name]?.field ?? name);
  const item = castKey(db, `b.${col(balances, "item")}`, items);
  const warehouse = castKey(db, `b.${col(balances, "warehouse")}`, warehouses);
  const l = (name: string) => `l.${col(levels, name)}`;
  const onHand = `COALESCE(s.${q("quantity")}, 0)`;
  const target = `COALESCE(${l("max_qty")}, ${l("min_qty")})`;
  // On hand: every dimension of the item in the warehouse together.
  const sql = `SELECT ${l("id")} AS ${q("id")}, ${l("item_id")} AS ${q("item_id")},
      ${l("warehouse_id")} AS ${q("warehouse_id")}, ${onHand} AS ${q("quantity")},
      ${l("min_qty")} AS ${q("min_qty")}, ${l("max_qty")} AS ${q("max_qty")},
      ${target} - ${onHand} AS ${q("suggested_qty")}
    FROM ${levels.quotedTableName()} l
    LEFT JOIN (
      SELECT ${item} AS ${q("item_id")}, ${warehouse} AS ${q("warehouse_id")},
        SUM(b.${col(balances, "qty")}) AS ${q("quantity")}
      FROM ${balances.quotedTableName()} b
      GROUP BY ${item}, ${warehouse}
    ) s ON s.${q("item_id")} = ${l("item_id")} AND s.${q("warehouse_id")} = ${l("warehouse_id")}
    WHERE ${l("min_qty")} IS NOT NULL AND ${onHand} < ${l("min_qty")}`;

  const viewFields: FieldOptions[] = [
    { name: "id", type: "bigInt", primaryKey: true, interface: "id", ...ui("ID") },
    { name: "item_id", type: keyType(items), interface: "input", ...ui("Item ID", "Input") },
    {
      name: "warehouse_id",
      type: keyType(warehouses),
      interface: "input",
      ...ui("Warehouse ID", "Input"),
    },
    belongsTo("item", "Item", "item_id", items),
    belongsTo("warehouse", "Warehouse", "warehouse_id", warehouses),
    decimal("quantity", "Quantity", 4),
    decimal("min_qty", "Reorder level", 4),
    decimal("max_qty", "Maximum stock", 4),
    decimal("suggested_qty", "Quantity to order", 4),
  ];
  await db.sequelize.transaction(async (transaction) => {
    await db.sequelize.query(`DROP VIEW IF EXISTS ${viewTable}`, { transaction });
    await db.sequelize.query(`CREATE VIEW ${viewTable} AS ${sql}`, { transaction });
    await register(db, REORDER_SUGGESTIONS, "Below reorder level", viewFields, schema, transaction);
  });
}

/** The unique index of the levels' item and warehouse, as the constraint errors name it. */
export const REORDER_PAIR_INDEX = "mhd_reorder_levels_item_warehouse";

/**
 * One level per item and warehouse, held by the database too: the check before saving
 * cannot see a level saved at the same moment by someone else, or by an import.
 */
async function uniquePair(db: Database, levels: ReturnType<Database["getCollection"]>) {
  const qi = db.sequelize.getQueryInterface();
  const table = levels.getTableNameWithSchema() as never;
  const indexes = (await qi.showIndex(table)) as Array<{ name: string }>;
  if (indexes.some((i) => i.name === REORDER_PAIR_INDEX)) return;
  const attrs = levels.model.getAttributes();
  const field = (name: string) => attrs[name]?.field ?? name;
  try {
    await qi.addIndex(table, [field("item_id"), field("warehouse_id")], {
      name: REORDER_PAIR_INDEX,
      unique: true,
    });
  } catch (error) {
    // Two levels of a pair saved before the index: the check before saving still holds.
    db.logger?.warn?.(`Reorder levels: unique index not added: ${String(error)}`);
  }
}

/** Whether a database error is a second level for an item and warehouse. */
export function isDuplicateLevel(error: unknown): boolean {
  const e = error as { name?: string; parent?: { constraint?: string; sqlMessage?: string } };
  if (e?.name !== "SequelizeUniqueConstraintError") return false;
  const text = `${e.parent?.constraint ?? ""} ${e.parent?.sqlMessage ?? ""}`;
  return text.includes(REORDER_PAIR_INDEX);
}

/** A number field the user fills in (the view's fields are read-only). */
function editable(field: FieldOptions): FieldOptions {
  const uiSchema = { ...(field.uiSchema as Record<string, unknown>) };
  delete uiSchema["x-read-pretty"];
  return { ...field, uiSchema };
}

/** A level or maximum as a quantity; anything else is refused as input, not a failure. */
function quantity(value: unknown): bigint {
  try {
    return parse(typeof value === "number" ? value : String(value), QTY_SCALE);
  } catch {
    throw new InventoryError("INVALID_INPUT", "The reorder level and maximum stock are numbers.");
  }
}

/** Refuses a second level for the same item and warehouse, and a maximum below the level. */
export function guardReorderLevels(db: Database): void {
  const check = async (model: Model, options: { transaction?: Transaction }) => {
    const minQty = model.get("min_qty");
    const maxQty = model.get("max_qty");
    if (minQty === null || minQty === undefined || minQty === "") {
      throw new InventoryError("INVALID_INPUT", "Give the reorder level.");
    }
    const min = quantity(minQty);
    if (min < 0n) throw new InventoryError("INVALID_INPUT", "The reorder level is negative.");
    if (maxQty !== null && maxQty !== undefined && maxQty !== "") {
      if (quantity(maxQty) < min) {
        throw new InventoryError("INVALID_INPUT", "The maximum stock is below the reorder level.");
      }
    }
    const item = model.get("item_id");
    const warehouse = model.get("warehouse_id");
    if (item === null || item === undefined || warehouse === null || warehouse === undefined) {
      throw new InventoryError("INVALID_INPUT", "Give the item and the warehouse.");
    }
    const Levels = db.getModel(REORDER_LEVELS);
    const pk = Levels.primaryKeyAttribute;
    const other = await Levels.findOne({
      where: { item_id: item, warehouse_id: warehouse },
      transaction: options.transaction,
    });
    if (other && String(other.get(pk)) !== String(model.get(pk))) {
      throw new InventoryError(
        "DUPLICATE_REORDER_LEVEL",
        "The item already has a reorder level in this warehouse.",
        409,
        { item: String(item), warehouse: String(warehouse) },
      );
    }
  };
  db.on(`${REORDER_LEVELS}.beforeSave`, check);
}

/**
 * The keys a levels column can hold: a number column cannot hold a key that is not a
 * number (an item a line names by a code), and a query for one fails on PostgreSQL.
 */
function levelKeys(db: Database, column: "item_id" | "warehouse_id", keys: string[]): string[] {
  const type = db.getCollection(REORDER_LEVELS).getField(column)?.type;
  const numeric = ["bigInt", "integer", "unsignedBigInt", "snowflakeId"].includes(String(type));
  return [...new Set(keys)].filter((k) => !numeric || /^-?\d+$/.test(k));
}

/**
 * Locks the reorder levels of the items and warehouses a posting is about to move,
 * before it locks their balances. Postings of an item with a level in a warehouse then
 * run one after the other, so each reads the stock on hand of every lot together as the
 * one before left it, and a drop below the level is raised once, never missed. Taken
 * first and in key order, the lock cannot deadlock with the balance locks.
 */
export async function lockReorderLevels(
  db: Database,
  lines: Array<{ item: string; warehouse: string; toWarehouse?: string | null }>,
  transaction: Transaction,
): Promise<void> {
  if (!db.hasCollection(REORDER_LEVELS) || lines.length === 0) return;
  const items = levelKeys(
    db,
    "item_id",
    lines.map((l) => l.item),
  );
  const warehouses = levelKeys(
    db,
    "warehouse_id",
    lines.flatMap((l) => (l.toWarehouse ? [l.warehouse, l.toWarehouse] : [l.warehouse])),
  );
  if (items.length === 0 || warehouses.length === 0) return;
  await db.getModel(REORDER_LEVELS).findAll({
    attributes: ["id"],
    where: { item_id: items, warehouse_id: warehouses },
    order: [["id", "ASC"]],
    transaction,
    lock: transaction.LOCK.UPDATE,
  });
}

/** An item that went below its reorder level in a warehouse. */
export interface ReorderEvent {
  item: string;
  warehouse: string;
  /** On hand after the posting, every dimension together. */
  quantity: string;
  /** On hand before it. */
  quantityBefore: string;
  minQty: string;
  maxQty: string | null;
  /** Up to the maximum (else the level). */
  suggestedQty: string;
  /** The posting that took it below. */
  postingId: string;
  kind: "post" | "cancel";
  sourceCollection: string;
  sourceId: string;
}

/**
 * The items a posting took below their reorder level: on hand at or above the level
 * before, below it after (a move that leaves it below does not raise it again). Read
 * inside the posting's transaction, after its moves.
 */
export async function reorderCrossings(
  db: Database,
  result: PostingResult,
  source: { sourceCollection: string; sourceId: string },
  transaction: Transaction,
): Promise<ReorderEvent[]> {
  if (!db.hasCollection(REORDER_LEVELS) || result.moves.length === 0) return [];
  const delta = new Map<string, { item: string; warehouse: string; qty: bigint }>();
  for (const move of result.moves) {
    const k = `${move.item}\u0000${move.warehouse}`;
    const entry = delta.get(k) ?? { item: move.item, warehouse: move.warehouse, qty: 0n };
    entry.qty += parse(move.qty, QTY_SCALE);
    delta.set(k, entry);
  }
  // Only what took stock out can take it below.
  const validItems = new Set(
    levelKeys(
      db,
      "item_id",
      [...delta.values()].map((p) => p.item),
    ),
  );
  const validStores = new Set(
    levelKeys(
      db,
      "warehouse_id",
      [...delta.values()].map((p) => p.warehouse),
    ),
  );
  const pairs = [...delta.values()].filter(
    (p) => p.qty < 0n && validItems.has(p.item) && validStores.has(p.warehouse),
  );
  if (pairs.length === 0) return [];
  const items = [...new Set(pairs.map((p) => p.item))];
  const warehouses = [...new Set(pairs.map((p) => p.warehouse))];
  const levels = await db.getModel(REORDER_LEVELS).findAll({
    where: { item_id: items, warehouse_id: warehouses },
    transaction,
  });
  const levelOf = new Map<string, Model>();
  for (const row of levels) {
    levelOf.set(`${String(row.get("item_id"))}\u0000${String(row.get("warehouse_id"))}`, row);
  }
  const wanted = pairs.filter((p) => levelOf.has(`${p.item}\u0000${p.warehouse}`));
  if (wanted.length === 0) return [];
  // A locking read: the latest committed stock (MySQL's plain reads would see the
  // transaction's snapshot, from before the postings it waited for).
  const balances = await db.getModel("mhdInvBalances").findAll({
    attributes: ["item", "warehouse", "qty"],
    where: {
      item: [...new Set(wanted.map((p) => p.item))],
      warehouse: [...new Set(wanted.map((p) => p.warehouse))],
    },
    transaction,
    lock: transaction.LOCK.SHARE,
  });
  const onHand = new Map<string, bigint>();
  for (const row of balances) {
    const k = `${String(row.get("item"))}\u0000${String(row.get("warehouse"))}`;
    onHand.set(k, (onHand.get(k) ?? 0n) + parse(String(row.get("qty")), QTY_SCALE));
  }
  const events: ReorderEvent[] = [];
  for (const pair of wanted) {
    const k = `${pair.item}\u0000${pair.warehouse}`;
    const level = levelOf.get(k) as Model;
    const minRaw = level.get("min_qty");
    if (minRaw === null || minRaw === undefined) continue;
    const min = parse(String(minRaw), QTY_SCALE);
    const maxRaw = level.get("max_qty");
    const max = maxRaw === null || maxRaw === undefined ? null : parse(String(maxRaw), QTY_SCALE);
    const after = onHand.get(k) ?? 0n;
    const before = after - pair.qty;
    if (!(before >= min && after < min)) continue;
    const text = (v: bigint) => format(v, QTY_SCALE);
    events.push({
      item: pair.item,
      warehouse: pair.warehouse,
      quantity: text(after),
      quantityBefore: text(before),
      minQty: text(min),
      maxQty: max === null ? null : text(max),
      suggestedQty: text((max ?? min) - after),
      postingId: result.postingId,
      kind: result.kind,
      ...source,
    });
  }
  return events;
}

/** The reorder pages, as NocoBase page blueprints (`flowSurfaces:applyBlueprint`). */
export async function reorderBlueprint(
  db: Database,
  targets: StockTargets,
  page: "reorderLevels" | "reorderSuggestions",
  pageSchemaUid: string,
) {
  const items = keyOf(db, targets.itemsCollection);
  const warehouses = keyOf(db, targets.warehousesCollection);
  if (!items || !warehouses || !db.hasCollection(REORDER_LEVELS)) {
    throw new InventoryError(
      "INVALID_INPUT",
      "Set the item and warehouse collections in the settings first.",
    );
  }
  const name = page === "reorderLevels" ? REORDER_LEVELS : REORDER_SUGGESTIONS;
  const { linked } = await linkedFieldGroups(db, name, ["item", "warehouse"]);
  const links = [
    { key: "itemColumn", field: "item", titleField: items.titleField },
    { key: "warehouseColumn", field: "warehouse", titleField: warehouses.titleField },
  ];
  const own = ["item", "warehouse", "min_qty", "max_qty"];
  const form = (type: "createForm" | "editForm", binding: string) => ({
    type,
    binding,
    fields: own,
    actions: ["submit"],
  });
  const popup = (block: object) => ({ tryTemplate: false, blocks: [block] });
  const block =
    page === "reorderLevels"
      ? {
          key: "levels",
          type: "table",
          collection: name,
          fields: [...links, "min_qty", "max_qty"],
          settings: { pageSize: 50 },
          actions: [
            "filter",
            { type: "addNew", popup: popup(form("createForm", "currentCollection")) },
            "refresh",
            "export",
          ],
          recordActions: [
            { type: "edit", popup: popup(form("editForm", "currentRecord")) },
            "delete",
          ],
        }
      : {
          key: "suggestions",
          type: "table",
          collection: name,
          fields: [...links, "quantity", "min_qty", "max_qty", "suggested_qty"],
          settings: { pageSize: 50 },
          actions: ["filter", "refresh", "export"],
        };
  return {
    version: "1",
    mode: "replace",
    target: { pageSchemaUid },
    assets: {},
    ...(Object.keys(linked).length > 0 && { defaults: { collections: linked } }),
    tabs: [{ key: "main", blocks: [block] }],
  };
}
