import type { Model } from "@nocobase/database";
import { createMockServer, type MockServer } from "@nocobase/test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import MhdInventoryServer from "../plugin";
import { REORDER_LEVELS, REORDER_SUGGESTIONS } from "../reorder";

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

async function collection(name: string, fields: object[], extra: object = {}) {
  await app.db
    .getRepository("collections")
    .create({ values: { name, fields, ...extra }, context: {} });
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const REBAR = 1;
const CEMENT = 2;
const MAIN = 1;
const SITE = 2;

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
      "workflow",
      [MhdInventoryServer, { name: "@mhd/plugin-inventory" }],
    ],
  });
  await collection("items", [field("name", "string")], { titleField: "name" });
  await collection("warehouses", [field("name", "string")], { titleField: "name" });
  for (const doc of ["receipts", "issues"]) {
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
      field("lot", "string"),
    ]);
    await app.db.getRepository("collections.fields", doc).create({
      values: { name: "lines", type: "hasMany", target: `${doc}_lines`, foreignKey: "doc_id" },
      context: {},
    });
  }
  await collection("notes", [field("text", "string")]);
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
        // The lot splits the stock: on hand is every lot together.
        dimensions: { lot: "lot" },
        line: {
          item: "item",
          warehouse: "doc.warehouse",
          qty: "quantity",
          ...(name === "receipts" ? { unitCost: "unit_cost" } : {}),
        },
      },
    });
    expect(saved.status, JSON.stringify(saved.error)).toBe(200);
  }
});

afterAll(async () => {
  await app?.destroy();
});

async function post(
  name: "receipts" | "issues",
  lines: Array<{ item: number; quantity: string; lot?: string }>,
  warehouse = MAIN,
) {
  const doc = await app.db
    .getRepository(name)
    .create({ values: { status: "draft", doc_date: "2026-12-01", warehouse_id: warehouse } });
  const id = doc.get("id") as number;
  for (const { item, ...line } of lines) {
    await app.db.getRepository(`${name}_lines`).create({
      values: { item_id: item, unit_cost: "10", lot: "A", ...line, doc_id: id },
    });
  }
  const res = await call(root, "post", { collection: name, filterByTk: id });
  expect(res.status, JSON.stringify(res.error)).toBe(200);
  return id;
}

const level = (values: object) =>
  root.resource(REORDER_LEVELS).create({ values: { warehouse_id: MAIN, ...values } });

const suggestions = async () =>
  (
    (await root.resource(REORDER_SUGGESTIONS).list({ paginate: false, sort: ["id"] })).body
      .data as Array<Record<string, unknown>>
  ).map((r) => [
    r.item_id,
    r.warehouse_id,
    Number(r.quantity),
    Number(r.min_qty),
    r.max_qty === null ? null : Number(r.max_qty),
    Number(r.suggested_qty),
  ]);

const notes = async (wanted: number) => {
  let rows: string[] = [];
  for (let i = 0; i < 50 && rows.length < wanted; i++) {
    await sleep(100);
    rows = (await app.db.getRepository("notes").find({ sort: ["id"] })).map((n: Model) =>
      String(n.get("text")),
    );
  }
  await sleep(300);
  return (await app.db.getRepository("notes").find({ sort: ["id"] })).map((n: Model) =>
    String(n.get("text")),
  );
};

describe("reorder levels", () => {
  it("makes the levels collection, linked to the items and warehouses", () => {
    const levels = app.db.getCollection(REORDER_LEVELS);
    expect(levels.getField("item")?.target).toBe("items");
    expect(levels.getField("warehouse")?.target).toBe("warehouses");
    expect(app.db.getCollection(REORDER_SUGGESTIONS).getField("item")?.target).toBe("items");
  });

  it("refuses a second level of an item in a warehouse, and a maximum below the level", async () => {
    expect((await level({ item_id: REBAR, min_qty: "50", max_qty: "200" })).status).toBe(200);
    const twice = await level({ item_id: REBAR, min_qty: "10" });
    expect(twice.status).toBe(409);
    const below = await level({ item_id: CEMENT, min_qty: "20", max_qty: "5" });
    expect(below.status).toBe(400);
    expect((await level({ item_id: CEMENT, min_qty: "20" })).status).toBe(200);
  });

  it("lists what is below its level, all lots together, with the quantity to order", async () => {
    // Nothing on hand yet: both are below.
    expect(await suggestions()).toEqual([
      [REBAR, MAIN, 0, 50, 200, 200],
      [CEMENT, MAIN, 0, 20, null, 20],
    ]);
    await post("receipts", [
      { item: REBAR, quantity: "60", lot: "A" },
      { item: REBAR, quantity: "40", lot: "B" },
      { item: CEMENT, quantity: "30" },
    ]);
    // Stock in another warehouse does not count.
    await post("receipts", [{ item: REBAR, quantity: "500" }], SITE);
    expect(await suggestions()).toEqual([]);
    await post("issues", [{ item: REBAR, quantity: "55", lot: "A" }]);
    expect(await suggestions()).toEqual([[REBAR, MAIN, 45, 50, 200, 155]]);
  });
});

describe("Reorder level reached trigger", () => {
  it("runs once when a posting takes an item below its level, and again after it is back up", async () => {
    const wf = (await app.db.getRepository("workflows").create({
      values: {
        enabled: true,
        title: "Reorder",
        type: "mhd-inventory-reorder",
        sync: false,
        config: { warehouses: [String(MAIN)] },
      },
    })) as Model & { createNode: (v: object) => Promise<Model> };
    await wf.createNode({
      type: "create",
      config: {
        collection: "notes",
        params: {
          values: {
            text: "{{$context.item}}@{{$context.warehouse}}:{{$context.quantity}}/{{$context.suggestedQty}}",
          },
        },
      },
    });
    try {
      // Cement 30 → 15: below 20.
      await post("issues", [{ item: CEMENT, quantity: "15" }]);
      // Still below: nothing more.
      await post("issues", [{ item: CEMENT, quantity: "5" }]);
      // Rebar is below already (45); in Site there is no level.
      await post("issues", [{ item: REBAR, quantity: "5", lot: "B" }]);
      await post("issues", [{ item: REBAR, quantity: "100" }], SITE);
      expect(await notes(1)).toEqual(["2@1:15.0000/5.0000"]);
      // Back up, then below again.
      const receipt = await post("receipts", [{ item: CEMENT, quantity: "40" }]);
      await call(root, "cancel", {
        collection: "receipts",
        filterByTk: receipt,
        postingDate: "2026-12-01",
      });
      expect(await notes(2)).toEqual(["2@1:15.0000/5.0000", "2@1:10.0000/10.0000"]);
    } finally {
      await wf.update({ enabled: false });
    }
  });

  it("are read with the stock permissions, and set with the settings permission", async () => {
    const roles = app.db.getRepository("roles");
    await roles.create({ values: { name: "reader", strategy: { actions: ["view"] } } });
    await roles.create({
      values: { name: "viewer", strategy: { actions: [] }, snippets: ["pm.mhd-inventory.view"] },
    });
    await roles.create({
      values: {
        name: "admin2",
        strategy: { actions: [] },
        snippets: ["pm.mhd-inventory.configure"],
      },
    });
    const users = app.db.getRepository("users");
    const as = async (role: string) =>
      app
        .agent()
        .login(
          (await users.create({ values: { username: `u-${role}`, roles: [role] } })) as Model,
          role,
        );
    const member = await as("reader");
    const viewer = await as("viewer");
    const admin = await as("admin2");
    // A View on every collection does not show stock.
    expect((await member.resource(REORDER_SUGGESTIONS).list()).status).toBe(403);
    // The stock permission reads both; only the settings permission sets a level.
    expect((await viewer.resource(REORDER_SUGGESTIONS).list()).status).toBe(200);
    expect((await viewer.resource(REORDER_LEVELS).list()).status).toBe(200);
    const refused = await viewer
      .resource(REORDER_LEVELS)
      .create({ values: { item_id: REBAR, warehouse_id: SITE, min_qty: 1 } });
    expect(refused.status).toBe(403);
    const made = await admin
      .resource(REORDER_LEVELS)
      .create({ values: { item_id: REBAR, warehouse_id: SITE, min_qty: 1 } });
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    const id = (made.body as { data: { id: number } }).data.id;
    expect((await admin.resource(REORDER_LEVELS).destroy({ filterByTk: id })).status).toBe(200);
  });
});
