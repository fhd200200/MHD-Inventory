import { format, parse, VALUE_SCALE, type Action, type Dimensions } from "./engine";
import type { Transaction } from "sequelize";
import type { PostingResult } from "./ledger";

/** One stock move of an inventory event. Numbers are decimal strings; issues are negative. */
export interface InventoryEventMove {
  /** The ledger move's id: unique and stable, a key for idempotent consumers. */
  id: string;
  lineId: string;
  item: string;
  warehouse: string;
  dimensions: Dimensions;
  /** Facts such as the project or cost code the move is charged to. */
  attributes: Dimensions;
  qty: string;
  unitCost: string;
  value: string;
  variance: string;
}

/**
 * What the "Inventory event" workflow trigger receives when a document is posted or
 * cancelled. It is built inside the posting transaction, from the moves just written.
 */
export interface InventoryEvent {
  /** "post", or "cancel" for the reversal of a posted document. */
  kind: "post" | "cancel";
  postingId: string;
  /** A cancel: the posting it reverses. */
  cancelsPostingId: string | null;
  sourceCollection: string;
  sourceId: string;
  transactionType: string;
  action: Action;
  affectsCost: boolean;
  postingDate: string;
  documentDate: string | null;
  reason: string | null;
  userId: string;
  /** Sum of the moves' values (negative for an issue). */
  totalValue: string;
  moves: InventoryEventMove[];
}

export interface EventSource {
  sourceCollection: string;
  sourceId: string;
  postingDate: string;
  documentDate: string | null;
  reason: string | null;
  userId: string;
}

export function eventOf(result: PostingResult, source: EventSource): InventoryEvent {
  const total = result.moves.reduce((sum, m) => sum + parse(m.value, VALUE_SCALE), 0n);
  return {
    kind: result.kind,
    postingId: result.postingId,
    cancelsPostingId: result.cancelsPostingId ?? null,
    ...source,
    transactionType: result.transactionType,
    action: result.action,
    affectsCost: result.affectsCost,
    totalValue: format(total, VALUE_SCALE),
    moves: result.moves.map((m) => ({
      id: m.id,
      lineId: m.lineId,
      item: m.item,
      warehouse: m.warehouse,
      dimensions: m.dimensions,
      attributes: m.attributes,
      qty: m.qty,
      unitCost: m.unitCost,
      value: m.value,
      variance: m.variance,
    })),
  };
}

/** Where an event is raised: inside the posting's transaction, maybe from a workflow. */
export interface EmitOptions {
  transaction: Transaction;
  /** Executions of the workflows that led here (a "Post document" node), against loops. */
  stack?: Array<string | number>;
}

export type EventSink = (event: InventoryEvent, options: EmitOptions) => Promise<void>;
