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

async function collection(name: string, fields: object[]) {
  await app.db.getRepository("collections").create({ values: { name, fields }, context: {} });
}

async function docs(name: string, lineFields: object[]) {
  await collection(name, [
    field("status", "string"),
    field("doc_date", "dateOnly"),
    m2o("warehouse", "warehouses"),
  ]);
  await collection(`${name}_lines`, [
    m2o("item", "items"),
    m2o("doc", name),
    qty("quantity"),
    field("unit_cost", "decimal", { precision: 20, scale: 6 }),
    ...lineFields,
  ]);
  await app.db.getRepository("collections.fields", name).create({
    values: { name: "lines", type: "hasMany", target: `${name}_lines`, foreignKey: "doc_id" },
    context: {},
  });
}

const MAIN = 1;
const REBAR = 1;
const CEMENT = 2;
const STATUSES = { draft: "draft", posted: "posted", cancelled: "cancelled" };

async function makeDoc(name: string, lines: object[]) {
  const record = await app.db
    .getRepository(name)
    .create({ values: { status: "draft", doc_date: "2026-12-05", warehouse_id: MAIN } });
  const id = record.get("id") as number;
  const ids: number[] = [];
  for (const line of lines) {
    const row = await app.db
      .getRepository(`${name}_lines`)
      .create({ values: { ...line, doc_id: id } });
    ids.push(row.get("id") as number);
  }
  return { id, lines: ids };
}

async function post(name: string, id: number) {
  return call(root, "post", { collection: name, filterByTk: id });
}

async function posted(name: string, id: number) {
  const res = await post(name, id);
  expect(res.status, JSON.stringify(res.error)).toBe(200);
  return res.data as { moves: Array<{ qty: string; value: string; variance: string }> };
}

async function stock(item: number) {
  const res = await call(root, "balances", { item, warehouse: MAIN });
  const rows = (res.data as { items?: Array<{ qty: string; value: string }> }).items ?? [];
  return rows.map((r) => [Number(r.qty), Number(r.value)])[0] ?? [0, 0];
}

const line = (extra: object = {}) => ({
  item: "item",
  warehouse: "doc.warehouse",
  qty: "quantity",
  unitCost: "unit_cost",
  ...extra,
});

async function profile(collectionName: string, transactionType: string, extra: object = {}) {
  return call(root, "saveProfile", {
    collectionName,
    title: collectionName,
    transactionType,
    config: {
      linesField: "lines",
      statusField: "status",
      statuses: STATUSES,
      postingDateField: "doc_date",
      line: line(),
      ...extra,
    },
  });
}

let r1: { id: number; lines: number[] };
let r2: { id: number; lines: number[] };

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
  await docs("receipts", []);
  await docs("issues", []);
  await docs("supplier_returns", [m2o("receipt_line", "receipts_lines")]);
  await docs("site_returns", [m2o("issue_line", "issues_lines")]);
  root = await app.agent().login(1, "root");
  for (const name of ["Rebar", "Cement"]) {
    await app.db.getRepository("items").create({ values: { name } });
  }
  await app.db.getRepository("warehouses").create({ values: { name: "Main" } });
  await call(root, "saveType", { code: "RET-SUP", title: "Return to supplier", action: "issue" });
  for (const [name, type, extra] of [
    ["receipts", "RCV-PO", {}],
    ["issues", "ISS-PRJ", {}],
    ["supplier_returns", "RET-SUP", { returnOf: { lineLink: "receipt_line" } }],
    ["site_returns", "RCV-SITE", { returnOf: { lineLink: "issue_line" } }],
  ] as const) {
    const saved = await profile(name, type, extra);
    expect(saved.status, JSON.stringify(saved.error)).toBe(200);
  }
  r1 = await makeDoc("receipts", [
    { item_id: REBAR, quantity: "10", unit_cost: "5" },
    { item_id: CEMENT, quantity: "10", unit_cost: "2" },
  ]);
  await posted("receipts", r1.id);
  r2 = await makeDoc("receipts", [{ item_id: REBAR, quantity: "10", unit_cost: "8" }]);
  await posted("receipts", r2.id);
});

afterAll(async () => {
  await app?.destroy();
});

describe("profile", () => {
  it("refuses a return of the wrong kind of document, or not a return", async () => {
    // An issue returns a receipt, not an issue.
    const wrong = await profile("supplier_returns", "RET-SUP", {
      returnOf: { lineLink: "doc" },
    });
    expect(wrong.error?.message).toMatch(/Return against/);
    const transfer = await profile("site_returns", "TRF", {
      line: line({ toWarehouse: "doc.warehouse" }),
      returnOf: { lineLink: "issue_line" },
    });
    expect(transfer.error?.message).toMatch(/only an issue or a receipt/);
  });
});

describe("return to the supplier", () => {
  let ret: { id: number; lines: number[] };

  it("goes out at the receipt's cost, not the average", async () => {
    expect(await stock(REBAR)).toEqual([20, 130]);
    ret = await makeDoc("supplier_returns", [
      { item_id: REBAR, quantity: "4", receipt_line_id: r1.lines[0] },
    ]);
    const preview = await call(root, "preview", {
      collection: "supplier_returns",
      filterByTk: ret.id,
      postingDate: "2026-12-05",
    });
    expect((preview.data as { moves: Array<{ value: string }> }).moves[0]!.value).toBe("-20.00");
    const result = await posted("supplier_returns", ret.id);
    expect(result.moves[0]).toMatchObject({ qty: "-4.0000", value: "-20.00" });
    expect(await stock(REBAR)).toEqual([16, 110]);
  });

  it("takes at most what is left of the line, across documents and within one", async () => {
    const more = await makeDoc("supplier_returns", [
      { item_id: REBAR, quantity: "7", receipt_line_id: r1.lines[0] },
    ]);
    const refused = await post("supplier_returns", more.id);
    expect(refused.error?.code).toBe("RETURN_QTY_EXCEEDED");
    expect(refused.error?.details).toMatchObject({ line: 1, left: "6.0000" });
    const split = await makeDoc("supplier_returns", [
      { item_id: REBAR, quantity: "4", receipt_line_id: r1.lines[0] },
      { item_id: REBAR, quantity: "3", receipt_line_id: r1.lines[0] },
    ]);
    expect((await post("supplier_returns", split.id)).error).toMatchObject({
      code: "RETURN_QTY_EXCEEDED",
      details: { line: 2, left: "2.0000" },
    });
  });

  it("refuses a line without its link, or of another item", async () => {
    const unlinked = await makeDoc("supplier_returns", [{ item_id: REBAR, quantity: "1" }]);
    expect((await post("supplier_returns", unlinked.id)).error?.code).toBe("RETURN_LINK_MISSING");
    const other = await makeDoc("supplier_returns", [
      { item_id: CEMENT, quantity: "1", receipt_line_id: r1.lines[0] },
    ]);
    expect((await post("supplier_returns", other.id)).error?.code).toBe("RETURN_ITEM_MISMATCH");
  });

  it("keeps the receipt from being cancelled until its returns are", async () => {
    const refused = await call(root, "cancel", {
      collection: "receipts",
      filterByTk: r1.id,
      postingDate: "2026-12-05",
    });
    expect(refused.error?.code).toBe("HAS_RETURNS");
    const undone = await call(root, "cancel", {
      collection: "supplier_returns",
      filterByTk: ret.id,
      postingDate: "2026-12-05",
    });
    expect(undone.status, JSON.stringify(undone.error)).toBe(200);
    expect(await stock(REBAR)).toEqual([20, 130]);
  });

  it("refuses a return of a cancelled receipt", async () => {
    const r3 = await makeDoc("receipts", [{ item_id: CEMENT, quantity: "5", unit_cost: "3" }]);
    await posted("receipts", r3.id);
    const cancelled = await call(root, "cancel", {
      collection: "receipts",
      filterByTk: r3.id,
      postingDate: "2026-12-05",
    });
    expect(cancelled.status, JSON.stringify(cancelled.error)).toBe(200);
    const late = await makeDoc("supplier_returns", [
      { item_id: CEMENT, quantity: "1", receipt_line_id: r3.lines[0] },
    ]);
    expect((await post("supplier_returns", late.id)).error?.code).toBe("RETURN_NOT_POSTED");
  });
});

describe("return from a site", () => {
  it("comes back at the issue's cost", async () => {
    const issue = await makeDoc("issues", [{ item_id: REBAR, quantity: "10" }]);
    await posted("issues", issue.id);
    expect(await stock(REBAR)).toEqual([10, 65]);
    // A cheaper receipt moves the average after the issue.
    const r4 = await makeDoc("receipts", [{ item_id: REBAR, quantity: "10", unit_cost: "1" }]);
    await posted("receipts", r4.id);
    const back = await makeDoc("site_returns", [
      { item_id: REBAR, quantity: "2", issue_line_id: issue.lines[0] },
    ]);
    const result = await posted("site_returns", back.id);
    expect(result.moves[0]).toMatchObject({ qty: "2.0000", value: "13.00" });
    expect(await stock(REBAR)).toEqual([22, 88]);
  });
});
