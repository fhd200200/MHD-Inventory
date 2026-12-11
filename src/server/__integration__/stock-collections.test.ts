import type { Model } from "@nocobase/database";
import { createMockServer, type MockServer } from "@nocobase/test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import MhdInventoryServer from "../plugin";
import { ITEM_STOCK, STOCK_BALANCES } from "../stockViews";

let app: MockServer;
type Agent = ReturnType<MockServer["agent"]>;
let root: Agent;
let viewer: Agent;
let reader: Agent;
let scoped: Agent;
let member: Agent;
let legacy: Agent;
let nobody: Agent;

/** Calls an `mhdInventory` action. */
const call = (agent: Agent, action: string, values: unknown = {}) =>
  agent.resource("mhdInventory")[action]!({ values });
const SETTINGS = { itemsCollection: "items", warehousesCollection: "warehouses" };

const list = async (agent: Agent, resource: string, params: object = {}) => {
  const res = await agent.resource(resource).list({ paginate: false, ...params });
  return { status: res.status, data: res.body.data as Array<Record<string, unknown>> };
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
  const collections = app.db.getRepository("collections");
  for (const name of ["items", "warehouses"]) {
    await collections.create({
      values: { name, titleField: "name", fields: [{ name: "name", type: "string" }] },
      context: {},
    });
  }
  for (const [c, name] of [
    ["items", "Rebar 16"],
    ["items", "Cement"],
    ["warehouses", "Main"],
    ["warehouses", "Site"],
  ]) {
    await app.db.getRepository(c!).create({ values: { name } });
  }
  // Balances as posting leaves them: keys stored as text.
  const balance = (item: string, warehouse: string, qty: string, value: string) => ({
    item,
    warehouse,
    dimKey: "",
    dimensions: {},
    qty,
    value,
    unitCost: (Number(value) / Number(qty)).toFixed(6),
    lastPostingDate: "2026-12-01",
  });
  await app.db.getRepository("mhdInvBalances").createMany({
    records: [
      balance("1", "1", "40", "92000"),
      balance("1", "2", "10", "25000"),
      balance("2", "2", "200", "700"),
    ],
  });

  const roles = app.db.getRepository("roles");
  await roles.create({
    values: {
      name: "viewer",
      strategy: { actions: [] },
      resources: [
        {
          dataSourceKey: "main",
          name: STOCK_BALANCES,
          usingActionsConfig: true,
          actions: [{ name: "view", fields: ["item_id", "warehouse_id", "item", "quantity"] }],
        },
      ],
    },
  });
  await roles.create({
    values: {
      name: "reader",
      strategy: { actions: [] },
      resources: [
        {
          dataSourceKey: "main",
          name: STOCK_BALANCES,
          usingActionsConfig: true,
          actions: [{ name: "view", fields: ["item_id", "warehouse_id", "quantity", "value"] }],
        },
      ],
    },
  });
  const warehouse1 = await app.db.getRepository("dataSourcesRolesResourcesScopes").create({
    values: {
      dataSourceKey: "main",
      resourceName: STOCK_BALANCES,
      name: "Warehouse 1",
      scope: { warehouse_id: 1 },
    },
  });
  await roles.create({
    values: {
      name: "scoped",
      strategy: { actions: [] },
      resources: [
        {
          dataSourceKey: "main",
          name: STOCK_BALANCES,
          usingActionsConfig: true,
          actions: [
            {
              name: "view",
              fields: ["item_id", "warehouse_id", "quantity", "value"],
              scopeId: warehouse1.get("id"),
            },
          ],
        },
      ],
    },
  });
  await roles.create({ values: { name: "nobody", strategy: { actions: [] } } });
  // View on every collection, as NocoBase's Member role; and the plugin's stock reading.
  await roles.create({ values: { name: "everyone", strategy: { actions: ["view"] } } });
  await roles.create({
    values: { name: "legacy", strategy: { actions: [] }, snippets: ["pm.mhd-inventory.view"] },
  });
  const users = app.db.getRepository("users");
  const make = async (username: string, role: string) =>
    app.agent().login((await users.create({ values: { username, roles: [role] } })) as Model, role);
  root = await app.agent().login(1, "root");
  viewer = await make("viewer", "viewer");
  nobody = await make("nobody", "nobody");
  reader = await make("reader", "reader");
  scoped = await make("scoped", "scoped");
  member = await make("everyone", "everyone");
  legacy = await make("legacy", "legacy");
});

afterAll(async () => {
  await app?.destroy();
});

describe("stock collections", () => {
  it("are made at start, read-only, without links until the settings name the collections", async () => {
    const res = await list(root, STOCK_BALANCES, { sort: ["id"] });
    expect(res.status).toBe(200);
    expect(res.data).toHaveLength(3);
    expect(res.data[0]).toMatchObject({ item_id: "1", warehouse_id: "1", quantity: "40.0000" });
    const create = await root.resource(STOCK_BALANCES).create({ values: { quantity: 1 } });
    expect(create.status).toBeGreaterThanOrEqual(400);
  });

  it("link to the items and warehouses once they are set", async () => {
    const saved = await call(root, "saveSettings", SETTINGS);
    expect(saved.status).toBe(200);
    const res = await list(root, STOCK_BALANCES, { appends: ["item", "warehouse"], sort: ["id"] });
    expect(res.status, JSON.stringify(res.data)).toBe(200);
    expect(res.data.map((r) => [r.item_id, (r.item as { name: string }).name])).toEqual([
      [1, "Rebar 16"],
      [1, "Rebar 16"],
      [2, "Cement"],
    ]);
    expect((res.data[1]!.warehouse as { name: string }).name).toBe("Site");
    // Filtered through the link, as a table block filter does.
    const site = await list(root, STOCK_BALANCES, { filter: { "warehouse.name": "Site" } });
    expect(site.data).toHaveLength(2);

    const totals = await list(root, ITEM_STOCK, { appends: ["item"], sort: ["id"] });
    expect(totals.data).toEqual([
      expect.objectContaining({ id: 1, quantity: "50.0000", value: "117000.00" }),
      expect.objectContaining({ id: 2, quantity: "200.0000", value: "700.00" }),
    ]);
    expect(Number(totals.data[0]!.average_cost)).toBe(2340);
    // Saving again changes nothing.
    await call(root, "saveSettings", SETTINGS);
    expect((await list(root, ITEM_STOCK)).data).toHaveLength(2);
  });

  it("keep their collections unless a clear is confirmed while stock has moves", async () => {
    const settings = async () =>
      ((await call(root, "getSettings")).body as { data: Record<string, unknown> }).data;
    // A field left out keeps its value.
    expect((await call(root, "saveSettings", { lockedThrough: null })).status).toBe(200);
    expect(await settings()).toMatchObject(SETTINGS);
    // Clearing one is refused until confirmed, and nothing is saved.
    const refused = await call(root, "saveSettings", { ...SETTINGS, itemsCollection: null });
    expect(refused.status).toBe(409);
    expect(
      (refused.body as { errors: { code: string; details: unknown }[] }).errors[0],
    ).toMatchObject({ code: "CONFIRM_CLEAR", details: { fields: ["itemsCollection"] } });
    expect(await settings()).toMatchObject(SETTINGS);
    const cleared = await call(root, "saveSettings", {
      itemsCollection: null,
      confirmClear: true,
    });
    expect(cleared.status).toBe(200);
    expect(await settings()).toMatchObject({
      itemsCollection: null,
      warehousesCollection: "warehouses",
    });
    expect((await call(root, "saveSettings", SETTINGS)).status).toBe(200);
  });

  it("make the Stock balances page, with field groups for items with many fields", async () => {
    const plan = async () =>
      (
        (await call(root, "stockPagePlan", { pageSchemaUid: "stockpage01" })).body as {
          data: { blueprint: Record<string, unknown> };
        }
      ).data.blueprint;
    expect(await plan()).not.toHaveProperty("defaults");
    // An items collection with more than ten fields, as on a real site.
    const fields = app.db.getRepository("collections.fields", "items");
    for (let i = 1; i <= 11; i++) {
      await fields.create({
        values: {
          name: `spec${i}`,
          type: "string",
          interface: "input",
          uiSchema: { title: `Spec ${i}` },
        },
        context: {},
      });
    }
    const blueprint = await plan();
    expect(blueprint).toMatchObject({
      target: { pageSchemaUid: "stockpage01" },
      defaults: { collections: { items: { fieldGroups: [{ key: "details" }] } } },
    });
    const groups = (
      blueprint.defaults as {
        collections: Record<string, { fieldGroups: Array<{ fields: string[] }> }>;
      }
    ).collections;
    expect(groups.items?.fieldGroups[0]?.fields).toEqual(
      expect.arrayContaining(["spec1", "spec11"]),
    );
    expect(groups).not.toHaveProperty("warehouses");
    expect((await call(viewer, "stockPagePlan", { pageSchemaUid: "x" })).status).toBe(403);
  });

  it("follow the roles' collection permissions, fields included", async () => {
    const seen = await list(viewer, STOCK_BALANCES, { sort: ["id"] });
    expect(seen.status).toBe(200);
    expect(seen.data[0]).toHaveProperty("quantity");
    expect(seen.data[0]).not.toHaveProperty("value");
    expect((await list(nobody, STOCK_BALANCES)).status).toBe(403);
  });

  it("let a role with View on Stock balances read stock in the plugin's blocks", async () => {
    for (const action of ["balances", "moves", "ledgerFilters"]) {
      expect((await call(reader, action)).status, action).toBe(200);
      // View without the value field, with a data scope, or no View at all, is not enough.
      expect((await call(viewer, action)).status, action).toBe(403);
      expect((await call(scoped, action)).status, action).toBe(403);
      expect((await call(nobody, action)).status, action).toBe(403);
    }
    expect((await call(reader, "addStockFields")).status).toBe(403);
    // The scoped role still reads its own warehouse in the collection.
    const own = await list(scoped, STOCK_BALANCES);
    expect(own.status).toBe(200);
    expect(own.data.map((r) => Number(r.warehouse_id))).toEqual([1]);
  });

  it("are not read through a View on every collection, but are with the plugin's permission", async () => {
    for (const name of [STOCK_BALANCES, ITEM_STOCK]) {
      expect((await list(member, name)).status, name).toBe(403);
      expect((await list(legacy, name)).status, name).toBe(200);
    }
    expect((await call(member, "balances")).status).toBe(403);
    expect((await list(member, "items")).status).toBe(200);
  });

  it("are linked from the items and warehouses on request", async () => {
    expect((await call(viewer, "addStockFields")).status).toBe(403);
    const res = await call(root, "addStockFields");
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data).toEqual({
      added: ["items.stock", "items.stock_on_hand", "warehouses.stock"],
      kept: [],
      conflicts: [],
    });
    const items = await list(root, "items", { appends: ["stock", "stock_on_hand"], sort: ["id"] });
    expect(items.status).toBe(200);
    expect(items.data[0]!.stock).toHaveLength(2);
    expect(items.data[0]!.stock_on_hand).toMatchObject({ quantity: "50.0000" });
    const site = await list(root, "warehouses", { appends: ["stock"], filter: { name: "Site" } });
    expect(site.data[0]!.stock).toHaveLength(2);
    // Filtered by stock, as in a table of items.
    const low = await list(root, "items", { filter: { "stock_on_hand.quantity": { $lt: 100 } } });
    expect(low.data.map((r) => r.name)).toEqual(["Rebar 16"]);
    // Again: the links are there.
    expect((await call(root, "addStockFields")).body.data).toMatchObject({
      added: [],
      kept: ["items.stock", "items.stock_on_hand", "warehouses.stock"],
    });
    // An item with stock can still be deleted: its stock stays in the ledger.
    const extra = await app.db.getRepository("items").create({ values: { name: "Sand" } });
    await app.db.getRepository("mhdInvBalances").create({
      values: {
        item: String(extra.get("id")),
        warehouse: "1",
        dimKey: "",
        dimensions: {},
        qty: "5",
        value: "50",
      },
    });
    const gone = await root.resource("items").destroy({ filterByTk: extra.get("id") });
    expect(gone.status).toBe(200);
    // The views and links survive a restart.
    await app.restart();
    root = await app.agent().login(1, "root");
    expect((await list(root, "items", { appends: ["stock_on_hand"] })).status).toBe(200);
    // Still out of the general actions.
    expect(app.acl.getStrategyResources()).toContain("items");
    expect(app.acl.getStrategyResources()).not.toContain(STOCK_BALANCES);
    expect(app.acl.getStrategyResources()).not.toContain(ITEM_STOCK);
  });
});
