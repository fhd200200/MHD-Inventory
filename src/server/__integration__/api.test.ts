import type { Model } from "@nocobase/database";
import { createMockServer, type MockServer } from "@nocobase/test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import MhdInventoryServer from "../plugin";

let app: MockServer;
type Agent = ReturnType<MockServer["agent"]>;
let root: Agent;
let keeper: Agent;
let clerk: Agent;
let blind: Agent;

/** Calls an `mhdInventory` action: `{ status, data, error }`. */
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
  for (const doc of ["receipts", "issues", "transfers"]) {
    await collection(doc, [
      field("code", "string"),
      field("status", "string"),
      field("approval_status", "string"),
      field("doc_date", "dateOnly"),
      m2o("warehouse", "warehouses"),
      m2o("to_warehouse", "warehouses"),
      m2o("project", "projects"),
      field("total", "decimal", { precision: 20, scale: 2 }),
      field("pages", "integer"),
    ]);
    await collection(`${doc}_lines`, [
      m2o("item", "items"),
      m2o("doc", doc),
      field("quantity", "decimal", { precision: 20, scale: 4 }),
      field("factor", "decimal", { precision: 20, scale: 4 }),
      field("unit_cost", "decimal", { precision: 20, scale: 6 }),
      field("amount", "decimal", { precision: 20, scale: 2 }),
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
  await roles.create({
    values: {
      name: "keeper",
      strategy: { actions: ["view", "create", "update"] },
      snippets: ["pm.mhd-inventory.post", "pm.mhd-inventory.cancel"],
    },
  });
  await roles.create({
    values: { name: "clerk", strategy: { actions: ["view", "create", "update"] } },
  });
  await roles.create({
    values: { name: "blind", strategy: { actions: [] }, snippets: ["pm.mhd-inventory.post"] },
  });
  const users = app.db.getRepository("users");
  const make = async (username: string, role: string) =>
    app.agent().login((await users.create({ values: { username, roles: [role] } })) as Model, role);
  root = await app.agent().login(1, "root");
  keeper = await make("keeper", "keeper");
  clerk = await make("clerk", "clerk");
  blind = await make("blind", "blind");

  for (const [c, name] of [
    ["items", "Rebar 16"],
    ["items", "Cement"],
    ["warehouses", "Main"],
    ["warehouses", "Site"],
    ["projects", "Villa 12"],
  ]) {
    await app.db.getRepository(c!).create({ values: { name } });
  }
});

afterAll(async () => {
  await app?.destroy();
});

const config = (extra: object = {}) => ({
  linesField: "lines",
  statusField: "status",
  statuses: { draft: "draft", posted: "posted", cancelled: "cancelled" },
  postingDateField: "doc_date",
  line: { item: "item", warehouse: "doc.warehouse", qty: "quantity", factor: "factor" },
  ...extra,
});

async function createDoc(
  name: string,
  values: object,
  lines: Array<{ item_id: number; quantity: string; unit_cost?: string; factor?: string }>,
) {
  const doc = await app.db.getRepository(name).create({ values: { status: "draft", ...values } });
  for (const line of lines) {
    await app.db
      .getRepository(`${name}_lines`)
      .create({ values: { ...line, doc_id: doc.get("id") } });
  }
  return doc.get("id") as number;
}

const balance = async (item: number, warehouse: number) =>
  (
    await app.db
      .getRepository("mhdInvBalances")
      .findOne({ filter: { item: String(item), warehouse: String(warehouse) } })
  )?.toJSON() as Record<string, unknown> | undefined;

describe("profiles", () => {
  it("need the configure permission", async () => {
    expect((await call(keeper, "listProfiles")).status).toBe(403);
    expect((await call(root, "listProfiles")).status).toBe(200);
  });

  it("are checked against the collections", async () => {
    const save = (values: object) =>
      call(root, "saveProfile", {
        collectionName: "receipts",
        title: "Receipt",
        transactionType: "RCV-PO",
        ...values,
      });
    const bad = [
      { config: config({ linesField: "code" }) },
      { config: config({ line: { item: "nope", warehouse: "doc.warehouse", qty: "quantity" } }) },
      { config: config({ line: { item: "item", warehouse: "doc.warehouse", qty: "quantity" } }) },
      { config: config(), transactionType: "NOPE" },
      { config: config({ statusField: "missing" }) },
      { config: config({ postingDateField: "code" }) },
      { config: config({ statuses: { draft: "draft", posted: "draft", cancelled: "cancelled" } }) },
      { collectionName: "mhdInvMoves", config: config() },
      { config: { ...config(), extra: 1 } },
      // The document total goes to a number field of the document.
      { config: config({ writeBack: { documentValue: "code" } }) },
      { config: config({ writeBack: { documentValue: "missing" } }) },
      // A value has cents: a whole-number field cannot hold it.
      { config: config({ writeBack: { documentValue: "pages" } }) },
    ];
    for (const values of bad) {
      const res = await save(values);
      expect(res.status, JSON.stringify(values)).toBeGreaterThanOrEqual(400);
    }
    const ok = await save({
      config: config({
        line: {
          item: "item",
          warehouse: "doc.warehouse",
          qty: "quantity",
          unitCost: "unit_cost",
          factor: "factor",
        },
      }),
    });
    expect(ok.status, JSON.stringify(ok.error)).toBe(200);
  });

  it("set up issues with a condition, attributes and write-back, and transfers", async () => {
    const issue = await call(root, "saveProfile", {
      collectionName: "issues",
      title: "Material issue",
      transactionType: "ISS-PRJ",
      config: config({
        condition: { approval_status: "approved" },
        attributes: { project: "doc.project" },
        writeBack: { unitCost: "unit_cost", value: "amount", documentValue: "total" },
      }),
    });
    expect(issue.status, JSON.stringify(issue.error)).toBe(200);
    const transfer = await call(root, "saveProfile", {
      collectionName: "transfers",
      title: "Transfer",
      transactionType: "TRF",
      config: config({
        line: {
          item: "item",
          warehouse: "doc.warehouse",
          toWarehouse: "doc.to_warehouse",
          qty: "quantity",
        },
      }),
    });
    expect(transfer.status, JSON.stringify(transfer.error)).toBe(200);
    expect((await call(root, "listProfiles")).data).toHaveLength(3);
  });
});

describe("posting documents", () => {
  let receipt: number;
  let issue: number;

  it("posts a receipt, converting units, and marks it posted", async () => {
    // 2 lines: 10 t at 2,000/t; 30,000 kg (factor 0.001 → 30 t) at 2.4/kg (2,400/t).
    receipt = await createDoc("receipts", { warehouse_id: 1, doc_date: "2026-12-01" }, [
      { item_id: 1, quantity: "10", unit_cost: "2000" },
      { item_id: 1, quantity: "30000", factor: "0.001", unit_cost: "2.4" },
    ]);
    const res = await call(keeper, "post", { collection: "receipts", filterByTk: receipt });
    expect(res.status, JSON.stringify(res.error)).toBe(200);
    expect(await balance(1, 1)).toMatchObject({
      qty: "40.0000",
      value: "92000.00",
      unitCost: "2300.000000",
    });
    const doc = await app.db.getRepository("receipts").findOne({ filterByTk: receipt });
    expect(doc!.get("status")).toBe("posted");
    const again = await call(keeper, "post", { collection: "receipts", filterByTk: receipt });
    expect([again.status, again.error?.code]).toEqual([409, "WRONG_STATUS"]);
  });

  it("previews without writing", async () => {
    issue = await createDoc("issues", { warehouse_id: 1, project_id: 1, doc_date: "2026-12-02" }, [
      { item_id: 1, quantity: "15" },
    ]);
    const before = await app.db.getRepository("mhdInvMoves").count();
    const res = await call(keeper, "preview", { collection: "issues", filterByTk: issue });
    expect(res.status, JSON.stringify(res.error)).toBe(200);
    expect((res.data as { moves: unknown[] }).moves).toMatchObject([{ value: "-34500.00" }]);
    expect(await app.db.getRepository("mhdInvMoves").count()).toBe(before);
  });

  it("waits for the condition, then posts the issue with cost write-back", async () => {
    const blocked = await call(keeper, "post", { collection: "issues", filterByTk: issue });
    expect([blocked.status, blocked.error?.code]).toEqual([409, "CONDITION_NOT_MET"]);
    await app.db
      .getRepository("issues")
      .update({ filterByTk: issue, values: { approval_status: "approved" } });
    const res = await call(keeper, "post", { collection: "issues", filterByTk: issue });
    expect(res.status, JSON.stringify(res.error)).toBe(200);
    const line = await app.db.getRepository("issues_lines").findOne({ filter: { doc_id: issue } });
    expect(Number(line!.get("unit_cost"))).toBe(2300);
    expect(Number(line!.get("amount"))).toBe(34500);
    // The document's total value, set with its status.
    const doc = await app.db.getRepository("issues").findOne({ filterByTk: issue });
    expect([doc!.get("status"), Number(doc!.get("total"))]).toEqual(["posted", 34500]);
    const move = await app.db
      .getRepository("mhdInvMoves")
      .findOne({ filter: { sourceCollection: "issues" } });
    expect(move!.get("attributes")).toEqual({ project: "1" });
    expect(await balance(1, 1)).toMatchObject({ qty: "25.0000", value: "57500.00" });
  });

  it("rewrites after-posting values from the ledger: lists, then writes and logs", async () => {
    // Values written wrong (as by a bug): straight in the database, past the lock.
    await app.db
      .getModel("issues_lines")
      .update({ unit_cost: 1, amount: 1 }, { where: { doc_id: issue }, hooks: false });
    await app.db.getModel("issues").update({ total: 0 }, { where: { id: issue }, hooks: false });
    const values = { collection: "issues", filterByTk: issue };
    expect((await call(keeper, "rewriteValues", values)).status).toBe(403);

    const preview = await call(root, "rewriteValues", values);
    expect(preview.status, JSON.stringify(preview.error)).toBe(200);
    const listed = preview.data as {
      applied: boolean;
      documents: number;
      changed: number;
      changes: Array<{ lineId?: string; field: string; old: unknown; new: string }>;
    };
    expect([listed.applied, listed.documents, listed.changed]).toEqual([false, 1, 1]);
    expect(listed.changes.map((c) => [c.field, Number(c.old), c.new, !!c.lineId])).toEqual([
      ["unit_cost", 1, "2300.000000", true],
      ["amount", 1, "34500.00", true],
      ["total", 0, "34500.00", false],
    ]);
    // Listing writes nothing.
    let doc = await app.db.getRepository("issues").findOne({ filterByTk: issue });
    expect(Number(doc!.get("total"))).toBe(0);

    const applied = await call(root, "rewriteValues", { ...values, apply: true });
    expect(applied.status, JSON.stringify(applied.error)).toBe(200);
    expect((applied.data as { applied: boolean }).applied).toBe(true);
    doc = await app.db.getRepository("issues").findOne({ filterByTk: issue });
    expect([doc!.get("status"), Number(doc!.get("total"))]).toEqual(["posted", 34500]);
    const line = await app.db.getRepository("issues_lines").findOne({ filter: { doc_id: issue } });
    expect([Number(line!.get("unit_cost")), Number(line!.get("amount"))]).toEqual([2300, 34500]);
    const log = await app.db
      .getRepository("mhdInvValueRewrites")
      .find({ filter: { sourceCollection: "issues" } });
    expect(log).toHaveLength(1);
    expect(log[0].get("sourceId")).toBe(String(issue));
    expect(log[0].get("changes")).toHaveLength(3);
    expect(log[0].get("userId")).toBeTruthy();

    // Nothing left to change, and nothing in other dates.
    const again = await call(root, "rewriteValues", { collection: "issues" });
    expect((again.data as { changed: number; documents: number }).changed).toBe(0);
    const later = await call(root, "rewriteValues", { collection: "issues", from: "2027-01-01" });
    expect((later.data as { documents: number }).documents).toBe(0);
    // A profile that writes nothing back.
    const none = await call(root, "rewriteValues", { collection: "receipts" });
    expect([none.status, none.error?.code]).toEqual([400, "NO_WRITE_BACK"]);
  });

  it("cancels: reversing moves, status cancelled, once", async () => {
    const res = await call(keeper, "cancel", {
      collection: "issues",
      filterByTk: issue,
      postingDate: "2026-12-03",
      reason: "Wrong project",
    });
    expect(res.status, JSON.stringify(res.error)).toBe(200);
    expect(await balance(1, 1)).toMatchObject({ qty: "40.0000", value: "92000.00" });
    const doc = await app.db.getRepository("issues").findOne({ filterByTk: issue });
    expect(doc!.get("status")).toBe("cancelled");
    // The total stays: the reversal is in the ledger.
    expect(Number(doc!.get("total"))).toBe(34500);
    const again = await call(keeper, "cancel", {
      collection: "issues",
      filterByTk: issue,
      postingDate: "2026-12-03",
    });
    expect(again.error?.code).toBe("WRONG_STATUS");
  });

  it("transfers between warehouses", async () => {
    const id = await createDoc(
      "transfers",
      { warehouse_id: 1, to_warehouse_id: 2, doc_date: "2026-12-04" },
      [{ item_id: 1, quantity: "10" }],
    );
    const res = await call(keeper, "post", { collection: "transfers", filterByTk: id });
    expect(res.status, JSON.stringify(res.error)).toBe(200);
    expect(await balance(1, 2)).toMatchObject({ qty: "10.0000", value: "23000.00" });
  });
});

describe("posted documents are read-only", () => {
  const code = async (p: Promise<unknown>) => {
    try {
      await p;
      return null;
    } catch (error) {
      return (error as { code?: string }).code ?? String(error);
    }
  };

  it("refuses edits and deletes of a posted document and its lines", async () => {
    const id = await createDoc("receipts", { warehouse_id: 1, doc_date: "2026-12-04" }, [
      { item_id: 2, quantity: "2", unit_cost: "5" },
    ]);
    expect((await call(keeper, "post", { collection: "receipts", filterByTk: id })).status).toBe(
      200,
    );
    const docs = app.db.getRepository("receipts");
    const lines = app.db.getRepository("receipts_lines");
    const line = await lines.findOne({ filter: { doc_id: id } });
    expect(await code(docs.update({ filterByTk: id, values: { code: "X" } }))).toBe(
      "DOCUMENT_POSTED",
    );
    expect(await code(docs.destroy({ filterByTk: id }))).toBe("DOCUMENT_POSTED");
    expect(
      await code(
        lines.update({ filterByTk: line!.get("id") as number, values: { quantity: "9" } }),
      ),
    ).toBe("DOCUMENT_POSTED");
    expect(await code(lines.destroy({ filterByTk: line!.get("id") as number }))).toBe(
      "DOCUMENT_POSTED",
    );
    expect(await code(lines.create({ values: { item_id: 1, quantity: "1", doc_id: id } }))).toBe(
      "DOCUMENT_POSTED",
    );
    // Moving a line of a draft into the posted document is refused too.
    const draft = await createDoc("receipts", { warehouse_id: 1 }, [
      { item_id: 2, quantity: "1", unit_cost: "1" },
    ]);
    const draftLine = await lines.findOne({ filter: { doc_id: draft } });
    expect(
      await code(
        lines.update({ filterByTk: draftLine!.get("id") as number, values: { doc_id: id } }),
      ),
    ).toBe("DOCUMENT_POSTED");
    // Bulk writes by filter.
    expect(await code(docs.update({ filter: { id }, values: { code: "Y" } }))).toBe(
      "DOCUMENT_POSTED",
    );
    expect(await code(app.db.getModel("receipts").update({ code: "Z" }, { where: { id } }))).toBe(
      "DOCUMENT_POSTED",
    );
    // Through the REST API: a clear 4xx error.
    const res = await root.resource("receipts").update({ filterByTk: id, values: { code: "X" } });
    expect(res.status).toBe(409);
    // Drafts stay editable.
    expect(await code(docs.update({ filterByTk: draft, values: { code: "D" } }))).toBeNull();
  });

  it("lets only Post and Cancel set those statuses", async () => {
    const docs = app.db.getRepository("receipts");
    expect(await code(docs.create({ values: { status: "posted", warehouse_id: 1 } }))).toBe(
      "STATUS_PROTECTED",
    );
    const draft = await createDoc("receipts", { warehouse_id: 1 }, []);
    expect(await code(docs.update({ filterByTk: draft, values: { status: "posted" } }))).toBe(
      "STATUS_PROTECTED",
    );
    expect(await code(docs.update({ filterByTk: draft, values: { status: "cancelled" } }))).toBe(
      "STATUS_PROTECTED",
    );
  });
});

describe("permissions", () => {
  it("need the post permission and access to the document", async () => {
    const id = await createDoc("receipts", { warehouse_id: 1, doc_date: "2026-12-05" }, [
      { item_id: 2, quantity: "1", unit_cost: "1" },
    ]);
    expect((await call(clerk, "post", { collection: "receipts", filterByTk: id })).status).toBe(
      403,
    );
    const hidden = await call(blind, "post", { collection: "receipts", filterByTk: id });
    expect([hidden.status, hidden.error?.code]).toEqual([403, "FORBIDDEN"]);
    const none = await call(keeper, "post", { collection: "projects", filterByTk: 1 });
    expect(none.error?.code).toBe("NO_PROFILE");
  });

  it("post and cancel per collection, within the action's data scope", async () => {
    // Post to stock on receipts of warehouse 1 only; Cancel posting on no collection.
    const scope = await app.db.getRepository("dataSourcesRolesResourcesScopes").create({
      values: {
        dataSourceKey: "main",
        resourceName: "receipts",
        name: "Main",
        scope: { warehouse_id: 1 },
      },
    });
    await app.db.getRepository("roles").create({
      values: {
        name: "poster",
        strategy: { actions: ["view"] },
        resources: [
          {
            dataSourceKey: "main",
            name: "receipts",
            usingActionsConfig: true,
            actions: [{ name: "view" }, { name: "mhdInvPost", scopeId: scope.get("id") }],
          },
        ],
      },
    });
    const user = await app.db.getRepository("users").create({
      values: { username: "poster", roles: ["poster"] },
    });
    const poster = await app.agent().login(user as Model, "poster");
    const doc = (warehouse: number) =>
      createDoc("receipts", { warehouse_id: warehouse, doc_date: "2026-12-05" }, [
        { item_id: 2, quantity: "1", unit_cost: "1" },
      ]);
    const main = await doc(1);
    const site = await doc(2);

    // The action is offered in the collection's permissions, and the buttons know it.
    const offered = await root.resource("availableActions").list();
    const names = (offered.body.data as Array<{ name: string }>).map((a) => a.name);
    expect(names).toEqual(expect.arrayContaining(["mhdInvPost", "mhdInvCancel"]));
    const info = await call(poster, "profileInfo", { collection: "receipts" });
    expect(info.data).toMatchObject({
      profile: { canPost: true, canCancel: false, postScoped: true, cancelScoped: false },
    });
    // The Post button shows only on the documents within the scope.
    const allowed = (operation: string, keys: unknown[]) =>
      call(poster, "allowedDocuments", { collection: "receipts", operation, keys });
    expect((await allowed("post", [main, site])).data).toEqual({ keys: [main] });
    expect((await allowed("cancel", [main, site])).data).toEqual({ keys: [] });
    expect(
      (
        await call(keeper, "allowedDocuments", {
          collection: "receipts",
          operation: "post",
          keys: [main, site],
        })
      ).data,
    ).toMatchObject({ keys: expect.arrayContaining([main, site]) });
    expect(
      (
        await allowed(
          "post",
          Array.from({ length: 201 }, (_, i) => i),
        )
      ).status,
    ).toBe(400);
    expect(
      (await call(poster, "available", { collection: "receipts", filterByTk: main })).status,
    ).toBe(200);
    // The scope holds for the stock of the lines too: outside it, or a form not yet
    // saved (which a scope cannot be checked against), is refused.
    const stockOf = (values: object) =>
      call(poster, "available", { collection: "receipts", ...values });
    expect((await stockOf({ filterByTk: site })).status).toBe(403);
    const unsaved = { warehouse: { id: 2 }, lines: [{ item: { id: 2 }, quantity: "1" }] };
    expect((await stockOf({ values: unsaved })).status).toBe(403);

    const outside = await call(poster, "post", { collection: "receipts", filterByTk: site });
    expect([outside.status, outside.error?.code]).toEqual([403, "FORBIDDEN"]);
    expect(
      (await call(poster, "preview", { collection: "receipts", filterByTk: site })).status,
    ).toBe(403);
    expect(
      (await call(poster, "preview", { collection: "receipts", filterByTk: main })).status,
    ).toBe(200);
    const posted = await call(poster, "post", { collection: "receipts", filterByTk: main });
    expect(posted.status, JSON.stringify(posted.error)).toBe(200);
    const cancel = await call(poster, "cancel", { collection: "receipts", filterByTk: main });
    expect([cancel.status, cancel.error?.code]).toEqual([403, "FORBIDDEN"]);
    // Another collection's documents stay out of reach.
    expect((await call(poster, "profileInfo", { collection: "issues" })).data).toMatchObject({
      profile: { canPost: false, canCancel: false },
    });
    // Earlier versions' plugin-wide permissions still cover every collection; the
    // cancel one allowed previews too.
    await app.db.getRepository("roles").create({
      values: {
        name: "canceller",
        strategy: { actions: ["view"] },
        snippets: ["pm.mhd-inventory.cancel"],
      },
    });
    const canceller = await app
      .agent()
      .login(
        (await app.db
          .getRepository("users")
          .create({ values: { username: "canceller", roles: ["canceller"] } })) as Model,
        "canceller",
      );
    expect(
      (await call(canceller, "preview", { collection: "receipts", filterByTk: site })).status,
    ).toBe(200);
    expect(
      (await call(canceller, "post", { collection: "receipts", filterByTk: site })).status,
    ).toBe(403);
    // Earlier versions' plugin-wide permission still covers every collection.
    expect((await call(keeper, "post", { collection: "receipts", filterByTk: site })).status).toBe(
      200,
    );
  });
});

describe("settings", () => {
  it("close periods and allow negative stock per warehouse", async () => {
    expect((await call(root, "saveSettings", { lockedThrough: "2026-12-05" })).status).toBe(200);
    const id = await createDoc("receipts", { warehouse_id: 2, doc_date: "2026-12-05" }, [
      { item_id: 2, quantity: "1", unit_cost: "1" },
    ]);
    const closed = await call(keeper, "post", { collection: "receipts", filterByTk: id });
    expect(closed.error?.code).toBe("PERIOD_CLOSED");
    // Nothing was written: still a draft.
    const doc = await app.db.getRepository("receipts").findOne({ filterByTk: id });
    expect(doc!.get("status")).toBe("draft");
    await call(root, "saveSettings", { lockedThrough: null });

    const issue = await createDoc(
      "issues",
      { warehouse_id: 2, approval_status: "approved", doc_date: "2026-12-06" },
      [{ item_id: 2, quantity: "5" }],
    );
    expect(
      (await call(keeper, "post", { collection: "issues", filterByTk: issue })).error?.code,
    ).toBe("INSUFFICIENT_STOCK");
    await call(root, "saveWarehouseRule", { warehouse: 2, allowNegative: true });
    const res = await call(keeper, "post", { collection: "issues", filterByTk: issue });
    expect(res.status, JSON.stringify(res.error)).toBe(200);
    expect((await call(root, "listWarehouseRules")).data).toMatchObject([
      { warehouse: "2", allowNegative: true },
    ]);
  });

  it("add transaction types; built-in actions stay", async () => {
    const add = await call(root, "saveType", {
      code: "ISS-SUB",
      title: "Issue to subcontractor",
      action: "issue",
    });
    expect(add.status, JSON.stringify(add.error)).toBe(200);
    const change = await call(root, "saveType", { code: "RCV-PO", title: "x", action: "issue" });
    expect(change.error?.code).toBe("INVALID_INPUT");
    const bad = await call(root, "saveType", { code: "bad code", title: "x", action: "issue" });
    expect(bad.status).toBe(400);
    expect((await call(root, "listTypes")).data).toHaveLength(10);
  });
});

describe("reading", () => {
  it("tells the buttons about the profile and the user's rights", async () => {
    const keeperInfo = await call(keeper, "profileInfo", { collection: "issues" });
    expect(keeperInfo.data).toMatchObject({
      profile: { statusField: "status", linesField: "lines", canPost: true, canCancel: true },
    });
    const clerkInfo = await call(clerk, "profileInfo", { collection: "issues" });
    expect(clerkInfo.data).toMatchObject({ profile: { canPost: false, canCancel: false } });
    expect((await call(clerk, "profileInfo", { collection: "projects" })).data).toEqual({
      profile: null,
    });
  });

  it("lists balances and moves with labels", async () => {
    await call(root, "saveSettings", {
      itemsCollection: "items",
      warehousesCollection: "warehouses",
    });
    const res = await call(keeper, "balances", { item: 1, warehouse: 1 });
    expect(res.status, JSON.stringify(res.error)).toBe(200);
    expect((res.data as { items: unknown[] }).items).toMatchObject([
      { itemLabel: "Rebar 16", warehouseLabel: "Main", qty: "30.0000" },
    ]);
    const moves = await call(keeper, "moves", { item: 1, warehouse: 2 });
    expect((moves.data as { total: number }).total).toBe(1);
    expect((await call(clerk, "balances", {})).status).toBe(403);
    expect((await call(keeper, "moves", { sourceId: 1 })).error?.code).toBe("INVALID_INPUT");
  });

  it("describes collections for the profile editor", async () => {
    const res = await call(root, "metadata");
    const issues = (
      res.data as { collections: Array<{ name: string; fields: Array<{ name: string }> }> }
    ).collections.find((c) => c.name === "issues");
    expect(issues?.fields.map((f) => f.name)).toEqual(
      expect.arrayContaining(["status", "lines", "warehouse"]),
    );
  });
});

describe("review fixes", () => {
  it("refuses a post whose preview is out of date", async () => {
    const gravel = (await app.db.getRepository("items").create({ values: { name: "Gravel" } })).get(
      "id",
    ) as number;
    const receipt = (unitCost: string) =>
      createDoc("receipts", { warehouse_id: 2, doc_date: "2026-12-10" }, [
        { item_id: gravel, quantity: "10", unit_cost: unitCost },
      ]);
    const first = await receipt("5");
    expect((await call(keeper, "post", { collection: "receipts", filterByTk: first })).status).toBe(
      200,
    );
    const issueId = await createDoc(
      "issues",
      { warehouse_id: 2, project_id: 1, doc_date: "2026-12-11", approval_status: "approved" },
      [{ item_id: gravel, quantity: "4" }],
    );
    const preview = async () =>
      (await call(keeper, "preview", { collection: "issues", filterByTk: issueId })).data as {
        planKey: string;
        moves: Array<{ value: string }>;
      };
    const seen = await preview();
    expect(seen.moves).toMatchObject([{ value: "-20.00" }]);

    // Another receipt at a higher cost changes the average before the user confirms.
    const second = await receipt("15");
    expect(
      (await call(keeper, "post", { collection: "receipts", filterByTk: second })).status,
    ).toBe(200);
    const stale = await call(keeper, "post", {
      collection: "issues",
      filterByTk: issueId,
      planKey: seen.planKey,
    });
    expect([stale.status, stale.error?.code]).toEqual([409, "PLAN_CHANGED"]);
    expect(await balance(gravel, 2)).toMatchObject({ qty: "20.0000", value: "200.00" });

    const fresh = await preview();
    expect(fresh.moves).toMatchObject([{ value: "-40.00" }]);

    // The same moves charged to another project are not what the user confirmed.
    const projectB = (
      await app.db.getRepository("projects").create({ values: { name: "Tower B" } })
    ).get("id") as number;
    await app.db
      .getRepository("issues")
      .update({ filterByTk: issueId, values: { project_id: projectB } });
    const otherProject = await call(keeper, "post", {
      collection: "issues",
      filterByTk: issueId,
      planKey: fresh.planKey,
    });
    expect([otherProject.status, otherProject.error?.code]).toEqual([409, "PLAN_CHANGED"]);
    await app.db.getRepository("issues").update({ filterByTk: issueId, values: { project_id: 1 } });

    // The same moves on another posting date are not what the user confirmed either.
    const issues = app.db.getRepository("issues");
    await issues.update({ filterByTk: issueId, values: { doc_date: "2026-12-12" } });
    const moved = await call(keeper, "post", {
      collection: "issues",
      filterByTk: issueId,
      planKey: fresh.planKey,
    });
    expect([moved.status, moved.error?.code]).toEqual([409, "PLAN_CHANGED"]);

    const ok = await call(keeper, "post", {
      collection: "issues",
      filterByTk: issueId,
      planKey: (await preview()).planKey,
    });
    expect(ok.status, JSON.stringify(ok.error)).toBe(200);
  });

  it("writes the cost back per line unit", async () => {
    const sand = (await app.db.getRepository("items").create({ values: { name: "Sand" } })).get(
      "id",
    ) as number;
    const receipt = await createDoc("receipts", { warehouse_id: 2, doc_date: "2026-12-12" }, [
      { item_id: sand, quantity: "10", unit_cost: "100" },
    ]);
    expect(
      (await call(keeper, "post", { collection: "receipts", filterByTk: receipt })).status,
    ).toBe(200);
    // 3,000 kg issued, 0.001 t per kg: 3 t at 100 per t, so 0.1 per kg.
    const issueId = await createDoc(
      "issues",
      { warehouse_id: 2, project_id: 1, doc_date: "2026-12-13", approval_status: "approved" },
      [{ item_id: sand, quantity: "3000", factor: "0.001" }],
    );
    const res = await call(keeper, "post", { collection: "issues", filterByTk: issueId });
    expect(res.status, JSON.stringify(res.error)).toBe(200);
    const line = await app.db
      .getRepository("issues_lines")
      .findOne({ filter: { doc_id: issueId } });
    expect(Number(line!.get("unit_cost"))).toBe(0.1);
    expect(Number(line!.get("amount"))).toBe(300);
  });

  it("keeps a profile with postings: disable it instead", async () => {
    const res = await call(root, "deleteProfile", { collectionName: "receipts" });
    expect([res.status, res.error?.code]).toEqual([409, "PROFILE_IN_USE"]);
  });

  it("keeps the fields that mark posted documents once there are postings", async () => {
    const profiles = (await call(root, "listProfiles")).data as Array<{
      collectionName: string;
      title: string;
      transactionType: string;
      config: { statuses: Record<string, string> };
    }>;
    const receipts = profiles.find((p) => p.collectionName === "receipts")!;
    const save = (config: object, enabled = true) =>
      call(root, "saveProfile", {
        collectionName: "receipts",
        title: receipts.title,
        transactionType: receipts.transactionType,
        config,
        enabled,
      });
    const renamed = {
      ...receipts.config,
      statuses: { ...receipts.config.statuses, posted: "done" },
    };
    const res = await save(renamed);
    expect([res.status, res.error?.code]).toEqual([409, "PROFILE_IN_USE"]);
    // Other changes, such as disabling it, are fine.
    expect((await save(receipts.config, false)).status).toBe(200);
    expect((await save(receipts.config, true)).status).toBe(200);
  });

  it("guards lines linked through a custom source key", async () => {
    await collection("orders", [
      field("code", "string", { unique: true }),
      field("status", "string"),
      m2o("warehouse", "warehouses"),
    ]);
    await collection("orders_lines", [
      m2o("item", "items"),
      field("order_code", "string"),
      field("quantity", "decimal", { precision: 20, scale: 4 }),
      field("unit_cost", "decimal", { precision: 20, scale: 6 }),
    ]);
    await app.db.getRepository("collections.fields", "orders").create({
      values: {
        name: "lines",
        type: "hasMany",
        target: "orders_lines",
        foreignKey: "order_code",
        sourceKey: "code",
        interface: "o2m",
      },
      context: {},
    });
    const saved = await call(root, "saveProfile", {
      collectionName: "orders",
      title: "Order receipt",
      transactionType: "RCV-PO",
      config: {
        ...config({ postingDateField: null }),
        line: { item: "item", warehouse: "doc.warehouse", qty: "quantity", unitCost: "unit_cost" },
      },
    });
    expect(saved.status, JSON.stringify(saved.error)).toBe(200);
    const order = await app.db
      .getRepository("orders")
      .create({ values: { code: "PO-7", status: "draft", warehouse_id: 2 } });
    const line = await app.db
      .getRepository("orders_lines")
      .create({ values: { item_id: 1, order_code: "PO-7", quantity: "1", unit_cost: "3" } });
    const posted = await call(keeper, "post", {
      collection: "orders",
      filterByTk: order.get("id") as number,
    });
    expect(posted.status, JSON.stringify(posted.error)).toBe(200);
    const refused = await app.db
      .getRepository("orders_lines")
      .update({ filterByTk: line.get("id") as number, values: { quantity: "5" } })
      .then(
        () => null,
        (error: { code?: string }) => error.code,
      );
    expect(refused).toBe("DOCUMENT_POSTED");
  });

  it("guards the lines of every profile that shares a line collection", async () => {
    await collection("returns", [field("status", "string"), m2o("warehouse", "warehouses")]);
    await app.db.getRepository("collections.fields", "returns").create({
      values: {
        name: "lines",
        type: "hasMany",
        target: "receipts_lines",
        foreignKey: "return_id",
        interface: "o2m",
      },
      context: {},
    });
    const saved = await call(root, "saveProfile", {
      collectionName: "returns",
      title: "Site return",
      transactionType: "RCV-SITE",
      config: {
        ...config({ postingDateField: null }),
        line: { item: "item", warehouse: "doc.warehouse", qty: "quantity", unitCost: "unit_cost" },
      },
    });
    expect(saved.status, JSON.stringify(saved.error)).toBe(200);
    const ret = await app.db
      .getRepository("returns")
      .create({ values: { status: "draft", warehouse_id: 2 } });
    const retLine = await app.db.getRepository("receipts_lines").create({
      values: { item_id: 1, return_id: ret.get("id"), quantity: "1", unit_cost: "3" },
    });
    expect(
      (await call(keeper, "post", { collection: "returns", filterByTk: ret.get("id") as number }))
        .status,
    ).toBe(200);

    const lines = app.db.getRepository("receipts_lines");
    const update = (id: unknown) =>
      lines.update({ filterByTk: id as number, values: { quantity: "7" } }).then(
        () => null,
        (error: { code?: string }) => error.code,
      );
    // A line of the posted return, and a line of a posted receipt: both still guarded.
    expect(await update(retLine.get("id"))).toBe("DOCUMENT_POSTED");
    const postedReceipt = await app.db
      .getRepository("receipts")
      .findOne({ filter: { status: "posted" } });
    const receiptLine = await lines.findOne({ filter: { doc_id: postedReceipt!.get("id") } });
    expect(await update(receiptLine!.get("id"))).toBe("DOCUMENT_POSTED");
  });

  it("guards a document collection that is also another profile's lines", async () => {
    // Crates are documents (with their own lines) and also the lines of pallets.
    await collection("pallets", [field("status", "string"), m2o("warehouse", "warehouses")]);
    await collection("crates", [
      field("status", "string"),
      m2o("item", "items"),
      m2o("warehouse", "warehouses"),
      field("pallet_id", "bigInt"),
      field("quantity", "decimal", { precision: 20, scale: 4 }),
      field("unit_cost", "decimal", { precision: 20, scale: 6 }),
    ]);
    await collection("crate_lines", [
      m2o("item", "items"),
      field("crate_id", "bigInt"),
      field("quantity", "decimal", { precision: 20, scale: 4 }),
      field("unit_cost", "decimal", { precision: 20, scale: 6 }),
    ]);
    const hasMany = (source: string, target: string, foreignKey: string) =>
      app.db.getRepository("collections.fields", source).create({
        values: { name: "lines", type: "hasMany", target, foreignKey, interface: "o2m" },
        context: {},
      });
    await hasMany("pallets", "crates", "pallet_id");
    await hasMany("crates", "crate_lines", "crate_id");
    const line = {
      item: "item",
      warehouse: "doc.warehouse",
      qty: "quantity",
      unitCost: "unit_cost",
    };
    for (const collectionName of ["pallets", "crates"]) {
      const saved = await call(root, "saveProfile", {
        collectionName,
        title: collectionName,
        transactionType: "RCV-PO",
        config: { ...config({ postingDateField: null }), line },
      });
      expect(saved.status, JSON.stringify(saved.error)).toBe(200);
    }
    const pallet = await app.db
      .getRepository("pallets")
      .create({ values: { status: "draft", warehouse_id: 2 } });
    const crate = await app.db.getRepository("crates").create({
      values: {
        status: "draft",
        item_id: 1,
        warehouse_id: 2,
        pallet_id: pallet.get("id"),
        quantity: "1",
        unit_cost: "4",
      },
    });
    const posted = await call(keeper, "post", {
      collection: "pallets",
      filterByTk: pallet.get("id") as number,
    });
    expect(posted.status, JSON.stringify(posted.error)).toBe(200);
    const refused = await app.db
      .getRepository("crates")
      .update({ filterByTk: crate.get("id") as number, values: { quantity: "9" } })
      .then(
        () => null,
        (error: { code?: string }) => error.code,
      );
    expect(refused).toBe("DOCUMENT_POSTED");
  });

  it("makes a profile edit wait for a post in progress, then refuses it", async () => {
    await collection("slips", [field("status", "string"), m2o("warehouse", "warehouses")]);
    await collection("slips_lines", [
      m2o("item", "items"),
      field("slip_id", "bigInt"),
      field("quantity", "decimal", { precision: 20, scale: 4 }),
      field("unit_cost", "decimal", { precision: 20, scale: 6 }),
    ]);
    await app.db.getRepository("collections.fields", "slips").create({
      values: {
        name: "lines",
        type: "hasMany",
        target: "slips_lines",
        foreignKey: "slip_id",
        interface: "o2m",
      },
      context: {},
    });
    const line = {
      item: "item",
      warehouse: "doc.warehouse",
      qty: "quantity",
      unitCost: "unit_cost",
    };
    const profile = (posted: string) => ({
      collectionName: "slips",
      title: "Slips",
      transactionType: "RCV-PO",
      config: {
        ...config({
          postingDateField: null,
          statuses: { draft: "draft", posted, cancelled: "cancelled" },
        }),
        line,
      },
    });
    expect((await call(root, "saveProfile", profile("posted"))).status).toBe(200);

    // A post in progress: it holds the profile's shared lock and has written its
    // posting row, but has not committed yet.
    const transaction = await app.db.sequelize.transaction();
    await app.db.getModel("mhdInvDocumentProfiles").findOne({
      where: { collectionName: "slips" },
      transaction,
      lock: transaction.LOCK.SHARE,
    });
    await app.db.getModel("mhdInvPostings").create(
      {
        kind: "post",
        sourceCollection: "slips",
        sourceId: "1",
        transactionType: "RCV-PO",
        action: "receive",
        postingDate: "2026-12-14",
      },
      { transaction },
    );
    const edit = call(root, "saveProfile", profile("done"));
    await new Promise((resolve) => setTimeout(resolve, 300));
    await transaction.commit();
    const res = await edit;
    expect([res.status, res.error?.code]).toEqual([409, "PROFILE_IN_USE"]);
  });
});
