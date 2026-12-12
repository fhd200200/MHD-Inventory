import type { Database } from "@nocobase/database";
import {
  COST_SCALE,
  documentTotal,
  MAX_SCALE,
  parse,
  VALUE_ACTIONS,
  VALUE_SCALE,
  type Action,
} from "./engine";
import { perLine, type ProfileConfig } from "./profiles";

type Row = Record<string, unknown>;
type WriteBack = NonNullable<ProfileConfig["writeBack"]>;

/** A move as the write-back reads it: its line, and its cost and value per base unit. */
export interface CostMove {
  lineId: string;
  qty: string;
  unitCost: string;
  value: string;
}

/** What a posting writes after its moves: values per line, and on the document. */
export interface WriteBackValues {
  lines: Array<{ lineId: string; values: Row }>;
  document: Row;
}

/**
 * The values a posting writes back, from its moves: each line's unit cost (per the
 * line's unit) and value, and the document's total. Posting writes them; the
 * "Rewrite after-posting values" tool writes them again from the ledger.
 */
export function writeBackValues(
  target: WriteBack,
  action: Action | string,
  lines: Array<{ lineId: string; factor: string | number | null }>,
  moves: CostMove[],
): WriteBackValues {
  // A transfer writes two moves per line: the cost is the outgoing one.
  const costMoves = moves.filter((m) => action !== "transfer" || m.qty.startsWith("-"));
  const out: WriteBackValues = { lines: [], document: {} };
  if (target.unitCost || target.value) {
    for (const line of lines) {
      const move = costMoves.find((m) => m.lineId === line.lineId);
      if (!move) continue;
      const values: Row = {};
      // The move's cost is per base unit; the line's is per its own unit.
      // A value move (landed cost, revaluation) has no quantity, so no unit cost.
      if (target.unitCost && !VALUE_ACTIONS.has(action as Action)) {
        values[target.unitCost] = perLine(move.unitCost, line.factor);
      }
      if (target.value) values[target.value] = move.value.replace(/^-/, "");
      out.lines.push({ lineId: line.lineId, values });
    }
  }
  if (target.documentValue) {
    out.document[target.documentValue] = documentTotal(costMoves.map((m) => m.value));
  }
  return out;
}

/** A field's decimals (at most the engine's), to compare a stored value with a computed one as the field keeps it. */
export function scaleOf(db: Database, collection: string, field: string, fallback: number) {
  const scale = (db.getCollection(collection)?.getField(field)?.options as { scale?: unknown })
    ?.scale;
  // Past the engine's decimals, values are compared at its most: the computed ones have
  // fewer, and a field keeps them with zeros after.
  return typeof scale === "number" && Number.isInteger(scale) && scale >= 0
    ? Math.min(scale, MAX_SCALE)
    : fallback;
}

/** Whether a stored value already holds the computed one, at the field's decimals. */
export function sameValue(stored: unknown, computed: string, scale: number): boolean {
  if (stored === null || stored === undefined || stored === "") return false;
  try {
    return (
      parse(typeof stored === "number" ? stored : String(stored), scale) === parse(computed, scale)
    );
  } catch {
    return false;
  }
}

/** The decimals a value of the write-back is kept at when its field does not say. */
export const fallbackScale = (target: WriteBack, field: string) =>
  field === target.unitCost ? COST_SCALE : VALUE_SCALE;
