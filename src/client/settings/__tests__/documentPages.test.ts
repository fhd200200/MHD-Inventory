import { describe, expect, it } from "vitest";
import type { DocumentPagePlan, InventoryApi, InventoryPages, PagesChange } from "../../api";
import { createDocumentPage, fillDocumentPage, type FlowNode } from "../documentPages";

const node = (uid: string, use: string, subModels?: FlowNode["subModels"]): FlowNode => ({
  uid,
  use,
  ...(subModels ? { subModels } : {}),
});
const popup = (uid: string, ...blocks: FlowNode[]) => ({
  page: node(`${uid}-page`, "ChildPageModel", {
    tabs: [
      node(`${uid}-tab`, "ChildPageTabModel", {
        grid: node(`${uid}-grid`, "BlockGridModel", { items: blocks }),
      }),
    ],
  }),
});
/** A field shown read-only: NocoBase picks its display model. */
const shown = (uid: string, use: string, fieldPath: string): FlowNode => ({
  uid,
  use,
  subKey: "field",
  subType: "object",
  sortIndex: 1,
  stepParams: { fieldSettings: { init: { collectionName: "receipts", fieldPath } } },
});
const form = (uid: string, use: string) =>
  node(uid, use, {
    grid: node(`${uid}-grid`, "FormGridModel", {
      items: [
        node(`${uid}-code`, "FormItemModel"),
        node(`${uid}-lines`, "FormItemModel", {
          field: node(`${uid}-sub`, "SubTableFieldModel", {
            columns: [node(`${uid}-qty`, "SubTableColumnModel")],
          }),
        }),
      ],
    }),
  });

/** The tab of a document page, as NocoBase's page builder lays it out. */
const tree = node("page-tab", "RootPageTabModel", {
  grid: node("grid", "BlockGridModel", {
    items: [
      node("list", "TableBlockModel", {
        actions: [
          node("filter", "FilterActionModel"),
          node("bulk", "BulkDeleteActionModel"),
          node("add", "AddNewActionModel", popup("add", form("create", "CreateFormModel"))),
        ],
        columns: [
          node("row", "TableActionsColumnModel", {
            actions: [
              node(
                "view",
                "ViewActionModel",
                popup(
                  "view",
                  node("details", "DetailsBlockModel", {
                    actions: [node("details-edit", "EditActionModel")],
                    grid: node("details-grid", "DetailsGridModel", {
                      items: [
                        node("date-item", "DetailsItemModel", {
                          field: shown("date-field", "DisplayDateTimeFieldModel", "doc_date"),
                        }),
                        node("amount-col", "TableColumnModel", {
                          field: shown("amount-field", "DisplayDateTimeFieldModel", "lines.amount"),
                        }),
                      ],
                    }),
                  }),
                ),
              ),
              node("edit", "EditActionModel", popup("edit", form("update", "EditFormModel"))),
              node("delete", "DeleteActionModel"),
            ],
          }),
          node("code-col", "TableColumnModel"),
        ],
      }),
    ],
  }),
});

const plan: DocumentPagePlan = {
  title: "Receipts",
  statusField: "state",
  statuses: { draft: "open", posted: "done", cancelled: "void" },
  linesField: "lines",
  numberFormulas: ["receipts:lines.amount"],
  blueprint: { mode: "replace" },
};

function server(saved: Partial<InventoryPages> = {}) {
  let pages: InventoryPages = { group: "1", pending: {}, planned: {}, ...saved };
  const requests: Array<{ url: string; data: Record<string, unknown> }> = [];
  const api = {
    documentPagePlan: async (collection: string, page: string) => {
      requests.push({ url: "documentPagePlan", data: { collection, page } });
      return plan;
    },
    getPages: async () => ({ ...pages }),
    savePages: async (change: PagesChange) => {
      const { pending, planned, ...rest } = change;
      const routes = Object.fromEntries(
        Object.entries(rest).filter(([k]) => k !== "run" && k !== "done"),
      );
      const strings = (m: object) =>
        Object.fromEntries(Object.entries(m).filter(([, v]) => typeof v === "string"));
      pages = {
        ...pages,
        ...routes,
        pending: strings({ ...pages.pending, ...pending }),
        planned: strings({ ...pages.planned, ...planned }),
      };
      return pages;
    },
    request: async (url: string, data: Record<string, unknown>) => {
      requests.push({ url, data });
      if (url === "flowSurfaces:get") return { tree };
      if (url === "flowSurfaces:createPage") return { routeId: 50, gridUid: "grid" };
      return {};
    },
  } as unknown as InventoryApi;
  return { api, requests, pages: () => pages };
}

const saved = (requests: Array<{ url: string; data: Record<string, unknown> }>) =>
  requests
    .filter((r) => r.url === "flowModels:save")
    .map((r) => [r.data.use, r.data.parentId, r.data.subKey, r.data.uid]);

describe("fillDocumentPage", () => {
  it("lays out the page, then adds the plugin's parts where they belong", async () => {
    const { api, requests } = server();
    await fillDocumentPage(api, "receipts", "pg1");
    expect(requests.slice(0, 3).map((r) => r.url)).toEqual([
      "documentPagePlan",
      "flowSurfaces:applyBlueprint",
      "flowSurfaces:get",
    ]);
    expect(requests[1]!.data).toBe(plan.blueprint);
    expect(requests[2]!.data).toEqual({ uid: "pg1-tab" });
    expect(saved(requests)).toEqual([
      ["PostDocumentActionModel", "row", "actions", "row-mhdinv-post"],
      ["CancelPostingActionModel", "row", "actions", "row-mhdinv-cancel"],
      ["DocumentStockMovesBlockModel", "view-grid", "items", "view-grid-mhdinv-moves"],
      // The lines of both forms.
      ["AvailableStockSubTableColumnModel", "create-sub", "columns", "create-sub-mhdinv-available"],
      ["AvailableStockSubTableColumnModel", "update-sub", "columns", "update-sub-mhdinv-available"],
      // A formula with a number result, shown as a date by NocoBase: the date stays.
      ["DisplayNumberFieldModel", "amount-col", "field", "amount-field"],
    ]);
    const fix = requests.find((r) => r.data.uid === "amount-field")!.data;
    expect(fix).toMatchObject({
      subType: "object",
      stepParams: {
        fieldSettings: { init: { collectionName: "receipts", fieldPath: "lines.amount" } },
        fieldBinding: { use: "DisplayNumberFieldModel" },
      },
    });
  });

  it("hides Edit and Delete on a posted or cancelled document, and drops Bulk delete", async () => {
    const { api, requests } = server();
    await fillDocumentPage(api, "receipts", "pg1");
    const rules = requests.filter((r) => r.url === "flowSurfaces:setActionLinkageRules");
    expect(rules.map((r) => (r.data.target as { uid: string }).uid)).toEqual([
      "edit",
      "delete",
      "details-edit",
    ]);
    expect(rules[0]!.data.rules).toEqual([
      {
        title: "Locked once posted",
        when: {
          logic: "$or",
          items: [
            { path: "record.state", operator: "$eq", value: "done" },
            { path: "record.state", operator: "$eq", value: "void" },
          ],
        },
        then: [{ type: "setActionState", state: "hidden" }],
      },
    ]);
    expect(requests.filter((r) => r.url === "flowSurfaces:removeNode").map((r) => r.data)).toEqual([
      { target: { uid: "bulk" } },
    ]);
  });

  it("stops, leaving the page to fill again, when the layout is not as expected", async () => {
    const { api } = server();
    const odd = Object.create(api) as InventoryApi;
    odd.request = (async (url: string, data: unknown) =>
      url === "flowSurfaces:get"
        ? { tree: node("t", "RootPageTabModel") }
        : api.request(url, data)) as InventoryApi["request"];
    await expect(fillDocumentPage(odd, "receipts", "pg1")).rejects.toThrow("the list of documents");
  });
});

describe("createDocumentPage", () => {
  it("makes the page under the document's key, with the profile's title", async () => {
    const { api, requests, pages } = server();
    expect(
      await createDocumentPage(api, (s) => s, { collectionName: "receipts", title: "Receipts" }),
    ).toBe(true);
    const made = requests.find((r) => r.url === "flowSurfaces:createPage")!;
    expect(made.data).toMatchObject({
      title: "Receipts",
      icon: "FileTextOutlined",
      parentMenuRouteId: "1",
    });
    expect(requests.find((r) => r.url === "documentPagePlan")!.data).toEqual({
      collection: "receipts",
      page: made.data.pageSchemaUid,
    });
    expect(pages()).toMatchObject({ "doc:receipts": "50", pending: {}, planned: {} });
    // Made already: nothing more is made (only its title is checked).
    requests.length = 0;
    expect(
      await createDocumentPage(api, (s) => s, { collectionName: "receipts", title: "Receipts" }),
    ).toBe(false);
    expect(requests.map((r) => r.url)).toEqual(["desktopRoutes:get"]);
  });

  it("fills again a page whose filling stopped, rather than making another", async () => {
    const { api, requests } = server({
      "doc:receipts": "50",
      pending: { "doc:receipts": "grid" },
      planned: { "doc:receipts": "pg0" },
    });
    expect(
      await createDocumentPage(api, (s) => s, { collectionName: "receipts", title: "Receipts" }),
    ).toBe(true);
    expect(requests.some((r) => r.url === "flowSurfaces:createPage")).toBe(false);
    expect(requests[0]).toEqual({
      url: "documentPagePlan",
      data: { collection: "receipts", page: "pg0" },
    });
  });
});
