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

/** The key of a page's block: fixed by its grid, so saving it again changes nothing. */
export const blockUid = (gridUid: string) => `${gridUid}-mhdinv`;

/**
 * Makes the inventory menu and its pages with NocoBase's page builder (`flowSurfaces`),
 * as an administrator would by hand: ordinary pages, to change in the UI editor.
 * Only what is missing is made: a page made before and still there is left as it is,
 * edits included; one that was deleted is made again. A page is recorded as soon as it
 * exists, with its grid marked as waiting for its block until the block is saved, so a
 * run that stops halfway goes on from there the next time, without a second page.
 */
export async function createInventoryPages(
  api: InventoryApi,
  t: (text: string) => string,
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
    let grid = pages[page.key] ? pages.pending?.[page.key] : undefined;
    if (pages[page.key] && !grid) {
      kept.push(page.key);
      continue;
    }
    if (!grid) {
      const made = await api.request<{ routeId: string | number; gridUid: string }>(
        "flowSurfaces:createPage",
        { title: t(page.title), icon: page.icon, parentMenuRouteId: group },
      );
      grid = made.gridUid;
      await api.savePages({ [page.key]: String(made.routeId), pending: { [page.key]: grid } });
    }
    // The block, saved as the UI editor saves a block added to the page.
    await api.request("flowModels:save", {
      uid: blockUid(grid),
      use: page.block,
      parentId: grid,
      subKey: "items",
      subType: "array",
      props: {},
      stepParams: {},
      sortIndex: 1,
      flowRegistry: {},
    });
    await api.savePages({ pending: { [page.key]: null } });
    created.push(page.key);
  }
  return { created, kept };
}
