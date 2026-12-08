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
    pending: {},
    ...saved,
  };
  const requests: Array<{ url: string; data: Record<string, unknown> }> = [];
  let route = 100;
  const api = {
    getPages: async () => ({ ...pages }),
    savePages: async (change: PagesChange) => {
      const { pending, ...routes } = change;
      const merged: Record<string, string | null | undefined> = { ...pages.pending, ...pending };
      const waiting = Object.fromEntries(
        Object.entries(merged).filter((e): e is [string, string] => typeof e[1] === "string"),
      );
      pages = { ...pages, ...routes, pending: waiting };
      return { ...pages };
    },
    request: async (url: string, data: Record<string, unknown>) => {
      requests.push({ url, data });
      if (url === "flowSurfaces:createMenu") return { routeId: ++route };
      if (url === "flowSurfaces:createPage") return { routeId: ++route, gridUid: `grid${route}` };
      return url;
    },
  } as unknown as InventoryApi;
  return { api, requests, pages: () => pages };
}

/** The same server, failing the requests `fails` picks. */
function failing(
  api: InventoryApi,
  fails: (url: string, data: Record<string, unknown>) => boolean,
) {
  return Object.assign(Object.create(api) as object, {
    request: async (url: string, data: Record<string, unknown>) => {
      if (fails(url, data)) throw new Error("offline");
      return api.request(url, data);
    },
  }) as InventoryApi;
}

const t = (text: string) => `«${text}»`;

describe("createInventoryPages", () => {
  it("makes the menu and a page for each block, and records them", async () => {
    const { api, requests, pages } = server();
    expect(await createInventoryPages(api, t)).toEqual({
      created: ["balances", "ledger", "reconciliation"],
      kept: [],
    });
    expect(requests[0]).toEqual({
      url: "flowSurfaces:createMenu",
      data: { type: "group", title: "«Inventory»", icon: "DatabaseOutlined" },
    });
    expect(requests[1]).toEqual({
      url: "flowSurfaces:createPage",
      data: { title: "«Stock balances»", icon: "TableOutlined", parentMenuRouteId: "101" },
    });
    expect(requests[2]?.data).toMatchObject({
      uid: "grid102-mhdinv",
      use: "StockBalancesBlockModel",
      parentId: "grid102",
      subKey: "items",
      subType: "array",
    });
    expect(requests.filter((r) => r.url === "flowModels:save").map((r) => r.data.use)).toEqual([
      "StockBalancesBlockModel",
      "StockLedgerBlockModel",
      "StockReconciliationBlockModel",
    ]);
    expect(pages()).toEqual({
      group: "101",
      balances: "102",
      ledger: "103",
      reconciliation: "104",
      pending: {},
    });
  });

  it("makes only what is missing, in the menu that is there", async () => {
    const { api, requests, pages } = server({ group: "7", balances: "8", reconciliation: "9" });
    expect(await createInventoryPages(api, t)).toEqual({
      created: ["ledger"],
      kept: ["balances", "reconciliation"],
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
    });
    expect(await createInventoryPages(api, t)).toEqual({
      created: [],
      kept: ["balances", "ledger", "reconciliation"],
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
    expect((await createInventoryPages(api, t)).created).toEqual(["ledger", "reconciliation"]);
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
      created: ["ledger", "reconciliation"],
      kept: ["balances"],
    });
    expect(requests.map((r) => [r.url, r.data.parentId ?? r.data.title])).toEqual([
      ["flowModels:save", "grid103"],
      ["flowSurfaces:createPage", "«Stock reconciliation»"],
      ["flowModels:save", "grid104"],
    ]);
    expect(pages()).toMatchObject({ ledger: "103", pending: {} });
  });
});
