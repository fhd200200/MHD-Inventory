import type { Context, Next } from "@nocobase/actions";
import { Plugin } from "@nocobase/server";
import { Ledger } from "./ledger";
import { BUILT_IN_TYPES, COLLECTIONS, INTERNAL_PREFIX } from "./schema";

/** Generic actions that only read. */
const READ_ACTIONS = new Set(["list", "get", "query"]);

/**
 * MHD Inventory server plugin: the stock ledger, balances and the Post/Cancel
 * engine (`this.ledger`). Settings, document profiles and the HTTP actions follow
 * in the next steps of docs/plan.md.
 */
export default class MhdInventoryServer extends Plugin {
  ledger!: Ledger;

  override async beforeLoad() {
    for (const options of COLLECTIONS) this.db.collection(options);
  }

  override async load() {
    this.ledger = new Ledger(this.db);

    // The ledger is written only by the engine: generic writes are refused for
    // everyone, root included. Reads still need the usual permissions.
    const guard = async (ctx: Context, next: Next) => {
      const name = ctx.action?.resourceName ?? "";
      if (name.startsWith(INTERNAL_PREFIX) && !READ_ACTIONS.has(ctx.action.actionName)) {
        ctx.throw(403, "Inventory records are written only by posting documents.");
      }
      await next();
    };
    this.app.resourceManager.use(guard as never, { tag: "mhd-inventory-guard", before: "acl" });

    this.app.acl.registerSnippet({ name: `pm.${this.name}.configure`, actions: [] });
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
