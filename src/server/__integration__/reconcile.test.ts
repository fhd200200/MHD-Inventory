import type { Model } from "@nocobase/database";
import ExcelJS from "exceljs";
import { createMockServer, type MockServer } from "@nocobase/test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import MhdInventoryServer from "../plugin";

let app: MockServer;
type Agent = ReturnType<MockServer["agent"]>;
let root: Agent;
let viewer: Agent;
let auditor: Agent;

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

/** Where cost control keeps its entries, as on test01 (`cost_ledger`). */
const COST_SOURCE = {
  collection: "cost_ledger",
  documentCollectionField: "source_collection",
  documentIdField: "source_id",
  amountField: "amount",
  dateField: "entry_date",
  filter: { entry_type: "actual" },
  types: { "ISS-PRJ": "opposite" },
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
    field("entry_type", "string"),
    field("entry_date", "dateOnly"),
    field("amount", "decimal", { precision: 20, scale: 2 }),
  ]);

  const roles = app.db.getRepository("roles");
  // Reads stock, not cost.
  await roles.create({ values: { name: "viewer", snippets: ["pm.mhd-inventory.view"] } });
  // Reads stock and cost.
  await roles.create({
    values: {
      name: "auditor",
      strategy: { actions: ["view"] },
      snippets: ["pm.mhd-inventory.view"],
    },
  });
  const users = app.db.getRepository("users");
  const viewerUser = await users.create({ values: { username: "viewer", roles: ["viewer"] } });
  const auditorUser = await users.create({ values: { username: "auditor", roles: ["auditor"] } });
  root = await app.agent().login(1, "root");
  viewer = await app.agent().login(viewerUser as Model, "viewer");
  auditor = await app.agent().login(auditorUser as Model, "auditor");

  await app.db.getRepository("items").create({ values: { name: "Cement" } });
  await app.db.getRepository("warehouses").create({ values: { name: "Main" } });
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
      },
    });
    expect(saved.status).toBe(200);
  }
});

afterAll(async () => {
  await app?.destroy();
});

async function posted(name: string, date: string, quantity: string, unit_cost?: string) {
  const doc = await app.db.getRepository(name).create({
    values: { status: "draft", warehouse_id: 1, doc_date: date },
  });
  const id = doc.get("id") as number;
  await app.db
    .getRepository(`${name}_lines`)
    .create({ values: { item_id: 1, quantity, unit_cost, doc_id: id } });
  const res = await call(root, "post", { collection: name, filterByTk: id });
  expect(res.error).toBeUndefined();
  return id;
}

const cost = (values: object) => app.db.getRepository("cost_ledger").create({ values });

type Report = {
  asOf: string;
  stock: {
    checked: number;
    differences: number;
    rows: Array<Record<string, unknown>>;
    truncated: boolean;
  };
  cost: {
    status: string;
    scoped?: boolean;
    checked?: number;
    differences?: number;
    rows?: Array<Record<string, unknown>>;
  };
};
const report = async (agent: Agent, values: object) => {
  const res = await call(agent, "reconcile", values);
  expect(res.error).toBeUndefined();
  return res.data as Report;
};

let issue1: number;
let issue2: number;

describe("Reconciliation report", () => {
  it("says the cost check is not set up until it is", async () => {
    await posted("receipts", "2026-11-01", "100", "50");
    issue1 = await posted("issues", "2026-11-10", "30");
    issue2 = await posted("issues", "2026-11-20", "20");
    const r = await report(root, { asOf: "2026-11-30" });
    expect(r.stock).toMatchObject({ checked: 1, differences: 0, rows: [] });
    expect(r.cost.status).toBe("notConfigured");
  });

  it("checks the cost source when it is saved", async () => {
    const bad = (patch: object) =>
      call(root, "saveReconciliation", { cost: { ...COST_SOURCE, ...patch } });
    expect((await bad({ collection: "nope" })).error?.code).toBe("INVALID_INPUT");
    expect((await bad({ amountField: "nope" })).error?.message).toContain("no field nope");
    expect((await bad({ amountField: "entry_type" })).error?.message).toContain("number field");
    expect((await bad({ types: { NOPE: "same" } })).error?.code).toBe("UNKNOWN_TRANSACTION_TYPE");
    expect((await call(viewer, "saveReconciliation", { cost: COST_SOURCE })).status).toBe(403);

    const saved = await call(root, "saveReconciliation", { cost: COST_SOURCE });
    expect(saved.data).toEqual({ cost: COST_SOURCE });
    expect((await call(root, "getReconciliation")).data).toEqual({ cost: COST_SOURCE });
    // The general settings keep their own fields, and saving them keeps the report's.
    const settings = (await call(root, "getSettings")).data as Record<string, unknown>;
    expect(settings).not.toHaveProperty("reconciliation");
    await call(root, "saveSettings", {
      itemsCollection: "items",
      warehousesCollection: "warehouses",
    });
    expect((await call(root, "getReconciliation")).data).toEqual({ cost: COST_SOURCE });
  });

  it("shows a stock document with no cost entry, per document", async () => {
    await cost({
      source_collection: "issues",
      source_id: String(issue1),
      entry_type: "actual",
      entry_date: "2026-11-10",
      amount: "1500",
    });
    // Another kind of entry on the same document: left out by the filter.
    await cost({
      source_collection: "issues",
      source_id: String(issue1),
      entry_type: "commitment",
      entry_date: "2026-11-10",
      amount: "-999",
    });
    const r = await report(root, { asOf: "2026-11-30" });
    expect(r.cost).toMatchObject({ status: "done", scoped: false, checked: 2, differences: 1 });
    expect(r.cost.rows).toEqual([
      expect.objectContaining({
        sourceCollection: "issues",
        sourceId: String(issue2),
        transactionType: "ISS-PRJ",
        stockValue: "1000.00",
        costValue: "0.00",
        costCount: 0,
        difference: "-1000.00",
        ok: false,
      }),
    ]);
    const all = await report(root, { asOf: "2026-11-30", all: true });
    expect(all.cost.rows?.map((row) => [row.sourceId, row.ok])).toEqual([
      [String(issue1), true],
      [String(issue2), false],
    ]);
    expect(all.stock.rows).toEqual([
      expect.objectContaining({
        itemLabel: "Cement",
        warehouseLabel: "Main",
        movesQty: "50.0000",
        movesValue: "2500.00",
        moveCount: 3,
        runningQty: "50.0000",
        balanceQty: "50.0000",
        balanceValue: "2500.00",
        ok: true,
      }),
    ]);
  });

  it("exports the report to Excel, in the reader's language, with amounts as numbers", async () => {
    const download = async (agent: Agent, values: object) => {
      const res = await (
        agent as unknown as {
          post: (url: string) => {
            send: (body: object) => {
              buffer: (on: boolean) => {
                parse: (
                  fn: (
                    res: NodeJS.ReadableStream,
                    cb: (e: Error | null, b: Buffer) => void,
                  ) => void,
                ) => Promise<{ status: number; headers: Record<string, string>; body: Buffer }>;
              };
            };
          };
        }
      )
        .post("/mhdInventory:reconcileExport")
        .send(values)
        .buffer(true)
        .parse((stream, cb) => {
          const chunks: Buffer[] = [];
          stream.on("data", (c: Buffer) => chunks.push(c));
          stream.on("end", () => cb(null, Buffer.concat(chunks)));
        });
      const book = new ExcelJS.Workbook();
      if (res.status === 200) await book.xlsx.load(res.body as never);
      return { res, book };
    };
    const { res, book } = await download(root, {
      asOf: "2026-11-30",
      all: true,
      labels: { "Stock against cost": "المخزون مقابل التكاليف", Item: "الصنف", Differs: "مختلف" },
      rtl: true,
    });
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toContain("spreadsheetml.sheet");
    expect(res.headers["content-disposition"]).toContain("stock-consistency-check-2026-11-30.xlsx");
    expect(book.worksheets.map((w) => w.name)).toEqual([
      "Stock against its moves",
      "المخزون مقابل التكاليف",
    ]);
    const stock = book.worksheets[0]!;
    expect(stock.views[0]).toMatchObject({ rightToLeft: true });
    expect(stock.getRow(2).values).toEqual([undefined, "As of", "2026-11-30"]);
    expect(stock.getRow(3).getCell(1).value).toBe("الصنف");
    // Cement in Main: 50 for 2,500, as numbers.
    expect(stock.getRow(4).values).toEqual([
      undefined,
      "Cement",
      "Main",
      "",
      50,
      50,
      50,
      2500,
      2500,
      2500,
      "Matches",
    ]);
    const cost = book.worksheets[1]!;
    const rows = [4, 5].map((n) => cost.getRow(n).values as unknown[]);
    expect(rows.map((r) => [r[2], r[4], r[7], r[8]])).toEqual([
      [String(issue1), 1500, 0, "Matches"],
      [String(issue2), 1000, -1000, "مختلف"],
    ]);
    // Who may not read the cost entries gets the stock sheet only.
    const limited = await download(viewer, { asOf: "2026-11-30" });
    expect(limited.res.status).toBe(200);
    expect(limited.book.worksheets.map((w) => w.name)).toEqual(["Stock against its moves"]);
    // The same input checks as the report.
    expect((await download(root, { asOf: "2026-11-30", extra: 1 })).res.status).toBe(400);
  });

  it("reconciles up to a date", async () => {
    const r = await report(root, { asOf: "2026-11-15", all: true });
    // The balance on the 15th: today's 50 plus the 20 issued on the 20th.
    expect(r.stock.rows[0]).toMatchObject({
      movesQty: "70.0000",
      runningQty: "70.0000",
      balanceQty: "70.0000",
      balanceValue: "3500.00",
      ok: true,
    });
    // The second issue is after the date, on both sides.
    expect(r.cost).toMatchObject({ checked: 1, differences: 0 });
    await cost({
      source_collection: "issues",
      source_id: String(issue2),
      entry_type: "actual",
      entry_date: "2026-12-02",
      amount: "1000",
    });
    expect((await report(root, { asOf: "2026-11-30" })).cost.differences).toBe(1);
    expect((await report(root, { asOf: "2026-12-31" })).cost.differences).toBe(0);
    expect((await call(root, "reconcile", { asOf: "30/11/2026" })).error?.code).toBe(
      "INVALID_INPUT",
    );
  });

  it("matches a cancelled document whose cost was reversed", async () => {
    const res = await call(root, "cancel", {
      collection: "issues",
      filterByTk: issue1,
      postingDate: "2026-12-03",
    });
    expect(res.error).toBeUndefined();
    let r = await report(root, { asOf: "2026-12-31" });
    expect(r.cost.rows).toEqual([
      expect.objectContaining({
        sourceId: String(issue1),
        stockValue: "0.00",
        costValue: "1500.00",
        difference: "1500.00",
      }),
    ]);
    await cost({
      source_collection: "issues",
      source_id: String(issue1),
      entry_type: "actual",
      entry_date: "2026-12-03",
      amount: "-1500",
    });
    r = await report(root, { asOf: "2026-12-31" });
    expect(r.cost.differences).toBe(0);
    expect(r.stock.differences).toBe(0);
  });

  it("finds a balance that does not match its moves", async () => {
    const balances = app.db.getModel("mhdInvBalances");
    const row = (await balances.findOne())!;
    const qty = row.get("qty");
    // Something wrote the balance outside the plugin.
    await row.update({ qty: "75" });
    try {
      const r = await report(root, {});
      expect(r.stock).toMatchObject({ checked: 1, differences: 1 });
      expect(r.stock.rows[0]).toMatchObject({
        movesQty: "80.0000",
        runningQty: "80.0000",
        balanceQty: "75.0000",
        ok: false,
      });
    } finally {
      await row.update({ qty });
    }
    expect((await report(root, {})).stock.differences).toBe(0);
  });

  it("shows cost totals only to who may read the cost entries", async () => {
    const r = await report(viewer, { asOf: "2026-12-31" });
    expect(r.stock.checked).toBe(1);
    expect(r.cost.status).toBe("forbidden");
    expect((await report(auditor, { asOf: "2026-12-31" })).cost).toMatchObject({
      status: "done",
      differences: 0,
    });
  });

  it("limits the cost entries to the user's data scope", async () => {
    await app.db.getRepository("roles.resources", "auditor").create({
      values: {
        name: "cost_ledger",
        usingActionsConfig: true,
        actions: [
          {
            name: "view",
            scope: {
              key: "before-december",
              name: "Before December",
              resourceName: "cost_ledger",
              scope: { entry_date: { $dateBefore: "2026-12-01" } },
            },
          },
        ],
      },
    });
    // Scoped rows would mislead silently, so the report says so.
    const r = await report(auditor, { asOf: "2026-12-31" });
    expect(r.cost).toMatchObject({ status: "done", scoped: true, differences: 2 });
  });

  it("leaves out documents posted under a type that is not compared", async () => {
    // The issues' profile moves to a type of its own, which is not compared.
    expect(
      (await call(root, "saveType", { code: "ISS-OTHER", title: "Other issue", action: "issue" }))
        .status,
    ).toBe(200);
    const profile = (await call(root, "listProfiles")) as { data: Array<Record<string, unknown>> };
    const issues = profile.data.find((p) => p.collectionName === "issues")!;
    const save = (transactionType: string) =>
      call(root, "saveProfile", {
        collectionName: "issues",
        title: issues.title,
        transactionType,
        config: issues.config,
        enabled: true,
      });
    expect((await save("ISS-OTHER")).status).toBe(200);
    try {
      const other = await posted("issues", "2026-12-04", "5");
      await cost({
        source_collection: "issues",
        source_id: String(other),
        entry_type: "actual",
        entry_date: "2026-12-04",
        amount: "250",
      });
      const r = await report(root, { asOf: "2026-12-31" });
      expect(r.cost).toMatchObject({ checked: 2, differences: 0 });
    } finally {
      await save("ISS-PRJ");
    }
  });

  it("shows cost of a document never posted, and not of one posted after the date", async () => {
    // A draft with a cost entry: cost without stock.
    const draft = await app.db.getRepository("issues").create({
      values: { status: "draft", warehouse_id: 1, doc_date: "2026-12-10" },
    });
    const draftId = String(draft.get("id"));
    const entry = await cost({
      source_collection: "issues",
      source_id: draftId,
      entry_type: "actual",
      entry_date: "2026-12-10",
      amount: "75",
    });
    let r = await report(root, { asOf: "2026-12-31" });
    expect(r.cost.rows).toEqual([
      expect.objectContaining({
        sourceId: draftId,
        transactionType: null,
        stockValue: "0.00",
        costValue: "75.00",
        posted: false,
        ok: false,
      }),
    ]);
    await entry.destroy();

    // Posted on the 20th, its cost entry dated the 12th: on the 15th, a timing difference.
    const later = await posted("issues", "2026-12-20", "1");
    await cost({
      source_collection: "issues",
      source_id: String(later),
      entry_type: "actual",
      entry_date: "2026-12-12",
      amount: "50",
    });
    r = await report(root, { asOf: "2026-12-15" });
    expect(r.cost.differences).toBe(0);
    r = await report(root, { asOf: "2026-12-31" });
    expect(r.cost.differences).toBe(0);
  });

  it("reads one snapshot while a posting commits", async () => {
    const receipt = await app.db.getRepository("receipts").create({
      values: { status: "draft", warehouse_id: 1, doc_date: "2026-12-21" },
    });
    await app.db.getRepository("receipts_lines").create({
      values: { item_id: 1, quantity: "10", unit_cost: "50", doc_id: receipt.get("id") },
    });
    // The receipt is posted, in its own transaction, between the report's reads of the
    // moves and of the balances.
    const balances = app.db.getModel("mhdInvBalances");
    let fired = false;
    balances.addHook("beforeFind", "mhdInvTestPost", async () => {
      if (fired) return;
      fired = true;
      const res = await call(root, "post", {
        collection: "receipts",
        filterByTk: receipt.get("id"),
      });
      expect(res.error).toBeUndefined();
    });
    try {
      const r = await report(root, { asOf: "2026-12-31" });
      expect(fired).toBe(true);
      expect(r.stock.differences).toBe(0);
    } finally {
      balances.removeHook("beforeFind", "mhdInvTestPost");
    }
    // The next report sees the receipt, and still everything matches.
    const next = await report(root, { asOf: "2026-12-31", all: true });
    expect(next.stock.differences).toBe(0);
    expect(next.stock.rows[0]).toMatchObject({ movesQty: "84.0000", balanceQty: "84.0000" });
  });
});
