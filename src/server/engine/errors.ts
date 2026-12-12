/** A refused stock operation: `code` is stable for clients, `status` is the HTTP status. */
export class InventoryError extends Error {
  constructor(
    readonly code: InventoryErrorCode,
    message: string,
    readonly status = 400,
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "InventoryError";
  }
}

export type InventoryErrorCode =
  | "INVALID_INPUT"
  | "UNKNOWN_TRANSACTION_TYPE"
  | "TRANSACTION_TYPE_DISABLED"
  | "INSUFFICIENT_STOCK"
  | "BACKDATED"
  | "PERIOD_CLOSED"
  | "ALREADY_POSTED"
  | "NOT_POSTED"
  | "ALREADY_CANCELLED"
  | "NOT_FOUND"
  | "NO_PROFILE"
  | "WRONG_STATUS"
  | "CONDITION_NOT_MET"
  | "FORBIDDEN"
  | "DOCUMENT_POSTED"
  | "STATUS_PROTECTED"
  | "PLAN_CHANGED"
  | "PROFILE_IN_USE"
  | "WORKFLOW_FAILED"
  | "OPENING_NOT_FIRST"
  | "OPENING_COST_MISSING"
  | "PAGES_BUSY"
  | "NO_WRITE_BACK"
  | "CONFIRM_CLEAR"
  | "COUNT_COST_MISSING"
  | "COUNT_QTY_MISSING"
  | "DUPLICATE_REORDER_LEVEL"
  | "REORDER_LEVELS_IN_USE"
  | "NO_STOCK"
  | "CHARGES_MISMATCH"
  | "COST_ALREADY_POSTED"
  | "COST_POSTING_FAILED"
  | "RETURN_LINK_MISSING"
  | "RETURN_NOT_POSTED"
  | "RETURN_ITEM_MISMATCH"
  | "RETURN_QTY_EXCEEDED"
  | "HAS_RETURNS"
  | "AMOUNT_TOO_LARGE";
