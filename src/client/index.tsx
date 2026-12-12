import { Plugin } from "@nocobase/client";
import React from "react";
import { InventoryApi, type RequestClient } from "./api";
import { Direction } from "./Direction";
import { registerWorkflow } from "./workflow";
import { NS, registerLocale } from "./locale";
import {
  AvailableStockColumnModel,
  AvailableStockSubTableColumnModel,
  CancelPostingActionModel,
  DocumentStockMovesBlockModel,
  GetItemsActionModel,
  PostDocumentActionModel,
  StockBalancesBlockModel,
  StockLedgerBlockModel,
  StockAgeingBlockModel,
  StockMovementSummaryBlockModel,
  StockReconciliationBlockModel,
} from "./models";
import { SettingsPage } from "./settings/SettingsPage";

/** Plugin for NocoBase's main application, which hosts the flow-engine pages. */
export default class MhdInventoryClient extends Plugin {
  override async load() {
    registerLocale(this.app.i18n);
    const api = new InventoryApi(this.app.apiClient as unknown as RequestClient);
    this.app.flowEngine.registerModels({
      PostDocumentActionModel,
      CancelPostingActionModel,
      GetItemsActionModel,
      StockBalancesBlockModel,
      StockLedgerBlockModel,
      DocumentStockMovesBlockModel,
      StockReconciliationBlockModel,
      StockMovementSummaryBlockModel,
      StockAgeingBlockModel,
      AvailableStockColumnModel,
      AvailableStockSubTableColumnModel,
    });
    // Workflows: the "Inventory event" trigger and the "Post document" node.
    void registerWorkflow(this.app as never, api);
    this.app.pluginSettingsManager.add("mhd-inventory", {
      title: this.app.i18n.t("MHD Inventory", { ns: NS }),
      icon: "DatabaseOutlined",
      aclSnippet: "pm.mhd-inventory.configure",
      Component: () => (
        <Direction>
          <SettingsPage api={api} />
        </Direction>
      ),
    });
  }
}
