/** The parts of NocoBase's APIClient this plugin uses (same in the main and v2 clients). */
export interface RequestClient {
  request(config: {
    url: string;
    method?: string;
    data?: unknown;
    params?: unknown;
    skipNotify?: boolean;
    responseType?: "blob";
  }): Promise<{ data?: { data?: unknown } }>;
}

export interface ApiError {
  status: number;
  code?: string;
  message: string;
  details?: Record<string, unknown>;
}

export interface Move {
  id: string;
  lineId: string;
  item: string;
  warehouse: string;
  itemLabel?: string;
  warehouseLabel?: string;
  dimensions: Record<string, string>;
  attributes: Record<string, string>;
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
  action: string;
  postingDate?: string;
  /** Preview only: pass it to `post` so a changed plan is refused, not posted. */
  planKey?: string;
  moves: Move[];
}

export interface ProfileInfo {
  collectionName: string;
  title: string;
  enabled: boolean;
  statusField: string;
  statuses: { draft: string; posted: string; cancelled: string };
  /** The association that holds the document's lines. */
  linesField: string;
  /** Where "Get items from" fills the lines. */
  getItemsFrom?: ItemsSourceInfo[];
  canPost: boolean;
  canCancel: boolean;
  /** Allowed on the documents of a data scope only: ask with `allowedDocuments`. */
  postScoped?: boolean;
  cancelScoped?: boolean;
}

export interface ItemsSourceInfo {
  index: number;
  from: "stock" | "document";
  title: string | null;
  /** The source documents' collection. */
  collection: string | null;
}

/** Lines for a form, as it holds them, and the document field to set to the source. */
export interface FilledItems {
  lines: Array<Record<string, unknown>>;
  /**
   * The line fields that tell a line is already in the form, with the key of the record
   * a many-to-one field holds and its foreign key.
   */
  match: Array<{ field: string; key: string | null; foreignKey: string | null }>;
  /** The source document, for the document's link field; `key` is its primary key. */
  document: { field: string; key: string; value: Record<string, unknown> } | null;
}

/** A "Get items from" source in a profile's settings. */
export type GetItemsSource =
  | { from: "stock"; title?: string | null }
  | {
      from: "document";
      title?: string | null;
      collection: string;
      linesField: string;
      condition?: Record<string, unknown> | null;
      link?: string | null;
      lineLink: string;
      qty: string;
      fields: Record<string, string>;
    };

export interface BalanceRow {
  id: number;
  item: string;
  warehouse: string;
  itemLabel: string;
  warehouseLabel: string;
  dimensions: Record<string, string>;
  qty: string;
  value: string;
  unitCost: string;
  lastPostingDate: string | null;
}

export interface LedgerRow extends BalanceRow {
  postingId: string;
  transactionType: string;
  action: string;
  attributes: Record<string, string>;
  variance: string;
  qtyAfter: string;
  valueAfter: string;
  postingDate: string;
  documentDate: string | null;
  sourceCollection: string;
  sourceId: string;
  reversalOfId: string | null;
  /** The document's title (its collection's title field), else its key. */
  documentLabel?: string;
}

/** A choice in the stock ledger's filters. */
export interface Option {
  value: string;
  label: string;
}

/** A page this plugin makes: a stock page, or the page of a document collection. */
export type PageName =
  | "balances"
  | "summary"
  | "ageing"
  | "ledger"
  | "reconciliation"
  | "reorderLevels"
  | "reorderSuggestions"
  | `doc:${string}`;

/** What "Create inventory pages" made, by page: the menu route, or null if missing. */
export type InventoryPages = { group: string | null } & Partial<Record<PageName, string | null>> & {
    /** The grid of each page made whose block is not saved yet. */
    pending?: Partial<Record<PageName, string>>;
    /** The key a page was made with, while the run that made it has not finished. */
    planned?: Partial<Record<PageName, string>>;
  };

/** What to record of the pages just made. */
export type PagesChange = Partial<Record<"group" | PageName, string | null>> & {
  pending?: Partial<Record<PageName, string | null>>;
  planned?: Partial<Record<PageName, string | null>>;
  /** The run making the pages: only one at a time (PAGES_BUSY otherwise). */
  run?: string;
  /** The run is over, and lets go of the pages. */
  done?: boolean;
};

/** The page of a document collection, as the server plans it (see documentPage.ts). */
export interface DocumentPagePlan {
  title: string;
  statusField: string;
  statuses: { draft: string; posted: string; cancelled: string };
  linesField: string | null;
  /** Whether the forms get the "Get items from" button. */
  getItems?: boolean;
  /** Formula fields with a number result, as `collection:fieldPath`. */
  numberFormulas: string[];
  blueprint: Record<string, unknown>;
}

export interface ProfileConfig {
  linesField: string;
  statusField: string;
  statuses: { draft: string; posted: string; cancelled: string };
  postingDateField?: string | null;
  documentDateField?: string | null;
  condition?: Record<string, unknown> | null;
  line: {
    item: string;
    warehouse: string;
    toWarehouse?: string | null;
    /** Every action but a revaluation. */
    qty?: string | null;
    factor?: string | null;
    unitCost?: string | null;
    exchangeRate?: string | null;
    /** Landed costs and revaluations: the line's amount. */
    amount?: string | null;
  };
  /** Landed costs: the charges total and how it is spread over the lines. */
  landedCost?: {
    total?: string | null;
    allocation?: "quantity" | "value" | "manual";
    allocationField?: string | null;
  } | null;
  /** Returns: the line field that links each line to the line it returns. */
  returnOf?: { lineLink: string } | null;
  dimensions: Record<string, string>;
  attributes: Record<string, string>;
  writeBack?: {
    unitCost?: string | null;
    value?: string | null;
    documentValue?: string | null;
  } | null;
  lineCondition?: { field: string; values: string[] } | null;
  getItemsFrom?: GetItemsSource[];
}

export interface ProfileRow {
  id?: number;
  collectionName: string;
  title: string;
  transactionType: string;
  config: ProfileConfig;
  enabled: boolean;
}

/** What a transaction type does to the stock. */
export type Action =
  "receive" | "issue" | "transfer" | "adjust" | "count" | "landedCost" | "revalue";

export interface TransactionType {
  id?: number;
  code: string;
  title: string;
  action: Action;
  affectsCost: boolean;
  /** An opening balance: the first move of an item in a warehouse, with a unit cost. */
  opening?: boolean;
  enabled: boolean;
  builtIn?: boolean;
}

export interface Settings {
  lockedThrough: string | null;
  itemsCollection: string | null;
  warehousesCollection: string | null;
}

export interface WarehouseRule {
  warehouse: string;
  allowNegative: boolean;
}

export interface MetaField {
  name: string;
  title: string;
  type: string;
  interface: string | null;
  target: string | null;
}

export interface MetaCollection {
  name: string;
  title: string;
  fields: MetaField[];
}

export interface Metadata {
  collections: MetaCollection[];
  transactionTypes: TransactionType[];
}

export type CostSign = "same" | "opposite";

export interface CostSource {
  collection: string;
  documentCollectionField: string;
  documentIdField: string;
  amountField: string;
  dateField?: string | null;
  filter?: Record<string, unknown> | null;
  types: Record<string, CostSign>;
  /** Cost posting: when set, posting a document of a type in `types` writes its cost entries. */
  posting?: CostPosting | null;
}

/** A field of each cost entry and where its value comes from. */
export interface CostValue {
  field: string;
  from: "attribute" | "document" | "fixed";
  value: string;
}

export interface CostPosting {
  moveField: string;
  reversalField?: string | null;
  values: CostValue[];
}

export interface ReconciliationSettings {
  cost: CostSource | null;
}

export interface StockCheckRow {
  item: string;
  warehouse: string;
  dimKey: string;
  dimensions: Record<string, string>;
  itemLabel?: string;
  warehouseLabel?: string;
  movesQty: string;
  movesValue: string;
  moveCount: number;
  runningQty: string;
  runningValue: string;
  balanceQty: string;
  balanceValue: string;
  ok: boolean;
}

export interface CostCheckRow {
  sourceCollection: string;
  sourceCollectionTitle: string;
  sourceId: string;
  transactionType: string | null;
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
  stock: { checked: number; differences: number; rows: StockCheckRow[]; truncated: boolean };
  cost:
    | { status: "notConfigured" | "forbidden" }
    | {
        status: "done";
        scoped: boolean;
        collection: string;
        checked: number;
        differences: number;
        rows: CostCheckRow[];
        truncated: boolean;
      };
}

export type SummaryGrouping = "itemWarehouse" | "item" | "warehouse";

export interface SummaryQuery {
  fromDate: string;
  toDate: string;
  groupBy?: SummaryGrouping;
  item?: string;
  warehouse?: string;
  transactionType?: string;
}

export interface Amounts {
  qty: string;
  value: string;
}

export interface SummaryFigures {
  opening: Amounts;
  in: Amounts;
  out: Amounts;
  closing: Amounts;
  averageCost: string | null;
}

export interface SummaryRow extends SummaryFigures {
  /** Empty when the grouping leaves it out. */
  item: string;
  warehouse: string;
  itemLabel: string;
  warehouseLabel: string;
}

export type AgeingGrouping = "itemWarehouse" | "item";

export interface AgeingQuery {
  asOf: string;
  ranges?: number[];
  groupBy?: AgeingGrouping;
  item?: string;
  warehouse?: string;
  notIssuedFor?: number;
}

export interface AgeingRow {
  /** Empty when the grouping leaves it out. */
  item: string;
  warehouse: string;
  itemLabel: string;
  warehouseLabel: string;
  qty: string;
  value: string;
  /** One per range, and one for what is older than the last. */
  buckets: Amounts[];
  averageAge: string;
  oldestAge: number;
  lastIssue: string | null;
  daysSinceIssue: number | null;
}

export interface StockAgeing {
  asOf: string;
  ranges: number[];
  groupBy: AgeingGrouping;
  notIssuedFor: number | null;
  transfersLeftOut: boolean;
  items: AgeingRow[];
  totals: { qty: string; value: string; buckets: Amounts[] };
  total: number;
  truncated: boolean;
}

export interface MovementSummary {
  fromDate: string;
  toDate: string;
  groupBy: SummaryGrouping;
  transfersLeftOut: boolean;
  transactionType: string | null;
  items: SummaryRow[];
  totals: SummaryFigures;
  total: number;
  truncated: boolean;
}

/** A failed file request carries its JSON error body as a Blob: read it back as JSON. */
async function blobErrors(error: unknown): Promise<unknown> {
  const response = (error as { response?: { data?: unknown } })?.response;
  const data = response?.data;
  if (!response || typeof Blob === "undefined" || !(data instanceof Blob)) return error;
  try {
    response.data = JSON.parse(await data.text());
  } catch {
    response.data = undefined;
  }
  return error;
}

export function toApiError(error: unknown): ApiError {
  const response = (error as { response?: { status?: number; data?: { errors?: ApiError[] } } })
    ?.response;
  if (!response) {
    return { status: 0, message: error instanceof Error ? error.message : String(error) };
  }
  const first = response.data?.errors?.[0];
  return {
    status: response.status ?? 0,
    ...(first?.code ? { code: first.code } : {}),
    message: first?.message ?? `HTTP ${response.status ?? "?"}`,
    ...(first?.details ? { details: first.details } : {}),
  };
}

/** The plugin's `mhdInventory` actions. */
/** The stock one line of a draft can take (see `available` in docs/api.md). */
export interface LineAvailability {
  index: number;
  lineId: string | null;
  /** In the line's unit; null when the line has no item or warehouse yet. */
  available: string | null;
  /** What this line takes out, in the line's unit. */
  needed?: string | null;
  /** A count: what was found less the stock on the books (in `available`). */
  difference?: string | null;
  short: boolean;
}

export interface Availability {
  /** False for a posted or cancelled document: nothing to check. */
  open: boolean;
  lines: LineAvailability[];
}

/** "Rewrite after-posting values": posted documents of a profile, by posting date. */
export interface RewriteInput {
  collection: string;
  filterByTk?: string | number | null;
  from?: string | null;
  to?: string | null;
  /** False: only list what would change. */
  apply?: boolean;
}

/** A value that differs from what the stock ledger gives. */
export interface RewriteChange {
  sourceId: string;
  document: string;
  /** A line's key; absent for a field of the document. */
  lineId?: string;
  field: string;
  old: unknown;
  new: string;
}

export interface RewriteResult {
  applied: boolean;
  /** Posted documents gone through. */
  documents: number;
  /** Documents with a value that differs. */
  changed: number;
  /** More documents than one run goes through (500): narrow the dates. */
  truncated: boolean;
  changes: RewriteChange[];
}

export class InventoryApi {
  constructor(private readonly client: RequestClient) {}

  async call<T>(action: string, values: unknown = {}): Promise<T> {
    try {
      const res = await this.client.request({
        url: `mhdInventory:${action}`,
        method: "post",
        data: values,
        skipNotify: true,
      });
      return res.data?.data as T;
    } catch (error) {
      throw toApiError(error);
    }
  }

  profileInfo = async (collection: string) =>
    (await this.call<{ profile: ProfileInfo | null }>("profileInfo", { collection })).profile;
  allowedDocuments = async (
    collection: string,
    operation: "post" | "cancel",
    keys: Array<string | number>,
  ) =>
    (
      await this.call<{ keys: Array<string | number> }>("allowedDocuments", {
        collection,
        operation,
        keys,
      })
    ).keys;
  getItems = (
    collection: string,
    source: number,
    input: { values?: Record<string, unknown>; sourceKey?: string | number },
  ) => this.call<FilledItems>("getItems", { collection, source, ...input });
  sourceDocuments = (collection: string, source: number, q?: string) =>
    this.call<Array<{ key: string | number; label: string }>>("sourceDocuments", {
      collection,
      source,
      q,
    });
  preview = (collection: string, filterByTk: string | number) =>
    this.call<PostingResult>("preview", { collection, filterByTk });
  post = (collection: string, filterByTk: string | number, planKey?: string) =>
    this.call<PostingResult>("post", { collection, filterByTk, planKey });
  cancel = (collection: string, filterByTk: string | number, postingDate: string, reason: string) =>
    this.call<PostingResult>("cancel", {
      collection,
      filterByTk,
      postingDate,
      ...(reason.trim() ? { reason: reason.trim() } : {}),
    });
  balances = (query: {
    item?: string;
    warehouse?: string;
    nonZero?: boolean;
    page: number;
    pageSize: number;
  }) => this.call<{ items: BalanceRow[]; total: number }>("balances", query);
  moves = (query: {
    sourceCollection?: string;
    sourceId?: string | number;
    item?: string;
    warehouse?: string;
    transactionType?: string;
    fromDate?: string;
    toDate?: string;
    page: number;
    pageSize: number;
  }) => this.call<{ items: LedgerRow[]; total: number }>("moves", query);
  ledgerFilters = () =>
    this.call<{ items: Option[]; warehouses: Option[]; types: Option[] }>("ledgerFilters");
  getPages = () => this.call<InventoryPages>("getPages");
  savePages = (pages: PagesChange) => this.call<InventoryPages>("savePages", pages);
  documentPagePlan = (collection: string, pageSchemaUid: string) =>
    this.call<DocumentPagePlan>("documentPagePlan", { collection, pageSchemaUid });
  rewriteValues = (input: RewriteInput) => this.call<RewriteResult>("rewriteValues", input);
  /** A stock page (balances or reorder), as a NocoBase page blueprint. */
  stockPagePlan = (
    pageSchemaUid: string,
    page: "balances" | "reorderLevels" | "reorderSuggestions" = "balances",
  ) => this.call<{ blueprint: unknown }>("stockPagePlan", { pageSchemaUid, page });
  /** Adds the Stock and On hand fields to the item and warehouse collections. */
  addStockFields = () =>
    this.call<{ added: string[]; kept: string[]; conflicts: string[] }>("addStockFields");

  /** Any other NocoBase action, such as the menu and page builder (`flowSurfaces`). */
  async request<T>(url: string, data: unknown, method: "get" | "post" = "post"): Promise<T> {
    try {
      const res = await this.client.request({
        url,
        method,
        ...(method === "get" ? { params: data } : { data }),
        skipNotify: true,
      });
      return res.data?.data as T;
    } catch (error) {
      throw toApiError(error);
    }
  }

  metadata = () => this.call<Metadata>("metadata");
  listProfiles = () => this.call<ProfileRow[]>("listProfiles");
  saveProfile = (values: ProfileRow) => this.call<ProfileRow>("saveProfile", values);
  deleteProfile = (collectionName: string) => this.call("deleteProfile", { collectionName });
  listTypes = () => this.call<TransactionType[]>("listTypes");
  saveType = (values: TransactionType) => {
    const { code, title, action, affectsCost, enabled } = values;
    const opening = action === "receive" && !!values.opening;
    return this.call<TransactionType>("saveType", {
      code,
      title,
      action,
      affectsCost,
      opening,
      enabled,
    });
  };
  available = (query: {
    collection: string;
    filterByTk?: string | number;
    values?: Record<string, unknown>;
  }) => this.call<Availability>("available", query);
  reconcile = (query: { asOf?: string; all?: boolean }) =>
    this.call<Reconciliation>("reconcile", query);
  /** The report as an Excel file, its texts in the reader's language. */
  reconcileExport = (
    query: { asOf?: string; all?: boolean },
    texts: { labels: Record<string, string>; rtl: boolean },
  ) => this.file("reconcileExport", { ...query, ...texts });
  movementSummary = (query: SummaryQuery) => this.call<MovementSummary>("movementSummary", query);
  /** The summary as an Excel file, its texts in the reader's language. */
  movementSummaryExport = (
    query: SummaryQuery,
    texts: { labels: Record<string, string>; rtl: boolean },
  ) => this.file("movementSummaryExport", { ...query, ...texts });
  stockAgeing = (query: AgeingQuery) => this.call<StockAgeing>("stockAgeing", query);
  /** The report as an Excel file, its texts in the reader's language. */
  stockAgeingExport = (
    query: AgeingQuery,
    texts: { labels: Record<string, string>; rtl: boolean },
  ) => this.file("stockAgeingExport", { ...query, ...texts });
  private file = async (action: string, data: Record<string, unknown>): Promise<Blob> => {
    try {
      const res = await this.client.request({
        url: `mhdInventory:${action}`,
        method: "post",
        data,
        responseType: "blob",
        skipNotify: true,
      });
      return res.data as unknown as Blob;
    } catch (error) {
      throw toApiError(await blobErrors(error));
    }
  };
  getReconciliation = () => this.call<ReconciliationSettings>("getReconciliation");
  saveReconciliation = (values: ReconciliationSettings) =>
    this.call<ReconciliationSettings>("saveReconciliation", values);
  getSettings = () => this.call<Settings>("getSettings");
  saveSettings = (values: Partial<Settings> & { confirmClear?: boolean }) =>
    this.call<Settings>("saveSettings", values);
  listWarehouseRules = () => this.call<WarehouseRule[]>("listWarehouseRules");
  saveWarehouseRule = (values: WarehouseRule) =>
    this.call<WarehouseRule>("saveWarehouseRule", values);
}
