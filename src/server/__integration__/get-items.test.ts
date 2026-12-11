import type { Model } from "@nocobase/database";
import { createMockServer, type MockServer } from "@nocobase/test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import MhdInventoryServer from "../plugin";

let app: MockServer;
type Agent = ReturnType<MockServer["agent"]>;
let root: Agent;

async function call(agent: Agent, action: string, values: unknown = {}) {
  const res = await agent.resource("mhdInventory")[action]!({ values });
  const body = res.body as {
    data?: unknown;
    errors?: Array<{ message: string; code?: string; details?: Record<string, unknown> }>;
  };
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
const qty = (name: string) => field(name, "decimal", { precision: 20, scale: 4 });

async function collection(name: string, fields: object[], extra: object = {}) {
  await app.db
    .getRepository("collections")
    .create({ values: { name, fields, ...extra }, context: {} });
}

async function hasMany(owner: string, target: string, foreignKey: string) {
  await app.db.getRepository("collections.fields", owner).create({
    values: { name: "lines", type: "hasMany", target, foreignKey, interface: "o2m" },
    context: {},
  });
}

const MAIN = 1;
const SITE = 2;
const REBAR = 1;
const CEMENT = 2;
const SAND = 3;

const STATUSES = { draft: "draft", posted: "posted", cancelled: "cancelled" };
const LINE = { item: "item", warehouse: "doc.warehouse", qty: "quantity", unitCost: "unit_cost" };
const FROM_ORDER = {
  from: "document",
  title: "Purchase order",
  collection: "orders",
  linesField: "lines",
  condition: { status: "approved" },
  link: "order",
  lineLink: "order_line",
  qty: "quantity",
  fields: { item: "item", unit_cost: "price" },
};

async function order(code: string, status: string, lines: Array<[number, string, string]>) {
  const record = await app.db.getRepository("orders").create({ values: { code, status } });
  const ids: number[] = [];
  for (const [item, quantity, price] of lines) {
    const line = await app.db.getRepository("order_lines").create({
      values: { item_id: item, quantity, price, order_id: record.get("id") },
    });
    ids.push(line.get("id") as number);
  }
  return { id: record.get("id") as number, lines: ids };
}

async function receipt(
  orderId: number,
  lines: Array<{ item: number; quantity: string; unit_cost: string; order_line_id?: number }>,
  warehouse = MAIN,
) {
  const record = await app.db.getRepository("receipts").create({
    values: { status: "draft", doc_date: "2026-12-05", warehouse_id: warehouse, order_id: orderId },
  });
  const id = record.get("id") as number;
  for (const { item, ...line } of lines) {
    await app.db
      .getRepository("receipt_lines")
      .create({ values: { item_id: item, ...line, doc_id: id } });
  }
  return id;
}

type Filled = {
  lines: Array<Record<string, unknown>>;
  match: Array<{ field: string; key: string | null; foreignKey: string | null }>;
  document: { field: string; value: Record<string, unknown> } | null;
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
  await collection("items", [field("name", "string")], { titleField: "name" });
  await collection("warehouses", [field("name", "string")]);
  await collection("orders", [field("code", "string"), field("status", "string")], {
    titleField: "code",
  });
  await collection("order_lines", [
    m2o("item", "items"),
    m2o("order", "orders"),
    qty("quantity"),
    field("price", "decimal", { precision: 20, scale: 6 }),
    qty("factor"),
  ]);
  await hasMany("orders", "order_lines", "order_id");
  await collection("receipts", [
    field("status", "string"),
    field("doc_date", "dateOnly"),
    m2o("warehouse", "warehouses"),
    m2o("order", "orders"),
  ]);
  await collection("receipt_lines", [
    m2o("item", "items"),
    m2o("doc", "receipts"),
    m2o("order_line", "order_lines"),
    qty("quantity"),
    field("unit_cost", "decimal", { precision: 20, scale: 6 }),
    qty("factor"),
  ]);
  await hasMany("receipts", "receipt_lines", "doc_id");
  await collection("counts", [
    field("status", "string"),
    field("doc_date", "dateOnly"),
    m2o("warehouse", "warehouses"),
  ]);
  await collection("count_lines", [m2o("item", "items"), m2o("doc", "counts"), qty("quantity")]);
  await hasMany("counts", "count_lines", "doc_id");

  root = await app.agent().login(1, "root");
  for (const name of ["Rebar 16", "Cement", "Sand"]) {
    await app.db.getRepository("items").create({ values: { name } });
  }
  for (const name of ["Main", "Site"]) {
    await app.db.getRepository("warehouses").create({ values: { name } });
  }
  await call(root, "saveSettings", {
    itemsCollection: "items",
    warehousesCollection: "warehouses",
  });
  for (const [name, type, extra] of [
    ["receipts", "RCV-PO", { getItemsFrom: [FROM_ORDER] }],
    ["counts", "CNT", { getItemsFrom: [{ from: "stock", title: "Warehouse stock" }] }],
  ] as const) {
    const saved = await call(root, "saveProfile", {
      collectionName: name,
      title: name,
      transactionType: type,
      config: {
        linesField: "lines",
        statusField: "status",
        statuses: STATUSES,
        postingDateField: "doc_date",
        line: name === "counts" ? { ...LINE, unitCost: undefined } : LINE,
        ...extra,
      },
    });
    expect(saved.status, JSON.stringify(saved.error)).toBe(200);
  }
});

afterAll(async () => {
  await app?.destroy();
});

describe("get items from a purchase order", () => {
  let po: { id: number; lines: number[] };

  it("lists the sources in profileInfo", async () => {
    const res = await call(root, "profileInfo", { collection: "receipts" });
    expect((res.data as { profile: { getItemsFrom: unknown } }).profile.getItemsFrom).toEqual([
      { index: 0, from: "document", title: "Purchase order", collection: "orders" },
    ]);
  });

  it("offers only the documents that match the source's condition", async () => {
    po = await order("PO-1", "approved", [
      [REBAR, "100", "20"],
      [CEMENT, "30", "4"],
    ]);
    await order("PO-2", "draft", [[SAND, "5", "1"]]);
    await order("PO-3", "approved", [[SAND, "5", "1"]]);
    const all = await call(root, "sourceDocuments", { collection: "receipts", source: 0 });
    expect(all.data).toEqual([
      { key: 3, label: "PO-3" },
      { key: 1, label: "PO-1" },
    ]);
    const found = await call(root, "sourceDocuments", {
      collection: "receipts",
      source: 0,
      q: "-1",
    });
    expect(found.data).toEqual([{ key: 1, label: "PO-1" }]);
  });

  it("fills the lines with the order's items, quantities and prices", async () => {
    const res = await call(root, "getItems", {
      collection: "receipts",
      source: 0,
      sourceKey: po.id,
    });
    expect(res.status, JSON.stringify(res.error)).toBe(200);
    const filled = res.data as Filled;
    expect(
      filled.lines.map((l) => [
        (l.item as { name: string }).name,
        l.quantity,
        Number(l.unit_cost),
        (l.order_line as { id: number }).id,
      ]),
    ).toEqual([
      ["Rebar 16", "100", 20, po.lines[0]],
      ["Cement", "30", 4, po.lines[1]],
    ]);
    // The item as the form shows it: its key and title, no other field.
    expect(Object.keys(filled.lines[0]!.item as object).sort()).toEqual(["id", "name"]);
    expect(filled.match).toEqual([{ field: "order_line", key: "id", foreignKey: "order_line_id" }]);
    expect(filled.document?.field).toBe("order");
    expect(filled.document?.value).toMatchObject({ id: po.id, code: "PO-1" });
  });

  it("gives what is left: posted receipts count, drafts and cancelled ones do not", async () => {
    const first = await receipt(po.id, [
      { item: REBAR, quantity: "60", unit_cost: "20", order_line_id: po.lines[0] },
    ]);
    expect(
      (await call(root, "post", { collection: "receipts", filterByTk: first })).error,
    ).toBeUndefined();
    // A draft takes nothing yet.
    await receipt(po.id, [
      { item: REBAR, quantity: "10", unit_cost: "20", order_line_id: po.lines[0] },
    ]);
    // All the cement, posted, then cancelled: it is left again.
    const cement = await receipt(po.id, [
      { item: CEMENT, quantity: "30", unit_cost: "4", order_line_id: po.lines[1] },
    ]);
    await call(root, "post", { collection: "receipts", filterByTk: cement });
    let filled = (
      await call(root, "getItems", { collection: "receipts", source: 0, sourceKey: po.id })
    ).data as Filled;
    expect(filled.lines.map((l) => [(l.item as { name: string }).name, l.quantity])).toEqual([
      ["Rebar 16", "40"],
    ]);
    await call(root, "cancel", { collection: "receipts", filterByTk: cement });
    filled = (await call(root, "getItems", { collection: "receipts", source: 0, sourceKey: po.id }))
      .data as Filled;
    expect(filled.lines.map((l) => [(l.item as { name: string }).name, l.quantity])).toEqual([
      ["Rebar 16", "40"],
      ["Cement", "30"],
    ]);
  });

  it("refuses a document outside the condition, and a missing one", async () => {
    const draft = await call(root, "getItems", { collection: "receipts", source: 0, sourceKey: 2 });
    expect([draft.status, draft.error?.code]).toEqual([403, "FORBIDDEN"]);
    const none = await call(root, "getItems", { collection: "receipts", source: 0 });
    expect(none.error?.code).toBe("INVALID_INPUT");
    const bad = await call(root, "getItems", { collection: "receipts", source: 4, sourceKey: 1 });
    expect(bad.error?.code).toBe("INVALID_INPUT");
  });

  it("needs the View permission of the source collection", async () => {
    await app.db.getRepository("roles").create({
      values: {
        name: "receiver",
        strategy: { actions: [] },
        resources: [
          {
            dataSourceKey: "main",
            name: "receipts",
            usingActionsConfig: true,
            actions: [{ name: "view" }, { name: "create" }],
          },
        ],
      },
    });
    const user = await app.db
      .getRepository("users")
      .create({ values: { username: "receiver", roles: ["receiver"] } });
    const receiver = await app.agent().login(user as Model, "receiver");
    const list = await call(receiver, "sourceDocuments", { collection: "receipts", source: 0 });
    expect(list.status).toBe(403);
    const get = await call(receiver, "getItems", {
      collection: "receipts",
      source: 0,
      sourceKey: po.id,
    });
    expect(get.status).toBe(403);
  });

  it("gives what is left in the order line's unit when the receipt used another", async () => {
    const saved = await call(root, "saveProfile", {
      collectionName: "receipts",
      title: "receipts",
      transactionType: "RCV-PO",
      config: {
        linesField: "lines",
        statusField: "status",
        statuses: STATUSES,
        postingDateField: "doc_date",
        line: { ...LINE, factor: "factor" },
        getItemsFrom: [{ ...FROM_ORDER, fields: { ...FROM_ORDER.fields, factor: "factor" } }],
      },
    });
    expect(saved.status, JSON.stringify(saved.error)).toBe(200);
    // 10 boxes of 12; 24 pieces received.
    const boxes = await order("PO-4", "approved", [[REBAR, "10", "48"]]);
    await app.db
      .getRepository("order_lines")
      .update({ filterByTk: boxes.lines[0], values: { factor: "12" } });
    const got = await receipt(boxes.id, [
      { item: REBAR, quantity: "24", unit_cost: "4", order_line_id: boxes.lines[0] },
    ]);
    expect(
      (await call(root, "post", { collection: "receipts", filterByTk: got })).error,
    ).toBeUndefined();
    const filled = (
      await call(root, "getItems", { collection: "receipts", source: 0, sourceKey: boxes.id })
    ).data as Filled;
    expect(filled.lines.map((l) => [l.quantity, Number(l.factor)])).toEqual([["8", 12]]);
  });

  it("checks the source's fields when the profile is saved", async () => {
    const save = (source: object) =>
      call(root, "saveProfile", {
        collectionName: "receipts",
        title: "receipts",
        transactionType: "RCV-PO",
        config: {
          linesField: "lines",
          statusField: "status",
          statuses: STATUSES,
          line: LINE,
          getItemsFrom: [source],
        },
      });
    expect((await save({ ...FROM_ORDER, lineLink: "item" })).error?.message).toContain(
      "many-to-one field to order_lines",
    );
    expect(
      (await save({ ...FROM_ORDER, fields: { unit_cost: "price" } })).error?.message,
    ).toContain("must be copied");
    expect((await save({ ...FROM_ORDER, qty: "nope" })).error?.code).toBe("INVALID_INPUT");
  });
});

describe("get items from the warehouse stock", () => {
  it("lists every item with stock, by name, with the quantity left empty", async () => {
    // Main holds 60 rebar (the posted receipt); some sand comes in too.
    const sand = await receipt(3, [{ item: SAND, quantity: "4", unit_cost: "1" }]);
    await call(root, "post", { collection: "receipts", filterByTk: sand });
    const res = await call(root, "getItems", {
      collection: "counts",
      source: 0,
      values: { warehouse: { id: MAIN, name: "Main" } },
    });
    expect(res.status, JSON.stringify(res.error)).toBe(200);
    const filled = res.data as Filled;
    expect(filled.lines.map((l) => [(l.item as { name: string }).name, l.quantity])).toEqual([
      ["Rebar 16", null],
      ["Sand", null],
    ]);
    expect(filled.document).toBeNull();
    // Another warehouse, and none chosen.
    const site = await call(root, "getItems", {
      collection: "counts",
      source: 0,
      values: { warehouse_id: SITE },
    });
    expect((site.data as Filled).lines).toEqual([]);
    const none = await call(root, "getItems", { collection: "counts", source: 0, values: {} });
    expect(none.error?.message).toBe("Choose the warehouse first.");
  });

  it("refuses to post a line left uncounted", async () => {
    const doc = await app.db
      .getRepository("counts")
      .create({ values: { status: "draft", doc_date: "2026-12-06", warehouse_id: MAIN } });
    const id = doc.get("id") as number;
    await app.db
      .getRepository("count_lines")
      .create({ values: { item_id: REBAR, quantity: "58", doc_id: id } });
    await app.db.getRepository("count_lines").create({ values: { item_id: SAND, doc_id: id } });
    const res = await call(root, "post", { collection: "counts", filterByTk: id });
    expect([res.status, res.error?.code, res.error?.details?.line]).toEqual([
      400,
      "COUNT_QTY_MISSING",
      2,
    ]);
    await app.db
      .getRepository("count_lines")
      .update({ filter: { doc_id: id, item_id: SAND }, values: { quantity: "0" } });
    expect(
      (await call(root, "post", { collection: "counts", filterByTk: id })).error,
    ).toBeUndefined();
  });
});
