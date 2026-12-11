import type { Model } from "@nocobase/database";
import { createMockServer, type MockServer } from "@nocobase/test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { InventoryError } from "../engine";
import type { Ledger, PostInput } from "../ledger";
import MhdInventoryServer, { ensureBuiltInTypes } from "../plugin";

let app: MockServer;
let ledger: Ledger;
let seq = 0;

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
  ledger = (app.pm.get("@mhd/plugin-inventory") as MhdInventoryServer).ledger;
});

afterAll(async () => {
  await app?.destroy();
});

/** A new document id, so tests do not collide. */
const doc = () => String(++seq);

const receive = (item: string, qty: string, unitCost: string, date = "2026-12-01"): PostInput => ({
  sourceCollection: "proc_grns",
  sourceId: doc(),
  transactionType: "RCV-PO",
  postingDate: date,
  lines: [{ lineId: "1", item, warehouse: "w1", qty, unitCost }],
});
const issue = (item: string, qty: string, date = "2026-12-02"): PostInput => ({
  sourceCollection: "inv_issues",
  sourceId: doc(),
  transactionType: "ISS-PRJ",
  postingDate: date,
  lines: [{ lineId: "1", item, warehouse: "w1", qty, attributes: { project: 7 } }],
});

const balance = async (item: string, warehouse = "w1") => {
  const rows = await app.db.getRepository("mhdInvBalances").find({ filter: { item, warehouse } });
  return rows.map((r: Model) => r.toJSON() as Record<string, unknown>);
};
const sumOfMoves = async (item: string) => {
  const rows = await app.db.getRepository("mhdInvMoves").find({ filter: { item } });
  return rows.reduce(
    (acc: { qty: number; value: number }, r: Model) => ({
      qty: acc.qty + Number(r.get("qty")),
      value: acc.value + Math.round(Number(r.get("value")) * 100),
    }),
    { qty: 0, value: 0 },
  );
};
const codeOf = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    if (error instanceof InventoryError) return error.code;
    throw error;
  }
  return null;
};

describe("install", () => {
  it("creates the built-in transaction types", async () => {
    const types = await app.db.getRepository("mhdInvTransactionTypes").find({ sort: ["code"] });
    expect(types.map((t: Model) => [t.get("code"), t.get("action"), t.get("builtIn")])).toEqual([
      ["ADJ", "adjust", true],
      ["CNT", "count", true],
      ["ISS-PRJ", "issue", true],
      ["LC", "landedCost", true],
      ["OPEN", "receive", true],
      ["RCV-PO", "receive", true],
      ["RCV-SITE", "receive", true],
      ["REV", "revalue", true],
      ["TRF", "transfer", true],
    ]);
  });

  it("adds the built-in types a newer version ships, and leaves the others", async () => {
    const repo = app.db.getRepository("mhdInvTransactionTypes");
    await repo.update({ filter: { code: "ADJ" }, values: { title: "Renamed" } });
    await repo.destroy({ filter: { code: "LC" } });
    await ensureBuiltInTypes(app.db);
    await ensureBuiltInTypes(app.db);
    expect(await repo.count({ filter: { code: "LC" } })).toBe(1);
    expect((await repo.findOne({ filter: { code: "ADJ" } }))?.get("title")).toBe("Renamed");
    await repo.update({ filter: { code: "ADJ" }, values: { title: "Stock adjustment" } });
  });
});

describe("post and cancel", () => {
  it("keeps the moving average and a running balance on every move", async () => {
    await ledger.post(receive("rebar", "10", "2000"));
    await ledger.post(receive("rebar", "30", "2400"));
    const issued = await ledger.post(issue("rebar", "15"));
    expect(issued.moves).toMatchObject([
      { qty: "-15.0000", unitCost: "2300.000000", value: "-34500.00", qtyAfter: "25.0000" },
    ]);
    // The project is an attribute of the issue: it does not split the stock.
    expect(await balance("rebar")).toMatchObject([{ qty: "25.0000", value: "57500.00" }]);
    const move = await app.db
      .getRepository("mhdInvMoves")
      .findOne({ filter: { id: issued.moves[0]!.id } });
    expect(move!.get("attributes")).toEqual({ project: "7" });
  });

  it("posts and cancels against the same balance", async () => {
    const r = receive("cement", "40", "2300");
    await ledger.post(r);
    const i: PostInput = {
      ...issue("cement", "15"),
      lines: [{ lineId: "9", item: "cement", warehouse: "w1", qty: "15" }],
    };
    const posted = await ledger.post(i);
    expect(posted).toMatchObject({ kind: "post", transactionType: "ISS-PRJ", affectsCost: true });
    expect(await balance("cement")).toMatchObject([
      { qty: "25.0000", value: "57500.00", unitCost: "2300.000000", lastPostingDate: "2026-12-02" },
    ]);

    const cancelled = await ledger.cancel({
      sourceCollection: i.sourceCollection,
      sourceId: i.sourceId,
      postingDate: "2026-12-03",
      reason: "Wrong project",
    });
    expect(cancelled.moves).toMatchObject([{ qty: "15.0000", value: "34500.00", lineId: "9" }]);
    expect(await balance("cement")).toMatchObject([{ qty: "40.0000", value: "92000.00" }]);
    const reversal = await app.db
      .getRepository("mhdInvMoves")
      .findOne({ filter: { id: cancelled.moves[0]!.id } });
    expect(String(reversal!.get("reversalOfId"))).toBe(posted.moves[0]!.id);

    expect(await codeOf(ledger.post(i))).toBe("ALREADY_POSTED");
    expect(await codeOf(ledger.cancel({ ...i, postingDate: "2026-12-03" }))).toBe(
      "ALREADY_CANCELLED",
    );
    expect(
      await codeOf(
        ledger.cancel({
          sourceCollection: "inv_issues",
          sourceId: "nope",
          postingDate: "2026-12-03",
        }),
      ),
    ).toBe("NOT_POSTED");
  });

  it("writes nothing when one line fails", async () => {
    await ledger.post(receive("sand", "5", "10"));
    const before = await app.db.getRepository("mhdInvMoves").count();
    const bad: PostInput = {
      ...issue("sand", "1"),
      lines: [
        { lineId: "1", item: "sand", warehouse: "w1", qty: "3" },
        { lineId: "2", item: "sand", warehouse: "w1", qty: "3" },
      ],
    };
    expect(await codeOf(ledger.post(bad))).toBe("INSUFFICIENT_STOCK");
    expect(await app.db.getRepository("mhdInvMoves").count()).toBe(before);
    expect(
      await app.db.getRepository("mhdInvPostings").count({ filter: { sourceId: bad.sourceId } }),
    ).toBe(0);
    expect(await balance("sand")).toMatchObject([{ qty: "5.0000" }]);
    // The document can be posted once it is fixed.
    expect(await codeOf(ledger.post({ ...bad, lines: bad.lines.slice(0, 1) }))).toBeNull();
  });

  it("refuses backdated postings, unknown and disabled types", async () => {
    await ledger.post(receive("gravel", "5", "10", "2026-12-10"));
    expect(await codeOf(ledger.post(issue("gravel", "1", "2026-12-09")))).toBe("BACKDATED");
    expect(await codeOf(ledger.post({ ...issue("gravel", "1"), transactionType: "NOPE" }))).toBe(
      "UNKNOWN_TRANSACTION_TYPE",
    );
    await app.db
      .getRepository("mhdInvTransactionTypes")
      .update({ filter: { code: "ADJ" }, values: { enabled: false } });
    expect(
      await codeOf(ledger.post({ ...issue("gravel", "1", "2026-12-10"), transactionType: "ADJ" })),
    ).toBe("TRANSACTION_TYPE_DISABLED");
    expect(await codeOf(ledger.post({ ...issue("gravel", "1"), postingDate: "12/10/2026" }))).toBe(
      "INVALID_INPUT",
    );
  });

  it("records the document date apart from the posting date", async () => {
    const r = { ...receive("tiles", "1", "1", "2026-12-02"), documentDate: "2026-11-28" };
    const result = await ledger.post(r);
    const move = await app.db
      .getRepository("mhdInvMoves")
      .findOne({ filter: { id: result.moves[0]!.id } });
    expect(move!.get("postingDate")).toBe("2026-12-02");
    expect(move!.get("documentDate")).toBe("2026-11-28");
  });
});

describe("concurrency", () => {
  it("never loses an update: 20 issues at once against 50 units", async () => {
    await ledger.post(receive("steel", "50", "3"));
    const results = await Promise.allSettled(
      Array.from({ length: 20 }, () =>
        ledger.post({
          ...issue("steel", "3"),
          lines: [{ lineId: "1", item: "steel", warehouse: "w1", qty: "3" }],
        }),
      ),
    );
    const ok = results.filter((r) => r.status === "fulfilled").length;
    const refused = results.filter(
      (r) => r.status === "rejected" && (r.reason as InventoryError).code === "INSUFFICIENT_STOCK",
    ).length;
    const other = results
      .filter((r) => r.status === "rejected")
      .map((r) => String((r as PromiseRejectedResult).reason))
      .filter((reason) => !reason.includes("INSUFFICIENT_STOCK") && !reason.includes("Not enough"));
    expect([ok, refused], other.join("\n")).toEqual([16, 4]);
    expect(await balance("steel")).toMatchObject([{ qty: "2.0000", value: "6.00" }]);
    expect(await sumOfMoves("steel")).toEqual({ qty: 2, value: 600 });
  });

  it("posts a document once when two users post it at the same time", async () => {
    await ledger.post(receive("paint", "10", "1"));
    const same = {
      ...issue("paint", "1"),
      lines: [{ lineId: "1", item: "paint", warehouse: "w1", qty: "1" }],
    };
    const results = await Promise.allSettled([
      ledger.post(same),
      ledger.post(same),
      ledger.post(same),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await balance("paint")).toMatchObject([{ qty: "9.0000" }]);
  });

  it("creates a new balance once when receipts arrive together", async () => {
    await Promise.all(
      Array.from({ length: 10 }, (_, i) => ledger.post(receive("pipes", "1", String(i + 1)))),
    );
    expect(await balance("pipes")).toMatchObject([{ qty: "10.0000", value: "55.00" }]);
  });
});

describe("REST", () => {
  it("refuses generic writes to the ledger, even for root", async () => {
    const root = await app.agent().login(1, "root");
    const create = await root.resource("mhdInvMoves").create({ values: { item: "x" } });
    expect(create.status).toBe(403);
    const destroy = await root.resource("mhdInvBalances").destroy({ filterByTk: 1 });
    expect(destroy.status).toBe(403);
    const list = await root.resource("mhdInvBalances").list();
    expect(list.status).toBe(200);
  });
});
