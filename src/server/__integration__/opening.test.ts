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
  for (const doc of ["openings", "receipts"]) {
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
  for (const name of ["Main", "Site"]) {
    await app.db.getRepository("warehouses").create({ values: { name } });
  }
  for (const [name, type] of [
    ["openings", "OPEN"],
    ["receipts", "RCV-PO"],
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
    expect(saved.status).toBe(200);
  }
});

afterAll(async () => {
  await app?.destroy();
});

type Line = { item: number; quantity: string; unit_cost?: string | null };

async function draft(name: string, warehouse: number, date: string, lines: Line[]) {
  const doc = await app.db.getRepository(name).create({
    values: { status: "draft", warehouse_id: warehouse, doc_date: date },
  });
  const id = doc.get("id") as number;
  for (const { item, ...line } of lines) {
    await app.db
      .getRepository(`${name}_lines`)
      .create({ values: { item_id: item, ...line, doc_id: id } });
  }
  return id;
}

const post = (name: string, id: number) => call(root, "post", { collection: name, filterByTk: id });
const balance = async (item: number, warehouse: number) =>
  (
    await app.db
      .getRepository("mhdInvBalances")
      .findOne({ filter: { item: String(item), warehouse: String(warehouse) } })
  )?.toJSON() as { qty: string; value: string } | undefined;

const MAIN = 1;
const SITE = 2;
const REBAR = 1;
const CEMENT = 2;
const SAND = 3;

describe("Opening balance", () => {
  it("is a flag of receive types, set on the built-in OPEN", async () => {
    const types = (await call(root, "listTypes")).data as Array<{ code: string; opening: boolean }>;
    expect(types.find((t) => t.code === "OPEN")?.opening).toBe(true);
    expect(types.find((t) => t.code === "RCV-PO")?.opening).toBe(false);
    const bad = await call(root, "saveType", {
      code: "OPEN-ISS",
      title: "Wrong",
      action: "issue",
      opening: true,
    });
    expect(bad.error?.code).toBe("INVALID_INPUT");
    expect(bad.error?.message).toContain("Only a receive type");
  });

  it("brings in stock with its cost, as the first move", async () => {
    // Two rates of the same item are two lines, as in ERPNext.
    const id = await draft("openings", MAIN, "2026-11-30", [
      { item: REBAR, quantity: "30", unit_cost: "2400" },
      { item: REBAR, quantity: "10", unit_cost: "2000" },
      { item: CEMENT, quantity: "200", unit_cost: "50" },
    ]);
    const res = await post("openings", id);
    expect(res.error).toBeUndefined();
    expect(await balance(REBAR, MAIN)).toMatchObject({ qty: "40.0000", value: "92000.00" });
    expect(await balance(CEMENT, MAIN)).toMatchObject({ qty: "200.0000", value: "10000.00" });
  });

  it("cannot be entered twice for an item in a warehouse", async () => {
    const id = await draft("openings", MAIN, "2026-11-30", [
      { item: SAND, quantity: "5", unit_cost: "100" },
      { item: REBAR, quantity: "1", unit_cost: "2300" },
    ]);
    const preview = await call(root, "preview", { collection: "openings", filterByTk: id });
    expect(preview.error).toMatchObject({ code: "OPENING_NOT_FIRST", details: { line: 2 } });
    const res = await post("openings", id);
    expect(res.status).toBe(409);
    expect(res.error).toMatchObject({
      code: "OPENING_NOT_FIRST",
      details: { line: 2, item: String(REBAR), warehouse: String(MAIN) },
    });
    // Nothing was written: not even the first line.
    expect(await balance(SAND, MAIN)).toBeUndefined();
    // Another warehouse is a first move.
    const site = await draft("openings", SITE, "2026-11-30", [
      { item: REBAR, quantity: "5", unit_cost: "2300" },
    ]);
    expect((await post("openings", site)).error).toBeUndefined();
  });

  it("comes before any other move", async () => {
    const receipt = await draft("receipts", MAIN, "2026-12-01", [
      { item: SAND, quantity: "5", unit_cost: "90" },
    ]);
    expect((await post("receipts", receipt)).error).toBeUndefined();
    const id = await draft("openings", MAIN, "2026-12-01", [
      { item: SAND, quantity: "5", unit_cost: "100" },
    ]);
    expect((await post("openings", id)).error?.code).toBe("OPENING_NOT_FIRST");
  });

  it("needs a unit cost above zero", async () => {
    for (const unit_cost of ["0", null]) {
      const id = await draft("openings", SITE, "2026-12-01", [
        { item: CEMENT, quantity: "10", unit_cost: "50" },
        { item: SAND, quantity: "3", unit_cost },
      ]);
      const res = await post("openings", id);
      expect(res.error?.code).toBe(unit_cost === null ? "INVALID_INPUT" : "OPENING_COST_MISSING");
      if (unit_cost !== null) expect(res.error?.details).toMatchObject({ line: 2 });
    }
  });

  it("can be posted again after the wrong one is cancelled", async () => {
    const wrong = await draft("openings", SITE, "2026-12-02", [
      { item: CEMENT, quantity: "100", unit_cost: "5" },
    ]);
    expect((await post("openings", wrong)).error).toBeUndefined();
    const cancel = await call(root, "cancel", {
      collection: "openings",
      filterByTk: wrong,
      postingDate: "2026-12-02",
    });
    expect(cancel.error).toBeUndefined();
    const right = await draft("openings", SITE, "2026-12-02", [
      { item: CEMENT, quantity: "100", unit_cost: "50" },
    ]);
    expect((await post("openings", right)).error).toBeUndefined();
    expect(await balance(CEMENT, SITE)).toMatchObject({ qty: "100.0000", value: "5000.00" });
  });

  it("sees an opening another user posted while its own transaction was open", async () => {
    const { ledger } = app.pm.get("@mhd/plugin-inventory") as MhdInventoryServer;
    const opening = (sourceId: string) => ({
      sourceCollection: "race_openings",
      sourceId,
      transactionType: "OPEN",
      postingDate: "2026-12-01",
      lines: [{ lineId: "1", item: "race", warehouse: "w9", qty: "1", unitCost: "5" }],
    });
    const transaction = await app.db.sequelize.transaction();
    try {
      // Its first read: under MySQL's REPEATABLE READ this fixes the snapshot.
      await app.db.getModel("mhdInvTransactionTypes").findOne({ transaction });
      await ledger.post(opening("1"));
      await expect(ledger.postIn(transaction, opening("2"))).rejects.toMatchObject({
        code: "OPENING_NOT_FIRST",
      });
    } finally {
      await transaction.rollback();
    }
  });
});
