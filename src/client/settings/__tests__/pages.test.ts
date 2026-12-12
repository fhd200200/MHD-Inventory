import { describe, expect, it } from "vitest";
import type { InventoryApi, InventoryPages, PagesChange } from "../../api";
import { createInventoryPages } from "../pages";

/** A server that keeps the recorded pages and logs every request. */
function server(saved: Partial<InventoryPages> = {}) {
  let pages: InventoryPages = {
    group: null,
    balances: null,
    ledger: null,
    reconciliation: null,
    summary: null,
    ageing: null,
    pending: {},
    planned: {},
    ...saved,
  };
  const requests: Array<{ url: string; data: Record<string, unknown> }> = [];
  // What lets a page's header follow its menu entry, apart from the rest.
  const titles: Array<{ url: string; data: Record<string, unknown> }> = [];
  const isTitle = (url: string, data: Record<string, unknown>) =>
    url === "desktopRoutes:get" || data.subKey === "page";
  // The pages made, by their key: route and the grid of their first tab.
  const made = new Map<string, { route: string; tab: string; grid: string; title: string }>();
  let route = 100;
  let holder: string | undefined;
  const strings = (map: Record<string, string | null | undefined>) =>
    Object.fromEntries(
      Object.entries(map).filter((e): e is [string, string] => typeof e[1] === "string"),
    );
  const api = {
    // As the plugin's server: the Stock balances page's blueprint.
    stockPagePlan: async (pageSchemaUid: string, page = "balances") => ({
      blueprint: {
        mode: "replace",
        target: { pageSchemaUid },
        ...(page === "balances" ? {} : { page }),
      },
    }),
    // As the plugin's server: the stock settings, with the items and warehouses.
    getSettings: async () => ({ itemsCollection: "items", warehousesCollection: "warehouses" }),
    // As the plugin's server: a page made with its planned key is found by it.
    getPages: async () => {
      const found = { ...pages };
      for (const key of [
        "balances",
        "ledger",
        "reconciliation",
        "summary",
        "ageing",
        "reorderLevels",
        "reorderSuggestions",
      ] as const) {
        const uid = pages.planned?.[key];
        if (!found[key] && uid && made.has(uid)) found[key] = made.get(uid)?.route ?? null;
      }
      return found;
    },
    // As the plugin's server: one run at a time.
    savePages: async (change: PagesChange) => {
      const { pending, planned, run, done, ...routes } = change;
      if (holder && run !== holder) {
        throw Object.assign(new Error("busy"), { code: "PAGES_BUSY", status: 409 });
      }
      if (run) holder = done ? undefined : run;
      pages = {
        ...pages,
        ...routes,
        pending: strings({ ...pages.pending, ...pending }),
        planned: strings({ ...pages.planned, ...planned }),
      };
      return { ...pages };
    },
    request: async (url: string, data: Record<string, unknown>) => {
      (isTitle(url, data) ? titles : requests).push({ url, data });
      if (url === "desktopRoutes:get") {
        // A page made by an earlier version, still with its title in its settings.
        const page = [...made.entries()].find(([, p]) => p.route === String(data.filterByTk));
        return page ? { schemaUid: page[0] } : null;
      }
      if (url === "flowSurfaces:createMenu") return { routeId: ++route };
      if (url === "flowSurfaces:createPage") {
        const page = {
          route: String(++route),
          tab: String(data.tabSchemaUid),
          grid: `grid${route}`,
          title: String(data.title),
        };
        made.set(String(data.pageSchemaUid), page);
        return { routeId: route, gridUid: page.grid };
      }
      if (url === "flowSurfaces:get") {
        // The page builder's table, with the actions it adds to every table.
        const action = (uid: string, use: string) => ({ uid, use });
        return {
          tree: {
            uid: data.uid,
            use: "RootPageTabModel",
            subModels: {
              grid: {
                uid: "g",
                subModels: {
                  items: [
                    {
                      uid: "table",
                      use: "TableBlockModel",
                      subModels: {
                        actions: [
                          action("filter", "FilterActionModel"),
                          action("add", "AddNewActionModel"),
                          action("bulk", "BulkDeleteActionModel"),
                        ],
                        columns: [
                          {
                            uid: "col",
                            use: "TableActionsColumnModel",
                            subModels: {
                              actions: [
                                action("edit", "EditActionModel"),
                                action("view", "ViewActionModel"),
                                action("del", "DeleteActionModel"),
                              ],
                            },
                          },
                        ],
                      },
                    },
                  ],
                },
              },
            },
          },
        };
      }
      if (url === "flowModels:findOne" && data.subKey === "page") {
        // As NocoBase's page builder leaves it: the title in the page's own settings.
        const page = made.get(String(data.parentId));
        const general = { title: page?.title, displayTitle: true };
        return page
          ? {
              uid: `page-${page.route}`,
              use: "RootPageModel",
              props: { title: page.title, displayTitle: true },
              stepParams: { pageSettings: { general } },
            }
          : null;
      }
      if (url === "flowModels:findOne") {
        const page = [...made.values()].find((p) => p.tab === data.parentId);
        return page && data.subKey === "grid" ? { uid: page.grid } : null;
      }
      return url;
    },
  } as unknown as InventoryApi;
  return { api, requests, titles, pages: () => pages, holder: () => holder };
}

/** The same server, failing the requests `fails` picks. */
function failing(
  api: InventoryApi,
  fails: (url: string, data: Record<string, unknown>) => boolean,
) {
  return Object.assign(Object.create(api) as object, {
    request: async (url: string, data: Record<string, unknown>, method?: "get" | "post") => {
      if (fails(url, data)) throw new Error("offline");
      return api.request(url, data, method);
    },
    savePages: async (change: PagesChange) => {
      if (fails("savePages", change as Record<string, unknown>)) throw new Error("offline");
      return api.savePages(change);
    },
  }) as InventoryApi;
}

const t = (text: string) => `«${text}»`;

describe("createInventoryPages", () => {
  it("lets each page's header follow its menu entry, made now or before", async () => {
    const { api, titles } = server();
    await createInventoryPages(api, t);
    const saves = titles.filter((r) => r.url === "flowModels:save");
    expect(saves).toHaveLength(7);
    expect(saves[0]?.data).toMatchObject({
      uid: "page-102",
      use: "RootPageModel",
      subKey: "page",
      subType: "object",
      props: { displayTitle: true },
      stepParams: { pageSettings: { general: { displayTitle: true } } },
    });
    for (const save of saves) {
      expect(save.data.props).not.toHaveProperty("title");
      expect(JSON.stringify(save.data.stepParams)).not.toContain("title");
    }
    // Run again: pages made before are put right the same way, once.
    titles.length = 0;
    await createInventoryPages(api, t);
    expect(titles.filter((r) => r.url === "desktopRoutes:get")).toHaveLength(7);
  });

  it("leaves a page title the administrator chose", async () => {
    const { api, titles } = server();
    const own = Object.assign(Object.create(api) as object, {
      request: async (url: string, data: Record<string, unknown>, method?: "get" | "post") =>
        url === "flowModels:findOne" && data.subKey === "page"
          ? {
              uid: "p",
              use: "RootPageModel",
              stepParams: { pageSettings: { general: { title: "Mine" } } },
            }
          : api.request(url, data, method),
    }) as InventoryApi;
    await createInventoryPages(own, t);
    expect(titles.filter((r) => r.url === "flowModels:save")).toEqual([]);
  });

  it("makes the menu and a page for each block, and records them", async () => {
    const { api, requests, pages } = server();
    expect(await createInventoryPages(api, t)).toEqual({
      created: [
        "balances",
        "ledger",
        "reconciliation",
        "summary",
        "ageing",
        "reorderLevels",
        "reorderSuggestions",
      ],
      kept: [],
    });
    expect(requests[0]).toEqual({
      url: "flowSurfaces:createMenu",
      data: { type: "group", title: "«Inventory»", icon: "DatabaseOutlined" },
    });
    expect(requests[1]).toEqual({
      url: "flowSurfaces:createPage",
      data: {
        title: "«Stock balances»",
        icon: "TableOutlined",
        parentMenuRouteId: "101",
        pageSchemaUid: expect.stringMatching(/^[a-z0-9]{11}$/),
        tabSchemaUid: expect.stringMatching(/^[a-z0-9]{11}-tab$/),
      },
    });
    // The balances: a table of the Stock balances collection, without the actions
    // that write.
    const pageUid = requests[1]?.data.pageSchemaUid;
    expect(requests.slice(2, 8)).toEqual([
      {
        url: "flowSurfaces:applyBlueprint",
        data: { mode: "replace", target: { pageSchemaUid: pageUid } },
      },
      { url: "flowSurfaces:get", data: { uid: `${String(pageUid)}-tab` } },
      ...["add", "bulk", "edit", "del"].map((uid) => ({
        url: "flowSurfaces:removeNode",
        data: { target: { uid } },
      })),
    ]);
    expect(requests[9]?.data).toMatchObject({
      uid: "grid103-mhdinv",
      use: "StockLedgerBlockModel",
      parentId: "grid103",
      subKey: "items",
      subType: "array",
    });
    expect(requests.filter((r) => r.url === "flowModels:save").map((r) => r.data.use)).toEqual([
      "StockLedgerBlockModel",
      "StockReconciliationBlockModel",
      "StockMovementSummaryBlockModel",
      "StockAgeingBlockModel",
    ]);
    // The reorder pages: tables of their collections, from the server's blueprints.
    expect(
      requests.filter((r) => r.url === "flowSurfaces:applyBlueprint").map((r) => r.data.page),
    ).toEqual([undefined, "reorderLevels", "reorderSuggestions"]);
    expect(pages()).toEqual({
      group: "101",
      balances: "102",
      ledger: "103",
      reconciliation: "104",
      summary: "105",
      ageing: "106",
      reorderLevels: "107",
      reorderSuggestions: "108",
      pending: {},
      planned: {},
    });
  });

  it("leaves the reorder pages until the items and warehouses are set", async () => {
    const { api } = server();
    const bare = Object.assign(Object.create(api) as object, {
      getSettings: async () => ({ itemsCollection: "items", warehousesCollection: null }),
    }) as InventoryApi;
    expect((await createInventoryPages(bare, t)).created).toEqual([
      "balances",
      "ledger",
      "reconciliation",
      "summary",
      "ageing",
    ]);
  });

  it("makes only what is missing, in the menu that is there", async () => {
    const { api, requests, pages } = server({
      group: "7",
      balances: "8",
      reconciliation: "9",
      summary: "10",
      ageing: "13",
      reorderLevels: "11",
      reorderSuggestions: "12",
    });
    expect(await createInventoryPages(api, t)).toEqual({
      created: ["ledger"],
      kept: [
        "balances",
        "reconciliation",
        "summary",
        "ageing",
        "reorderLevels",
        "reorderSuggestions",
      ],
    });
    expect(requests.map((r) => r.url)).toEqual(["flowSurfaces:createPage", "flowModels:save"]);
    expect(requests[0]?.data.parentMenuRouteId).toBe("7");
    expect(pages().ledger).toBe("101");
  });

  it("changes nothing when every page is there", async () => {
    const { api, requests } = server({
      group: "1",
      balances: "2",
      ledger: "3",
      reconciliation: "4",
      summary: "5",
      ageing: "8",
      reorderLevels: "6",
      reorderSuggestions: "7",
    });
    expect(await createInventoryPages(api, t)).toEqual({
      created: [],
      kept: [
        "balances",
        "ledger",
        "reconciliation",
        "summary",
        "ageing",
        "reorderLevels",
        "reorderSuggestions",
      ],
    });
    expect(requests).toEqual([]);
  });

  it("keeps what it made when a later step fails, so the next run goes on from there", async () => {
    const { api, pages } = server();
    const broken = failing(
      api,
      (url, data) => url === "flowSurfaces:createPage" && data.title === "«Stock ledger»",
    );
    await expect(createInventoryPages(broken, t)).rejects.toThrow("offline");
    expect(pages()).toMatchObject({ group: "101", balances: "102", ledger: null });
    expect((await createInventoryPages(api, t)).created).toEqual([
      "ledger",
      "reconciliation",
      "summary",
      "ageing",
      "reorderLevels",
      "reorderSuggestions",
    ]);
  });

  it("adds the block to a page made before its block was saved, not a second page", async () => {
    const { api, requests, pages } = server();
    const broken = failing(
      api,
      (url, data) => url === "flowModels:save" && data.use === "StockLedgerBlockModel",
    );
    await expect(createInventoryPages(broken, t)).rejects.toThrow("offline");
    // The ledger page exists, is recorded, and waits for its block.
    expect(pages()).toMatchObject({ ledger: "103", pending: { ledger: "grid103" } });
    requests.length = 0;
    expect(await createInventoryPages(api, t)).toEqual({
      created: [
        "ledger",
        "reconciliation",
        "summary",
        "ageing",
        "reorderLevels",
        "reorderSuggestions",
      ],
      kept: ["balances"],
    });
    expect(requests.map((r) => [r.url, r.data.parentId ?? r.data.title])).toEqual([
      ["flowModels:save", "grid103"],
      ["flowSurfaces:createPage", "«Stock consistency check»"],
      ["flowModels:save", "grid104"],
      ["flowSurfaces:createPage", "«Stock movement summary»"],
      ["flowModels:save", "grid105"],
      ["flowSurfaces:createPage", "«Stock ageing»"],
      ["flowModels:save", "grid106"],
      ["flowSurfaces:createPage", "«Reorder levels»"],
      ["flowSurfaces:applyBlueprint", undefined],
      ["flowSurfaces:createPage", "«Below reorder level»"],
      ["flowSurfaces:applyBlueprint", undefined],
      ["flowSurfaces:get", undefined],
      ...Array.from({ length: 4 }, () => ["flowSurfaces:removeNode", undefined]),
    ]);
    expect(pages()).toMatchObject({ ledger: "103", pending: {} });
  });

  it("finds a page made but not recorded, rather than making a second one", async () => {
    const { api, requests, pages } = server();
    // The ledger page is made, then recording its route fails.
    const broken = failing(api, (url, data) => url === "savePages" && "ledger" in data);
    await expect(createInventoryPages(broken, t)).rejects.toThrow("offline");
    expect(pages()).toMatchObject({ ledger: null, planned: { ledger: expect.any(String) } });
    const uid = pages().planned?.ledger;
    requests.length = 0;
    expect(await createInventoryPages(api, t)).toEqual({
      created: [
        "ledger",
        "reconciliation",
        "summary",
        "ageing",
        "reorderLevels",
        "reorderSuggestions",
      ],
      kept: ["balances"],
    });
    expect(requests.map((r) => [r.url, r.data.parentId ?? r.data.title])).toEqual([
      ["flowModels:findOne", `${uid}-tab`],
      ["flowModels:save", "grid103"],
      ["flowSurfaces:createPage", "«Stock consistency check»"],
      ["flowModels:save", "grid104"],
      ["flowSurfaces:createPage", "«Stock movement summary»"],
      ["flowModels:save", "grid105"],
      ["flowSurfaces:createPage", "«Stock ageing»"],
      ["flowModels:save", "grid106"],
      ["flowSurfaces:createPage", "«Reorder levels»"],
      ["flowSurfaces:applyBlueprint", undefined],
      ["flowSurfaces:createPage", "«Below reorder level»"],
      ["flowSurfaces:applyBlueprint", undefined],
      ["flowSurfaces:get", undefined],
      ...Array.from({ length: 4 }, () => ["flowSurfaces:removeNode", undefined]),
    ]);
    expect(pages()).toMatchObject({ ledger: "103", pending: {}, planned: {} });
  });

  it("makes the pages in one run at a time, and lets go when done or failed", async () => {
    const { api, requests, holder } = server();
    // A second run starting while the first makes its pages is refused.
    let second: Promise<unknown> | undefined;
    const first = failing(api, (url) => {
      if (url === "flowSurfaces:createMenu") second ??= createInventoryPages(api, t);
      return false;
    });
    await createInventoryPages(first, t);
    await expect(second).rejects.toMatchObject({ code: "PAGES_BUSY" });
    expect(requests.filter((r) => r.url === "flowSurfaces:createPage")).toHaveLength(7);
    expect(holder()).toBeUndefined();
    // A run that fails lets go too, so the next one can start at once.
    const { api: other } = server();
    await expect(
      createInventoryPages(
        failing(other, (url) => url === "flowSurfaces:createMenu"),
        t,
      ),
    ).rejects.toThrow("offline");
    await expect(createInventoryPages(other, t)).resolves.toMatchObject({
      created: [
        "balances",
        "ledger",
        "reconciliation",
        "summary",
        "ageing",
        "reorderLevels",
        "reorderSuggestions",
      ],
    });
  });

  it("makes a page with a new key when the planned one was never made", async () => {
    const { api, requests, pages } = server();
    const broken = failing(
      api,
      (url, data) => url === "flowSurfaces:createPage" && data.title === "«Stock ledger»",
    );
    await expect(createInventoryPages(broken, t)).rejects.toThrow("offline");
    const uid = pages().planned?.ledger;
    expect(uid).toBeTruthy();
    requests.length = 0;
    await createInventoryPages(api, t);
    const ledger = requests.find((r) => r.data.title === "«Stock ledger»");
    expect(ledger?.data.pageSchemaUid).not.toBe(uid);
    expect(pages()).toMatchObject({ ledger: "103", planned: {} });
  });
});
