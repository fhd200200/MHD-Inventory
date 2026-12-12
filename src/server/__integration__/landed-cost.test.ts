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
const money = (name: string) => field(name, "decimal", { precision: 20, scale: 2 });

async function collection(name: string, fields: object[], extra: object = {}) {
  await app.db
    .getRepository("collections")
    .create({ values: { name, fields, ...extra }, context: {} });
}

async function hasMany(owner: string, target: string) {
  await app.db.getRepository("collections.fields", owner).create({
    values: { name: "lines", type: "hasMany", target, foreignKey: "doc_id", interface: "o2m" },
    context: {},
  });
}

const MAIN = 1;
const SITE = 2;
const REBAR = 1;
const CEMENT = 2;
const STATUSES = { draft: "draft", posted: "posted", cancelled: "cancelled" };

async function makeDoc(name: string, values: object, lines: object[]) {
  const record = await app.db
    .getRepository(name)
    .create({ values: { status: "draft", doc_date: "2026-12-05", ...values } });
  const id = record.get("id") as number;
  for (const line of lines) {
    await app.db.getRepository(`${name}_lines`).create({ values: { ...line, doc_id: id } });
  }
  return id;
}

async function post(name: string, id: number) {
  const res = await call(root, "post", { collection: name, filterByTk: id });
  expect(res.status, JSON.stringify(res.error)).toBe(200);
  return res.data as { moves: Array<{ qty: string; value: string; variance: string }> };
}

async function stock(item: number, warehouse = MAIN) {
  const res = await call(root, "balances", { item, warehouse });
  const rows = (res.data as { items?: Array<{ qty: string; value: string }> }).items ?? [];
  return rows.map((r) => [Number(r.qty), Number(r.value)])[0] ?? [0, 0];
}

async function receipt(warehouse: number, lines: Array<[number, string, string]>) {
  const id = await makeDoc(
    "receipts",
    { warehouse_id: warehouse },
    lines.map(([item, quantity, unit_cost]) => ({ item_id: item, quantity, unit_cost })),
  );
  await post("receipts", id);
  return id;
}

const FROM_RECEIPT = {
  from: "document",
  title: "Receipt",
  collection: "receipts",
  linesField: "lines",
  condition: { status: "posted" },
  lineLink: "receipt_line",
  qty: "quantity",
  fields: { item: "item", warehouse: "doc.warehouse", unit_cost: "unit_cost" },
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
  await collection("warehouses", [field("name", "string")], { titleField: "name" });
  await collection("receipts", [
    field("status", "string"),
    field("doc_date", "dateOnly"),
    m2o("warehouse", "warehouses"),
  ]);
  await collection("receipts_lines", [
    m2o("item", "items"),
    m2o("doc", "receipts"),
    qty("quantity"),
    field("unit_cost", "decimal", { precision: 20, scale: 6 }),
  ]);
  await hasMany("receipts", "receipts_lines");
  await collection("issues", [
    field("status", "string"),
    field("doc_date", "dateOnly"),
    m2o("warehouse", "warehouses"),
  ]);
  await collection("issues_lines", [m2o("item", "items"), m2o("doc", "issues"), qty("quantity")]);
  await hasMany("issues", "issues_lines");
  await collection("charges", [
    field("status", "string"),
    field("doc_date", "dateOnly"),
    money("total"),
    field("allocation", "string"),
    money("stock_value"),
  ]);
  await collection("charges_lines", [
    m2o("item", "items"),
    m2o("warehouse", "warehouses"),
    m2o("doc", "charges"),
    m2o("receipt_line", "receipts_lines"),
    qty("quantity"),
    field("unit_cost", "decimal", { precision: 20, scale: 6 }),
    money("amount"),
    money("value"),
  ]);
  await hasMany("charges", "charges_lines");
  await collection("revaluations", [field("status", "string"), field("doc_date", "dateOnly")]);
  await collection("revaluations_lines", [
    m2o("item", "items"),
    m2o("warehouse", "warehouses"),
    m2o("doc", "revaluations"),
    money("amount"),
  ]);
  await hasMany("revaluations", "revaluations_lines");

  root = await app.agent().login(1, "root");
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
  const base = {
    linesField: "lines",
    statusField: "status",
    statuses: STATUSES,
    postingDateField: "doc_date",
  };
  const profiles = [
    {
      collectionName: "receipts",
      transactionType: "RCV-PO",
      config: {
        ...base,
        line: { item: "item", warehouse: "doc.warehouse", qty: "quantity", unitCost: "unit_cost" },
      },
    },
    {
      collectionName: "issues",
      transactionType: "ISS-PRJ",
      config: { ...base, line: { item: "item", warehouse: "doc.warehouse", qty: "quantity" } },
    },
    {
      collectionName: "charges",
      transactionType: "LC",
      config: {
        ...base,
        line: {
          item: "item",
          warehouse: "warehouse",
          qty: "quantity",
          unitCost: "unit_cost",
          amount: "amount",
        },
        landedCost: { total: "doc.total", allocation: "quantity", allocationField: "allocation" },
        writeBack: { value: "value", documentValue: "stock_value" },
        getItemsFrom: [FROM_RECEIPT],
      },
    },
    {
      collectionName: "revaluations",
      transactionType: "REV",
      config: { ...base, line: { item: "item", warehouse: "warehouse", amount: "amount" } },
    },
  ];
  for (const profile of profiles) {
    const saved = await call(root, "saveProfile", { title: profile.collectionName, ...profile });
    expect(saved.status, JSON.stringify(saved.error)).toBe(200);
  }
});

afterAll(async () => {
  await app?.destroy();
});

describe("built-in types", () => {
  it("has the landed cost and revaluation types", async () => {
    const res = await call(root, "listTypes");
    const types = res.data as Array<{ code: string; action: string; builtIn: boolean }>;
    expect(types.find((t) => t.code === "LC")).toMatchObject({
      action: "landedCost",
      builtIn: true,
    });
    expect(types.find((t) => t.code === "REV")).toMatchObject({ action: "revalue", builtIn: true });
  });
});

describe("landed cost", () => {
  let r1: number;

  it("gets the whole lines of several receipts, with their warehouse", async () => {
    r1 = await receipt(MAIN, [
      [REBAR, "10", "5"],
      [CEMENT, "30", "10"],
    ]);
    await receipt(SITE, [[REBAR, "20", "6"]]);
    // A landed cost takes nothing from the receipt: a second one gets it whole too.
    for (const key of [r1, r1]) {
      const res = await call(root, "getItems", {
        collection: "charges",
        source: 0,
        sourceKey: key,
      });
      expect(res.status, JSON.stringify(res.error)).toBe(200);
      const lines = (res.data as { lines: Array<Record<string, unknown>> }).lines;
      expect(
        lines.map((l) => [
          (l.item as { id: number }).id,
          (l.warehouse as { id: number }).id,
          l.quantity,
        ]),
      ).toEqual([
        [REBAR, MAIN, "10"],
        [CEMENT, MAIN, "30"],
      ]);
    }
  });

  it("is saved as a form saves it, linked to the posted receipt's lines", async () => {
    // A form sends the link as the record and asks to save it with the line: the posted
    // receipt line is saved unchanged, which its lock lets through.
    const [line] = await app.db.getRepository("receipts_lines").find({ filter: { doc_id: r1 } });
    const doc = await app.db.getRepository("charges").create({
      values: {
        status: "draft",
        lines: [
          {
            item: { id: REBAR },
            warehouse: { id: MAIN },
            receipt_line: { id: line!.get("id") },
            quantity: "10",
          },
        ],
      },
      updateAssociationValues: ["lines", "lines.receipt_line"],
    });
    expect(doc.get("id")).toBeTruthy();
    // Changing the posted line itself is still refused.
    await expect(
      app.db.getRepository("charges").create({
        values: {
          status: "draft",
          lines: [{ item_id: REBAR, receipt_line: { id: line!.get("id"), quantity: "1" } }],
        },
        updateAssociationValues: ["lines", "lines.receipt_line"],
      }),
    ).rejects.toMatchObject({ code: "DOCUMENT_POSTED" });
    await app.db.getRepository("charges").destroy({ filterByTk: doc.get("id") as number });
  });

  it("spreads the charges by quantity, writes the shares and posts them to stock", async () => {
    const id = await makeDoc("charges", { total: "120", allocation: "quantity" }, [
      { item_id: REBAR, warehouse_id: MAIN, quantity: "10", unit_cost: "5" },
      { item_id: CEMENT, warehouse_id: MAIN, quantity: "30", unit_cost: "10" },
      { item_id: REBAR, warehouse_id: SITE, quantity: "20", unit_cost: "6" },
    ]);
    const preview = await call(root, "preview", { collection: "charges", filterByTk: id });
    expect(preview.status, JSON.stringify(preview.error)).toBe(200);
    const shown = (preview.data as { moves: Array<{ qty: string; value: string }> }).moves;
    expect(shown.map((m) => [Number(m.qty), Number(m.value)])).toEqual([
      [0, 20],
      [0, 60],
      [0, 40],
    ]);
    await post("charges", id);
    expect(await stock(REBAR)).toEqual([10, 70]);
    expect(await stock(CEMENT)).toEqual([30, 360]);
    expect(await stock(REBAR, SITE)).toEqual([20, 160]);
    const lines = await app.db
      .getRepository("charges_lines")
      .find({ filter: { doc_id: id }, sort: ["id"] });
    expect(lines.map((l: Model) => [Number(l.get("amount")), Number(l.get("value"))])).toEqual([
      [20, 20],
      [60, 60],
      [40, 40],
    ]);
    const doc = await app.db.getRepository("charges").findOne({ filterByTk: id });
    expect(Number(doc!.get("stock_value"))).toBe(120);
  });

  it("spreads by value, and keeps the share of issued goods off the stock", async () => {
    const issue = await makeDoc("issues", { warehouse_id: MAIN }, [
      { item_id: REBAR, quantity: "5" },
    ]);
    await post("issues", issue);
    expect(await stock(REBAR)).toEqual([5, 35]);
    const id = await makeDoc("charges", { total: "35", allocation: "value" }, [
      { item_id: REBAR, warehouse_id: MAIN, quantity: "10", unit_cost: "5" },
      { item_id: CEMENT, warehouse_id: MAIN, quantity: "30", unit_cost: "10" },
    ]);
    // 50 and 300 of value: 5 and 30; half the rebar is gone, so 2.50 of it is variance.
    const result = await post("charges", id);
    expect(result.moves.map((m) => [Number(m.value), Number(m.variance)])).toEqual([
      [2.5, 2.5],
      [30, 0],
    ]);
    expect(await stock(REBAR)).toEqual([5, 37.5]);
    expect(await stock(CEMENT)).toEqual([30, 390]);
  });

  it("refuses a post whose charges changed after the preview, even off the stock", async () => {
    // No cement left in Site: the whole charge is variance, and the stock value stays 0.
    const id = await makeDoc("charges", { total: "100", allocation: "quantity" }, [
      { item_id: CEMENT, warehouse_id: SITE, quantity: "30", unit_cost: "10" },
    ]);
    const preview = async () => {
      const res = await call(root, "preview", { collection: "charges", filterByTk: id });
      expect(res.status, JSON.stringify(res.error)).toBe(200);
      return res.data as { planKey: string; moves: Array<{ value: string; variance: string }> };
    };
    const seen = await preview();
    expect(seen.moves.map((m) => [Number(m.value), Number(m.variance)])).toEqual([[0, 100]]);
    await app.db.getRepository("charges").update({ filterByTk: id, values: { total: "200" } });
    const stale = await call(root, "post", {
      collection: "charges",
      filterByTk: id,
      planKey: seen.planKey,
    });
    expect([stale.status, stale.error?.code]).toEqual([409, "PLAN_CHANGED"]);
    const fresh = await preview();
    expect(fresh.moves.map((m) => [Number(m.value), Number(m.variance)])).toEqual([[0, 200]]);
    const ok = await call(root, "post", {
      collection: "charges",
      filterByTk: id,
      planKey: fresh.planKey,
    });
    expect(ok.status, JSON.stringify(ok.error)).toBe(200);
    expect(await stock(CEMENT, SITE)).toEqual([0, 0]);
  });

  it("takes amounts entered by hand, which must add up to the total", async () => {
    const id = await makeDoc("charges", { total: "10", allocation: "manual" }, [
      { item_id: CEMENT, warehouse_id: MAIN, quantity: "30", unit_cost: "10", amount: "4" },
    ]);
    const refused = await call(root, "post", { collection: "charges", filterByTk: id });
    expect(refused.error?.code).toBe("CHARGES_MISMATCH");
    await app.db.getRepository("charges").update({ filterByTk: id, values: { total: "4" } });
    await post("charges", id);
    expect(await stock(CEMENT)).toEqual([30, 394]);
  });

  it("is cancelled at its value", async () => {
    const id = await makeDoc("charges", { total: "6", allocation: "quantity" }, [
      { item_id: CEMENT, warehouse_id: MAIN, quantity: "30", unit_cost: "10" },
    ]);
    await post("charges", id);
    expect(await stock(CEMENT)).toEqual([30, 400]);
    const res = await call(root, "cancel", { collection: "charges", filterByTk: id });
    expect(res.status, JSON.stringify(res.error)).toBe(200);
    expect(await stock(CEMENT)).toEqual([30, 394]);
  });

  it("refuses an unknown allocation and a profile without the amount", async () => {
    const id = await makeDoc("charges", { total: "6", allocation: "weight" }, [
      { item_id: CEMENT, warehouse_id: MAIN, quantity: "30", unit_cost: "10" },
    ]);
    const res = await call(root, "post", { collection: "charges", filterByTk: id });
    expect(res.error?.code).toBe("INVALID_INPUT");
    const saved = await call(root, "saveProfile", {
      collectionName: "charges",
      title: "charges",
      transactionType: "LC",
      config: {
        linesField: "lines",
        statusField: "status",
        statuses: STATUSES,
        line: { item: "item", warehouse: "warehouse", qty: "quantity" },
      },
    });
    expect(saved.error?.message).toMatch(/amount/);
  });
});

describe("revaluation", () => {
  it("changes the stock value by the line's amount", async () => {
    const id = await makeDoc("revaluations", {}, [
      { item_id: REBAR, warehouse_id: SITE, amount: "-40" },
    ]);
    const result = await post("revaluations", id);
    expect(Number(result.moves[0]!.qty)).toBe(0);
    expect(await stock(REBAR, SITE)).toEqual([20, 120]);
  });

  it("refuses an item with no stock", async () => {
    const id = await makeDoc("revaluations", {}, [
      { item_id: CEMENT, warehouse_id: SITE, amount: "10" },
    ]);
    const res = await call(root, "post", { collection: "revaluations", filterByTk: id });
    expect(res.error?.code).toBe("NO_STOCK");
  });
});
