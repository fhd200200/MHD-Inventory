import { Plugin } from "@nocobase/client";
import React from "react";
import { InventoryApi, type RequestClient } from "./api";
import { Direction } from "./Direction";
import { NS, registerLocale } from "./locale";
import {
  CancelPostingActionModel,
  DocumentStockMovesBlockModel,
  PostDocumentActionModel,
  StockBalancesBlockModel,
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
      StockBalancesBlockModel,
      DocumentStockMovesBlockModel,
    });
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
