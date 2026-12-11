import type { InventoryApi, PageName } from "../api";
import { makePages, tabUid } from "./pages";

/** A model of a page, as `flowSurfaces:get` gives it: popups included. */
export interface FlowNode {
  uid: string;
  use: string;
  subKey?: string;
  subType?: string;
  sortIndex?: number;
  stepParams?: Record<string, unknown>;
  subModels?: Record<string, FlowNode | FlowNode[]>;
}

const children = (node: FlowNode, key?: string): FlowNode[] =>
  Object.entries(node.subModels ?? {})
    .filter(([k]) => key === undefined || k === key)
    .flatMap(([, v]) => (Array.isArray(v) ? v : [v]));

/** Every model under `node` (itself included) that `match` picks, in tree order. */
export const findAll = (node: FlowNode, match: (n: FlowNode) => boolean): FlowNode[] => [
  ...(match(node) ? [node] : []),
  ...children(node).flatMap((c) => findAll(c, match)),
];

/** Every model under `node` with its parent, in tree order. */
const withParents = (node: FlowNode): Array<[FlowNode, FlowNode]> =>
  children(node).flatMap((c) => [[c, node] as [FlowNode, FlowNode], ...withParents(c)]);

const ofUse = (use: string) => (n: FlowNode) => n.use === use;

/** The key of a part of this plugin on a page: fixed by its parent, so saving is safe again. */
export const partUid = (parentUid: string, part: string) => `${parentUid}-mhdinv-${part}`;

class PageShapeError extends Error {
  constructor(what: string) {
    super(`The page was made, but ${what} is not where it was expected. Try again.`);
  }
}

/**
 * Fills the page of a document collection: NocoBase's page builder lays out the list,
 * forms and view the server plans (`documentPagePlan`), then this plugin's parts are
 * added where an administrator would add them in the UI editor: Post and Cancel on each
 * document, the stock available in the lines of both forms (and Get items from, where the
 * profile has sources), and the stock moves of the
 * document in its view. Edit and Delete are hidden once a document is posted or
 * cancelled, and the list loses Bulk delete. Every step can run again: the layout is
 * replaced, and the parts have keys fixed by where they go.
 */
export async function fillDocumentPage(api: InventoryApi, collection: string, page: string) {
  const plan = await api.documentPagePlan(collection, page);
  await api.request("flowSurfaces:applyBlueprint", plan.blueprint);
  const { tree } = await api.request<{ tree: FlowNode }>(
    "flowSurfaces:get",
    { uid: tabUid(page) },
    "get",
  );
  const list = findAll(tree, ofUse("TableBlockModel"))[0];
  const row = list && children(list, "columns").find(ofUse("TableActionsColumnModel"));
  if (!list || !row) throw new PageShapeError("the list of documents");
  const rowActions = children(row, "actions");
  const view = rowActions.find(ofUse("ViewActionModel"));
  const details = view && findAll(view, ofUse("DetailsBlockModel"))[0];
  const viewGrid = view && findAll(view, ofUse("BlockGridModel"))[0];
  if (!details || !viewGrid) throw new PageShapeError("the view of a document");

  const save = (uid: string, values: Record<string, unknown>) =>
    api.request("flowModels:save", {
      uid,
      props: {},
      stepParams: {},
      flowRegistry: {},
      subType: "array",
      ...values,
    });
  const link = { buttonSettings: { general: { type: "link", icon: null, iconOnly: false } } };
  await save(partUid(row.uid, "post"), {
    use: "PostDocumentActionModel",
    parentId: row.uid,
    subKey: "actions",
    stepParams: link,
    sortIndex: 10,
  });
  await save(partUid(row.uid, "cancel"), {
    use: "CancelPostingActionModel",
    parentId: row.uid,
    subKey: "actions",
    stepParams: link,
    sortIndex: 11,
  });
  await save(partUid(viewGrid.uid, "moves"), {
    use: "DocumentStockMovesBlockModel",
    parentId: viewGrid.uid,
    subKey: "items",
    sortIndex: 2,
  });
  if (plan.linesField) {
    // The lines of the add and edit forms (the view shows them without inputs).
    for (const lines of findAll(tree, ofUse("SubTableFieldModel"))) {
      await save(partUid(lines.uid, "available"), {
        use: "AvailableStockSubTableColumnModel",
        parentId: lines.uid,
        subKey: "columns",
        props: { title: "Available", width: 120 },
        sortIndex: 100,
      });
    }
  }

  if (plan.getItems) {
    // Get items from, in the add and edit forms, before Submit.
    const forms = findAll(tree, (n) => n.use === "CreateFormModel" || n.use === "EditFormModel");
    for (const form of forms) {
      await save(partUid(form.uid, "getitems"), {
        use: "GetItemsActionModel",
        parentId: form.uid,
        subKey: "actions",
        sortIndex: 0,
      });
    }
  }

  // NocoBase 2.2 binds a formula with a decimal result to the date display in details
  // blocks (its number rule leaves out "decimal"): bind those to the number display.
  const formulas = new Set(plan.numberFormulas);
  const shown = (node: FlowNode) => {
    const init = (node.stepParams?.fieldSettings as { init?: Record<string, string> })?.init;
    return init ? `${init.collectionName}:${init.fieldPath}` : "";
  };
  for (const [node, parent] of withParents(tree)) {
    if (node.use !== "DisplayDateTimeFieldModel" || !formulas.has(shown(node))) continue;
    await save(node.uid, {
      use: "DisplayNumberFieldModel",
      parentId: parent.uid,
      subKey: node.subKey ?? "field",
      subType: node.subType ?? "object",
      sortIndex: node.sortIndex ?? 1,
      stepParams: { ...node.stepParams, fieldBinding: { use: "DisplayNumberFieldModel" } },
    });
  }

  const { posted, cancelled } = plan.statuses;
  const status = `record.${plan.statusField}`;
  const changers = [
    ...rowActions.filter((a) => a.use === "EditActionModel" || a.use === "DeleteActionModel"),
    ...findAll(details, ofUse("EditActionModel")),
  ];
  for (const action of changers) {
    await api.request("flowSurfaces:setActionLinkageRules", {
      target: { uid: action.uid },
      rules: [
        {
          title: "Locked once posted",
          when: {
            logic: "$or",
            items: [
              { path: status, operator: "$eq", value: posted },
              { path: status, operator: "$eq", value: cancelled },
            ],
          },
          then: [{ type: "setActionState", state: "hidden" }],
        },
      ],
    });
  }
  for (const bulk of children(list, "actions").filter(ofUse("BulkDeleteActionModel"))) {
    await api.request("flowSurfaces:removeNode", { target: { uid: bulk.uid } });
  }
}

/** The page key of a document collection's page. */
export const documentPageKey = (collection: string): PageName => `doc:${collection}`;

/** Makes the page of a document collection in the inventory menu, if it is missing. */
export async function createDocumentPage(
  api: InventoryApi,
  t: (text: string) => string,
  profile: { collectionName: string; title: string },
) {
  const { created } = await makePages(api, t, [
    {
      key: documentPageKey(profile.collectionName),
      title: profile.title,
      icon: "FileTextOutlined",
      fill: async ({ page }) => {
        if (!page) throw new PageShapeError("the page's key");
        await fillDocumentPage(api, profile.collectionName, page);
      },
    },
  ]);
  return created.length > 0;
}
