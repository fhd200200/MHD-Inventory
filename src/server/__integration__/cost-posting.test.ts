import type { Model } from "@nocobase/database";
import { createMockServer, type MockServer } from "@nocobase/test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { postCost } from "../costPosting";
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

/** Cost posting into a cost ledger as on test01. */
const COST = {
  collection: "cost_ledger",
  documentCollectionField: "source_collection",
  documentIdField: "source_id",
  amountField: "amount",
  dateField: "entry_date",
  filter: { entry_type: "actual" },
  types: { "ISS-PRJ": "opposite" },
  posting: {
    moveField: "stock_move_id",
    reversalField: "is_reversal",
    values: [
      { field: "entry_type", from: "fixed", value: "actual" },
      { field: "project", from: "attribute", value: "project" },
      { field: "description", from: "attribute", value: "description" },
      { field: "source_no", from: "document", value: "doc_no" },
    ],
  },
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
  await collection("projects", [field("name", "string")]);
  for (const doc of ["receipts", "issues"]) {
    await collection(doc, [
      field("status", "string"),
      field("doc_no", "string"),
      field("doc_date", "dateOnly"),
      m2o("warehouse", "warehouses"),
      m2o("project", "projects"),
    ]);
    await collection(`${doc}_lines`, [
      m2o("item", "items"),
      m2o("doc", doc),
      field("quantity", "decimal", { precision: 20, scale: 4 }),
      field("unit_cost", "decimal", { precision: 20, scale: 6 }),
      field("description", "string"),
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
  await collection("cost_ledger", [
    field("source_collection", "string"),
    field("source_id", "string"),
    field("source_no", "string"),
    field("entry_type", "string"),
    field("entry_date", "dateOnly"),
    field("amount", "decimal", { precision: 20, scale: 2 }),
    field("amount_base", "decimal", { interface: "formula", dataType: "decimal" }),
    // Required, as on a real cost ledger: the rule checks the link field, not its key column.
    {
      ...m2o("project", "projects"),
      validation: { type: "object", rules: [{ key: "r_required", name: "required", args: {} }] },
    },
    field("description", "string"),
    field("is_reversal", "boolean"),
    field("stock_move_id", "string", { unique: true }),
  ]);

  root = await app.agent().login(1, "root");
  await app.db.getRepository("items").create({ values: { name: "Cement" } });
  await app.db.getRepository("warehouses").create({ values: { name: "Main" } });
  await app.db.getRepository("projects").create({ values: { name: "Tower A" } });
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
        attributes: { project: "doc.project", description: "description" },
      },
    });
    expect(saved.status).toBe(200);
  }
});

afterAll(async () => {
  await app?.destroy();
});

async function draft(
  name: string,
  lines: Array<[string, string?, string?]>,
  date = "2026-12-01",
  project = 1,
) {
  const doc = await app.db.getRepository(name).create({
    values: {
      status: "draft",
      doc_no: `${name.toUpperCase()}-${Date.now() % 100000}`,
      warehouse_id: 1,
      project_id: project,
      doc_date: date,
    },
  });
  const id = doc.get("id") as number;
  for (const [quantity, unit_cost, description] of lines) {
    await app.db
      .getRepository(`${name}_lines`)
      .create({ values: { item_id: 1, quantity, unit_cost, description, doc_id: id } });
  }
  return id;
}

const entries = async (sourceId: number): Promise<Array<Record<string, unknown>>> =>
  (
    await app.db
      .getRepository("cost_ledger")
      .find({ filter: { source_id: String(sourceId) }, sort: ["id"] })
  ).map((e: Model) => e.toJSON() as Record<string, unknown>);

describe("Cost posting", () => {
  it("checks what it writes when it is saved", async () => {
    const bad = (posting: object, patch: object = {}) =>
      call(root, "saveReconciliation", {
        cost: { ...COST, ...patch, posting: { ...COST.posting, ...posting } },
      });
    expect((await bad({}, { amountField: "amount_base" })).error?.message).toContain("formula");
    expect((await bad({ moveField: "nope" })).error?.message).toContain("no field nope");
    expect((await bad({ moveField: "project" })).error?.message).toContain("text or number");
    expect((await bad({ reversalField: "entry_type" })).error?.message).toContain("yes/no");
    const twice = [{ field: "amount", from: "fixed", value: "1" }];
    expect((await bad({ values: twice })).error?.message).toContain("set twice");
    const empty = [{ field: "description", from: "attribute", value: "" }];
    expect((await bad({ values: empty })).error?.message).toContain("where its value");
    const saved = await call(root, "saveReconciliation", { cost: COST });
    expect(saved.error).toBeUndefined();
    expect((await call(root, "getReconciliation")).data).toEqual({ cost: COST });
  });

  it("writes one cost entry per move of a type that posts cost, with the posting", async () => {
    const receipt = await draft("receipts", [["100", "50"]]);
    expect((await call(root, "post", { collection: "receipts", filterByTk: receipt })).status).toBe(
      200,
    );
    // A receipt into stock is not a cost.
    expect(await entries(receipt)).toEqual([]);

    const issue = await draft("issues", [
      ["30", undefined, "Slab"],
      ["10", undefined, "Columns"],
    ]);
    const res = await call(root, "post", { collection: "issues", filterByTk: issue });
    expect(res.status, JSON.stringify(res.error)).toBe(200);
    const moves = (res.data as { moves: Array<{ id: string }> }).moves;
    const doc = await app.db.getRepository("issues").findOne({ filterByTk: issue });
    expect(
      (await entries(issue)).map((e) => [
        e.amount,
        e.entry_type,
        e.entry_date,
        e.project_id,
        e.description,
        e.source_collection,
        e.source_no,
        e.is_reversal,
        e.stock_move_id,
      ]),
    ).toEqual(
      [
        [
          "1500.00",
          "actual",
          "2026-12-01",
          1,
          "Slab",
          "issues",
          doc!.get("doc_no"),
          false,
          moves[0]!.id,
        ],
        [
          "500.00",
          "actual",
          "2026-12-01",
          1,
          "Columns",
          "issues",
          doc!.get("doc_no"),
          false,
          moves[1]!.id,
        ],
      ].map((row) => row.map((v) => (typeof v === "number" ? expect.anything() : v))),
    );
  });

  it("writes the reversing entries when the document is cancelled", async () => {
    const issue = await draft("issues", [["5", undefined, "Stairs"]]);
    await call(root, "post", { collection: "issues", filterByTk: issue });
    const res = await call(root, "cancel", {
      collection: "issues",
      filterByTk: issue,
      postingDate: "2026-12-02",
    });
    expect(res.status, JSON.stringify(res.error)).toBe(200);
    const rows = await entries(issue);
    expect(rows.map((e) => [e.amount, e.entry_date, e.is_reversal, e.description])).toEqual([
      ["250.00", "2026-12-01", false, "Stairs"],
      ["-250.00", "2026-12-02", true, "Stairs"],
    ]);
    // The cost check finds each document's cost equal to its stock value.
    const report = await call(root, "reconcile", { asOf: "2026-12-31" });
    expect((report.data as { cost: { differences: number } }).cost.differences).toBe(0);
  });

  it("never writes a second entry for a move", async () => {
    const issue = await draft("issues", [["1", undefined, "Once"]], "2026-12-03");
    await call(root, "post", { collection: "issues", filterByTk: issue });
    const [entry] = await entries(issue);
    const transaction = await app.db.sequelize.transaction();
    try {
      await expect(
        postCost(
          app.db,
          COST as never,
          {
            postingId: "1",
            kind: "post",
            transactionType: "ISS-PRJ",
            action: "issue",
            affectsCost: true,
            moves: [{ id: String(entry!.stock_move_id), value: "-50.00", attributes: {} } as never],
          },
          { sourceCollection: "issues", sourceId: String(issue), postingDate: "2026-12-03" },
          transaction,
        ),
      ).rejects.toMatchObject({ code: "COST_ALREADY_POSTED" });
    } finally {
      await transaction.rollback();
    }
    expect(await entries(issue)).toHaveLength(1);
  });

  it("posts nothing when the cost entry cannot be written", async () => {
    const stockBefore = await call(root, "balances", { item: 1, warehouse: 1 });
    const refuse = (model: Model) => {
      if (model.get("description") === "Refused") throw new Error("no project budget left");
    };
    app.db.on("cost_ledger.beforeCreate", refuse);
    try {
      const issue = await draft("issues", [["2", undefined, "Refused"]], "2026-12-03");
      const res = await call(root, "post", { collection: "issues", filterByTk: issue });
      expect([res.status, res.error?.code]).toEqual([400, "COST_POSTING_FAILED"]);
      expect(res.error?.message).toContain("no project budget left");
      const doc = await app.db.getRepository("issues").findOne({ filterByTk: issue });
      expect(doc!.get("status")).toBe("draft");
      expect(await entries(issue)).toEqual([]);
      expect(await call(root, "balances", { item: 1, warehouse: 1 })).toEqual(stockBefore);
    } finally {
      app.db.off("cost_ledger.beforeCreate", refuse);
    }
  });

  it("leaves the entries to a workflow when cost posting is off", async () => {
    const checkOnly = { ...COST, posting: null };
    expect((await call(root, "saveReconciliation", { cost: checkOnly })).error).toBeUndefined();
    const issue = await draft("issues", [["1", undefined, "Workflow"]], "2026-12-03");
    await call(root, "post", { collection: "issues", filterByTk: issue });
    expect(await entries(issue)).toEqual([]);
  });
});
