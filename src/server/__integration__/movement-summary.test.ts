import type { Model } from "@nocobase/database";
import ExcelJS from "exceljs";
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
  opening: Amounts;
  in: Amounts;
  out: Amounts;
  closing: Amounts;
  averageCost: string | null;
}
interface Summary {
  items: Row[];
  totals: Row;
  total: number;
  transfersLeftOut: boolean;
}

/** A row as [item, warehouse, opening, in, out, closing], each "qty/value" without zeros. */
const short = (a: Amounts) => `${Number(a.qty)}/${Number(a.value)}`;
const line = (r: Row) => [
  r.itemLabel,
  r.warehouseLabel,
  short(r.opening),
  short(r.in),
  short(r.out),
  short(r.closing),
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
  for (const doc of ["receipts", "issues", "transfers"]) {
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
  for (const [name, type] of [
    ["receipts", "RCV-PO"],
    ["issues", "ISS-PRJ"],
    ["transfers", "TRF"],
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
      },
    });
    expect(saved.status, JSON.stringify(saved.error)).toBe(200);
  }

  // Before November.
  await postDoc("receipts", "2026-10-15", MAIN, [
    { item: REBAR, quantity: "10", unit_cost: "100" },
  ]);
  // November.
  await postDoc("receipts", "2026-11-02", MAIN, [
    { item: REBAR, quantity: "20", unit_cost: "130" },
  ]);
  // At the average cost of 120.
  await postDoc("issues", "2026-11-05", MAIN, [{ item: REBAR, quantity: "6" }]);
  await postDoc("transfers", "2026-11-10", MAIN, [{ item: REBAR, quantity: "4" }], SITE);
  // A receipt posted and cancelled in the month counts for nothing.
  const cancelled = await postDoc("receipts", "2026-11-12", MAIN, [
    { item: CEMENT, quantity: "50", unit_cost: "5" },
  ]);
  const cancel = await call(root, "cancel", {
    collection: "receipts",
    filterByTk: cancelled,
    postingDate: "2026-11-15",
  });
  expect(cancel.error, JSON.stringify(cancel.error)).toBeUndefined();
  await postDoc("receipts", "2026-11-20", MAIN, [{ item: CEMENT, quantity: "30", unit_cost: "6" }]);
  // After November.
  await postDoc("issues", "2026-12-01", MAIN, [{ item: REBAR, quantity: "2" }]);
});

afterAll(async () => {
  await app?.destroy();
});

const NOVEMBER = { fromDate: "2026-11-01", toDate: "2026-11-30" };

describe("The stock movement summary", () => {
  const summary = async (values: object, agent = viewer) => {
    const res = await call(agent, "movementSummary", values);
    expect(res.error, JSON.stringify(res.error)).toBeUndefined();
    return res.data as Summary;
  };

  it("gives opening, in, out and closing per item and warehouse", async () => {
    const s = await summary(NOVEMBER);
    expect(s.items.map(line)).toEqual([
      ["Cement", "Main", "0/0", "30/180", "0/0", "30/180"],
      ["Rebar 16", "Main", "10/1000", "20/2600", "10/1200", "20/2400"],
      ["Rebar 16", "Site", "0/0", "4/480", "0/0", "4/480"],
    ]);
    expect(line(s.totals).slice(2)).toEqual(["10/1000", "54/3260", "10/1200", "54/3060"]);
    expect(s.items[1]!.averageCost).toBe("120.000000");
    expect(s.total).toBe(3);
    expect(s.transfersLeftOut).toBe(false);
  });

  it("leaves transfers out of In and Out per item across all warehouses", async () => {
    const s = await summary({ ...NOVEMBER, groupBy: "item" });
    expect(s.transfersLeftOut).toBe(true);
    expect(s.items.map(line)).toEqual([
      ["Cement", "", "0/0", "30/180", "0/0", "30/180"],
      ["Rebar 16", "", "10/1000", "20/2600", "6/720", "24/2880"],
    ]);
    // Within one warehouse a transfer moves stock in or out.
    const main = await summary({ ...NOVEMBER, groupBy: "item", warehouse: MAIN });
    expect(main.transfersLeftOut).toBe(false);
    expect(main.items.map(line)[1]).toEqual([
      "Rebar 16",
      "",
      "10/1000",
      "20/2600",
      "10/1200",
      "20/2400",
    ]);
  });

  it("groups per warehouse", async () => {
    const s = await summary({ ...NOVEMBER, groupBy: "warehouse" });
    expect(s.items.map(line)).toEqual([
      ["", "Main", "10/1000", "50/2780", "10/1200", "50/2580"],
      ["", "Site", "0/0", "4/480", "0/0", "4/480"],
    ]);
  });

  it("narrows by item and transaction type; opening and closing stay whole", async () => {
    const rebar = await summary({ ...NOVEMBER, item: REBAR });
    expect(rebar.items).toHaveLength(2);
    // One item: its average cost over all warehouses; over several items there is none.
    expect(rebar.totals.averageCost).toBe("120.000000");
    expect((await summary(NOVEMBER)).totals.averageCost).toBeNull();
    const issues = await summary({ ...NOVEMBER, transactionType: "ISS-PRJ" });
    expect(issues.items.map(line)[1]).toEqual([
      "Rebar 16",
      "Main",
      "10/1000",
      "0/0",
      "6/720",
      "20/2400",
    ]);
  });

  it("counts a cancellation against the column of what it reverses", async () => {
    // The days of the cancellation only: the receipt is in the opening stock, and its
    // cancellation lowers In rather than adding to Out.
    const s = await summary({ fromDate: "2026-11-13", toDate: "2026-11-15" });
    expect(s.items.map(line)).toEqual([
      ["Cement", "Main", "50/250", "-50/-250", "0/0", "0/0"],
      ["Rebar 16", "Main", "20/2400", "0/0", "0/0", "20/2400"],
      ["Rebar 16", "Site", "4/480", "0/0", "0/0", "4/480"],
    ]);
  });

  it("closing agrees with the stock ledger at the end of the period", async () => {
    const s = await summary({ fromDate: "2026-12-01", toDate: "2026-12-31" });
    expect(line(s.items[1]!)).toEqual(["Rebar 16", "Main", "20/2400", "0/0", "2/240", "18/2160"]);
    const balances = (await call(root, "balances", { item: REBAR, warehouse: MAIN })).data as {
      items: Array<{ qty: string; value: string }>;
    };
    expect(short(balances.items[0]!)).toBe("18/2160");
  });

  it("refuses a bad period and a user without stock access", async () => {
    const backwards = await call(viewer, "movementSummary", {
      fromDate: "2026-11-30",
      toDate: "2026-11-01",
    });
    expect(backwards.status).toBe(400);
    expect((await call(viewer, "movementSummary", { fromDate: "2026-11-01" })).status).toBe(400);
    expect((await call(nobody, "movementSummary", NOVEMBER)).status).toBe(403);
  });

  it("exports the summary to Excel, with a total row", async () => {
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
    const res = await (viewer as unknown as Download)
      .post("/mhdInventory:movementSummaryExport")
      .send({ ...NOVEMBER, labels: { Total: "الإجمالي" }, rtl: true })
      .buffer(true)
      .parse((stream, cb) => {
        const chunks: Buffer[] = [];
        stream.on("data", (c: Buffer) => chunks.push(c));
        stream.on("end", () => cb(null, Buffer.concat(chunks)));
      });
    expect(res.status).toBe(200);
    expect(String(res.headers["content-disposition"])).toContain(
      "stock-movement-summary-2026-11-01-2026-11-30.xlsx",
    );
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(res.body as never);
    const sheet = book.worksheets[0]!;
    expect(sheet.views[0]?.rightToLeft).toBe(true);
    expect(sheet.getRow(4).values).toEqual([
      undefined,
      "Cement",
      "Main",
      0,
      0,
      30,
      180,
      0,
      0,
      30,
      180,
      6,
    ]);
    const total = sheet.getRow(7).values as unknown[];
    expect(total.slice(1, 2)).toEqual(["الإجمالي"]);
    expect(total.slice(3)).toEqual([10, 1000, 54, 3260, 10, 1200, 54, 3060]);
  });
});

describe("A refused posting", () => {
  it("names the item and warehouse it is about", async () => {
    const record = await app.db.getRepository("issues").create({
      values: { status: "draft", warehouse_id: SITE, doc_date: "2026-12-05" },
    });
    await app.db
      .getRepository("issues_lines")
      .create({ values: { item_id: REBAR, quantity: "999", doc_id: record.get("id") } });
    const res = await call(root, "post", { collection: "issues", filterByTk: record.get("id") });
    expect(res.error?.code).toBe("INSUFFICIENT_STOCK");
    expect((res.error as { details?: object } | undefined)?.details).toMatchObject({
      item: String(REBAR),
      warehouse: String(SITE),
      itemLabel: "Rebar 16",
      warehouseLabel: "Site",
    });
  });
});
