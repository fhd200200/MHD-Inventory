import type { Model } from "@nocobase/database";
import { createMockServer, type MockServer } from "@nocobase/test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import MhdInventoryServer from "../plugin";

let app: MockServer;
type Agent = ReturnType<MockServer["agent"]>;
let root: Agent;
let viewer: Agent;

async function call(agent: Agent, action: string, values: unknown = {}) {
  const res = await agent.resource("mhdInventory")[action]!({ values });
  const body = res.body as { data?: unknown; errors?: Array<{ message: string; code?: string }> };
  return { status: res.status, data: body.data as never, error: body.errors?.[0] };
}

const field = (name: string, type: string, extra: object = {}) => ({ name, type, ...extra });
const m2o = (name: string, target: string) => ({
  name,
  type: "belongsTo",
  target,
  foreignKey: `${name}_id`,
  interface: "m2o",
});

async function collection(name: string, fields: object[], extra: object = {}) {
  await app.db
    .getRepository("collections")
    .create({ values: { name, fields, ...extra }, context: {} });
}

const MAIN = 1;
const SITE = 2;
const REBAR = 1;
const CEMENT = 2;

async function postDoc(
  name: string,
  code: string,
  date: string,
  warehouse: number,
  lines: Array<{ item: number; quantity: string; unit_cost?: string }>,
) {
  const record = await app.db.getRepository(name).create({
    values: { code, status: "draft", warehouse_id: warehouse, doc_date: date },
  });
  const id = record.get("id") as number;
  for (const { item, ...line } of lines) {
    await app.db
      .getRepository(`${name}_lines`)
      .create({ values: { item_id: item, ...line, doc_id: id } });
  }
  const posted = await call(root, "post", { collection: name, filterByTk: id });
  expect(posted.error, JSON.stringify(posted.error)).toBeUndefined();
  return id;
}

type Moves = {
  total: number;
  items: Array<{
    item: string;
    warehouse: string;
    transactionType: string;
    postingDate: string;
    qty: string;
    itemLabel: string;
    warehouseLabel: string;
    documentLabel: string;
  }>;
};

beforeAll(async () => {
  app = await createMockServer({
    acl: true,
    plugins: [
      "field-sort",
      "users",
      "acl",
      "auth",
      "data-source-manager",
      "data-source-main",
      "error-handler",
      "system-settings",
      [MhdInventoryServer, { name: "@mhd/plugin-inventory" }],
    ],
  });
  await collection("items", [field("name", "string")]);
  await collection("warehouses", [field("name", "string")]);
  for (const doc of ["receipts", "issues"]) {
    // Documents show by their code in the ledger.
    await collection(
      doc,
      [
        field("code", "string"),
        field("status", "string"),
        field("doc_date", "dateOnly"),
        m2o("warehouse", "warehouses"),
      ],
      { titleField: "code" },
    );
    await collection(`${doc}_lines`, [
      m2o("item", "items"),
      m2o("doc", doc),
      field("quantity", "decimal", { precision: 20, scale: 4 }),
      field("unit_cost", "decimal", { precision: 20, scale: 6 }),
    ]);
    await app.db.getRepository("collections.fields", doc).create({
      values: {
        name: "lines",
        type: "hasMany",
        target: `${doc}_lines`,
        foreignKey: "doc_id",
        interface: "o2m",
      },
      context: {},
    });
  }
  await app.db
    .getRepository("roles")
    .create({ values: { name: "viewer", snippets: ["pm.mhd-inventory.view"] } });
  const viewerUser = await app.db
    .getRepository("users")
    .create({ values: { username: "viewer", roles: ["viewer"] } });
  root = await app.agent().login(1, "root");
  viewer = await app.agent().login(viewerUser as Model, "viewer");

  for (const name of ["Rebar 16", "Cement"]) {
    await app.db.getRepository("items").create({ values: { name } });
  }
  for (const name of ["Main", "Site"]) {
    await app.db.getRepository("warehouses").create({ values: { name } });
  }
  await call(root, "saveSettings", {
    itemsCollection: "items",
    warehousesCollection: "warehouses",
  });
  for (const [name, type] of [
    ["receipts", "RCV-PO"],
    ["issues", "ISS-PRJ"],
  ] as const) {
    const saved = await call(root, "saveProfile", {
      collectionName: name,
      title: name,
      transactionType: type,
      config: {
        linesField: "lines",
        statusField: "status",
        statuses: { draft: "draft", posted: "posted", cancelled: "cancelled" },
        postingDateField: "doc_date",
        line: { item: "item", warehouse: "doc.warehouse", qty: "quantity", unitCost: "unit_cost" },
      },
    });
    expect(saved.status, JSON.stringify(saved.error)).toBe(200);
  }

  await postDoc("receipts", "GRN-1", "2026-11-01", MAIN, [
    { item: REBAR, quantity: "10", unit_cost: "100" },
    { item: CEMENT, quantity: "50", unit_cost: "5" },
  ]);
  await postDoc("receipts", "GRN-2", "2026-11-20", SITE, [
    { item: CEMENT, quantity: "20", unit_cost: "5" },
  ]);
  await postDoc("issues", "ISS-1", "2026-12-03", MAIN, [{ item: REBAR, quantity: "4" }]);
});

afterAll(async () => {
  await app?.destroy();
});

describe("The stock ledger", () => {
  const moves = async (values: object) => {
    const res = await call(viewer, "moves", values);
    expect(res.error).toBeUndefined();
    return res.data as Moves;
  };

  it("lists every move, newest first, with the names of items, warehouses and documents", async () => {
    const all = await moves({});
    expect(all.total).toBe(4);
    expect(all.items.map((m) => [m.documentLabel, m.itemLabel, m.warehouseLabel, m.qty])).toEqual([
      ["ISS-1", "Rebar 16", "Main", "-4.0000"],
      ["GRN-2", "Cement", "Site", "20.0000"],
      ["GRN-1", "Cement", "Main", "50.0000"],
      ["GRN-1", "Rebar 16", "Main", "10.0000"],
    ]);
  });

  it("narrows by item, warehouse, type, dates and document collection", async () => {
    const count = async (values: object) => (await moves(values)).total;
    expect(await count({ item: CEMENT })).toBe(2);
    // A warehouse alone, without an item.
    expect(await count({ warehouse: SITE })).toBe(1);
    expect(await count({ item: REBAR, warehouse: MAIN })).toBe(2);
    expect(await count({ transactionType: "ISS-PRJ" })).toBe(1);
    expect(await count({ fromDate: "2026-11-20" })).toBe(2);
    expect(await count({ toDate: "2026-11-20" })).toBe(3);
    expect(await count({ fromDate: "2026-11-02", toDate: "2026-11-30" })).toBe(1);
    expect(await count({ sourceCollection: "receipts" })).toBe(3);
    expect(await count({ page: 2, pageSize: 3 })).toBe(4);
    expect((await moves({ page: 2, pageSize: 3 })).items).toHaveLength(1);
  });

  it("offers the items, warehouses and types to narrow by, with their names", async () => {
    const res = await call(viewer, "ledgerFilters");
    expect(res.error).toBeUndefined();
    const data = res.data as {
      items: unknown[];
      warehouses: unknown[];
      types: Array<{ value: string; label: string }>;
    };
    expect(data.items).toEqual([
      { value: String(CEMENT), label: "Cement" },
      { value: String(REBAR), label: "Rebar 16" },
    ]);
    expect(data.warehouses).toEqual([
      { value: String(MAIN), label: "Main" },
      { value: String(SITE), label: "Site" },
    ]);
    expect(data.types).toContainEqual({ value: "ISS-PRJ", label: "ISS-PRJ · Issue to project" });
  });

  it("refuses a document without its collection, and a date that is not one", async () => {
    for (const values of [{ sourceId: 1 }, { fromDate: "2026-13-01" }, { toDate: "soon" }]) {
      expect((await call(viewer, "moves", values)).error?.code).toBe("INVALID_INPUT");
    }
  });
});

describe("The pages that Create inventory pages made", () => {
  it("are recorded by page, and only for those who configure inventory", async () => {
    expect((await call(root, "getPages")).data).toEqual({
      group: null,
      balances: null,
      ledger: null,
      reconciliation: null,
      summary: null,
      ageing: null,
      reorderLevels: null,
      reorderSuggestions: null,
      pending: {},
      planned: {},
    });
    await call(root, "savePages", { group: 7, balances: "8" });
    expect((await call(root, "savePages", { ledger: "9" })).data).toEqual({
      group: "7",
      balances: "8",
      ledger: "9",
      reconciliation: null,
      summary: null,
      ageing: null,
      reorderLevels: null,
      reorderSuggestions: null,
      pending: {},
      planned: {},
    });
    // Every page of the menu has its key, the reorder pages too.
    const planned = { reorderLevels: "p1", reorderSuggestions: "p2" };
    expect((await call(root, "savePages", { planned })).error).toBeUndefined();
    const reorder = await call(root, "savePages", {
      reorderLevels: "11",
      reorderSuggestions: "12",
    });
    expect(reorder.data).toMatchObject({ reorderLevels: "11", reorderSuggestions: "12" });
    await call(root, "savePages", {
      reorderLevels: null,
      reorderSuggestions: null,
      planned: { reorderLevels: null, reorderSuggestions: null },
    });
    // Not part of the settings the settings tab edits.
    expect((await call(root, "getSettings")).data).not.toHaveProperty("pages");
    expect((await call(viewer, "getPages")).status).toBe(403);
    expect((await call(viewer, "savePages", { group: 1 })).status).toBe(403);
    expect((await call(root, "savePages", { menu: 1 })).error?.code).toBe("INVALID_INPUT");
  });

  it("reads a page the administrator deleted as missing, so that it is made again", async () => {
    // The menu routes, as the UI layout plugin keeps them.
    await collection("desktopRoutes", [field("title", "string"), field("schemaUid", "string")]);
    const routes = app.db.getRepository("desktopRoutes");
    const group = await routes.create({ values: { title: "Inventory" } });
    const balances = await routes.create({ values: { title: "Stock balances" } });
    await call(root, "savePages", {
      group: group.get("id") as number,
      balances: balances.get("id") as number,
      ledger: null,
    });
    await routes.destroy({ filterByTk: balances.get("id") as never });
    expect((await call(root, "getPages")).data).toEqual({
      group: String(group.get("id")),
      balances: null,
      ledger: null,
      reconciliation: null,
      summary: null,
      ageing: null,
      reorderLevels: null,
      reorderSuggestions: null,
      pending: {},
      planned: {},
    });
  });

  it("remembers a page whose block is not saved yet, until it is", async () => {
    const routes = app.db.getRepository("desktopRoutes");
    const ledger = await routes.create({ values: { title: "Stock ledger" } });
    const id = String(ledger.get("id"));
    const waiting = await call(root, "savePages", { ledger: id, pending: { ledger: "grid1" } });
    expect(waiting.data).toMatchObject({ ledger: id, pending: { ledger: "grid1" } });
    const done = await call(root, "savePages", { pending: { ledger: null } });
    expect(done.data).toMatchObject({ ledger: id, pending: {} });
    // A deleted page is not waiting for anything: it is made again.
    await call(root, "savePages", { pending: { ledger: "grid2" } });
    await routes.destroy({ filterByTk: id as never });
    expect((await call(root, "getPages")).data).toMatchObject({ ledger: null, pending: {} });
    expect((await call(root, "savePages", { pending: { menu: "x" } })).error?.code).toBe(
      "INVALID_INPUT",
    );
  });
  it("finds a page made with its planned key but not recorded, and keeps the key till done", async () => {
    const routes = app.db.getRepository("desktopRoutes");
    await call(root, "savePages", { reconciliation: null, planned: { reconciliation: "pg1" } });
    // Planned, not made yet: nothing to find, and the key is not offered.
    expect((await call(root, "getPages")).data).toMatchObject({
      reconciliation: null,
      planned: {},
    });
    const made = await routes.create({
      values: { title: "Stock reconciliation", schemaUid: "pg1" },
    });
    const id = String(made.get("id"));
    expect((await call(root, "getPages")).data).toMatchObject({
      reconciliation: id,
      planned: { reconciliation: "pg1" },
    });
    const done = await call(root, "savePages", {
      reconciliation: id,
      pending: { reconciliation: null },
      planned: { reconciliation: null },
    });
    expect(done.data).toMatchObject({ reconciliation: id, pending: {}, planned: {} });
    expect((await call(root, "savePages", { planned: { menu: "x" } })).error?.code).toBe(
      "INVALID_INPUT",
    );
  });
  it("are made by one run at a time, held until it is done or a while has passed", async () => {
    // Two runs starting together: exactly one holds the pages.
    const [a, b] = await Promise.all([
      call(root, "savePages", { run: "run-a" }),
      call(root, "savePages", { run: "run-b" }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const [winner, loser] = a.status === 200 ? ["run-a", "run-b"] : ["run-b", "run-a"];
    const busy = await call(root, "savePages", { run: loser, ledger: "99" });
    expect(busy.error?.code).toBe("PAGES_BUSY");
    expect((await call(root, "getPages")).data).not.toMatchObject({ ledger: "99" });
    // The holder goes on; a call with no run (as before) is not held up either.
    expect((await call(root, "savePages", { run: winner, pending: {} })).status).toBe(200);
    await call(root, "savePages", { run: winner, done: true });
    expect((await call(root, "savePages", { run: loser })).status).toBe(200);
    // A run that never finished holds the pages only for a while.
    const row = await app.db.getRepository("mhdInvSettings").findOne({ filterByTk: 1 });
    const pages = row!.get("pages") as Record<string, unknown>;
    await app.db.getRepository("mhdInvSettings").update({
      filterByTk: 1,
      values: { pages: { ...pages, run: { token: loser, until: Date.now() - 1 } } },
    });
    expect((await call(root, "savePages", { run: "run-c" })).status).toBe(200);
    expect((await call(root, "savePages", { run: "run-c", done: true })).status).toBe(200);
  });
});

describe("The page of a document collection", () => {
  beforeAll(async () => {
    // As NocoBase makes collections in its UI: every field has an interface.
    const ui = (name: string, type: string, iface: string, extra: object = {}) =>
      field(name, type, { interface: iface, ...extra });
    await collection("deliveries", [
      ui("code", "string", "input"),
      // A default other than the draft: a document given no status is still a draft.
      ui("status", "string", "select", { defaultValue: "void" }),
      ui("doc_date", "dateOnly", "date"),
      m2o("warehouse", "warehouses"),
      ui("notes", "text", "textarea"),
      ui("createdAt", "date", "createdAt"),
      field("legacy_ref", "string"),
    ]);
    await collection("deliveries_lines", [
      m2o("item", "items"),
      m2o("doc", "deliveries"),
      ui("quantity", "decimal", "number", { precision: 20, scale: 4 }),
    ]);
    await app.db.getRepository("collections.fields", "deliveries").create({
      values: {
        name: "lines",
        type: "hasMany",
        target: "deliveries_lines",
        foreignKey: "doc_id",
        interface: "o2m",
      },
      context: {},
    });
    const saved = await call(root, "saveProfile", {
      collectionName: "deliveries",
      title: "Deliveries",
      transactionType: "ISS-PRJ",
      config: {
        linesField: "lines",
        statusField: "status",
        statuses: { draft: "open", posted: "done", cancelled: "void" },
        postingDateField: "doc_date",
        line: { item: "item", warehouse: "doc.warehouse", qty: "quantity" },
      },
    });
    expect(saved.status, JSON.stringify(saved.error)).toBe(200);
  });

  it("lists, adds, edits and shows documents with the fields a person fills in", async () => {
    const res = await call(root, "documentPagePlan", {
      collection: "deliveries",
      pageSchemaUid: "pg-deliveries",
    });
    expect(res.status, JSON.stringify(res.error)).toBe(200);
    const plan = res.data as {
      title: string;
      statusField: string;
      statuses: Record<string, string>;
      linesField: string | null;
      blueprint: {
        mode: string;
        target: object;
        tabs: Array<{ blocks: Array<Record<string, unknown>> }>;
      };
    };
    expect(plan).toMatchObject({
      title: "Deliveries",
      statusField: "status",
      statuses: { draft: "open", posted: "done", cancelled: "void" },
      linesField: "lines",
    });
    expect(plan.blueprint).toMatchObject({
      mode: "replace",
      target: { pageSchemaUid: "pg-deliveries" },
    });
    // A small document needs no field groups.
    expect(plan.blueprint).not.toHaveProperty("defaults");
    const [list] = plan.blueprint.tabs[0]!.blocks as Array<{
      type: string;
      collection: string;
      fields: unknown[];
      actions: Array<
        { type: string; popup: { blocks: Array<{ type: string; fields: unknown[] }> } } | string
      >;
      recordActions: Array<
        { type: string; popup: { blocks: Array<{ type: string; fields: unknown[] }> } } | string
      >;
    }>;
    // No system fields, no field without a UI, no link back from the lines.
    const header = ["code", "doc_date", "warehouse", "notes"];
    const lines = { field: "lines", fieldType: "subTable", fields: ["item", "quantity"] };
    expect(list).toMatchObject({ type: "table", collection: "deliveries" });
    expect(list!.fields).toEqual([...header, "status"]);
    const popup = (spec: unknown) =>
      (spec as { popup: { blocks: Array<{ type: string; fields: unknown[] }> } }).popup.blocks[0]!;
    // The forms leave the status out: posting and cancelling set it.
    expect(popup(list!.actions[0])).toMatchObject({
      type: "createForm",
      fields: [...header, lines],
    });
    expect(list!.recordActions.map((a) => (typeof a === "string" ? a : a.type))).toEqual([
      "view",
      "edit",
      "delete",
    ]);
    expect(popup(list!.recordActions[0])).toMatchObject({
      type: "details",
      fields: [...header, "status", lines],
    });
    expect(popup(list!.recordActions[1])).toMatchObject({
      type: "editForm",
      fields: [...header, lines],
    });
    // Two fields a row, and the lines on a row of their own, across the form.
    const rows = [
      ["code", "doc_date"],
      ["warehouse", "notes"],
    ];
    const [add, view, edit] = [list!.actions[0], ...list!.recordActions.slice(0, 2)].map(popup);
    for (const form of [add, edit]) {
      expect(form).toMatchObject({ fieldsLayout: { rows: [...rows, ["lines"]] } });
    }
    expect(view).toMatchObject({ fieldsLayout: { rows: [...rows, ["status"], ["lines"]] } });
  });

  it("is only for collections with a profile, and only for those who configure inventory", async () => {
    const none = await call(root, "documentPagePlan", { collection: "items", pageSchemaUid: "x" });
    expect(none.error?.code).toBe("NO_PROFILE");
    const denied = await call(viewer, "documentPagePlan", {
      collection: "deliveries",
      pageSchemaUid: "x",
    });
    expect(denied.status).toBe(403);
    // Its page is recorded like the stock pages.
    const saved = await call(root, "savePages", {
      "doc:deliveries": "77",
      pending: { "doc:deliveries": "g1" },
    });
    expect(saved.status, JSON.stringify(saved.error)).toBe(200);
    expect((await call(root, "savePages", { "doc:no such": "1" })).error?.code).toBe(
      "INVALID_INPUT",
    );
  });

  it("starts a new document as a draft when it is given no status", async () => {
    const repo = app.db.getRepository("deliveries");
    const made = await repo.create({ values: { code: "DN-1" } });
    expect((await repo.findOne({ filterByTk: made.get("id") as never }))?.get("status")).toBe(
      "open",
    );
    const given = await repo.create({ values: { code: "DN-2", status: "open" } });
    expect(given.get("status")).toBe("open");
    // A posted or cancelled status still cannot be given to a new document.
    await expect(repo.create({ values: { code: "DN-3", status: "done" } })).rejects.toThrow();
    await expect(repo.create({ values: { code: "DN-4", status: "void" } })).rejects.toThrow();
  });

  it("lays out a document with more than ten fields in groups, as NocoBase asks", async () => {
    // NocoBase refuses a page whose forms show more than ten fields without groups.
    for (let i = 1; i <= 7; i++) {
      await app.db.getRepository("collections.fields", "deliveries").create({
        values: { name: `extra${i}`, type: "string", interface: "input" },
        context: {},
      });
    }
    const res = await call(root, "documentPagePlan", {
      collection: "deliveries",
      pageSchemaUid: "pg-wide",
    });
    expect(res.status, JSON.stringify(res.error)).toBe(200);
    type Block = Record<string, unknown> & { fields?: unknown[] };
    type Action = { popup: { blocks: Block[] } };
    const blueprint = (
      res.data as {
        blueprint: {
          defaults?: unknown;
          tabs: Array<{ blocks: Array<Block & { actions: Action[]; recordActions: Action[] }> }>;
        };
      }
    ).blueprint;
    const header = ["code", "doc_date", "warehouse", "notes"].concat(
      [1, 2, 3, 4, 5, 6, 7].map((i) => `extra${i}`),
    );
    const lines = { field: "lines", fieldType: "subTable", fields: ["item", "quantity"] };
    expect(blueprint.defaults).toEqual({
      collections: {
        deliveries: {
          fieldGroups: [
            { key: "document", title: "Deliveries", fields: [...header, "status"] },
            { key: "lines", title: "Lines", fields: ["lines"] },
          ],
        },
      },
    });
    const list = blueprint.tabs[0]!.blocks[0]!;
    // The list keeps its first columns.
    expect(list.fields).toEqual([...header.slice(0, 5), "status"]);
    const groups = (fields: unknown[]) => [
      { key: "document", title: "Deliveries", fields },
      { key: "lines", title: "Lines", fields: [lines] },
    ];
    const add = list.actions[0]!.popup.blocks[0];
    const [view, edit] = list.recordActions.slice(0, 2).map((a) => a.popup.blocks[0]);
    expect(add).toMatchObject({ type: "createForm", fieldGroups: groups(header) });
    expect(edit).toMatchObject({ type: "editForm", fieldGroups: groups(header) });
    expect(view).toMatchObject({ type: "details", fieldGroups: groups([...header, "status"]) });
    // Groups lay out the lines across the form already.
    for (const block of [add, edit, view]) {
      expect(block).not.toHaveProperty("fields");
      expect(block).not.toHaveProperty("fieldsLayout");
    }
  });

  it("lays out the popups of large linked records in groups, one link further too", async () => {
    // NocoBase opens a popup for each linked record, and refuses one of more than ten
    // fields without groups: here a partner, and the region the partner links to.
    const inputs = (n: number) =>
      Array.from({ length: n }, (_, i) => field(`f${i + 1}`, "string", { interface: "input" }));
    await collection("regions", [...inputs(11)], { title: "Regions" });
    await collection("partners", [...inputs(10), m2o("region", "regions")], {
      title: "Partners",
    });
    await app.db.getRepository("collections.fields", "deliveries").create({
      values: m2o("partner", "partners"),
      context: {},
    });
    const res = await call(root, "documentPagePlan", {
      collection: "deliveries",
      pageSchemaUid: "pg-linked",
    });
    expect(res.status, JSON.stringify(res.error)).toBe(200);
    const { collections } = (
      res.data as { blueprint: { defaults: { collections: Record<string, unknown> } } }
    ).blueprint.defaults;
    const names = (n: number) => Array.from({ length: n }, (_, i) => `f${i + 1}`);
    expect(collections.partners).toEqual({
      fieldGroups: [{ key: "details", title: "Partners", fields: [...names(10), "region"] }],
    });
    expect(collections.regions).toEqual({
      fieldGroups: [{ key: "details", title: "Regions", fields: names(11) }],
    });
    // Small linked records need no groups; the document keeps its own.
    expect(collections).not.toHaveProperty("warehouses");
    expect(collections).toHaveProperty("deliveries");
  });

  it("gives a document that links to its own kind the groups of its popup", async () => {
    // Ten fields on its forms: no groups there, but its popup (opened from the link to
    // the transfer it reverses) shows eleven.
    const ui = (name: string, type: string, iface: string) =>
      field(name, type, { interface: iface });
    await collection("transfers", [
      ui("createdAt", "date", "createdAt"),
      ui("updatedAt", "date", "updatedAt"),
      ui("code", "string", "input"),
      ui("status", "string", "select"),
      ui("doc_date", "dateOnly", "date"),
      m2o("warehouse", "warehouses"),
      ...[1, 2, 3, 4].map((i) => ui(`n${i}`, "string", "input")),
      m2o("reverses", "transfers"),
    ]);
    await collection("transfers_lines", [
      m2o("item", "items"),
      m2o("doc", "transfers"),
      ui("quantity", "decimal", "number"),
      // Formulas: one with a number result, one with a date.
      field("value", "decimal", { interface: "formula", dataType: "decimal" }),
      field("due", "date", { interface: "formula", dataType: "date" }),
    ]);
    await app.db.getRepository("collections.fields", "transfers").create({
      values: {
        name: "lines",
        type: "hasMany",
        target: "transfers_lines",
        foreignKey: "doc_id",
        interface: "o2m",
      },
      context: {},
    });
    const saved = await call(root, "saveProfile", {
      collectionName: "transfers",
      title: "Transfers",
      transactionType: "ISS-PRJ",
      config: {
        linesField: "lines",
        statusField: "status",
        statuses: { draft: "open", posted: "done", cancelled: "void" },
        postingDateField: "doc_date",
        line: { item: "item", warehouse: "doc.warehouse", qty: "quantity" },
      },
    });
    expect(saved.status, JSON.stringify(saved.error)).toBe(200);
    const res = await call(root, "documentPagePlan", {
      collection: "transfers",
      pageSchemaUid: "pg-transfers",
    });
    expect(res.status, JSON.stringify(res.error)).toBe(200);
    type Block = { fields?: unknown[]; fieldGroups?: unknown[] };
    const { defaults, tabs } = (
      res.data as {
        blueprint: {
          defaults: { collections: Record<string, unknown> };
          tabs: Array<{ blocks: Array<{ actions: Array<{ popup: { blocks: Block[] } }> }> }>;
        };
      }
    ).blueprint;
    const n = [1, 2, 3, 4].map((i) => `n${i}`);
    expect(defaults.collections.transfers).toEqual({
      fieldGroups: [
        {
          key: "document",
          title: "Transfers",
          fields: [
            "createdAt",
            "updatedAt",
            "code",
            "status",
            "doc_date",
            "warehouse",
            ...n,
            "reverses",
          ],
        },
        { key: "lines", title: "Lines", fields: ["lines"] },
      ],
    });
    // The formulas with a number result, as the page shows them: through the lines,
    // and in the lines' own collection.
    expect((res.data as { numberFormulas: string[] }).numberFormulas).toEqual([
      "transfers:lines.value",
      "transfers_lines:value",
    ]);
    // Its own forms stay without groups.
    expect(tabs[0]!.blocks[0]!.actions[0]!.popup.blocks[0]).toHaveProperty("fields");
  });
});
