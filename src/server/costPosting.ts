import type { Database } from "@nocobase/database";
import type { Transaction } from "sequelize";
import { format, InventoryError, parse, VALUE_SCALE } from "./engine";
import type { PostingResult } from "./ledger";
import { costColumn, type CostSource } from "./reconcile";

/** The document a posting belongs to, and its date. */
export interface CostDocument {
  sourceCollection: string;
  sourceId: string;
  postingDate: string;
}

/**
 * Cost posting: writes one cost entry per stock move of a posting whose transaction type
 * is set to post cost, inside the posting's transaction, so the stock and its cost are
 * written together or not at all. A cancel writes the reversing entries (its moves are
 * already the opposite of the posted ones). An entry already written for a move is
 * refused (COST_ALREADY_POSTED), so no move is ever counted twice.
 *
 * The entries are made through the collection's repository: its hooks, sequences and
 * workflows run as for any record.
 */
export async function postCost(
  db: Database,
  source: CostSource | null | undefined,
  result: PostingResult,
  document: CostDocument,
  transaction: Transaction,
): Promise<number> {
  const posting = source?.posting;
  if (!source || !posting) return 0;
  const sign = source.types[result.transactionType];
  if (!sign) return 0;
  // A move with no value has no cost (a value move of nothing, or goods at no cost).
  const moves = result.moves.filter((m) => parse(m.value, VALUE_SCALE) !== 0n);
  if (!moves.length) return 0;
  if (!db.hasCollection(source.collection)) {
    throw new InventoryError(
      "COST_POSTING_FAILED",
      `The cost collection ${source.collection} does not exist.`,
      400,
    );
  }
  const repo = db.getRepository(source.collection);
  const moveColumn = costColumn(db, source, posting.moveField);
  const done = await repo.count({
    filter: { [moveColumn]: { $in: moves.map((m) => m.id) } },
    transaction,
  });
  if (done > 0) {
    throw new InventoryError(
      "COST_ALREADY_POSTED",
      "Cost entries were already written for these stock moves.",
      409,
      { sourceCollection: document.sourceCollection, sourceId: document.sourceId },
    );
  }

  // The document's own fields, read once, when an entry takes one of them.
  let record: Record<string, unknown> | null = null;
  if (posting.values.some((v) => v.from === "document")) {
    const found = await db
      .getRepository(document.sourceCollection)
      .findOne({ filterByTk: document.sourceId, transaction });
    record = (found?.toJSON() as Record<string, unknown> | undefined) ?? {};
  }
  const empty = (v: unknown) => v === undefined || v === null || v === "";

  for (const move of moves) {
    const value = parse(move.value, VALUE_SCALE);
    const values: Record<string, unknown> = {
      [source.documentCollectionField]: document.sourceCollection,
      // A link field is written by its name with the linked record's key, as a form does:
      // its validation (such as required) checks the field, not the foreign key column.
      [source.documentIdField]: document.sourceId,
      [source.amountField]: format(sign === "opposite" ? -value : value, VALUE_SCALE),
      [moveColumn]: move.id,
    };
    if (source.dateField) values[source.dateField] = document.postingDate;
    if (posting.reversalField) values[posting.reversalField] = result.kind === "cancel";
    for (const v of posting.values) {
      const given =
        v.from === "fixed"
          ? v.value
          : v.from === "attribute"
            ? move.attributes?.[v.value]
            : record?.[v.value];
      if (!empty(given)) values[v.field] = given;
    }
    try {
      await repo.create({ values, transaction });
    } catch (error) {
      if (error instanceof InventoryError) throw error;
      throw new InventoryError(
        "COST_POSTING_FAILED",
        `The cost entry could not be written: ${(error as Error).message}`,
        400,
        { sourceCollection: document.sourceCollection, sourceId: document.sourceId },
      );
    }
  }
  return moves.length;
}
