import type { Database } from "@nocobase/database";
import { z } from "zod";
import { requireLineStock, requireVisibleRecord, type Actor } from "./access";
import {
  dimKeyOf,
  keyString,
  normalizeDimensions,
  parse as parseAmount,
  QTY_SCALE,
  VALUE_ACTIONS,
  type Action,
  type LineInput,
  type StockKey,
} from "./engine";
import { parse, plain } from "./input";
import { documentFromValues, inLineUnit, loadDocument, profileOf } from "./profiles";
import { RESOURCE } from "./schema";
import { loadRules } from "./settings";

const availableInput = z
  .object({
    collection: z.string().min(1),
    /** A saved document: its saved lines. */
    filterByTk: z.union([z.string().min(1), z.number()]).optional(),
    /** A form's values, with the lines field. */
    values: z.record(z.string(), z.unknown()).optional(),
  })
  .strict()
  .refine((v) => (v.filterByTk === undefined) !== (v.values === undefined), {
    message: "Give either filterByTk or values.",
  });

/** The balance a line takes stock from, or null when it is not filled in enough. */
function stockKeyOf(line: LineInput): StockKey | null {
  const present = (v: unknown) =>
    (typeof v === "string" || typeof v === "number") && String(v).trim() !== "";
  if (!present(line.item) || !present(line.warehouse)) return null;
  try {
    return {
      item: String(line.item),
      warehouse: String(line.warehouse),
      dimKey: dimKeyOf(normalizeDimensions(line.dimensions)),
    };
  } catch {
    return null;
  }
}

/**
 * What a line takes out of its balance and puts into it, in base units, and the
 * balance a transfer puts its quantity into. Unfinished quantities count as nothing.
 */
function flowOf(
  action: Action,
  line: LineInput,
): { out: bigint; in: bigint; into: StockKey | null; counted?: bigint } {
  // Landed costs and revaluations change the value, not the quantity.
  if (VALUE_ACTIONS.has(action)) return { out: 0n, in: 0n, into: null };
  let qty: bigint;
  try {
    qty = parseAmount(line.qty, QTY_SCALE);
  } catch {
    return { out: 0n, in: 0n, into: null };
  }
  // A count sets the stock to what was found: its move depends on the stock itself.
  if (action === "count") return { out: 0n, in: 0n, into: null, counted: qty };
  const plus = qty > 0n ? qty : 0n;
  const minus = qty < 0n ? -qty : 0n;
  if (action === "receive") return { out: 0n, in: plus, into: null };
  if (action === "issue") return { out: plus, in: 0n, into: null };
  if (action === "adjust") return { out: minus, in: plus, into: null };
  const from = stockKeyOf(line);
  const to = line.toWarehouse;
  const into =
    from && plus > 0n && (typeof to === "string" || typeof to === "number") && String(to) !== ""
      ? { ...from, warehouse: String(to) }
      : null;
  return { out: plus, in: 0n, into };
}

/** The "Available" column of document lines. */
export class Availability {
  constructor(private readonly db: Database) {}

  /**
   * The stock each line of a draft can take, for the "Available" column: the balance of
   * its item in its warehouse (and dimensions) left for it by the lines before it, and
   * whether it takes more than that (lines are applied in order, as a Post does). Reads
   * a saved document (`filterByTk`) or a form's values, saved or not. A posted or
   * cancelled document has nothing to check.
   */
  async available(actor: Actor, values: unknown) {
    const input = parse(availableInput, values);
    const transaction = await this.db.sequelize.transaction();
    try {
      const { profile, action } = await profileOf(this.db, input.collection, transaction, {
        any: true,
      });
      // Who may read stock, or post this collection's documents, sees what lines can take.
      await requireLineStock(
        actor,
        this.db,
        profile.collectionName,
        input.filterByTk,
        RESOURCE,
        transaction,
      );
      let doc: ReturnType<typeof documentFromValues>;
      if (input.filterByTk !== undefined) {
        await requireVisibleRecord(
          actor,
          this.db,
          profile.collectionName,
          input.filterByTk,
          transaction,
        );
        doc = await loadDocument(this.db, profile, input.filterByTk, transaction, {
          lock: false,
        });
      } else {
        doc = documentFromValues(this.db, profile, input.values ?? {});
      }
      const { draft } = profile.config.statuses;
      const open = doc.status === undefined || doc.status === null || doc.status === "";
      if (!open && String(doc.status) !== draft) return { open: false, lines: [] };

      const lines = doc.lines.map(({ factor, stock, input: line }, index) => ({
        index,
        lineId: line.lineId || null,
        factor,
        // A line the line condition leaves out moves no stock: nothing to check.
        key: stock ? stockKeyOf(line) : null,
        ...(stock ? flowOf(action, line) : { out: 0n, in: 0n, into: null }),
      }));
      // Every balance the lines touch: where they take from, and where transfers put.
      const keys = lines.flatMap((l) => [l.key, l.into].filter((k): k is StockKey => !!k));
      const running = new Map<string, bigint>();
      if (keys.length) {
        const rows = await this.db.getModel("mhdInvBalances").findAll({
          attributes: ["item", "warehouse", "dimKey", "qty"],
          where: {
            item: [...new Set(keys.map((k) => k.item))],
            warehouse: [...new Set(keys.map((k) => k.warehouse))],
          },
          transaction,
        });
        for (const row of rows) {
          const b = plain(row);
          running.set(
            keyString({
              item: String(b.item),
              warehouse: String(b.warehouse),
              dimKey: String(b.dimKey ?? ""),
            }),
            parseAmount(String(b.qty), QTY_SCALE),
          );
        }
      }
      const rules = await loadRules(this.db, transaction);
      const add = (key: StockKey, qty: bigint) =>
        running.set(keyString(key), (running.get(keyString(key)) ?? 0n) + qty);
      // In order, as a Post applies them: a line can take what earlier lines left or
      // brought (a transfer into the warehouse it takes from).
      return {
        open: true,
        lines: lines.map((l) => {
          if (!l.key) return { index: l.index, lineId: l.lineId, available: null, short: false };
          const negative = rules.warehouse(l.key.warehouse).allowNegative;
          const before = running.get(keyString(l.key)) ?? 0n;
          if (l.counted !== undefined) {
            // A count: the stock on the books, and how far what was found is from it.
            running.set(keyString(l.key), l.counted);
            return {
              index: l.index,
              lineId: l.lineId,
              available: inLineUnit(before, l.factor),
              difference: inLineUnit(l.counted - before, l.factor),
              short: false,
            };
          }
          // Without negative stock, below zero only follows a line that is short already.
          const available = before < 0n && !negative ? 0n : before;
          add(l.key, l.in - l.out);
          if (l.into) add(l.into, l.out);
          return {
            index: l.index,
            lineId: l.lineId,
            /** In the line's unit, like its quantity. */
            available: inLineUnit(available, l.factor),
            needed: inLineUnit(l.out, l.factor),
            short: l.out > available && !negative,
          };
        }),
      };
    } finally {
      await transaction.rollback();
    }
  }
}
