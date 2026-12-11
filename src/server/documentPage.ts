import type { Database } from "@nocobase/database";
import { InventoryError } from "./engine/errors";

/** Fields NocoBase keeps on every record, shown on no document page. */
const SYSTEM_INTERFACES = new Set([
  "id",
  "createdAt",
  "updatedAt",
  "createdBy",
  "updatedBy",
  "sort",
  "snowflakeId",
]);
const SYSTEM_NAMES = new Set([
  "id",
  "createdAt",
  "updatedAt",
  "createdBy",
  "updatedBy",
  "createdById",
  "updatedById",
  "sort",
]);
/** Relations that list many records: only the lines field is shown, as a table. */
const MANY = new Set(["hasMany", "belongsToMany", "belongsToArray"]);
/** Relations to one record: each opens a popup of that record, which NocoBase lays out. */
const SINGLE = new Set(["belongsTo", "hasOne"]);
/** How many document fields the list shows, before the status. */
const LIST_COLUMNS = 5;
/** NocoBase asks for field groups on forms and views with more fields than this. */
const MAX_UNGROUPED = 10;

type FieldOptions = {
  name: string;
  type: string;
  interface?: string;
  target?: string;
  foreignKey?: string;
  isForeignKey?: boolean;
};

/** The fields of a collection a person fills in: those with a UI, less system fields. */
function inputFields(
  db: Database,
  collection: string,
  order: string[],
  skip: (f: FieldOptions) => boolean,
  withFiles = false,
) {
  // In the order the collection's fields are listed in NocoBase.
  const rank = (name: string) => (order.includes(name) ? order.indexOf(name) : order.length);
  const fields = [...db.getCollection(collection).fields.values()].map(
    (f) => f.options as FieldOptions,
  );
  // The keys behind relations are filled in through the relation.
  const keys = new Set(fields.filter((f) => f.type === "belongsTo").map((f) => f.foreignKey));
  return fields
    .filter((f) => !f.isForeignKey && !keys.has(f.name))
    .filter(
      (f) =>
        !!f.interface &&
        !SYSTEM_INTERFACES.has(f.interface) &&
        !SYSTEM_NAMES.has(f.name) &&
        (!MANY.has(f.type) || (withFiles && f.interface === "attachment")) &&
        !skip(f),
    )
    .map((f) => f.name)
    .sort((a, b) => rank(a) - rank(b));
}

/** The names of a collection's fields as NocoBase lists them (its `fields` sort). */
async function fieldOrder(db: Database, collection: string): Promise<string[]> {
  if (!db.hasCollection("fields")) return [];
  const rows = await db
    .getRepository("fields")
    .find({ filter: { collectionName: collection }, sort: ["sort"], fields: ["name"] });
  return rows.map((r: { get: (key: string) => unknown }) => String(r.get("name")));
}

/**
 * The fields NocoBase shows in the popup of a linked record: those a person fills in,
 * its files, and when it was created and changed.
 */
async function viewFields(db: Database, collection: string) {
  const fields = inputFields(db, collection, await fieldOrder(db, collection), () => false, true);
  const stamps = ["createdAt", "updatedAt"].filter(
    (name) => !!(db.getCollection(collection).getField(name)?.options as FieldOptions)?.interface,
  );
  return [...stamps, ...fields];
}

/** The collections the given fields of a collection link to, one record each. */
function linkedCollections(db: Database, collection: string, fields: string[]) {
  return fields
    .map((name) => db.getCollection(collection).getField(name)?.options as FieldOptions | undefined)
    .flatMap((f) =>
      f && SINGLE.has(f.type) && f.target && db.hasCollection(f.target) ? [f.target] : [],
    );
}

/**
 * Field groups for the popups of the records a document links to (its project, its
 * supplier...) and of those they link to in turn. NocoBase builds these popups itself and
 * refuses the page when one would show more than ten fields without groups.
 */
export async function linkedFieldGroups(db: Database, collection: string, header: string[]) {
  const views = new Map<string, string[]>();
  const first = [...new Set(linkedCollections(db, collection, header))];
  for (const linked of first) views.set(linked, await viewFields(db, linked));
  for (const linked of first) {
    for (const next of linkedCollections(db, linked, views.get(linked) ?? [])) {
      if (!views.has(next)) views.set(next, await viewFields(db, next));
    }
  }
  // A document that links to its own kind (through any of these) has such a popup too:
  // its fields are given back for the document's own groups.
  const own = views.get(collection);
  const collections = [...views.keys()];
  views.delete(collection);
  const large = ([, fields]: [string, string[]]) => fields.length > MAX_UNGROUPED;
  return {
    linked: Object.fromEntries(
      [...views].filter(large).map(([name, fields]) => {
        const title = (db.getCollection(name).options as { title?: string }).title ?? name;
        return [name, { fieldGroups: [{ key: "details", title, fields }] }];
      }),
    ),
    own: own && large([collection, own]) ? own : undefined,
    collections,
  };
}

/** Formula results NocoBase stores as numbers. */
const NUMBER_DATA_TYPES = new Set(["decimal", "number", "double", "integer", "bigInt"]);

/** A collection's formula fields with a number result, each as `prefix` + its name. */
function numberFormulas(db: Database, collection: string, prefix = "") {
  return [...db.getCollection(collection).fields.values()]
    .map((f) => f.options as FieldOptions & { dataType?: string })
    .filter((f) => f.interface === "formula" && NUMBER_DATA_TYPES.has(String(f.dataType)))
    .map((f) => `${prefix}${f.name}`);
}

export interface DocumentProfile {
  collectionName: string;
  title: string;
  config: {
    linesField: string;
    statusField: string;
    statuses: { draft: string; posted: string; cancelled: string };
  };
}

/**
 * The page of a document collection, as a NocoBase page blueprint (`flowSurfaces:
 * applyBlueprint`, replace mode, for the page `pageSchemaUid`): a list of the documents
 * with view, edit and delete for each, a form to add one, the same form to edit it, and
 * a view of it with its lines. Forms leave the status out: only posting and cancelling
 * change it, and a new document starts as a draft. The plugin's own parts (post, cancel,
 * stock available, stock moves) are added by the client once the page is there. A
 * document with more than ten fields is laid out in groups, as NocoBase asks, and so are
 * the popups of the records it links to (see {@link linkedFieldGroups}).
 */
export async function documentPagePlan(
  db: Database,
  profile: DocumentProfile,
  pageSchemaUid: string,
) {
  const { collectionName: collection, config } = profile;
  if (!db.hasCollection(collection)) {
    throw new InventoryError("NO_PROFILE", `${collection} is not a collection.`, 404);
  }
  const lines = db.getCollection(collection).getField(config.linesField)?.options as
    FieldOptions | undefined;
  const header = inputFields(
    db,
    collection,
    await fieldOrder(db, collection),
    (f) => f.name === config.linesField || f.name === config.statusField,
  );
  // The lines, less the link back to their document.
  const lineFields =
    lines?.target && db.hasCollection(lines.target)
      ? inputFields(
          db,
          lines.target,
          await fieldOrder(db, lines.target),
          (f) => f.type === "belongsTo" && f.target === collection,
        )
      : [];
  const linesTable = lineFields.length
    ? [
        {
          key: config.linesField,
          field: config.linesField,
          fieldType: "subTable",
          fields: lineFields,
        },
      ]
    : [];
  // Big documents are laid out in groups: the document's own fields, then its lines.
  const grouped = header.length + 1 + linesTable.length > MAX_UNGROUPED;
  const layout = (fields: string[]) =>
    grouped
      ? {
          fieldGroups: [
            { key: "document", title: profile.title, fields },
            ...(linesTable.length ? [{ key: "lines", title: "Lines", fields: linesTable }] : []),
          ],
        }
      : {
          fields: [...fields, ...linesTable],
          // Two fields a row, as NocoBase lays out a form, and the lines on a row of their own.
          ...(linesTable.length && {
            fieldsLayout: {
              rows: [
                ...fields.flatMap((f, i) => (i % 2 ? [] : [fields.slice(i, i + 2)])),
                [config.linesField],
              ],
            },
          }),
        };
  const form = (type: "createForm" | "editForm", binding: string) => ({
    type,
    binding,
    ...layout(header),
    actions: ["submit"],
  });
  const popup = (block: object) => ({ tryTemplate: false, blocks: [block] });
  const { linked, own, collections: linkedNames } = await linkedFieldGroups(db, collection, header);
  const documentFields = [...new Set([...(own ?? []), ...header, config.statusField])];
  const collections = {
    ...linked,
    ...((grouped || own) && {
      [collection]: {
        fieldGroups: [
          { key: "document", title: profile.title, fields: documentFields },
          ...(linesTable.length
            ? [{ key: "lines", title: "Lines", fields: [config.linesField] }]
            : []),
        ],
      },
    }),
  };
  return {
    title: profile.title,
    statusField: config.statusField,
    statuses: config.statuses,
    linesField: lineFields.length ? config.linesField : null,
    /**
     * Whether the forms get the "Get items from" button: whenever there are lines, as
     * it hides itself while the profile has no sources, so sources added later show it.
     */
    getItems: lineFields.length > 0,
    /**
     * The formula fields with a number result that the page may show, as
     * `collection:fieldPath`. NocoBase 2.2 shows a decimal one as a date in a details
     * block; the client shows them as numbers once the page is made.
     */
    numberFormulas: [
      ...numberFormulas(db, collection).map((f) => `${collection}:${f}`),
      ...(lines?.target && db.hasCollection(lines.target)
        ? [
            ...numberFormulas(db, lines.target, `${config.linesField}.`).map(
              (f) => `${collection}:${f}`,
            ),
            ...numberFormulas(db, lines.target).map((f) => `${lines.target}:${f}`),
          ]
        : []),
      ...linkedNames.flatMap((c) => numberFormulas(db, c).map((f) => `${c}:${f}`)),
    ],
    blueprint: {
      version: "1",
      mode: "replace",
      target: { pageSchemaUid },
      assets: {},
      ...(Object.keys(collections).length > 0 && { defaults: { collections } }),
      tabs: [
        {
          key: "main",
          blocks: [
            {
              key: "documents",
              type: "table",
              collection,
              fields: [...header.slice(0, LIST_COLUMNS), config.statusField],
              actions: [
                { type: "addNew", popup: popup(form("createForm", "currentCollection")) },
                "refresh",
              ],
              recordActions: [
                {
                  type: "view",
                  popup: popup({
                    type: "details",
                    binding: "currentRecord",
                    ...layout([...header, config.statusField]),
                  }),
                },
                { type: "edit", popup: popup(form("editForm", "currentRecord")) },
                "delete",
              ],
            },
          ],
        },
      ],
    },
  };
}
