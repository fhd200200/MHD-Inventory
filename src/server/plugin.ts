import { Plugin } from "@nocobase/server";

/**
 * MHD Inventory server plugin.
 *
 * The stock ledger, balances and the Post/Cancel engine arrive in the next
 * steps of docs/plan.md; this release only proves that the package installs
 * and loads.
 */
export default class MhdInventoryServer extends Plugin {
  override async load() {
    this.app.acl.registerSnippet({
      name: `pm.${this.name}.configure`,
      actions: [],
    });
  }
}
