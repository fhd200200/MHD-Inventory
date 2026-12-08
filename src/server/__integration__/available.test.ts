import type { Model } from "@nocobase/database";
import { createMockServer, type MockServer } from "@nocobase/test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import MhdInventoryServer from "../plugin";

let app: MockServer;
type Agent = ReturnType<MockServer["agent"]>;
let root: Agent;
let viewer: Agent;
let nobody: Agent;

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
const SITE = 2;
const REBAR = 1;
const CEMENT = 2;
const SAND = 3;
const TOWER = 1;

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
  await collection("projects", [field("name", "string")]);
  for (const doc of ["receipts", "issues", "transfers", "adjustments"]) {
    await collection(doc, [
      field("status", "string"),
      field("doc_date", "dateOnly"),
      m2o("warehouse", "warehouses"),
      m2o("project", "projects"),
    ]);
    await collection(`${doc}_lines`, [
      m2o("item", "items"),
      m2o("doc", doc),
      // Transfers name both warehouses on the line.
      m2o("from", "warehouses"),
      m2o("to", "warehouses"),
      field("quantity", "decimal", { precision: 20, scale: 4 }),
      // Base units (kg) in one line unit: 1000 for a line in tonnes.
      field("factor", "decimal", { precision: 20, scale: 6 }),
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
  const roles = app.db.getRepository("roles");
  await roles.create({ values: { name: "viewer", snippets: ["pm.mhd-inventory.view"] } });
  await roles.create({ values: { name: "nobody" } });
  const users = app.db.getRepository("users");
  const viewerUser = await users.create({ values: { username: "viewer", roles: ["viewer"] } });
  const nobodyUser = await users.create({ values: { username: "nobody", roles: ["nobody"] } });
  root = await app.agent().login(1, "root");
  viewer = await app.agent().login(viewerUser as Model, "viewer");
  nobody = await app.agent().login(nobodyUser as Model, "nobody");

  for (const name of ["Rebar 16", "Cement", "Sand"]) {
    await app.db.getRepository("items").create({ values: { name } });
  }
  for (const name of ["Main", "Site"]) {
    await app.db.getRepository("warehouses").create({ values: { name } });
  }
  await app.db.getRepository("projects").create({ values: { name: "Tower" } });
  for (const [name, type] of [
    ["receipts", "RCV-PO"],
    ["issues", "ISS-PRJ"],
    ["transfers", "TRF"],
    ["adjustments", "ADJ"],
  ] as const) {
    const transfer = type === "TRF";
    const saved = await call(root, "saveProfile", {
      collectionName: name,
      title: name,
      transactionType: type,
      config: {
        linesField: "lines",
        statusField: "status",
        statuses: { draft: "draft", posted: "posted", cancelled: "cancelled" },
        postingDateField: "doc_date",
        line: {
          item: "item",
          warehouse: transfer ? "from" : "doc.warehouse",
          ...(transfer ? { toWarehouse: "to" } : {}),
          qty: "quantity",
          factor: "factor",
          ...(transfer ? {} : { unitCost: "unit_cost" }),
        },
        dimensions: { project: "doc.project" },
      },
    });
    expect(saved.status, JSON.stringify(saved.error)).toBe(200);
  }

  // Stock: 5 t of rebar (5,000 kg) and 100 bags of cement for the Tower, in Main.
  const receipt = await draft("receipts", { warehouse: MAIN, project: TOWER }, [
    { item: REBAR, quantity: "5", factor: "1000", unit_cost: "2300" },
    { item: CEMENT, quantity: "100", unit_cost: "50" },
  ]);
  expect(
    (await call(root, "post", { collection: "receipts", filterByTk: receipt })).error,
  ).toBeUndefined();
});

afterAll(async () => {
  await app?.destroy();
});

type Line = { item: number; quantity: string; factor?: string; unit_cost?: string };

async function draft(name: string, doc: { warehouse: number; project?: number }, lines: Line[]) {
  const record = await app.db.getRepository(name).create({
    values: {
      status: "draft",
      warehouse_id: doc.warehouse,
      project_id: doc.project ?? null,
      doc_date: "2026-12-01",
    },
  });
  const id = record.get("id") as number;
  for (const { item, ...line } of lines) {
    await app.db
      .getRepository(`${name}_lines`)
      .create({ values: { item_id: item, ...line, doc_id: id } });
  }
  return id;
}

type Result = {
  open: boolean;
  lines: Array<{
    index: number;
    lineId: string | null;
    available: string | null;
    needed?: string | null;
    short: boolean;
  }>;
};

/** A form as NocoBase holds it: many-to-one fields are the chosen records. */
const form = (lines: object[], doc: object = {}) => ({
  status: "draft",
  warehouse: { id: MAIN, name: "Main" },
  project: { id: TOWER, name: "Tower" },
  ...doc,
  lines,
});

describe("Available stock of a document's lines", () => {
  it("reads a form that is not saved yet, in the line's unit", async () => {
    const res = await call(viewer, "available", {
      collection: "issues",
      values: form([
        { item: { id: REBAR }, quantity: "2", factor: "1000" },
        { item: { id: CEMENT }, quantity: "30" },
        { item: { id: SAND }, quantity: "1" },
        { quantity: "4" },
      ]),
    });
    expect(res.error).toBeUndefined();
    expect(res.data as Result).toEqual({
      open: true,
      lines: [
        { index: 0, lineId: null, available: "5.0000", needed: "2.0000", short: false },
        { index: 1, lineId: null, available: "100.0000", needed: "30.0000", short: false },
        { index: 2, lineId: null, available: "0.0000", needed: "1.0000", short: true },
        // No item yet: nothing to show.
        { index: 3, lineId: null, available: null, short: false },
      ],
    });
  });

  it("gives each line what the lines before it left, as a Post does", async () => {
    const res = await call(viewer, "available", {
      collection: "issues",
      values: form([
        { item: { id: CEMENT }, quantity: "60" },
        { item: { id: CEMENT }, quantity: "50" },
        { item: { id: REBAR }, quantity: "4000", factor: "1" },
      ]),
    });
    expect((res.data as Result).lines).toEqual([
      { index: 0, lineId: null, available: "100.0000", needed: "60.0000", short: false },
      { index: 1, lineId: null, available: "40.0000", needed: "50.0000", short: true },
      { index: 2, lineId: null, available: "5000.0000", needed: "4000.0000", short: false },
    ]);
  });

  it("follows the document's warehouse and project", async () => {
    const elsewhere = async (doc: object) =>
      (
        (
          await call(viewer, "available", {
            collection: "issues",
            values: form([{ item: { id: CEMENT }, quantity: "1" }], doc),
          })
        ).data as Result
      ).lines[0];
    expect(await elsewhere({ warehouse: { id: SITE } })).toMatchObject({
      available: "0.0000",
      short: true,
    });
    // Stock of the Tower is not free stock.
    expect(await elsewhere({ project: null })).toMatchObject({ available: "0.0000" });
    // The chosen record wins over a foreign key the form loaded before the change.
    expect(await elsewhere({ warehouse: { id: SITE }, warehouse_id: MAIN })).toMatchObject({
      available: "0.0000",
    });
    expect(await elsewhere({ warehouse: undefined, warehouse_id: MAIN })).toMatchObject({
      available: "100.0000",
    });
  });

  it("never marks a receipt short", async () => {
    const res = await call(viewer, "available", {
      collection: "receipts",
      values: form([{ item: { id: SAND }, quantity: "10", unit_cost: "5" }]),
    });
    expect((res.data as Result).lines).toEqual([
      { index: 0, lineId: null, available: "0.0000", needed: "0.0000", short: false },
    ]);
  });

  it("does not mark lines short in a warehouse that allows negative stock", async () => {
    await call(root, "saveWarehouseRule", { warehouse: SITE, allowNegative: true });
    try {
      const res = await call(viewer, "available", {
        collection: "issues",
        values: form([{ item: { id: CEMENT }, quantity: "1" }], { warehouse: { id: SITE } }),
      });
      expect((res.data as Result).lines[0]).toMatchObject({ available: "0.0000", short: false });
    } finally {
      await call(root, "saveWarehouseRule", { warehouse: SITE, allowNegative: false });
    }
  });

  it("counts stock that an earlier line brings in", async () => {
    const lines = (...more: object[]) => [
      { item: { id: CEMENT }, from: { id: MAIN }, to: { id: SITE }, quantity: "30" },
      ...more,
    ];
    const res = await call(viewer, "available", {
      collection: "transfers",
      values: form(
        lines(
          // Back from the site: only there because the first line took it there.
          { item: { id: CEMENT }, from: { id: SITE }, to: { id: MAIN }, quantity: "20" },
          { item: { id: CEMENT }, from: { id: SITE }, to: { id: MAIN }, quantity: "20" },
          // Main has 70 + 20 again.
          { item: { id: CEMENT }, from: { id: MAIN }, to: { id: SITE }, quantity: "90" },
        ),
      ),
    });
    expect(res.error).toBeUndefined();
    expect((res.data as Result).lines).toEqual([
      { index: 0, lineId: null, available: "100.0000", needed: "30.0000", short: false },
      { index: 1, lineId: null, available: "30.0000", needed: "20.0000", short: false },
      { index: 2, lineId: null, available: "10.0000", needed: "20.0000", short: true },
      { index: 3, lineId: null, available: "110.0000", needed: "90.0000", short: false },
    ]);
    // A negative adjustment takes out, a positive one brings in.
    const adjusted = await call(viewer, "available", {
      collection: "adjustments",
      values: form([
        { item: { id: CEMENT }, quantity: "-120" },
        { item: { id: CEMENT }, quantity: "50" },
        { item: { id: CEMENT }, quantity: "-120" },
      ]),
    });
    expect((adjusted.data as Result).lines).toEqual([
      { index: 0, lineId: null, available: "100.0000", needed: "120.0000", short: true },
      // The first line took more than there was: nothing is left, not less than nothing.
      { index: 1, lineId: null, available: "0.0000", needed: "0.0000", short: false },
      { index: 2, lineId: null, available: "30.0000", needed: "120.0000", short: true },
    ]);
  });

  it("reads a saved draft by its lines, and nothing once it is posted", async () => {
    const id = await draft("issues", { warehouse: MAIN, project: TOWER }, [
      { item: CEMENT, quantity: "40" },
      { item: CEMENT, quantity: "70" },
    ]);
    const lineIds = (
      await app.db.getRepository("issues_lines").find({ filter: { doc_id: id }, sort: ["id"] })
    ).map((l: Model) => String(l.get("id")));
    const saved = await call(root, "available", { collection: "issues", filterByTk: id });
    expect(saved.error).toBeUndefined();
    expect(saved.data as Result).toEqual({
      open: true,
      lines: [
        { index: 0, lineId: lineIds[0], available: "100.0000", needed: "40.0000", short: false },
        { index: 1, lineId: lineIds[1], available: "60.0000", needed: "70.0000", short: true },
      ],
    });
    await app.db.getRepository("issues_lines").update({
      filterByTk: lineIds[1] as never,
      values: { quantity: "60" },
    });
    const posted = await call(root, "post", { collection: "issues", filterByTk: id });
    expect(posted.error, JSON.stringify(posted.error)).toBeUndefined();
    expect((await call(root, "available", { collection: "issues", filterByTk: id })).data).toEqual({
      open: false,
      lines: [],
    });
  });

  it("is only for users who may view stock, and only for documents they may see", async () => {
    const values = {
      collection: "issues",
      values: form([{ item: { id: CEMENT }, quantity: "1" }]),
    };
    expect((await call(nobody, "available", values)).status).toBe(403);
    const id = await draft("issues", { warehouse: MAIN }, [{ item: CEMENT, quantity: "1" }]);
    // The viewer role reads stock but not the issues collection.
    const hidden = await call(viewer, "available", { collection: "issues", filterByTk: id });
    expect(hidden.status).toBe(403);
    expect(hidden.error?.code).toBe("FORBIDDEN");
  });

  it("refuses a request that names both or neither of a document and a form", async () => {
    for (const values of [
      { collection: "issues" },
      { collection: "issues", filterByTk: 1, values: {} },
    ]) {
      expect((await call(viewer, "available", values)).error?.code).toBe("INVALID_INPUT");
    }
    expect((await call(viewer, "available", { collection: "items", values: {} })).error?.code).toBe(
      "NO_PROFILE",
    );
  });
});
