import {
  ActionModel,
  ActionSceneEnum,
  BlockModel,
  FormActionModel,
  SubTableColumnModel,
  TableCustomColumnModel,
} from "@nocobase/client-v2";
import {
  DragHandler,
  Droppable,
  FlowsFloatContextMenu,
  tExpr,
  type FlowModelContext,
} from "@nocobase/flow-engine";
import React from "react";
import { InventoryApi, type RequestClient } from "./api";
import { allowedOn, profileOf } from "./profileCache";
import { AvailableCell } from "./documents/Availability";
import { AvailabilityStore, type AvailabilityQuery } from "./documents/availabilityStore";
import { CancelDialog } from "./documents/CancelDialog";
import { GetItemsDialog } from "./documents/GetItemsDialog";
import { PostDialog } from "./documents/PostDialog";
import { Direction } from "./Direction";
import { NS } from "./locale";
import { BalancesTable } from "./stock/BalancesTable";
import { LedgerTable } from "./stock/LedgerTable";
import { MovementSummaryReport } from "./stock/MovementSummary";
import { StockAgeingReport } from "./stock/StockAgeing";
import { ReconciliationReport } from "./stock/ReconciliationReport";
import { StockLedger } from "./stock/StockLedger";

type Ctx = FlowModelContext & {
  blockModel?: {
    collection?: { name: string; dataSourceKey?: string; getFilterByTK: (r: unknown) => unknown };
    resource?: { refresh?: () => unknown };
  };
  record?: Record<string, unknown>;
};

/** The document a record action runs on, or null (with a message). */
function documentOf(ctx: Ctx) {
  const collection = ctx.blockModel?.collection;
  const record = ctx.record;
  if (!collection || !record) {
    ctx.message.error(ctx.t("No record", { ns: NS }));
    return null;
  }
  if (collection.dataSourceKey && collection.dataSourceKey !== "main") {
    ctx.message.error(ctx.t("Inventory works only with the main data source.", { ns: NS }));
    return null;
  }
  return {
    collection: collection.name,
    filterByTk: collection.getFilterByTK(record) as string | number,
  };
}

/** Opens a dialog for the document; on success refreshes the block and the popup's blocks. */
function openDialog(
  ctx: Ctx,
  title: string,
  Dialog: typeof PostDialog | typeof CancelDialog,
  done: string,
) {
  const doc = documentOf(ctx);
  if (!doc) return;
  const api = new InventoryApi(ctx.api as unknown as RequestClient);
  ctx.viewer.dialog({
    title: ctx.t(title, { ns: NS }),
    width: 820,
    content: (view: { close: () => unknown }) => (
      <Direction>
        <Dialog
          api={api}
          {...doc}
          onCancel={() => void view.close()}
          onDone={() => {
            ctx.message.success(ctx.t(done, { ns: NS }));
            void view.close();
            void ctx.blockModel?.resource?.refresh?.();
            window.dispatchEvent(new CustomEvent(CHANGED_EVENT));
          }}
        />
      </Direction>
    ),
  });
}

/**
 * Shows a record action only where it applies: Post on a draft of an enabled profile,
 * Cancel on a posted document, and each only to roles allowed to do it (as SAP and Odoo
 * show actions by document status). The server checks all of this again.
 */
async function applyVisibility(ctx: Ctx, kind: "post" | "cancel") {
  const collection = ctx.blockModel?.collection;
  const record = ctx.record;
  const model = ctx.model as unknown as { setHidden?: (hidden: boolean) => void };
  if (!collection || !record) return;
  const api = new InventoryApi(ctx.api as unknown as RequestClient);
  const info = await profileOf(api, collection.name);
  const status = record[info?.statusField ?? ""];
  let visible =
    !!info &&
    (kind === "post"
      ? info.enabled && info.canPost && status === info.statuses.draft
      : info.canCancel && status === info.statuses.posted);
  // A permission with a data scope: only on the documents within it.
  if (visible && info && (kind === "post" ? info.postScoped : info.cancelScoped)) {
    const key = collection.getFilterByTK(record) as string | number;
    visible = await allowedOn(api, collection.name, kind, key);
  }
  model.setHidden?.(!visible);
}

/** Flow steps that apply the visibility; run before render and after paging. */
const visibilitySteps = (kind: "post" | "cancel") => ({
  visibility: { handler: (ctx: unknown) => applyVisibility(ctx as Ctx, kind) },
});

/** Fired after a Post or Cancel, so stock blocks on the page reload. */
export const CHANGED_EVENT = "mhd-inventory:changed";

/** Record action: preview the stock moves, then post the document. */
export class PostDocumentActionModel extends ActionModel {
  static scene = ActionSceneEnum.record;
  override defaultProps = {
    type: "primary" as const,
    title: tExpr("Post", { ns: NS }),
    icon: "CheckCircleOutlined",
  };
}
PostDocumentActionModel.define({ label: tExpr("Post to stock", { ns: NS }) });
PostDocumentActionModel.registerFlow({ key: "mhdInvVisibility", steps: visibilitySteps("post") });
// Rows are reused across pages and refreshes: check again for the new record.
PostDocumentActionModel.registerFlow({
  key: "mhdInvVisibilityRefresh",
  on: "paginationChange",
  steps: visibilitySteps("post"),
});
PostDocumentActionModel.registerFlow({
  key: "mhdInvPost",
  on: "click",
  steps: {
    open: {
      handler(ctx) {
        openDialog(ctx as Ctx, "Post to stock", PostDialog, "Posted.");
      },
    },
  },
});

/** Record action: cancel a posted document with reversing moves. */
export class CancelPostingActionModel extends ActionModel {
  static scene = ActionSceneEnum.record;
  override defaultProps = {
    danger: true,
    title: tExpr("Cancel posting", { ns: NS }),
    icon: "RollbackOutlined",
  };
}
CancelPostingActionModel.define({ label: tExpr("Cancel posting", { ns: NS }) });
CancelPostingActionModel.registerFlow({
  key: "mhdInvVisibility",
  steps: visibilitySteps("cancel"),
});
// Rows are reused across pages and refreshes: check again for the new record.
CancelPostingActionModel.registerFlow({
  key: "mhdInvVisibilityRefresh",
  on: "paginationChange",
  steps: visibilitySteps("cancel"),
});
CancelPostingActionModel.registerFlow({
  key: "mhdInvCancel",
  on: "click",
  steps: {
    open: {
      handler(ctx) {
        openDialog(ctx as Ctx, "Cancel posting", CancelDialog, "Posting cancelled.");
      },
    },
  },
});

type FormCtx = FlowModelContext & {
  blockModel?: {
    collection?: { name: string };
    form?: { getFieldsValue: (all: boolean) => Record<string, unknown> };
    setFieldValue?: (name: string, value: unknown) => void;
  };
};

/** The "Get items from" sources of the form's collection, from its profile. */
async function itemsSourcesOf(ctx: FormCtx) {
  const collection = ctx.blockModel?.collection?.name;
  if (!collection) return null;
  const info = await profileOf(new InventoryApi(ctx.api as unknown as RequestClient), collection);
  return info?.getItemsFrom?.length ? { info, collection } : null;
}

/**
 * Form action: fills the document's lines from the warehouse stock or from a source
 * document (as ERPNext's Get Items From). The lines are put in the form; saving is the
 * user's.
 */
export class GetItemsActionModel extends FormActionModel {
  override defaultProps = {
    title: tExpr("Get items from", { ns: NS }),
    icon: "DownloadOutlined",
  };
}
GetItemsActionModel.define({
  label: tExpr("Get items from", { ns: NS }),
  // Offered only in the form of a collection whose profile has sources of items.
  hide: (async (ctx: FlowModelContext) => !(await itemsSourcesOf(ctx as FormCtx))) as never,
});
GetItemsActionModel.registerFlow({
  key: "mhdInvGetItemsVisibility",
  steps: {
    visibility: {
      async handler(ctx: unknown) {
        const c = ctx as FormCtx;
        const found = await itemsSourcesOf(c);
        // Shown while the settings are open, so it can be removed or moved.
        const model = c.model as unknown as { setHidden?: (hidden: boolean) => void };
        model.setHidden?.(!found && !c.flowSettingsEnabled);
      },
    },
  },
});
GetItemsActionModel.registerFlow({
  key: "mhdInvGetItems",
  on: "click",
  steps: {
    open: {
      async handler(ctx: unknown) {
        const c = ctx as FormCtx;
        const found = await itemsSourcesOf(c);
        const block = c.blockModel;
        if (!found || !block?.form) {
          c.message.error(c.t("This document has no sources of items.", { ns: NS }));
          return;
        }
        const { info, collection } = found;
        const values = block.form.getFieldsValue(true);
        const current = values[info.linesField];
        const api = new InventoryApi(c.api as unknown as RequestClient);
        c.viewer.dialog({
          title: c.t("Get items from", { ns: NS }),
          width: 640,
          content: (view: { close: () => unknown }) => (
            <Direction>
              <GetItemsDialog
                api={api}
                collection={collection}
                sources={info.getItemsFrom ?? []}
                values={values}
                currentLines={Array.isArray(current) ? (current as Record<string, unknown>[]) : []}
                onCancel={() => void view.close()}
                onDone={(lines, filled) => {
                  const { document } = filled;
                  if (document) block.setFieldValue?.(document.field, document.value);
                  block.setFieldValue?.(info.linesField, lines);
                  c.message.success(
                    c.t("{{count}} lines in the document.", { ns: NS, count: lines.length }),
                  );
                  void view.close();
                }}
              />
            </Direction>
          ),
        });
      },
    },
  },
});

/** Re-renders when a document is posted or cancelled anywhere on the page. */
function useChanged(): number {
  const [n, setN] = React.useState(0);
  React.useEffect(() => {
    const bump = () => setN((v) => v + 1);
    window.addEventListener(CHANGED_EVENT, bump);
    return () => window.removeEventListener(CHANGED_EVENT, bump);
  }, []);
  return n;
}

function Balances({ api }: { api: InventoryApi }) {
  const n = useChanged();
  return <BalancesTable key={n} api={api} />;
}

function Ledger(props: {
  api: InventoryApi;
  sourceCollection?: string;
  sourceId?: string | number;
}) {
  const n = useChanged();
  return <LedgerTable key={n} {...props} />;
}

/**
 * Block: stock per item and warehouse, with value and average cost. Earlier versions'
 * balances page; new pages use a table of the Stock balances collection instead.
 */
export class StockBalancesBlockModel extends BlockModel {
  override renderComponent() {
    const api = new InventoryApi(this.context.api as unknown as RequestClient);
    return (
      <Direction>
        <Balances api={api} />
      </Direction>
    );
  }
}
// Replaced by a table of the Stock balances collection: kept for the pages that have it,
// no longer offered when adding a block.
StockBalancesBlockModel.define({ label: tExpr("Stock balances", { ns: NS }), hide: true });

function AllMoves({ api }: { api: InventoryApi }) {
  const n = useChanged();
  return <StockLedger key={n} api={api} />;
}

/** Block: the stock ledger of every document, with filters. */
export class StockLedgerBlockModel extends BlockModel {
  override renderComponent() {
    const api = new InventoryApi(this.context.api as unknown as RequestClient);
    return (
      <Direction>
        <AllMoves api={api} />
      </Direction>
    );
  }
}
StockLedgerBlockModel.define({ label: tExpr("Stock ledger", { ns: NS }) });

/** Block for a document's popup: the stock moves it posted (and their reversals). */
export class DocumentStockMovesBlockModel extends BlockModel {
  override renderComponent() {
    const api = new InventoryApi(this.context.api as unknown as RequestClient);
    const args = (this.context.view?.inputArgs ?? {}) as {
      collectionName?: string;
      filterByTk?: string | number;
    };
    return (
      <Direction>
        <Ledger api={api} sourceCollection={args.collectionName} sourceId={args.filterByTk} />
      </Direction>
    );
  }
}
DocumentStockMovesBlockModel.define({ label: tExpr("Stock moves of this document", { ns: NS }) });

/** Block: the reconciliation report, stock against its moves and against cost. */
export class StockReconciliationBlockModel extends BlockModel {
  override renderComponent() {
    const api = new InventoryApi(this.context.api as unknown as RequestClient);
    return (
      <Direction>
        <ReconciliationReport api={api} />
      </Direction>
    );
  }
}
StockReconciliationBlockModel.define({ label: tExpr("Stock consistency check", { ns: NS }) });

function Summary({ api }: { api: InventoryApi }) {
  const n = useChanged();
  return <MovementSummaryReport key={n} api={api} />;
}

/** Block: opening, in, out and closing stock of a period. */
export class StockMovementSummaryBlockModel extends BlockModel {
  override renderComponent() {
    const api = new InventoryApi(this.context.api as unknown as RequestClient);
    return (
      <Direction>
        <Summary api={api} />
      </Direction>
    );
  }
}
StockMovementSummaryBlockModel.define({ label: tExpr("Stock movement summary", { ns: NS }) });

function Ageing({ api }: { api: InventoryApi }) {
  const n = useChanged();
  return <StockAgeingReport key={n} api={api} />;
}

/** Block: the age of the stock on hand, and the slow-moving stock. */
export class StockAgeingBlockModel extends BlockModel {
  override renderComponent() {
    const api = new InventoryApi(this.context.api as unknown as RequestClient);
    return (
      <Direction>
        <Ageing api={api} />
      </Direction>
    );
  }
}
StockAgeingBlockModel.define({ label: tExpr("Stock ageing", { ns: NS }) });

// ---- "Available" columns -------------------------------------------------------

/** Settings of an "Available" column: its title (empty: "Available") and width. */
function availableColumnSettings(key: string) {
  return {
    key,
    title: tExpr("Table column settings"),
    steps: {
      title: {
        title: tExpr("Column title"),
        uiSchema: {
          title: {
            "x-component": "Input",
            "x-decorator": "FormItem",
            "x-component-props": { placeholder: tExpr("Available", { ns: NS }) },
          },
        },
        defaultParams: { title: "" },
        handler(ctx: FlowModelContext, params: { title?: string }) {
          ctx.model.setProps("title", params.title || ctx.t("Available", { ns: NS }));
        },
      },
      width: {
        title: tExpr("Column width"),
        uiSchema: {
          width: { "x-component": "NumberPicker", "x-decorator": "FormItem" },
        },
        defaultParams: { width: 120 },
        handler(ctx: FlowModelContext, params: { width?: number }) {
          ctx.model.setProps("width", params.width || 120);
        },
      },
    },
  };
}

type ColumnModel = {
  props: { title?: React.ReactNode; width?: number };
  hidden?: boolean;
  context: FlowModelContext & {
    blockModel?: {
      collection?: { name: string; dataSourceKey?: string };
      resource?: {
        getResourceName?: () => string;
        getSourceId?: () => string | number | null | undefined;
        getData?: () => unknown;
      };
      form?: { getFieldsValue?: (all: true) => Record<string, unknown> };
    };
    collection?: { getFilterByTK?: (record: unknown) => unknown };
    /** In a sub-table: the association it edits, of the collection that owns it. */
    collectionField?: { name?: string; collection?: { name?: string } };
    flowSettingsEnabled?: boolean;
  };
};

/**
 * The column's header, with the settings menu and the drag handle in the UI
 * editor, as NocoBase's own table and sub-table columns have them.
 */
function columnTitle(model: ColumnModel) {
  return (
    <Droppable model={model as never}>
      <FlowsFloatContextMenu
        model={model as never}
        containerStyle={{ display: "block", padding: "11px 8px", margin: "-11px -8px" }}
        showBorder={false}
        extraToolbarItems={[{ key: "drag-handler", component: DragHandler, sort: 1 }]}
      >
        <span>{model.props.title}</span>
      </FlowsFloatContextMenu>
    </Droppable>
  );
}

/**
 * Whether an association of a collection is the lines of its profile: the column reads
 * the lines the profile names, so it has nothing to say in another table of the document.
 */
async function isProfileLines(
  ctx: FlowModelContext,
  collection: string | undefined,
  field: string | undefined,
): Promise<boolean> {
  if (!collection || !field) return false;
  const info = await profileOf(new InventoryApi(ctx.api as unknown as RequestClient), collection);
  return info?.linesField === field;
}

/** Whether a table block shows a document's lines (`<collection>.<lines field>`). */
async function isLinesBlock(ctx: FlowModelContext): Promise<boolean> {
  const block = ctx.model as unknown as {
    resource?: { getResourceName?: () => string };
  };
  const [collection, field, ...rest] = (block.resource?.getResourceName?.() ?? "").split(".");
  return rest.length === 0 && isProfileLines(ctx, collection, field);
}

/**
 * Column for a table of a document's lines (an association block, such as the lines
 * in a document's popup): the stock each saved line can take, from the saved document.
 */
export class AvailableStockColumnModel extends TableCustomColumnModel {
  private store?: AvailabilityStore;

  private storeOf(): AvailabilityStore {
    const self = this as unknown as ColumnModel;
    this.store ??= new AvailabilityStore(
      new InventoryApi(self.context.api as unknown as RequestClient),
      () => {
        const resource = self.context.blockModel?.resource;
        const name = resource?.getResourceName?.() ?? "";
        const sourceId = resource?.getSourceId?.();
        const query: AvailabilityQuery | null =
          name.includes(".") && sourceId !== undefined && sourceId !== null
            ? { collection: name.split(".")[0] as string, filterByTk: sourceId }
            : null;
        // The lines on the page: a line added, changed or removed asks again.
        return { query, stamp: resource?.getData?.() };
      },
      // Fresh after a Post or Cancel anywhere on the page, while the column is shown.
      CHANGED_EVENT,
    );
    return this.store;
  }

  getColumnProps() {
    const self = this as unknown as ColumnModel;
    if (self.hidden && !self.context.flowSettingsEnabled) return null;
    const store = this.storeOf();
    return {
      ...self.props,
      title: columnTitle(self),
      render: (_value: unknown, record: Record<string, unknown>) => {
        const key = String(self.context.collection?.getFilterByTK?.(record) ?? record?.id ?? "");
        return (
          <Direction>
            <AvailableCell store={store} pick={(r) => r.lines.find((l) => l.lineId === key)} />
          </Direction>
        );
      },
    };
  }
}
AvailableStockColumnModel.define({
  label: tExpr("Available stock", { ns: NS }),
  // Offered only in a table of the lines a profile names (an association of its collection).
  // The menu awaits it, though the type says boolean.
  hide: (async (ctx: FlowModelContext) => !(await isLinesBlock(ctx))) as never,
});
AvailableStockColumnModel.registerFlow(availableColumnSettings("tableColumnSettings") as never);

/**
 * Column for a sub-table of lines in a document's form: the stock each line can take,
 * while it is being typed, before the document is saved.
 */
export class AvailableStockSubTableColumnModel extends SubTableColumnModel {
  private store?: AvailabilityStore;

  private storeOf(): AvailabilityStore {
    const self = this as unknown as ColumnModel;
    this.store ??= new AvailabilityStore(
      new InventoryApi(self.context.api as unknown as RequestClient),
      () => {
        const block = self.context.blockModel;
        const collection = block?.collection?.name;
        const values = block?.form?.getFieldsValue?.(true);
        return { query: collection && values ? { collection, values } : null };
      },
      // Fresh after a Post or Cancel anywhere on the page, while the column is shown.
      CHANGED_EVENT,
    );
    return this.store;
  }

  override getColumnProps() {
    const self = this as unknown as ColumnModel;
    const store = this.storeOf();
    return {
      ...self.props,
      key: (this as unknown as { uid: string }).uid,
      title: columnTitle(self),
      hidden: self.hidden && !self.context.flowSettingsEnabled,
      render: (cell: { rowIdx?: number } | undefined) => (
        <Direction>
          <AvailableCell store={store} pick={(r) => r.lines[cell?.rowIdx ?? -1]} />
        </Direction>
      ),
    } as never;
  }
}
AvailableStockSubTableColumnModel.define({ label: tExpr("Available stock", { ns: NS }) });
// It shows no field of the line: the field settings of a sub-table column do not apply.
AvailableStockSubTableColumnModel.registerFlow({ key: "fieldSettings", steps: {} } as never);
AvailableStockSubTableColumnModel.registerFlow(
  availableColumnSettings("subTableColumnSettings") as never,
);

/**
 * A sub-table's column menu lists the fields of its lines (SubTableColumnModel's own
 * children), not the subclasses of SubTableColumnModel, so "Available stock" is added
 * to that list: in the sub-table of the lines a profile names.
 */
type ChildrenOf = (ctx: FlowModelContext) => unknown[] | Promise<unknown[]>;
const SubTableColumns = SubTableColumnModel as unknown as {
  defineChildren: ChildrenOf;
  mhdInvAvailable?: boolean;
};
if (!SubTableColumns.mhdInvAvailable) {
  SubTableColumns.mhdInvAvailable = true;
  const fields = SubTableColumns.defineChildren;
  SubTableColumns.defineChildren = async function (this: unknown, ctx: FlowModelContext) {
    const items = await fields.call(this, ctx);
    if (this !== SubTableColumnModel) return items;
    // The sub-table's own field: the profile's lines, not another table of the document.
    const { blockModel, collectionField } = (ctx.model as unknown as ColumnModel).context;
    const collection = collectionField?.collection?.name ?? blockModel?.collection?.name;
    if (!(await isProfileLines(ctx, collection, collectionField?.name))) return items;
    return [
      ...items,
      {
        key: "mhdInvAvailable",
        label: ctx.t("Available stock", { ns: NS }),
        useModel: "AvailableStockSubTableColumnModel",
        toggleable: (model: unknown) => model instanceof AvailableStockSubTableColumnModel,
        createModelOptions: { use: "AvailableStockSubTableColumnModel" },
      },
    ];
  };
}
