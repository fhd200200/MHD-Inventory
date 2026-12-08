import { Plugin } from "@nocobase/client-v2";
import React from "react";
import { InventoryApi, type RequestClient } from "../client/api";
import { Direction } from "../client/Direction";
import { registerWorkflow } from "../client/workflow";
import { NS, registerLocale } from "../client/locale";
import {
  AvailableStockColumnModel,
  AvailableStockSubTableColumnModel,
  CancelPostingActionModel,
  DocumentStockMovesBlockModel,
  PostDocumentActionModel,
  StockBalancesBlockModel,
  StockLedgerBlockModel,
  StockReconciliationBlockModel,
} from "../client/models";
import { SettingsPage } from "../client/settings/SettingsPage";

/** Plugin for the standalone client-v2 application. */
export default class MhdInventoryClientV2 extends Plugin {
  override async load() {
    registerLocale(this.app.i18n);
    const api = new InventoryApi(this.app.apiClient as unknown as RequestClient);
    this.flowEngine.registerModels({
      PostDocumentActionModel,
      CancelPostingActionModel,
      StockBalancesBlockModel,
      StockLedgerBlockModel,
      DocumentStockMovesBlockModel,
      StockReconciliationBlockModel,
      AvailableStockColumnModel,
      AvailableStockSubTableColumnModel,
    });
    // Workflows: the "Inventory event" trigger and the "Post document" node.
    void registerWorkflow(this.app as never, api);
    this.pluginSettingsManager.addMenuItem({
      key: "mhd-inventory",
      title: this.app.i18n.t("MHD Inventory", { ns: NS }),
      icon: "DatabaseOutlined",
      aclSnippet: "pm.mhd-inventory.configure",
    });
    this.pluginSettingsManager.addPageTabItem({
      menuKey: "mhd-inventory",
      key: "index",
      title: this.app.i18n.t("Inventory settings", { ns: NS }),
      aclSnippet: "pm.mhd-inventory.configure",
      Component: () => (
        <Direction>
          <SettingsPage api={api} />
        </Direction>
      ),
    });
  }
}
