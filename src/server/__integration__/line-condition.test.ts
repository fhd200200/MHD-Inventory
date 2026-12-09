import { createMockServer, type MockServer } from "@nocobase/test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import MhdInventoryServer from "../plugin";

// A goods receipt as in a project company: some lines go straight to site (direct) and
// only the stocked ones go into the store, at the receipt's exchange rate.

let app: MockServer;
type Agent = ReturnType<MockServer["agent"]>;
let root: Agent;

async function call(agent: Agent, action: string, values: unknown = {}) {
  const res = await agent.resource("mhdInventory")[action]!({ values });
  const body = res.body as {
    data?: unknown;
    errors?: Array<{ message: string; code?: string }>;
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

const STORE = 1;
const REBAR = 1;
const CONCRETE = 2;

type Move = { lineId: string; item: string; qty: string; unitCost: string; value: string };

const grnProfile = (config: object = {}) => ({
  collectionName: "grns",
  title: "Goods receipts",
  transactionType: "RCV-PO",
  config: {
    linesField: "lines",
    statusField: "status",
    statuses: { draft: "draft", posted: "posted", cancelled: "cancelled" },
    postingDateField: "grn_date",
    line: {
      item: "item",
      warehouse: "doc.warehouse",
      qty: "quantity",
      unitCost: "unit_rate",
      exchangeRate: "doc.fx_rate",
    },
    lineCondition: { field: "stock_mode", values: ["stocked"] },
    ...config,
  },
});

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
  await collection("grns", [
    field("status", "string"),
    field("grn_date", "dateOnly"),
    field("fx_rate", "decimal", { precision: 20, scale: 6 }),
    m2o("warehouse", "warehouses"),
  ]);
  await collection("grn_lines", [
    m2o("item", "items"),
    m2o("grn", "grns"),
    field("quantity", "decimal", { precision: 20, scale: 4 }),
    field("unit_rate", "decimal", { precision: 20, scale: 4 }),
    field("stock_mode", "string"),
  ]);
  await app.db.getRepository("collections.fields", "grns").create({
    values: {
      name: "lines",
      type: "hasMany",
      target: "grn_lines",
      foreignKey: "grn_id",
      interface: "o2m",
    },
    context: {},
  });
  root = await app.agent().login(1, "root");
  for (const name of ["Rebar 16", "Ready-mix concrete"]) {
    await app.db.getRepository("items").create({ values: { name } });
  }
  await app.db.getRepository("warehouses").create({ values: { name: "Site store" } });
  const saved = await call(root, "saveProfile", grnProfile());
  expect(saved.status, JSON.stringify(saved.error)).toBe(200);
});

afterAll(async () => {
  await app?.destroy();
});

type Line = { item: number; quantity: string; unit_rate: string; stock_mode: string };

async function grn(lines: Line[], fxRate: string | null = "1") {
  const record = await app.db.getRepository("grns").create({
    values: { status: "draft", grn_date: "2026-12-01", fx_rate: fxRate, warehouse_id: STORE },
  });
  const id = record.get("id") as number;
  const ids: string[] = [];
  for (const { item, ...line } of lines) {
    const row = await app.db
      .getRepository("grn_lines")
      .create({ values: { item_id: item, ...line, grn_id: id } });
    ids.push(String(row.get("id")));
  }
  return { id, lines: ids };
}

const status = async (id: number) =>
  (await app.db.getRepository("grns").findOne({ filterByTk: id }))?.get("status");

describe("Line condition and exchange rate", () => {
  it("moves only the stocked lines, at the unit cost in base currency", async () => {
    const doc = await grn(
      [
        { item: CONCRETE, quantity: "180", unit_rate: "230", stock_mode: "direct" },
        { item: REBAR, quantity: "10", unit_rate: "544.5", stock_mode: "stocked" },
      ],
      "3.6725",
    );
    const preview = await call(root, "preview", { collection: "grns", filterByTk: doc.id });
    expect(preview.error).toBeUndefined();
    expect((preview.data as { moves: Move[] }).moves).toHaveLength(1);

    const res = await call(root, "post", { collection: "grns", filterByTk: doc.id });
    expect(res.error).toBeUndefined();
    const moves = (res.data as { moves: Move[] }).moves;
    expect(moves).toHaveLength(1);
    // 544.5 × 3.6725 = 1,999.67625 per tonne in base currency; the value is rounded to
    // the cent and the move's unit cost is its value per unit.
    expect(moves[0]).toMatchObject({
      lineId: doc.lines[1],
      item: String(REBAR),
      qty: "10.0000",
      unitCost: "1999.676000",
      value: "19996.76",
    });
    expect(await status(doc.id)).toBe("posted");
  });

  it("posts a document whose lines all go direct, with no moves, and cancels it", async () => {
    const doc = await grn([
      { item: CONCRETE, quantity: "600", unit_rate: "265", stock_mode: "direct" },
    ]);
    const posted = await call(root, "post", { collection: "grns", filterByTk: doc.id });
    expect(posted.error).toBeUndefined();
    expect((posted.data as { moves: Move[] }).moves).toEqual([]);
    expect(await status(doc.id)).toBe("posted");

    const cancelled = await call(root, "cancel", { collection: "grns", filterByTk: doc.id });
    expect(cancelled.error).toBeUndefined();
    expect(await status(doc.id)).toBe("cancelled");
  });

  it("still refuses a document with no lines", async () => {
    const doc = await grn([]);
    const res = await call(root, "post", { collection: "grns", filterByTk: doc.id });
    expect(res.error?.message).toBe("The document has no lines.");
    expect(await status(doc.id)).toBe("draft");
  });

  it("refuses a stocked line without an exchange rate, rather than post it in the wrong currency", async () => {
    const doc = await grn(
      [{ item: REBAR, quantity: "1", unit_rate: "2480", stock_mode: "stocked" }],
      null,
    );
    const res = await call(root, "post", { collection: "grns", filterByTk: doc.id });
    expect(res.status).toBe(400);
    expect(res.error?.message).toMatch(/unit cost/);
    expect(await status(doc.id)).toBe("draft");
  });

  it("shows no available stock for a line that goes direct", async () => {
    const res = await call(root, "available", {
      collection: "grns",
      values: {
        status: "draft",
        fx_rate: "1",
        warehouse: { id: STORE },
        lines: [
          { item: { id: CONCRETE }, quantity: "50", unit_rate: "230", stock_mode: "direct" },
          { item: { id: REBAR }, quantity: "5", unit_rate: "2480", stock_mode: "stocked" },
        ],
      },
    });
    expect(res.error).toBeUndefined();
    const lines = (res.data as { lines: Array<{ index: number; available: string | null }> }).lines;
    expect(lines[0]).toMatchObject({ index: 0, available: null, short: false });
    expect(lines[1]).toMatchObject({ index: 1, short: false });
    expect(lines[1]?.available).not.toBeNull();
  });

  it("refuses a line condition or an exchange rate on a field that does not exist", async () => {
    const badCondition = await call(
      root,
      "saveProfile",
      grnProfile({ lineCondition: { field: "kind", values: ["stocked"] } }),
    );
    expect(badCondition.status).toBe(400);
    expect(badCondition.error?.message).toBe("Line condition: grn_lines has no field kind.");

    const badRate = await call(
      root,
      "saveProfile",
      grnProfile({
        line: {
          item: "item",
          warehouse: "doc.warehouse",
          qty: "quantity",
          unitCost: "unit_rate",
          exchangeRate: "doc.rate",
        },
      }),
    );
    expect(badRate.status).toBe(400);
    expect(badRate.error?.message).toBe("Exchange rate: grns has no field rate.");

    const noValues = await call(
      root,
      "saveProfile",
      grnProfile({ lineCondition: { field: "stock_mode", values: [] } }),
    );
    expect(noValues.status).toBe(400);
  });
});
