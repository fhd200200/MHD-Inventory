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

async function collection(name: string, fields: object[]) {
  await app.db.getRepository("collections").create({ values: { name, fields }, context: {} });
}

const MAIN = 1;
const REBAR = 1;
const CEMENT = 2;
const SAND = 3;

type Line = { item: number; quantity: string; unit_cost?: string };

async function makeDoc(name: string, date: string, lines: Line[]) {
  const record = await app.db
    .getRepository(name)
    .create({ values: { status: "draft", warehouse_id: MAIN, doc_date: date } });
  const id = record.get("id") as number;
  for (const { item, ...line } of lines) {
    await app.db
      .getRepository(`${name}_lines`)
      .create({ values: { item_id: item, ...line, doc_id: id } });
  }
  return id;
}

async function post(name: string, id: number) {
  return call(root, "post", { collection: name, filterByTk: id });
}

async function stock(item: number) {
  const res = await call(root, "balances", { item, warehouse: MAIN });
  const rows = (res.data as { items?: Array<{ qty: string; value: string }> }).items ?? [];
  return rows.map((r) => [Number(r.qty), Number(r.value)])[0] ?? [0, 0];
}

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
  for (const doc of ["receipts", "counts"]) {
    await collection(doc, [
      field("status", "string"),
      field("doc_date", "dateOnly"),
      m2o("warehouse", "warehouses"),
    ]);
    await collection(`${doc}_lines`, [
      m2o("item", "items"),
      m2o("doc", doc),
      field("quantity", "decimal", { precision: 20, scale: 4 }),
      field("unit_cost", "decimal", { precision: 20, scale: 6 }),
      field("line_value", "decimal", { precision: 20, scale: 2 }),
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
  root = await app.agent().login(1, "root");
  for (const name of ["Rebar 16", "Cement", "Sand"]) {
    await app.db.getRepository("items").create({ values: { name } });
  }
  await app.db.getRepository("warehouses").create({ values: { name: "Main" } });
  await call(root, "saveSettings", {
    itemsCollection: "items",
    warehousesCollection: "warehouses",
  });
  for (const [name, type] of [
    ["receipts", "RCV-PO"],
    ["counts", "CNT"],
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
        ...(name === "counts" ? { writeBack: { value: "line_value" } } : {}),
      },
    });
    expect(saved.status, JSON.stringify(saved.error)).toBe(200);
  }
  const receipt = await makeDoc("receipts", "2026-12-01", [
    { item: REBAR, quantity: "10", unit_cost: "100" },
    { item: CEMENT, quantity: "50", unit_cost: "5" },
  ]);
  expect((await post("receipts", receipt)).error).toBeUndefined();
});

afterAll(async () => {
  await app?.destroy();
});

describe("physical inventory", () => {
  it("is a built-in transaction type on the count action", async () => {
    const type = await app.db.getRepository("mhdInvTransactionTypes").findOne({
      filter: { code: "CNT" },
    });
    expect(type?.get("action")).toBe("count");
  });

  let count: number;

  it("shows the stock on the books and the difference beside each counted line", async () => {
    count = await makeDoc("counts", "2026-12-05", [
      { item: REBAR, quantity: "7" },
      { item: CEMENT, quantity: "50" },
    ]);
    const res = await call(root, "available", { collection: "counts", filterByTk: count });
    expect(res.status, JSON.stringify(res.error)).toBe(200);
    expect((res.data as { lines: unknown[] }).lines).toMatchObject([
      { available: "10.0000", difference: "-3.0000", short: false },
      { available: "50.0000", difference: "0.0000", short: false },
    ]);
  });

  it("posts only the differences, at the average cost", async () => {
    const preview = await call(root, "preview", { collection: "counts", filterByTk: count });
    expect((preview.data as { moves: unknown[] }).moves).toMatchObject([
      { qty: "-3.0000", value: "-300.00" },
    ]);
    const res = await post("counts", count);
    expect(res.status, JSON.stringify(res.error)).toBe(200);
    expect(await stock(REBAR)).toEqual([7, 700]);
    expect(await stock(CEMENT)).toEqual([50, 250]);
    const doc = await app.db.getRepository("counts").findOne({ filterByTk: count });
    expect(doc?.get("status")).toBe("posted");
    // The line with a difference gets its value; the matching line moved nothing.
    const lines = await app.db
      .getRepository("counts_lines")
      .find({ filter: { doc_id: count }, sort: ["id"] });
    expect(lines.map((l: { get: (k: string) => unknown }) => l.get("line_value"))).toEqual([
      "300.00",
      null,
    ]);
  });

  it("brings found stock in at the average, and needs a cost where there is none", async () => {
    const more = await makeDoc("counts", "2026-12-06", [
      { item: REBAR, quantity: "9" },
      { item: SAND, quantity: "4" },
    ]);
    const refused = await post("counts", more);
    expect([refused.status, refused.error?.code]).toEqual([400, "COUNT_COST_MISSING"]);
    expect(refused.error?.details).toMatchObject({ line: 2, itemLabel: "Sand" });
    await app.db
      .getRepository("counts_lines")
      .update({ filter: { doc_id: more, item_id: SAND }, values: { unit_cost: "20" } });
    const res = await post("counts", more);
    expect(res.status, JSON.stringify(res.error)).toBe(200);
    expect(await stock(REBAR)).toEqual([9, 900]);
    expect(await stock(SAND)).toEqual([4, 80]);
  });

  it("refuses the same item counted twice in a warehouse", async () => {
    const twice = await makeDoc("counts", "2026-12-07", [
      { item: CEMENT, quantity: "40" },
      { item: CEMENT, quantity: "45" },
    ]);
    const res = await post("counts", twice);
    expect([res.status, res.error?.code]).toEqual([400, "INVALID_INPUT"]);
    expect(await stock(CEMENT)).toEqual([50, 250]);
  });

  it("is reversed by Cancel posting", async () => {
    const res = await call(root, "cancel", {
      collection: "counts",
      filterByTk: count,
      postingDate: "2026-12-08",
    });
    expect(res.status, JSON.stringify(res.error)).toBe(200);
    expect(await stock(REBAR)).toEqual([12, 1200]);
  });

  it("counts in the movement summary: a shortage out, found stock in", async () => {
    const res = await call(root, "movementSummary", {
      fromDate: "2026-12-05",
      toDate: "2026-12-07",
      item: String(REBAR),
    });
    const rows = (res.data as { items: Array<{ in: { qty: string }; out: { qty: string } }> })
      .items;
    expect(rows.map((r) => [Number(r.in.qty), Number(r.out.qty)])).toEqual([[2, 3]]);
  });
});
