import type { Model } from "@nocobase/database";
import { createMockServer, type MockServer } from "@nocobase/test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import MhdInventoryServer from "../plugin";

let app: MockServer;
type Agent = ReturnType<MockServer["agent"]>;
let root: Agent;
let keeper: Agent;
let keeperId: number;
let clerkId: number;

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

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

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
  await collection("items", [field("name", "string")]);
  await collection("warehouses", [field("name", "string")]);
  for (const doc of ["receipts", "issues"]) {
    await collection(doc, [
      field("status", "string"),
      field("approval_status", "string"),
      field("doc_date", "dateOnly"),
      field("project", "string"),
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
  // What a cost-control workflow writes: one row per stock move, keyed by the move.
  await collection("costs", [
    field("move_id", "string", { unique: true }),
    field("source_collection", "string"),
    field("source_id", "string"),
    field("kind", "string"),
    field("project", "string"),
    field("amount", "decimal", { precision: 20, scale: 2 }),
  ]);
  await collection("notes", [field("text", "string")]);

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
  const users = app.db.getRepository("users");
  const keeperUser = await users.create({ values: { username: "keeper", roles: ["keeper"] } });
  const clerkUser = await users.create({ values: { username: "clerk", roles: ["clerk"] } });
  keeperId = keeperUser.get("id") as number;
  clerkId = clerkUser.get("id") as number;
  root = await app.agent().login(1, "root");
  keeper = await app.agent().login(keeperUser as Model, "keeper");

  for (const [c, name] of [
    ["items", "Rebar 16"],
    ["warehouses", "Main"],
  ]) {
    await app.db.getRepository(c!).create({ values: { name } });
  }
  const profile = (collectionName: string, transactionType: string, extra: object = {}) =>
    call(root, "saveProfile", {
      collectionName,
      title: collectionName,
      transactionType,
      config: {
        linesField: "lines",
        statusField: "status",
        statuses: { draft: "draft", posted: "posted", cancelled: "cancelled" },
        postingDateField: "doc_date",
        line: { item: "item", warehouse: "doc.warehouse", qty: "quantity" },
        ...extra,
      },
    });
  expect(
    (
      await profile("receipts", "RCV-PO", {
        line: { item: "item", warehouse: "doc.warehouse", qty: "quantity", unitCost: "unit_cost" },
      })
    ).status,
  ).toBe(200);
  expect(
    (await profile("issues", "ISS-PRJ", { attributes: { project: "doc.project" } })).status,
  ).toBe(200);
});

afterAll(async () => {
  await app?.destroy();
});

async function createDoc(name: string, lines: Array<{ quantity: string; unit_cost?: string }>) {
  const doc = await app.db.getRepository(name).create({
    values: { status: "draft", warehouse_id: 1, doc_date: "2026-12-01", project: "Villa 12" },
  });
  for (const line of lines) {
    await app.db
      .getRepository(`${name}_lines`)
      .create({ values: { item_id: 1, ...line, doc_id: doc.get("id") } });
  }
  return doc.get("id") as number;
}

type Node = { type: string; config: object };

/** A workflow whose nodes run one after another. */
async function workflow(values: object, nodes: Node[]) {
  const wf = (await app.db.getRepository("workflows").create({
    values: { enabled: true, ...values },
  })) as Model & { createNode: (v: object) => Promise<Model & { setDownstream: never }> };
  let previous: (Model & { id: number }) | null = null;
  for (const node of nodes) {
    const created = (await wf.createNode({
      ...node,
      upstreamId: previous?.id ?? null,
    })) as unknown as Model & { id: number };
    if (previous) await previous.update({ downstreamId: created.id });
    previous = created;
  }
  return wf;
}

const disable = (wf: Model) => wf.update({ enabled: false });

const costs = async (sourceId: number, collection = "") =>
  (
    await app.db.getRepository("costs").find({
      filter: {
        source_id: String(sourceId),
        ...(collection ? { source_collection: collection } : {}),
      },
      sort: ["id"],
    })
  ).map((r: Model) => r.toJSON() as Record<string, unknown>);

const docStatus = async (name: string, id: number) =>
  (await app.db.getRepository(name).findOne({ filterByTk: id }))!.get("status");

describe("Inventory event trigger", () => {
  it("validates its configuration", () => {
    const plugin = app.pm.get("workflow") as unknown as {
      triggers: { get: (t: string) => { validateConfig: (c: object) => object | null } };
    };
    const trigger = plugin.triggers.get("mhd-inventory-event");
    expect(trigger.validateConfig({ kinds: ["post"] })).toBeNull();
    expect(trigger.validateConfig({ kinds: ["posted"] })).toHaveProperty("kinds.0");
    // Saved before it is filled in.
    expect(trigger.validateConfig({})).toBeNull();
  });

  it("runs a synchronous workflow inside the posting: cost is written with the stock", async () => {
    const wf = await workflow(
      { type: "mhd-inventory-event", sync: true, config: { kinds: ["post", "cancel"] } },
      [
        {
          type: "create",
          config: {
            collection: "costs",
            params: {
              values: {
                move_id: "{{$context.postingId}}",
                source_collection: "{{$context.sourceCollection}}",
                source_id: "{{$context.sourceId}}",
                kind: "{{$context.kind}}",
                project: "{{$context.moves.0.attributes.project}}",
                amount: "{{$context.totalValue}}",
              },
            },
          },
        },
      ],
    );
    try {
      const id = await createDoc("issues", []);
      const receipt = await createDoc("receipts", [{ quantity: "10", unit_cost: "100" }]);
      const r = await call(keeper, "post", { collection: "receipts", filterByTk: receipt });
      expect(r.status, JSON.stringify(r.error)).toBe(200);
      expect(await costs(receipt)).toMatchObject([
        { kind: "post", source_collection: "receipts", amount: "1000.00" },
      ]);

      await app.db.getRepository("issues_lines").create({
        values: { item_id: 1, quantity: "4", doc_id: id },
      });
      const issued = await call(keeper, "post", { collection: "issues", filterByTk: id });
      expect(issued.status, JSON.stringify(issued.error)).toBe(200);
      expect(await costs(id, "issues")).toMatchObject([
        { kind: "post", project: "Villa 12", amount: "-400.00" },
      ]);

      const cancelled = await call(keeper, "cancel", {
        collection: "issues",
        filterByTk: id,
        postingDate: "2026-12-01",
      });
      expect(cancelled.status, JSON.stringify(cancelled.error)).toBe(200);
      expect(await costs(id, "issues")).toMatchObject([
        { kind: "post", amount: "-400.00" },
        { kind: "cancel", amount: "400.00" },
      ]);
    } finally {
      await disable(wf);
    }
  });

  it("undoes the posting when a synchronous workflow fails", async () => {
    const wf = await workflow(
      { type: "mhd-inventory-event", sync: true, config: { kinds: ["post"] } },
      [
        { type: "create", config: { collection: "notes", params: { values: { text: "x" } } } },
        { type: "end", config: { endStatus: -1 } },
      ],
    );
    try {
      const receipt = await createDoc("receipts", [{ quantity: "5", unit_cost: "10" }]);
      const r = await call(keeper, "post", { collection: "receipts", filterByTk: receipt });
      expect([r.status, r.error?.code]).toEqual([422, "WORKFLOW_FAILED"]);
      expect(r.error?.details).toMatchObject({ workflowId: wf.get("id") });
      expect(await docStatus("receipts", receipt)).toBe("draft");
      const moves = await app.db
        .getRepository("mhdInvMoves")
        .count({ filter: { sourceCollection: "receipts", sourceId: String(receipt) } });
      expect(moves).toBe(0);
      // What the workflow wrote is undone with the posting.
      expect(await app.db.getRepository("notes").count()).toBe(0);
    } finally {
      await disable(wf);
    }
  });

  it("undoes the posting when a synchronous workflow waits instead of finishing", async () => {
    // A node that leaves its job pending, like a manual task.
    const plugin = app.pm.get("workflow") as unknown as {
      registerInstruction: (type: string, instruction: object) => void;
    };
    plugin.registerInstruction("test-pending", { run: () => ({ status: 0 }) });
    const wf = await workflow(
      { type: "mhd-inventory-event", sync: true, config: { kinds: ["post"] } },
      [{ type: "test-pending", config: {} }],
    );
    try {
      const receipt = await createDoc("receipts", [{ quantity: "1", unit_cost: "1" }]);
      const r = await call(keeper, "post", { collection: "receipts", filterByTk: receipt });
      expect([r.status, r.error?.code]).toEqual([422, "WORKFLOW_FAILED"]);
      expect(await docStatus("receipts", receipt)).toBe("draft");
    } finally {
      await disable(wf);
    }
  });

  it("undoes the posting when the workflow breaks the cost key (no duplicate cost)", async () => {
    // A second workflow writing the same move key: the unique index refuses it.
    const node = (): Node => ({
      type: "create",
      config: {
        collection: "costs",
        params: { values: { move_id: "{{$context.moves.0.id}}", kind: "dup" } },
      },
    });
    const a = await workflow(
      { type: "mhd-inventory-event", sync: true, config: { kinds: ["post"] } },
      [node()],
    );
    const b = await workflow(
      { type: "mhd-inventory-event", sync: true, config: { kinds: ["post"] } },
      [node()],
    );
    try {
      const receipt = await createDoc("receipts", [{ quantity: "1", unit_cost: "1" }]);
      const r = await call(keeper, "post", { collection: "receipts", filterByTk: receipt });
      expect([r.status, r.error?.code]).toEqual([422, "WORKFLOW_FAILED"]);
      expect(await docStatus("receipts", receipt)).toBe("draft");
      expect(await app.db.getRepository("costs").count({ filter: { kind: "dup" } })).toBe(0);
    } finally {
      await disable(a);
      await disable(b);
    }
  });

  it("runs an asynchronous workflow after the commit, and filters events", async () => {
    const wf = await workflow(
      {
        type: "mhd-inventory-event",
        sync: false,
        config: { kinds: ["post"], collections: ["receipts"], affectsCostOnly: true },
      },
      [
        {
          type: "create",
          config: {
            collection: "notes",
            params: { values: { text: "{{$context.sourceCollection}}:{{$context.sourceId}}" } },
          },
        },
      ],
    );
    try {
      const receipt = await createDoc("receipts", [{ quantity: "2", unit_cost: "50" }]);
      expect(
        (await call(keeper, "post", { collection: "receipts", filterByTk: receipt })).status,
      ).toBe(200);
      const issue = await createDoc("issues", [{ quantity: "1" }]);
      expect((await call(keeper, "post", { collection: "issues", filterByTk: issue })).status).toBe(
        200,
      );
      await call(keeper, "cancel", {
        collection: "receipts",
        filterByTk: receipt,
        postingDate: "2026-12-01",
      });
      let notes: string[] = [];
      for (let i = 0; i < 50 && notes.length === 0; i++) {
        await sleep(100);
        notes = (await app.db.getRepository("notes").find()).map((n: Model) =>
          String(n.get("text")),
        );
      }
      await sleep(500);
      notes = (await app.db.getRepository("notes").find()).map((n: Model) => String(n.get("text")));
      // Only the receipt's post: not the issue (another collection), not the cancel.
      expect(notes).toEqual([`receipts:${receipt}`]);
    } finally {
      await disable(wf);
      await app.db.getRepository("notes").destroy({ truncate: true });
    }
  });
});

describe("Post document node", () => {
  /** On approval, post the receipt as the given user. */
  async function approvalFlow(userId: number) {
    return workflow(
      {
        type: "collection",
        sync: true,
        config: {
          collection: "receipts",
          mode: 2,
          changed: ["approval_status"],
          condition: { approval_status: "approved" },
        },
      },
      [
        {
          type: "mhd-inventory-post",
          config: {
            operation: "post",
            collection: "receipts",
            recordId: "{{$context.data.id}}",
            userId: String(userId),
          },
        },
      ],
    );
  }

  const approve = (id: number) =>
    app.db
      .getRepository("receipts")
      .update({ filterByTk: id, values: { approval_status: "approved" } });

  const lastJob = async (wf: Model) => {
    const job = await app.db.getRepository("jobs").findOne({
      filter: { "execution.workflowId": wf.get("id") },
      appends: ["execution"],
      sort: ["-id"],
    });
    return job?.toJSON() as { status: number; result: Record<string, unknown> } | undefined;
  };

  it("posts a document from a workflow, as a user allowed to", async () => {
    const wf = await approvalFlow(keeperId);
    const cost = await workflow(
      { type: "mhd-inventory-event", sync: true, config: { kinds: ["post"] } },
      [
        {
          type: "create",
          config: {
            collection: "costs",
            params: {
              values: {
                move_id: "{{$context.moves.0.id}}",
                source_id: "{{$context.sourceId}}",
                kind: "{{$context.kind}}",
                amount: "{{$context.totalValue}}",
              },
            },
          },
        },
      ],
    );
    try {
      const receipt = await createDoc("receipts", [{ quantity: "3", unit_cost: "7" }]);
      await approve(receipt);
      expect(await docStatus("receipts", receipt)).toBe("posted");
      expect(await lastJob(wf)).toMatchObject({ status: 1, result: { kind: "post" } });
      // The posting raised its own event, and the cost workflow ran inside it.
      expect(await costs(receipt)).toMatchObject([{ kind: "post", amount: "21.00" }]);
    } finally {
      await disable(wf);
      await disable(cost);
    }
  });

  it("refuses a user whose roles may not post", async () => {
    const wf = await approvalFlow(clerkId);
    try {
      const receipt = await createDoc("receipts", [{ quantity: "1", unit_cost: "1" }]);
      await approve(receipt);
      expect(await docStatus("receipts", receipt)).toBe("draft");
      expect(await lastJob(wf)).toMatchObject({ status: -1, result: { code: "FORBIDDEN" } });
    } finally {
      await disable(wf);
    }
  });
});
