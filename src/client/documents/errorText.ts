import type { TFunction } from "i18next";
import type { ApiError } from "../api";

import { amount, money } from "./MovesTable";

/** A translated message for the server's error codes; the server's text otherwise. */
export function errorText(translate: TFunction, error: ApiError): string {
  // The message is shown as text, never as HTML: names such as "A & B" stay as they are.
  const t = (key: string, values: Record<string, string> = {}) =>
    translate(key, { ...values, interpolation: { escapeValue: false } }) as string;
  const raw = (error.details ?? {}) as Record<string, string>;
  // Names of the item and warehouse when the server found them, else their keys; quantities
  // and amounts as the tables show them ("75", not "75.0000").
  const d = {
    ...raw,
    item: raw.itemLabel ?? raw.item,
    warehouse: raw.warehouseLabel ?? raw.warehouse,
    ...numbers(raw, ["available", "needed", "left"], amount),
    ...numbers(raw, ["lines", "total"], money),
  } as Record<string, string>;
  switch (error.code) {
    case "INSUFFICIENT_STOCK":
      return t(
        "Not enough stock of item {{item}} in warehouse {{warehouse}}: {{available}} available, {{needed}} needed.",
        d,
      );
    case "BACKDATED":
      return t(
        "Item {{item}} has moves dated {{lastPostingDate}} in this warehouse; post on or after that date.",
        d,
      );
    case "PERIOD_CLOSED":
      return t("The stock period is closed through {{lockedThrough}}.", d);
    case "CONDITION_NOT_MET":
      return t(
        "The document does not meet the condition for posting (for example, it is not approved yet).",
      );
    case "WRONG_STATUS":
      return t("The document's status does not allow this action. Refresh the page.");
    case "NO_PROFILE":
      return t("This collection is not set up for inventory posting.");
    case "FORBIDDEN":
      return t("The document does not exist or is outside your access.");
    case "DOCUMENT_POSTED":
      return t(
        "This document is posted (or cancelled) and cannot be changed. Cancel it to reverse its stock moves.",
      );
    case "PLAN_CHANGED":
      return t(
        "The document or the stock changed since the preview. Check the new values and post again.",
      );
    case "PROFILE_IN_USE":
      return error.details?.change
        ? t(
            "Documents of this collection are posted: the lines field, status field and posted and cancelled values cannot change.",
          )
        : t(
            "Documents of this collection are already posted. Disable the profile instead of deleting it.",
          );
    case "OPENING_NOT_FIRST":
      return t(
        "Line {{line}}: the item already has stock moves in this warehouse. An opening balance must be its first move.",
        d,
      );
    case "OPENING_COST_MISSING":
      return t("Line {{line}}: an opening balance needs a unit cost above zero.", d);
    case "COUNT_QTY_MISSING":
      return t("Line {{line}}: no counted quantity; write 0 if none was found.", d);
    case "COUNT_COST_MISSING":
      return t(
        "Line {{line}}: the item has no average cost in this warehouse; give the unit cost of what was found.",
        d,
      );
    case "COST_ALREADY_POSTED":
      return t("Cost entries were already written for these stock moves, so nothing was posted.");
    case "COST_POSTING_FAILED":
      return t("The cost entry could not be written, so nothing was posted: {{reason}}", {
        reason: error.message.replace(/^The cost entry could not be written: /, ""),
      });
    case "WORKFLOW_FAILED":
      return t('The workflow "{{title}}" failed, so nothing was posted.', d);
    case "DUPLICATE_REORDER_LEVEL":
      return t("The item already has a reorder level in this warehouse.");
    case "REORDER_LEVELS_IN_USE":
      return t(
        "Reorder levels are set for the current items and warehouses. Delete them before choosing other collections.",
      );
    case "NO_STOCK":
      return t("Line {{line}}: the item has no stock in this warehouse to revalue.", d);
    case "CHARGES_MISMATCH":
      return t("The lines' amounts add up to {{lines}}, not the charges total {{total}}.", d);
    case "RETURN_LINK_MISSING":
      return t("Line {{line}}: choose the line it returns.", d);
    case "RETURN_NOT_POSTED":
      return t("Line {{line}}: the line it returns is not posted, or was cancelled.", d);
    case "RETURN_ITEM_MISMATCH":
      return t("Line {{line}}: the item is not the one of the line it returns.", d);
    case "RETURN_QTY_EXCEEDED":
      return t("Line {{line}}: at most {{left}} is left to return of that line.", d);
    case "HAS_RETURNS":
      return t("Posted returns take from this document's lines: cancel them first.");
    case "AMOUNT_TOO_LARGE":
      return t(
        "Item {{item}} in warehouse {{warehouse}}: a quantity or amount is too large to store.",
        d,
      );
    case "PAGES_BUSY":
      return t("Another administrator is making the inventory pages. Try again in a minute.");
    default:
      return error.status === 403 ? t("You do not have permission to do this.") : error.message;
  }
}

/** The given details formatted, when they are numbers; others are left out. */
function numbers(
  raw: Record<string, unknown>,
  keys: string[],
  format: (value: string) => string,
): Record<string, string> {
  return Object.fromEntries(
    keys.flatMap((k) => {
      const v = raw[k];
      const s = typeof v === "number" ? String(v) : v;
      return typeof s === "string" && /^-?\d+(\.\d+)?$/.test(s) ? [[k, format(s)]] : [];
    }),
  );
}
