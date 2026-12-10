import type { Context, Next } from "@nocobase/actions";
import { Plugin } from "@nocobase/server";
import { actorOf, type Actor, DOCUMENT_ACTIONS } from "./access";
import { InventoryError } from "./engine";
import { DocumentGuards } from "./guards";
import { Ledger } from "./ledger";
import { BUILT_IN_TYPES, COLLECTIONS, INTERNAL_PREFIX, RESOURCE } from "./schema";
import { InventoryService, loadRules } from "./service";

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
];

/** Reading stock: granted by `pm.mhd-inventory.view` and the other inventory permissions. */
const READ_STOCK = [
  "balances",
  "moves",
  "ledgerFilters",
  "reconcile",
  "reconcileExport",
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
    this.app.on("afterStart", () => this.guards.start());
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
    const run =
      (fn: (actor: Actor, values: unknown) => Promise<unknown>) =>
      async (ctx: Context, next: Next) => {
        try {
          ctx.body = await fn(actorOf(ctx), ctx.action.params.values ?? {});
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
        balances: run((_a, v) => s.balances(v)),
        available: run((a, v) => s.available(a, v)),
        moves: run((_a, v) => s.moves(v)),
        ledgerFilters: run(() => s.ledgerFilters()),
        metadata: run(() => s.metadata()),
        listProfiles: run(() => s.listProfiles()),
        saveProfile: run((_a, v) => s.saveProfile(v)),
        deleteProfile: run((_a, v) => s.deleteProfile(v)),
        listTypes: run(() => s.listTypes()),
        saveType: run((_a, v) => s.saveType(v)),
        getSettings: run(() => s.getSettings()),
        saveSettings: run((_a, v) => s.saveSettings(v)),
        listWarehouseRules: run(() => s.listWarehouseRules()),
        saveWarehouseRule: run((_a, v) => s.saveWarehouseRule(v)),
        reconcile: run((a, v) => s.reconcile(a, v)),
        reconcileExport: async (ctx: Context, next: Next) => {
          try {
            const file = await s.reconcileExport(actorOf(ctx), ctx.action.params.values ?? {});
            ctx.withoutDataWrapping = true;
            ctx.set(
              "Content-Type",
              "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            );
            ctx.set("Content-Disposition", `attachment; filename="${file.fileName}"`);
            ctx.body = file.content;
          } catch (error) {
            if (error instanceof InventoryError && !rendered) {
              ctx.throw(error.status, error.message, { code: error.code, details: error.details });
            }
            throw error;
          }
          await next();
        },
        getReconciliation: run(() => s.getReconciliation()),
        saveReconciliation: run((_a, v) => s.saveReconciliation(v)),
        getPages: run(() => s.getPages()),
        savePages: run((_a, v) => s.savePages(v)),
        documentPagePlan: run((_a, v) => s.documentPagePlan(v)),
        rewriteValues: run((a, v) => s.rewriteValues(a, v)),
      },
    });

    // Each action is allowed only to roles with the matching permission (root has all).
    const actions = (names: string[]) => names.map((n) => `${RESOURCE}:${n}`);
    this.app.acl.registerSnippet({
      name: `${SNIPPET}.configure`,
      actions: actions([...CONFIGURE_ACTIONS, ...READ_STOCK]),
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
    this.app.acl.allow(
      RESOURCE,
      ["profileInfo", "allowedDocuments", "post", "cancel", "preview", "available"],
      "loggedIn",
    );
  }

  override async handleSyncMessage(message: { type?: string }) {
    if (message?.type === "profilesChanged") this.guards.invalidate();
  }

  override async install() {
    const repo = this.db.getRepository("mhdInvTransactionTypes");
    for (const type of BUILT_IN_TYPES) {
      if (!(await repo.findOne({ filter: { code: type.code } }))) {
        await repo.create({ values: { ...type, builtIn: true } });
      }
    }
  }
}
