import type { InventoryApi, InventoryPages, PagesChange } from "../api";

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

/** The key of a page's first tab: fixed by the page, so its grid can be found again. */
export const tabUid = (pageUid: string) => `${pageUid}-tab`;

/** A new page key, in the form NocoBase gives its own. */
export const newUid = () =>
  Array.from(
    { length: 11 },
    () => "abcdefghijklmnopqrstuvwxyz0123456789"[Math.floor(Math.random() * 36)],
  ).join("");

/**
 * Makes the inventory menu and its pages with NocoBase's page builder (`flowSurfaces`),
 * as an administrator would by hand: ordinary pages, to change in the UI editor.
 * Only what is missing is made: a page made before and still there is left as it is,
 * edits included; one that was deleted is made again. A page's key is chosen and
 * recorded before the page is made, and its grid is marked as waiting for its block
 * until the block is saved, so a run that stops at any step goes on from there the next
 * time, without a second page. The menu needs no such care: NocoBase gives back the
 * menu group of the same title under the same parent rather than making another.
 */
export async function createInventoryPages(
  api: InventoryApi,
  t: (text: string) => string,
): Promise<{ created: DefaultPageKey[]; kept: DefaultPageKey[] }> {
  // One run at a time: a second administrator pressing the button meanwhile is refused.
  const run = newUid();
  const save = (change: PagesChange) => api.savePages({ ...change, run });
  await save({});
  try {
    return await makePages(api, t, save);
  } finally {
    await api.savePages({ run, done: true }).catch(() => undefined);
  }
}

async function makePages(
  api: InventoryApi,
  t: (text: string) => string,
  save: (change: PagesChange) => Promise<InventoryPages>,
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
    await save({ group });
  }
  const created: DefaultPageKey[] = [];
  const kept: DefaultPageKey[] = [];
  for (const page of DEFAULT_PAGES) {
    const planned = pages.planned?.[page.key];
    let route = pages[page.key];
    let grid = route ? pages.pending?.[page.key] : undefined;
    if (route && !grid && planned) {
      // Made, but the run stopped before recording its grid: find it by the page's tab.
      const found = await api.request<{ uid?: string } | null>(
        "flowModels:findOne",
        { parentId: tabUid(planned), subKey: "grid" },
        "get",
      );
      grid = found?.uid;
    }
    if (route && !grid) {
      kept.push(page.key);
      continue;
    }
    if (!grid) {
      const uid = newUid();
      await save({ planned: { [page.key]: uid } });
      const made = await api.request<{ routeId: string | number; gridUid: string }>(
        "flowSurfaces:createPage",
        {
          title: t(page.title),
          icon: page.icon,
          parentMenuRouteId: group,
          pageSchemaUid: uid,
          tabSchemaUid: tabUid(uid),
        },
      );
      route = String(made.routeId);
      grid = made.gridUid;
      await save({ [page.key]: route, pending: { [page.key]: grid } });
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
    await save({
      [page.key]: route,
      pending: { [page.key]: null },
      planned: { [page.key]: null },
    });
    created.push(page.key);
  }
  return { created, kept };
}
