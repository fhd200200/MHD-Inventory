import type { Context, Next } from "@nocobase/actions";
import { Plugin } from "@nocobase/server";
import { actorOf, type Actor, DOCUMENT_ACTIONS } from "./access";
import { InventoryError } from "./engine";
import { DocumentGuards } from "./guards";
import { Ledger } from "./ledger";
import { BUILT_IN_TYPES, COLLECTIONS, INTERNAL_PREFIX, RESOURCE } from "./schema";
import { InventoryService } from "./service";
import { loadRules } from "./settings";
import { ITEM_STOCK, mayViewStock, STOCK_BALANCES } from "./stockViews";
import {
  guardReorderLevels,
  isDuplicateLevel,
  REORDER_LEVELS,
  REORDER_SUGGESTIONS,
  syncCollections,
} from "./reorder";

type GuardFn = (error: unknown) => boolean;
type RenderFn = (error: unknown, ctx: Context) => void;

/** Generic actions that only read. */
const READ_ACTIONS = new Set(["list", "get", "query"]);

/** Granted by `pm.mhd-inventory.configure`. */
const CONFIGURE_ACTIONS = [
  "listProfiles",
  "saveProfile",
  "deleteProfile",
  "listTypes",
  "saveType",
  "getSettings",
  "saveSettings",
  "listWarehouseRules",
  "saveWarehouseRule",
  "getReconciliation",
  "saveReconciliation",
  "metadata",
  "getPages",
  "savePages",
  "documentPagePlan",
  "rewriteValues",
  "addStockFields",
  "stockPagePlan",
];

/** Reading stock: granted by `pm.mhd-inventory.view` and the other inventory permissions. */
const READ_STOCK = [
  "balances",
  "moves",
  "ledgerFilters",
  "reconcile",
  "reconcileExport",
  "movementSummary",
  "movementSummaryExport",
  "stockAgeing",
  "stockAgeingExport",
  "available",
];
/** ACL snippets; fixed, since the plugin's own name is its package name in an app. */
const SNIPPET = "pm.mhd-inventory";
/** The client's translation namespace. */
const PACKAGE = "@mhd/plugin-inventory";

/**
 * MHD Inventory server plugin: the stock ledger and balances, the Post/Cancel engine
 * (`this.ledger`), document profiles and the `mhdInventory` API.
 */
export default class MhdInventoryServer extends Plugin {
  ledger!: Ledger;
  service!: InventoryService;
  guards!: DocumentGuards;

  override async beforeLoad() {
    for (const options of COLLECTIONS) this.db.collection(options);
    // The stock collections are left out of a role's general actions: a role reads stock
    // only when given View on them one by one (or the plugin's permissions), as before
    // they existed, not through a View on every collection. The same goes for the items
    // below their reorder level, which show the stock on hand. The ACL plugin adds every
    // collection to the general actions as it is defined; this runs after it.
    const stockCollections = new Set([STOCK_BALANCES, ITEM_STOCK, REORDER_SUGGESTIONS]);
    const keepOut = (collection: { name: string }) => {
      if (!stockCollections.has(collection.name)) return;
      if (this.app.acl.getStrategyResources()) this.app.acl.removeStrategyResource(collection.name);
    };
    this.db.on("afterDefineCollection", keepOut);
    this.db.on("afterUpdateCollection", keepOut);
  }

  override async load() {
    this.ledger = new Ledger(this.db, (transaction) => loadRules(this.db, transaction));
    this.service = new InventoryService(this.db, this.ledger);
    this.guards = new DocumentGuards(this.db);
    this.service.onProfilesChanged = () => {
      this.guards.invalidate();
      // Other nodes of a cluster reload too.
      void this.sendSyncMessage({ type: "profilesChanged" }).catch(() => undefined);
    };
    // Workflows: the "Inventory event" trigger and the "Post document" node. Loaded
    // only with the workflow plugin, which is optional.
    const workflow = this.app.pm.get("workflow") as unknown;
    if (workflow) {
      const { registerWorkflow } = await import("./workflow");
      registerWorkflow(workflow as Parameters<typeof registerWorkflow>[0], this.service);
    }
    guardReorderLevels(this.db);
    this.app.on("afterStart", () => this.guards.start());
    // The stock collections (database views): made, or brought up to date, at each start.
    this.app.on("afterStart", async () => {
      try {
        await syncCollections(this.db, await this.service.settings.getSettings());
      } catch (error) {
        this.log.error("Could not make the stock collections", { error });
      }
    });
    // Types a newer version ships (an upgrade does not run install again).
    this.app.on("afterStart", async () => {
      try {
        // Before the first install, the table is not there yet: install adds them.
        if (await this.db.collectionExistsInDb("mhdInvTransactionTypes")) {
          await ensureBuiltInTypes(this.db);
        }
      } catch (error) {
        this.log.error("Could not add the built-in transaction types", { error });
      }
    });
    this.app.on("beforeStop", () => this.guards.stop());

    // The plugin's collections are written only by the plugin: generic writes are
    // refused for everyone, root included. Reads still need the usual permissions.
    const guard = async (ctx: Context, next: Next) => {
      const name = ctx.action?.resourceName ?? "";
      if (
        name !== RESOURCE &&
        name.startsWith(INTERNAL_PREFIX) &&
        !READ_ACTIONS.has(ctx.action.actionName)
      ) {
        ctx.throw(403, "Inventory records are written only by the inventory actions.");
      }
      await next();
    };
    this.app.resourceManager.use(guard as never, { tag: "mhd-inventory-guard", before: "acl" });

    // Inventory errors reach the client with their code and details (the default
    // handler keeps only the message and code).
    const errors = this.app.pm.get("error-handler") as
      { errorHandler?: { register: (guard: GuardFn, render: RenderFn) => void } } | undefined;
    const rendered = !!errors?.errorHandler;
    errors?.errorHandler?.register(
      (error) => error instanceof InventoryError,
      (error, ctx) => {
        const e = error as InventoryError;
        ctx.status = e.status;
        ctx.body = { errors: [{ message: e.message, code: e.code, details: e.details }] };
      },
    );
    // A level saved at the same moment as another of its item and warehouse.
    errors?.errorHandler?.register(isDuplicateLevel, (_error, ctx) => {
      ctx.status = 409;
      ctx.body = {
        errors: [
          {
            message: "The item already has a reorder level in this warehouse.",
            code: "DUPLICATE_REORDER_LEVEL",
          },
        ],
      };
    });
    const run =
      (fn: (actor: Actor, values: unknown) => Promise<unknown>) =>
      async (ctx: Context, next: Next) => {
        try {
          ctx.body = await fn(actorOf(ctx), ctx.action.params.values ?? {});
        } catch (error) {
          if (error instanceof InventoryError) await this.service.queries.labelError(error);
          if (error instanceof InventoryError && !rendered) {
            ctx.throw(error.status, error.message, { code: error.code, details: error.details });
          }
          throw error;
        }
        await next();
      };
    // An action that answers an Excel file.
    const file =
      (fn: (actor: Actor, values: unknown) => Promise<{ fileName: string; content: Buffer }>) =>
      async (ctx: Context, next: Next) => {
        try {
          const result = await fn(actorOf(ctx), ctx.action.params.values ?? {});
          ctx.withoutDataWrapping = true;
          ctx.set(
            "Content-Type",
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          );
          ctx.set("Content-Disposition", `attachment; filename="${result.fileName}"`);
          ctx.body = result.content;
        } catch (error) {
          if (error instanceof InventoryError && !rendered) {
            ctx.throw(error.status, error.message, { code: error.code, details: error.details });
          }
          throw error;
        }
        await next();
      };
    const s = this.service;
    this.app.resourceManager.define({
      name: RESOURCE,
      actions: {
        post: run((a, v) => s.post(a, v)),
        cancel: run((a, v) => s.cancel(a, v)),
        preview: run((a, v) => s.preview(a, v)),
        profileInfo: run((a, v) => s.profileInfo(a, v)),
        allowedDocuments: run((a, v) => s.allowedDocuments(a, v)),
        balances: run((_a, v) => s.queries.balances(v)),
        available: run((a, v) => s.availability.available(a, v)),
        getItems: run((a, v) => s.getItems(a, v)),
        sourceDocuments: run((a, v) => s.sourceDocuments(a, v)),
        moves: run((_a, v) => s.queries.moves(v)),
        ledgerFilters: run(() => s.queries.ledgerFilters()),
        metadata: run(() => s.queries.metadata()),
        listProfiles: run(() => s.profiles.listProfiles()),
        saveProfile: run((_a, v) => s.profiles.saveProfile(v)),
        deleteProfile: run((_a, v) => s.profiles.deleteProfile(v)),
        listTypes: run(() => s.profiles.listTypes()),
        saveType: run((_a, v) => s.profiles.saveType(v)),
        getSettings: run(() => s.settings.getSettings()),
        saveSettings: run((_a, v) => s.settings.saveSettings(v)),
        listWarehouseRules: run(() => s.settings.listWarehouseRules()),
        saveWarehouseRule: run((_a, v) => s.settings.saveWarehouseRule(v)),
        reconcile: run((a, v) => s.reconcile(a, v)),
        reconcileExport: file((a, v) => s.reconcileExport(a, v)),
        movementSummary: run((_a, v) => s.movementSummary(v)),
        movementSummaryExport: file((_a, v) => s.movementSummaryExport(v)),
        stockAgeing: run((_a, v) => s.stockAgeing(v)),
        stockAgeingExport: file((_a, v) => s.stockAgeingExport(v)),
        getReconciliation: run(() => s.settings.getReconciliation()),
        saveReconciliation: run((_a, v) => s.settings.saveReconciliation(v)),
        getPages: run(() => s.pages.getPages()),
        savePages: run((_a, v) => s.pages.savePages(v)),
        documentPagePlan: run((_a, v) => s.pages.documentPagePlan(v)),
        rewriteValues: run((a, v) => s.rewriteValues(a, v)),
        addStockFields: run(() => s.pages.addStockFields()),
        stockPagePlan: run((_a, v) => s.pages.stockPagePlan(v)),
      },
    });

    // Each action is allowed only to roles with the matching permission (root has all).
    // Reading stock includes the stock collections and the reorder levels; the settings
    // include editing the levels.
    const actions = (names: string[]) => [
      ...names.map((n) => `${RESOURCE}:${n}`),
      ...[STOCK_BALANCES, ITEM_STOCK, REORDER_SUGGESTIONS, REORDER_LEVELS].flatMap((c) => [
        `${c}:list`,
        `${c}:get`,
      ]),
    ];
    this.app.acl.registerSnippet({
      name: `${SNIPPET}.configure`,
      actions: [
        ...actions([...CONFIGURE_ACTIONS, ...READ_STOCK]),
        ...["create", "update", "destroy"].map((a) => `${REORDER_LEVELS}:${a}`),
      ],
    });
    this.app.acl.registerSnippet({
      name: `${SNIPPET}.post`,
      actions: actions(["post", "preview", ...READ_STOCK]),
    });
    this.app.acl.registerSnippet({
      name: `${SNIPPET}.cancel`,
      actions: actions(["cancel", "preview", ...READ_STOCK]),
    });
    this.app.acl.registerSnippet({ name: `${SNIPPET}.view`, actions: actions(READ_STOCK) });
    // Reading stock is also allowed by the View permission of the Stock balances
    // collection, set in the role screen with the other collection permissions. The
    // plugin's blocks show values, so a View limited to fields without `value` is not
    // enough.
    this.app.acl.allow(
      RESOURCE,
      READ_STOCK.filter((a) => a !== "available"),
      (ctx: Context) => mayViewStock(ctx.can?.({ resource: STOCK_BALANCES, action: "view" })),
    );
    // Post and Cancel per collection, in Data sources permissions next to Add new and Edit
    // (like Submit and Cancel per document type in ERPNext); a data scope limits them.
    this.app.acl.setAvailableAction(DOCUMENT_ACTIONS.post, {
      displayName: `{{t("Post to stock", { ns: "${PACKAGE}" })}}`,
      type: "old-data",
    });
    this.app.acl.setAvailableAction(DOCUMENT_ACTIONS.cancel, {
      displayName: `{{t("Cancel posting", { ns: "${PACKAGE}" })}}`,
      type: "old-data",
    });
    // Whether a collection has a profile, and whether the user may post: for the buttons.
    // Post, Cancel and their preview check the document's collection permission themselves.
    // So does the Available column, also open to who may post the collection's documents.
    // Get items from checks the View permission of its source (or, for stock, as Available).
    this.app.acl.allow(
      RESOURCE,
      [
        "profileInfo",
        "allowedDocuments",
        "post",
        "cancel",
        "preview",
        "available",
        "getItems",
        "sourceDocuments",
      ],
      "loggedIn",
    );
  }

  override async handleSyncMessage(message: { type?: string }) {
    if (message?.type === "profilesChanged") this.guards.invalidate();
  }

  override async install() {
    await ensureBuiltInTypes(this.db);
  }
}

/** Creates the built-in transaction types that do not exist yet, by code. */
export async function ensureBuiltInTypes(db: Plugin["db"]) {
  const model = db.getModel("mhdInvTransactionTypes");
  const codes = new Set(
    (await model.findAll({ attributes: ["code"] })).map((r) => String(r.get("code"))),
  );
  const missing = BUILT_IN_TYPES.filter((t) => !codes.has(t.code));
  if (missing.length === 0) return;
  // Another node of a cluster may add them at the same time.
  await model.bulkCreate(
    missing.map((t) => ({ ...t, builtIn: true })),
    { ignoreDuplicates: true },
  );
}
