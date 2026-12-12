import type { GetItemsSource, MetaCollection, ProfileRow } from "../api";

// The profile editor's form: its values, read from a saved profile and turned back into
// one to save. No React here, so it is tested by itself.

export interface Pair {
  name: string;
  field: string;
}

export interface Values {
  collectionName: string;
  title: string;
  transactionType: string;
  enabled: boolean;
  linesField: string;
  statusField: string;
  draft: string;
  posted: string;
  cancelled: string;
  postingDateField?: string;
  documentDateField?: string;
  item: string;
  warehouse: string;
  toWarehouse?: string;
  qty?: string;
  factor?: string;
  unitCost?: string;
  exchangeRate?: string;
  amount?: string;
  chargesTotal?: string;
  allocation?: "quantity" | "value" | "manual";
  allocationField?: string;
  returnLink?: string;
  lineConditionField?: string;
  lineConditionValues?: string[];
  attributes: Pair[];
  dimensions: Pair[];
  writeUnitCost?: string;
  writeValue?: string;
  writeDocumentValue?: string;
  condition?: string;
  sources?: SourceValues[];
}

/** A "Get items from" source as the form holds it. */
export interface SourceValues {
  from: "stock" | "document";
  title?: string;
  collection?: string;
  linesField?: string;
  condition?: string;
  link?: string;
  lineLink?: string;
  qty?: string;
  fields?: Array<{ to?: string; from?: string }>;
}

const toSourceValues = (source: GetItemsSource): SourceValues =>
  source.from === "stock"
    ? { from: "stock", title: source.title ?? undefined }
    : {
        from: "document",
        title: source.title ?? undefined,
        collection: source.collection,
        linesField: source.linesField,
        condition: source.condition ? JSON.stringify(source.condition) : undefined,
        link: source.link ?? undefined,
        lineLink: source.lineLink,
        qty: source.qty,
        fields: Object.entries(source.fields).map(([to, from]) => ({ to, from })),
      };

export const MANY = new Set(["hasMany", "belongsToMany", "hasOne"]);
export const DATE_TYPES = new Set(["date", "dateOnly", "datetime", "datetimeTz", "datetimeNoTz"]);
export const NUMBER_TYPES = new Set(["decimal", "float", "double", "real"]);

const toPairs = (map: Record<string, string> | undefined): Pair[] =>
  Object.entries(map ?? {}).map(([name, field]) => ({ name, field }));
const fromPairs = (pairs: Pair[] | undefined) =>
  Object.fromEntries(
    (pairs ?? []).filter((p) => p?.name && p?.field).map((p) => [p.name, p.field]),
  );
const orNull = (v: string | undefined) => (v ? v : null);

export function initial(profile: ProfileRow | null): Partial<Values> {
  if (!profile) {
    return {
      enabled: true,
      draft: "draft",
      posted: "posted",
      cancelled: "cancelled",
      attributes: [],
      dimensions: [],
      sources: [],
      allocation: "quantity",
    };
  }
  const c = profile.config;
  return {
    collectionName: profile.collectionName,
    title: profile.title,
    transactionType: profile.transactionType,
    enabled: profile.enabled,
    linesField: c.linesField,
    statusField: c.statusField,
    draft: c.statuses.draft,
    posted: c.statuses.posted,
    cancelled: c.statuses.cancelled,
    postingDateField: c.postingDateField ?? undefined,
    documentDateField: c.documentDateField ?? undefined,
    item: c.line.item,
    warehouse: c.line.warehouse,
    toWarehouse: c.line.toWarehouse ?? undefined,
    qty: c.line.qty ?? undefined,
    factor: c.line.factor ?? undefined,
    unitCost: c.line.unitCost ?? undefined,
    exchangeRate: c.line.exchangeRate ?? undefined,
    amount: c.line.amount ?? undefined,
    chargesTotal: c.landedCost?.total ?? undefined,
    allocation: c.landedCost?.allocation ?? "quantity",
    allocationField: c.landedCost?.allocationField ?? undefined,
    returnLink: c.returnOf?.lineLink ?? undefined,
    lineConditionField: c.lineCondition?.field ?? undefined,
    lineConditionValues: c.lineCondition?.values ?? undefined,
    attributes: toPairs(c.attributes),
    dimensions: toPairs(c.dimensions),
    writeUnitCost: c.writeBack?.unitCost ?? undefined,
    writeValue: c.writeBack?.value ?? undefined,
    writeDocumentValue: c.writeBack?.documentValue ?? undefined,
    condition: c.condition ? JSON.stringify(c.condition, null, 2) : undefined,
    sources: (c.getItemsFrom ?? []).map(toSourceValues),
  };
}

/** A field as a choice: "Title (name)", its value the name with an optional prefix. */
export const option = (f: { name: string; title: string }, prefix = "") => ({
  value: `${prefix}${f.name}`,
  label: `${f.title} (${f.name})`,
});
/** A collection's fields that hold one value (not its to-many relations). */
export const valueFields = (c?: MetaCollection) =>
  (c?.fields ?? []).filter((f) => !MANY.has(f.type));

/** Landed costs and revaluations change the stock value, not the quantity. */
export const isValueAction = (action?: string) => action === "landedCost" || action === "revalue";
/** A receipt can return an issue, and an issue a receipt. */
export const canReturnWith = (action?: string) => action === "receive" || action === "issue";

/**
 * The profile to save from the form's values, for the transaction type's action; null
 * when a condition is not a JSON filter.
 */
export function profileFromValues(v: Values, action: string | undefined): ProfileRow | null {
  const valueAction = isValueAction(action);
  const canReturn = canReturnWith(action);
  let condition: Record<string, unknown> | null = null;
  if (v.condition?.trim()) {
    try {
      condition = JSON.parse(v.condition) as Record<string, unknown>;
    } catch {
      return null;
    }
  }
  const sources: GetItemsSource[] = [];
  for (const source of v.sources ?? []) {
    if (source.from === "stock") {
      sources.push({ from: "stock", title: orNull(source.title) });
      continue;
    }
    let sourceCondition: Record<string, unknown> | null = null;
    if (source.condition?.trim()) {
      try {
        sourceCondition = JSON.parse(source.condition) as Record<string, unknown>;
      } catch {
        return null;
      }
    }
    sources.push({
      from: "document",
      title: orNull(source.title),
      collection: source.collection ?? "",
      linesField: source.linesField ?? "",
      condition: sourceCondition,
      link: orNull(source.link),
      lineLink: source.lineLink ?? "",
      qty: source.qty ?? "",
      fields: Object.fromEntries(
        (source.fields ?? []).filter((f) => f?.to && f?.from).map((f) => [f.to, f.from]),
      ),
    });
  }
  return {
    collectionName: v.collectionName,
    title: v.title,
    transactionType: v.transactionType,
    enabled: v.enabled,
    config: {
      linesField: v.linesField,
      statusField: v.statusField,
      statuses: { draft: v.draft, posted: v.posted, cancelled: v.cancelled },
      postingDateField: orNull(v.postingDateField),
      documentDateField: orNull(v.documentDateField),
      condition,
      line: {
        item: v.item,
        warehouse: v.warehouse,
        toWarehouse: orNull(v.toWarehouse),
        qty: action === "revalue" ? null : orNull(v.qty),
        factor: orNull(v.factor),
        unitCost: orNull(v.unitCost),
        exchangeRate: orNull(v.exchangeRate),
        amount: valueAction ? orNull(v.amount) : null,
      },
      landedCost:
        action === "landedCost"
          ? {
              total: orNull(v.chargesTotal),
              allocation: v.allocation ?? "quantity",
              allocationField: orNull(v.allocationField),
            }
          : null,
      returnOf: canReturn && v.returnLink ? { lineLink: v.returnLink } : null,
      lineCondition:
        v.lineConditionField && v.lineConditionValues?.length
          ? { field: v.lineConditionField, values: v.lineConditionValues }
          : null,
      dimensions: fromPairs(v.dimensions),
      attributes: fromPairs(v.attributes),
      writeBack:
        v.writeUnitCost || v.writeValue || v.writeDocumentValue
          ? {
              unitCost: orNull(v.writeUnitCost),
              value: orNull(v.writeValue),
              documentValue: orNull(v.writeDocumentValue),
            }
          : null,
      getItemsFrom: sources,
    },
  };
}
