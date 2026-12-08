import type { InventoryApi, InventoryPages } from "../api";

/** The stock pages "Create inventory pages" makes, each with one block of this plugin. */
export const DEFAULT_PAGES = [
  {
    key: "balances",
    title: "Stock balances",
    icon: "TableOutlined",
    block: "StockBalancesBlockModel",
  },
  {
    key: "ledger",
    title: "Stock ledger",
    icon: "UnorderedListOutlined",
    block: "StockLedgerBlockModel",
  },
  {
    key: "reconciliation",
    title: "Stock reconciliation",
    icon: "AuditOutlined",
    block: "StockReconciliationBlockModel",
  },
] as const;

export type DefaultPageKey = (typeof DEFAULT_PAGES)[number]["key"];

/** A model key as NocoBase makes them: 11 base-36 characters. */
export function newUid(): string {
  let uid = "";
  while (uid.length < 11) uid += Math.random().toString(36).slice(2);
  return uid.slice(0, 11);
}

/**
 * Makes the inventory menu and its pages with NocoBase's page builder (`flowSurfaces`),
 * as an administrator would by hand: ordinary pages, to change in the UI editor.
 * Only what is missing is made: a page made before and still there is left as it is,
 * edits included; one that was deleted is made again. Each page is recorded as soon as
 * it exists, so a run that stops halfway goes on from there the next time.
 */
export async function createInventoryPages(
  api: InventoryApi,
  t: (text: string) => string,
  uid: () => string = newUid,
): Promise<{ created: DefaultPageKey[]; kept: DefaultPageKey[] }> {
  const pages: InventoryPages = await api.getPages();
  let group = pages.group;
  if (!group) {
    const menu = await api.request<{ routeId: string | number }>("flowSurfaces:createMenu", {
      type: "group",
      title: t("Inventory"),
      icon: "DatabaseOutlined",
    });
    group = String(menu.routeId);
    await api.savePages({ group });
  }
  const created: DefaultPageKey[] = [];
  const kept: DefaultPageKey[] = [];
  for (const page of DEFAULT_PAGES) {
    if (pages[page.key]) {
      kept.push(page.key);
      continue;
    }
    const made = await api.request<{ routeId: string | number; gridUid: string }>(
      "flowSurfaces:createPage",
      { title: t(page.title), icon: page.icon, parentMenuRouteId: group },
    );
    // The block, saved as the UI editor saves a block added to the page.
    await api.request("flowModels:save", {
      uid: uid(),
      use: page.block,
      parentId: made.gridUid,
      subKey: "items",
      subType: "array",
      props: {},
      stepParams: {},
      sortIndex: 1,
      flowRegistry: {},
    });
    await api.savePages({ [page.key]: String(made.routeId) });
    created.push(page.key);
  }
  return { created, kept };
}
