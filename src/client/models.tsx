import { ActionModel, ActionSceneEnum, BlockModel } from "@nocobase/client-v2";
import { tExpr, type FlowModelContext } from "@nocobase/flow-engine";
import React from "react";
import { InventoryApi, type RequestClient } from "./api";
import { profileOf } from "./profileCache";
import { CancelDialog } from "./documents/CancelDialog";
import { PostDialog } from "./documents/PostDialog";
import { Direction } from "./Direction";
import { NS } from "./locale";
import { BalancesTable } from "./stock/BalancesTable";
import { LedgerTable } from "./stock/LedgerTable";
import { ReconciliationReport } from "./stock/ReconciliationReport";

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
  const info = await profileOf(
    new InventoryApi(ctx.api as unknown as RequestClient),
    collection.name,
  );
  const status = record[info?.statusField ?? ""];
  const visible =
    !!info &&
    (kind === "post"
      ? info.enabled && info.canPost && status === info.statuses.draft
      : info.canCancel && status === info.statuses.posted);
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

/** Block: stock per item and warehouse, with value and average cost. */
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
StockBalancesBlockModel.define({ label: tExpr("Stock balances", { ns: NS }) });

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
StockReconciliationBlockModel.define({ label: tExpr("Stock reconciliation", { ns: NS }) });
