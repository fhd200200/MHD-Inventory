import type { InventoryApi, InventoryPages, PageName, PagesChange } from "../api";
import { findAll, type FlowNode } from "./documentPages";

/** Actions that write, which a table of a read-only collection must not offer. */
const WRITE_ACTIONS = new Set([
  "AddNewActionModel",
  "EditActionModel",
  "DeleteActionModel",
  "BulkDeleteActionModel",
]);

/**
 * The stock pages "Create inventory pages" makes: the balances as a table of the Stock
 * balances collection, the others each with one block of this plugin.
 */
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
    title: "Stock consistency check",
    icon: "AuditOutlined",
    block: "StockReconciliationBlockModel",
  },
  {
    key: "summary",
    title: "Stock movement summary",
    icon: "BarChartOutlined",
    block: "StockMovementSummaryBlockModel",
  },
  {
    key: "ageing",
    title: "Stock ageing",
    icon: "FieldTimeOutlined",
    block: "StockAgeingBlockModel",
  },
  {
    key: "reorderLevels",
    title: "Reorder levels",
    icon: "AlertOutlined",
    block: null,
    needsTargets: true,
  },
  {
    key: "reorderSuggestions",
    title: "Below reorder level",
    icon: "ShoppingCartOutlined",
    block: null,
    needsTargets: true,
  },
] as const;

export type DefaultPageKey = (typeof DEFAULT_PAGES)[number]["key"];

/**
 * Whether a page can be made: the reorder pages link to the items and warehouses, so
 * they wait until both collections are chosen in Stock settings.
 */
export const canMake = (
  page: (typeof DEFAULT_PAGES)[number],
  settings: { itemsCollection?: string | null; warehousesCollection?: string | null },
) => !("needsTargets" in page) || !!(settings.itemsCollection && settings.warehousesCollection);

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

/** A page to make: its menu entry, and what to put on it once it is there. */
export interface PageSpec<K extends PageName> {
  key: K;
  title: string;
  icon: string;
  /** Fills the page, given its grid and its key; run again if a run stopped in it. */
  fill: (where: { grid: string; page?: string }) => Promise<void>;
}

/**
 * Makes the inventory menu and its pages with NocoBase's page builder (`flowSurfaces`),
 * as an administrator would by hand: ordinary pages, to change in the UI editor.
 * Only what is missing is made: a page made before and still there is left as it is,
 * edits included; one that was deleted is made again. A page's key is chosen and
 * recorded before the page is made, and its grid is marked as waiting until the page is
 * filled, so a run that stops at any step goes on from there the next time, without a
 * second page. The menu needs no such care: NocoBase gives back the menu group of the
 * same title under the same parent rather than making another.
 */
export async function createInventoryPages(
  api: InventoryApi,
  t: (text: string) => string,
): Promise<{ created: DefaultPageKey[]; kept: DefaultPageKey[] }> {
  const settings = await api.getSettings();
  return makePages(
    api,
    t,
    DEFAULT_PAGES.filter((page) => canMake(page, settings)).map((page) => ({
      key: page.key,
      title: t(page.title),
      icon: page.icon,
      fill: async ({ grid, page: pageUid }) => {
        // The reorder levels: an ordinary table of their collection, from a blueprint.
        if (page.key === "reorderLevels" && pageUid) {
          const { blueprint } = await api.stockPagePlan(pageUid, page.key);
          await api.request("flowSurfaces:applyBlueprint", blueprint);
          return;
        }
        // The balances and the items below their reorder level: ordinary tables of
        // their read-only collections.
        if ((page.key === "balances" || page.key === "reorderSuggestions") && pageUid) {
          const { blueprint } = await api.stockPagePlan(pageUid, page.key);
          await api.request("flowSurfaces:applyBlueprint", blueprint);
          // The page builder adds the actions that write; the collection is read-only.
          const { tree } = await api.request<{ tree: FlowNode }>(
            "flowSurfaces:get",
            { uid: tabUid(pageUid) },
            "get",
          );
          for (const node of findAll(tree, (n) => WRITE_ACTIONS.has(n.use))) {
            await api.request("flowSurfaces:removeNode", { target: { uid: node.uid } });
          }
          return;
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
      },
    })),
  );
}

type Settings = Record<string, unknown>;

/**
 * Lets a page's header follow its menu entry: NocoBase's page builder also saves the
 * title in the page's own settings ("Page title"), which then stays when the menu entry
 * is renamed. A page title that is not the one it was made with is the administrator's,
 * and stays.
 */
export async function followMenuTitle(api: InventoryApi, pageUid: string, madeWith: string) {
  const page = await api.request<FlowNode | null>(
    "flowModels:findOne",
    { parentId: pageUid, subKey: "page" },
    "get",
  );
  const pageSettings = (page?.stepParams?.pageSettings ?? {}) as Settings;
  const general = (pageSettings.general ?? {}) as Settings;
  if (!page || general.title !== madeWith) return;
  const without = (o: Settings) =>
    Object.fromEntries(Object.entries(o).filter(([k]) => k !== "title"));
  const settings = without(general);
  const props = without((page as FlowNode & { props?: Settings }).props ?? {});
  await api.request("flowModels:save", {
    uid: page.uid,
    use: page.use,
    parentId: pageUid,
    subKey: "page",
    subType: "object",
    sortIndex: page.sortIndex ?? 1,
    props,
    stepParams: { ...page.stepParams, pageSettings: { ...pageSettings, general: settings } },
  });
}

/**
 * Makes the given pages in the inventory menu, one run at a time: a second administrator
 * pressing a button meanwhile is refused (PAGES_BUSY).
 */
export async function makePages<K extends PageName>(
  api: InventoryApi,
  t: (text: string) => string,
  specs: Array<PageSpec<K>>,
): Promise<{ created: K[]; kept: K[] }> {
  const run = newUid();
  const save = (change: PagesChange) => api.savePages({ ...change, run });
  await save({});
  try {
    return await makeEach(api, t, save, specs);
  } finally {
    await api.savePages({ run, done: true }).catch(() => undefined);
  }
}

async function makeEach<K extends PageName>(
  api: InventoryApi,
  t: (text: string) => string,
  save: (change: PagesChange) => Promise<InventoryPages>,
  specs: Array<PageSpec<K>>,
): Promise<{ created: K[]; kept: K[] }> {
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
  const created: K[] = [];
  const kept: K[] = [];
  for (const page of specs) {
    // A change for this page only (a computed key reads as any string to TypeScript).
    const at = <V>(value: V) => ({ [page.key]: value }) as Partial<Record<PageName, V>>;
    let planned = pages.planned?.[page.key];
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
      // Made by an earlier version, which left the title in the page's settings.
      const made = await api
        .request<{ schemaUid?: string } | null>("desktopRoutes:get", { filterByTk: route }, "get")
        .catch(() => null);
      // The header is a nicety: a failure here does not stop the run.
      if (made?.schemaUid) {
        await followMenuTitle(api, made.schemaUid, page.title).catch(() => undefined);
      }
      kept.push(page.key);
      continue;
    }
    if (!grid) {
      planned = newUid();
      await save({ planned: at(planned) });
      const made = await api.request<{ routeId: string | number; gridUid: string }>(
        "flowSurfaces:createPage",
        {
          title: page.title,
          icon: page.icon,
          parentMenuRouteId: group,
          pageSchemaUid: planned,
          tabSchemaUid: tabUid(planned),
        },
      );
      route = String(made.routeId);
      grid = made.gridUid;
      await save({ ...at(route), pending: at(grid) });
    }
    await page.fill({ grid, page: planned });
    // After the fill: a page blueprint saves the page title again.
    if (planned) await followMenuTitle(api, planned, page.title).catch(() => undefined);
    await save({ ...at(route), pending: at(null), planned: at(null) });
    created.push(page.key);
  }
  return { created, kept };
}
