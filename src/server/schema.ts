import type { CollectionOptions } from "@nocobase/database";

/**
 * The plugin's own collections. They are defined on the database (not through the
 * Collection Manager): nobody can change their fields from the UI, and the plugin
 * refuses generic writes to them. Only the posting service writes the ledger.
 */
export const INTERNAL_PREFIX = "mhdInv";
/** The plugin's API resource: `mhdInventory:post`, `mhdInventory:saveProfile`… */
export const RESOURCE = "mhdInventory";

const id = { name: "id", type: "bigInt", autoIncrement: true, primaryKey: true, allowNull: false };
/** Stock records are business data: every backup must include them. */
const base = { autoGenId: false, timestamps: true, dumpRules: "required" as const };

const qty = (name: string) => ({
  name,
  type: "decimal",
  precision: 20,
  scale: 4,
  allowNull: false,
  defaultValue: 0,
});
const money = (name: string) => ({ ...qty(name), scale: 2 });
const cost = (name: string) => ({ ...qty(name), scale: 6 });

export const COLLECTIONS: CollectionOptions[] = [
  {
    ...base,
    // Transaction types: user-defined on top of the four fixed actions.
    name: "mhdInvTransactionTypes",
    fields: [
      id,
      { name: "code", type: "string", allowNull: false, unique: true },
      { name: "title", type: "string", allowNull: false },
      // receive | issue | transfer | adjust | count | landedCost | revalue
      { name: "action", type: "string", allowNull: false },
      // Whether its moves feed cost control (the "Inventory event" carries this flag).
      { name: "affectsCost", type: "boolean", allowNull: false, defaultValue: true },
      // An opening balance (receive only): the first move of an item in a warehouse,
      // with a unit cost above zero (as SAP's movement type 561).
      { name: "opening", type: "boolean", allowNull: false, defaultValue: false },
      { name: "enabled", type: "boolean", allowNull: false, defaultValue: true },
      // Shipped with the plugin: can be disabled, not deleted.
      { name: "builtIn", type: "boolean", allowNull: false, defaultValue: false },
    ],
  },
  {
    ...base,
    // One row per Post and per Cancel of a document.
    name: "mhdInvPostings",
    fields: [
      id,
      // post | cancel
      { name: "kind", type: "string", allowNull: false },
      { name: "sourceCollection", type: "string", allowNull: false },
      { name: "sourceId", type: "string", allowNull: false },
      { name: "transactionType", type: "string", allowNull: false },
      { name: "action", type: "string", allowNull: false },
      { name: "postingDate", type: "dateOnly", allowNull: false },
      { name: "documentDate", type: "dateOnly" },
      { name: "userId", type: "string" },
      { name: "reason", type: "text" },
      // A cancel: the posting it reverses.
      { name: "cancelsId", type: "bigInt" },
    ],
    // A document is posted once and cancelled once, whatever runs at the same time.
    indexes: [
      { fields: ["sourceCollection", "sourceId", "kind"], unique: true },
      // Whether a posting was cancelled (returns, opening balances).
      { fields: ["cancelsId"] },
    ],
  },
  {
    ...base,
    // A log of "Rewrite after-posting values": one row per document it changed.
    name: "mhdInvValueRewrites",
    fields: [
      id,
      { name: "sourceCollection", type: "string", allowNull: false },
      { name: "sourceId", type: "string", allowNull: false },
      { name: "userId", type: "string" },
      // [{ lineId, field, old, new }]
      { name: "changes", type: "json", allowNull: false, defaultValue: [] },
    ],
    indexes: [{ fields: ["sourceCollection", "sourceId"] }],
  },
  {
    ...base,
    // The stock ledger. Rows are never updated or deleted.
    name: "mhdInvMoves",
    fields: [
      id,
      { name: "postingId", type: "bigInt", allowNull: false },
      { name: "transactionType", type: "string", allowNull: false },
      { name: "action", type: "string", allowNull: false },
      { name: "item", type: "string", allowNull: false },
      { name: "warehouse", type: "string", allowNull: false },
      { name: "dimKey", type: "string", allowNull: false, defaultValue: "" },
      { name: "dimensions", type: "json", allowNull: false, defaultValue: {} },
      // Facts that do not split the stock, such as the project an issue is charged to.
      { name: "attributes", type: "json", allowNull: false, defaultValue: {} },
      qty("qty"),
      cost("unitCost"),
      money("value"),
      // intended − applied value; a price difference for cost control (usually 0).
      money("variance"),
      // The balance after this move (running balance, as in ERPNext's stock ledger).
      qty("qtyAfter"),
      money("valueAfter"),
      { name: "postingDate", type: "dateOnly", allowNull: false },
      { name: "documentDate", type: "dateOnly" },
      { name: "sourceCollection", type: "string", allowNull: false },
      { name: "sourceId", type: "string", allowNull: false },
      { name: "sourceLineId", type: "string", allowNull: false },
      { name: "reversalOfId", type: "bigInt" },
    ],
    indexes: [
      { fields: ["item", "warehouse", "dimKey", "id"] },
      { fields: ["postingId"] },
      { fields: ["sourceCollection", "sourceId"] },
      { fields: ["postingDate"] },
      // Whether a move was cancelled, and by when (stock ageing).
      { fields: ["reversalOfId"] },
    ],
  },
  {
    ...base,
    // Current stock per item, warehouse and dimensions. Locked while a posting runs.
    name: "mhdInvBalances",
    fields: [
      id,
      { name: "item", type: "string", allowNull: false },
      { name: "warehouse", type: "string", allowNull: false },
      { name: "dimKey", type: "string", allowNull: false, defaultValue: "" },
      { name: "dimensions", type: "json", allowNull: false, defaultValue: {} },
      qty("qty"),
      money("value"),
      cost("unitCost"),
      { name: "lastPostingDate", type: "dateOnly" },
    ],
    indexes: [{ fields: ["item", "warehouse", "dimKey"], unique: true }],
  },
  {
    ...base,
    // How a document collection posts: where its lines, items, quantities and dates are.
    name: "mhdInvDocumentProfiles",
    fields: [
      id,
      { name: "collectionName", type: "string", allowNull: false, unique: true },
      { name: "title", type: "string", allowNull: false },
      { name: "transactionType", type: "string", allowNull: false },
      // The mapping itself; see profiles.ts (ProfileConfig).
      { name: "config", type: "json", allowNull: false },
      { name: "enabled", type: "boolean", allowNull: false, defaultValue: true },
    ],
  },
  {
    ...base,
    // Settings: one row (id 1).
    name: "mhdInvSettings",
    fields: [
      id,
      // Postings dated on or before this day are refused.
      { name: "lockedThrough", type: "dateOnly" },
      // Where the item and warehouse records are (for pickers, labels and checks).
      { name: "itemsCollection", type: "string" },
      { name: "warehousesCollection", type: "string" },
      // The reconciliation report: where the cost entries of stock documents are.
      { name: "reconciliation", type: "json" },
      // The menu routes "Create inventory pages" made, by page: it makes only those missing.
      { name: "pages", type: "json" },
    ],
  },
  {
    ...base,
    // Per-warehouse rules; warehouses without a row use the defaults.
    name: "mhdInvWarehouseRules",
    fields: [
      id,
      { name: "warehouse", type: "string", allowNull: false, unique: true },
      { name: "allowNegative", type: "boolean", allowNull: false, defaultValue: false },
    ],
  },
];

/**
 * Transaction types shipped with the plugin: created at install, and at each start the
 * ones a newer version added (a type is never deleted, so a missing one is new).
 */
export const BUILT_IN_TYPES = [
  { code: "OPEN", title: "Opening balance", action: "receive", affectsCost: false, opening: true },
  { code: "RCV-PO", title: "Receipt from supplier", action: "receive", affectsCost: true },
  { code: "RCV-SITE", title: "Return from site", action: "receive", affectsCost: true },
  { code: "ISS-PRJ", title: "Issue to project", action: "issue", affectsCost: true },
  { code: "TRF", title: "Transfer between warehouses", action: "transfer", affectsCost: false },
  { code: "ADJ", title: "Stock adjustment", action: "adjust", affectsCost: true },
  { code: "CNT", title: "Physical inventory", action: "count", affectsCost: true },
  { code: "LC", title: "Landed cost", action: "landedCost", affectsCost: true },
  { code: "REV", title: "Inventory revaluation", action: "revalue", affectsCost: true },
] as const;
