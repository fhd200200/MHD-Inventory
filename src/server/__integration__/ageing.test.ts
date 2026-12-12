import type { Model } from "@nocobase/database";
import ExcelJS from "exceljs";
import { createMockServer, type MockServer } from "@nocobase/test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { StockAgeingReport } from "../ageing";
import MhdInventoryServer from "../plugin";

let app: MockServer;
type Agent = ReturnType<MockServer["agent"]>;
let root: Agent;
let viewer: Agent;
let nobody: Agent;

async function call(agent: Agent, action: string, values: unknown = {}) {
  const res = await agent.resource("mhdInventory")[action]!({ values });
  const body = res.body as { data?: unknown; errors?: Array<{ message: string; code?: string }> };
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

async function postDoc(
  name: string,
  date: string,
  warehouse: number,
  lines: Array<{ item: number; quantity: string; unit_cost?: string }>,
  toWarehouse?: number,
) {
  const record = await app.db.getRepository(name).create({
    values: {
      status: "draft",
      warehouse_id: warehouse,
      to_warehouse_id: toWarehouse ?? null,
      doc_date: date,
    },
  });
  const id = record.get("id") as number;
  for (const { item, ...line } of lines) {
    await app.db
      .getRepository(`${name}_lines`)
      .create({ values: { item_id: item, ...line, doc_id: id } });
  }
  const posted = await call(root, "post", { collection: name, filterByTk: id });
  expect(posted.error, JSON.stringify(posted.error)).toBeUndefined();
  return id;
}

interface Amounts {
  qty: string;
  value: string;
}
interface Row {
  itemLabel: string;
  warehouseLabel: string;
  qty: string;
  value: string;
  buckets: Amounts[];
  averageAge: string;
  oldestAge: number;
  lastIssue: string | null;
  daysSinceIssue: number | null;
}
interface Ageing {
  items: Row[];
  totals: { qty: string; value: string; buckets: Amounts[] };
  total: number;
  transfersLeftOut: boolean;
}

/** A row as [item, warehouse, "qty/value", the ranges' "qty/value" without empty ones]. */
const short = (a: Amounts) => `${Number(a.qty)}/${Number(a.value)}`;
const line = (r: Row) => [
  r.itemLabel,
  r.warehouseLabel,
  short(r),
  r.buckets
    .map((b, i) => (Number(b.qty) ? `${i}:${short(b)}` : ""))
    .filter(Boolean)
    .join(" "),
];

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
  for (const doc of ["receipts", "issues", "transfers", "supplier_returns"]) {
    await collection(doc, [
      field("status", "string"),
      field("doc_date", "dateOnly"),
      m2o("warehouse", "warehouses"),
      m2o("to_warehouse", "warehouses"),
    ]);
    await collection(`${doc}_lines`, [
      m2o("item", "items"),
      m2o("doc", doc),
      field("quantity", "decimal", { precision: 20, scale: 4 }),
      field("unit_cost", "decimal", { precision: 20, scale: 6 }),
      ...(doc === "supplier_returns" ? [m2o("receipt_line", "receipts_lines")] : []),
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
  await app.db
    .getRepository("roles")
    .create({ values: { name: "viewer", snippets: ["pm.mhd-inventory.view"] } });
  await app.db.getRepository("roles").create({ values: { name: "nobody", snippets: [] } });
  const viewerUser = await app.db
    .getRepository("users")
    .create({ values: { username: "viewer", roles: ["viewer"] } });
  const nobodyUser = await app.db
    .getRepository("users")
    .create({ values: { username: "nobody", roles: ["nobody"] } });
  root = await app.agent().login(1, "root");
  viewer = await app.agent().login(viewerUser as Model, "viewer");
  nobody = await app.agent().login(nobodyUser as Model, "nobody");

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
  await call(root, "saveType", { code: "RET-SUP", title: "Return to supplier", action: "issue" });
  for (const [name, type] of [
    ["receipts", "RCV-PO"],
    ["issues", "ISS-PRJ"],
    ["transfers", "TRF"],
    ["supplier_returns", "RET-SUP"],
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
        line: {
          item: "item",
          warehouse: "doc.warehouse",
          qty: "quantity",
          ...(name === "receipts" ? { unitCost: "unit_cost" } : {}),
          ...(name === "transfers" ? { toWarehouse: "doc.to_warehouse" } : {}),
        },
        ...(name === "supplier_returns" ? { returnOf: { lineLink: "receipt_line" } } : {}),
      },
    });
    expect(saved.status, JSON.stringify(saved.error)).toBe(200);
  }

  // Cement in June, never used.
  const june = await postDoc("receipts", "2026-06-01", MAIN, [
    { item: CEMENT, quantity: "10", unit_cost: "5" },
  ]);
  await postDoc("receipts", "2026-08-01", MAIN, [
    { item: REBAR, quantity: "10", unit_cost: "100" },
  ]);
  await postDoc("receipts", "2026-11-01", MAIN, [
    { item: REBAR, quantity: "20", unit_cost: "130" },
  ]);
  // At the average cost of 120.
  await postDoc("issues", "2026-11-05", MAIN, [{ item: REBAR, quantity: "6" }]);
  await postDoc("transfers", "2026-11-10", MAIN, [{ item: REBAR, quantity: "4" }], SITE);
  // Posted and cancelled the next day.
  const cancelled = await postDoc("receipts", "2026-11-12", MAIN, [
    { item: CEMENT, quantity: "50", unit_cost: "5" },
  ]);
  const cancel = await call(root, "cancel", {
    collection: "receipts",
    filterByTk: cancelled,
    postingDate: "2026-11-13",
  });
  expect(cancel.error, JSON.stringify(cancel.error)).toBeUndefined();
  // 2 cement back to the supplier: a return, not a use.
  const [juneLine] = await app.db
    .getRepository("receipts_lines")
    .find({ filter: { doc_id: june } });
  await postDoc("supplier_returns", "2026-11-20", MAIN, [
    { item: CEMENT, quantity: "2", receipt_line_id: juneLine?.get("id") } as never,
  ]);
});

afterAll(async () => {
  await app?.destroy();
});

const DEC1 = { asOf: "2026-12-01" };

describe("stock ageing", () => {
  it("ages each item's stock in each warehouse from its latest receipts back", async () => {
    const { status, data, error } = await call(root, "stockAgeing", DEC1);
    expect(status, JSON.stringify(error)).toBe(200);
    const report = data as Ageing;
    expect(report.items.map(line)).toEqual([
      // June: 183 days old.
      ["Cement", "Main", "8/40", "4:8/40"],
      // All 20 from the receipt of 1 November, 30 days old.
      ["Rebar 16", "Main", "20/2400", "0:20/2400"],
      // The transfer of 10 November is its age in Site.
      ["Rebar 16", "Site", "4/480", "0:4/480"],
    ]);
    const rebar = report.items[1];
    expect(rebar).toMatchObject({
      averageAge: "30.0",
      oldestAge: 30,
      lastIssue: "2026-11-05",
      daysSinceIssue: 26,
    });
    // The return to the supplier is not a use.
    expect(report.items[0]).toMatchObject({
      lastIssue: null,
      daysSinceIssue: null,
      oldestAge: 183,
    });
    expect(short(report.totals)).toBe("32/2920");
    expect(report.totals.buckets.map(short)).toEqual(["24/2880", "0/0", "0/0", "0/0", "8/40"]);
  });

  it("keeps the age across warehouses per item: transfers are left out", async () => {
    const { data } = await call(root, "stockAgeing", { ...DEC1, groupBy: "item" });
    const report = data as Ageing;
    expect(report.transfersLeftOut).toBe(true);
    // 24 rebar: 20 from November (30 days), 4 from August (122 days).
    expect(report.items.map(line)).toEqual([
      ["Cement", "", "8/40", "4:8/40"],
      ["Rebar 16", "", "24/2880", "0:20/2400 4:4/480"],
    ]);
    expect(report.items[1]?.averageAge).toBe("45.3");
  });

  it("lists the slow-moving stock: not issued for so many days, or never and held that long", async () => {
    const rows = async (days: number) =>
      ((await call(root, "stockAgeing", { ...DEC1, notIssuedFor: days })).data as Ageing).items.map(
        (r) => [r.itemLabel, r.warehouseLabel],
      );
    // Rebar in Main was issued 26 days ago; the rebar in Site came 21 days ago.
    expect(await rows(20)).toEqual([
      ["Cement", "Main"],
      ["Rebar 16", "Main"],
      ["Rebar 16", "Site"],
    ]);
    expect(await rows(22)).toEqual([
      ["Cement", "Main"],
      ["Rebar 16", "Main"],
    ]);
    expect(await rows(30)).toEqual([["Cement", "Main"]]);
  });

  it("takes the moves as they stood on the day", async () => {
    // The cement receipt of 12 November was not cancelled yet.
    const { data } = await call(root, "stockAgeing", {
      asOf: "2026-11-12",
      item: CEMENT,
      ranges: [7, 30],
    });
    expect((data as Ageing).items.map(line)).toEqual([
      ["Cement", "Main", "60/300", "0:50/250 2:10/50"],
    ]);
  });

  it("gives the same report when it reads the moves a few at a time", async () => {
    const all = await call(root, "stockAgeing", DEC1);
    const perItem = await call(root, "stockAgeing", { ...DEC1, groupBy: "item" });
    const size = StockAgeingReport.pageSize;
    StockAgeingReport.pageSize = 1;
    try {
      expect((await call(root, "stockAgeing", DEC1)).data).toEqual(all.data);
      expect((await call(root, "stockAgeing", { ...DEC1, groupBy: "item" })).data).toEqual(
        perItem.data,
      );
    } finally {
      StockAgeingReport.pageSize = size;
    }
  });

  it("checks its input and the permission", async () => {
    expect((await call(root, "stockAgeing", { asOf: "2026-13-01" })).error?.message).toMatch(
      /As of/,
    );
    expect((await call(root, "stockAgeing", { ...DEC1, ranges: [60, 30] })).error?.message).toMatch(
      /rise/,
    );
    expect((await call(viewer, "stockAgeing", DEC1)).status).toBe(200);
    expect((await call(nobody, "stockAgeing", DEC1)).status).toBe(403);
  });

  it("exports the report to Excel", async () => {
    type Download = {
      post: (url: string) => {
        send: (body: object) => {
          buffer: (on: boolean) => {
            parse: (
              fn: (res: NodeJS.ReadableStream, cb: (e: Error | null, b: Buffer) => void) => void,
            ) => Promise<{ status: number; headers: Record<string, string>; body: Buffer }>;
          };
        };
      };
    };
    const res = await (root as unknown as Download)
      .post("/mhdInventory:stockAgeingExport")
      .send({ ...DEC1, labels: { Total: "الإجمالي" }, rtl: true })
      .buffer(true)
      .parse((stream, cb) => {
        const chunks: Buffer[] = [];
        stream.on("data", (c: Buffer) => chunks.push(c));
        stream.on("end", () => cb(null, Buffer.concat(chunks)));
      });
    expect(res.status).toBe(200);
    expect(String(res.headers["content-disposition"])).toContain("stock-ageing-2026-12-01.xlsx");
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(res.body as never);
    const sheet = book.worksheets[0];
    expect(sheet?.views[0]?.rightToLeft).toBe(true);
    expect(sheet?.getRow(3).getCell(9).value).toBe("0–30 Quantity");
    // Three rows and the total.
    expect(sheet?.getRow(7).getCell(1).value).toBe("الإجمالي");
    expect(sheet?.getRow(7).getCell(4).value).toBe(2920);
  });
});
