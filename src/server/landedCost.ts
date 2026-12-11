import {
  allocateCharge,
  COST_SCALE,
  format,
  InventoryError,
  parse,
  QTY_SCALE,
  VALUE_SCALE,
  type Action,
} from "./engine";
import {
  ALLOCATIONS,
  baseAmount,
  type Allocation,
  type MappedLine,
  type Profile,
} from "./profiles";

/** A number as the engine reads it, or null when it is empty or not a number. */
function scaled(value: unknown, scale: number): bigint | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  if (typeof value === "string" && value.trim() === "") return null;
  try {
    return parse(value, scale);
  } catch {
    return null;
  }
}

/**
 * A landed cost's charges spread over its lines, before they are posted: by quantity
 * or by value, each line's share (in the document's currency) becomes its amount, in
 * base currency for the engine. Returns the shares, which the posting writes to the
 * lines. Entered by hand ("manual"), the lines keep their amounts, and must add up to
 * the charges total when the document gives one.
 */
export function spreadCharges(
  profile: Profile,
  action: Action,
  doc: { charges: { total: unknown; allocation: unknown } | null; lines: MappedLine[] },
): Map<string, string> {
  const shares = new Map<string, string>();
  if (action !== "landedCost") return shares;
  const lines = doc.lines.filter((l) => l.stock);
  const allocation = String(doc.charges?.allocation ?? "manual") as Allocation;
  if (!ALLOCATIONS.includes(allocation)) {
    throw new InventoryError(
      "INVALID_INPUT",
      `The allocation is "${allocation}": it must be quantity, value or manual.`,
    );
  }
  const total = profile.config.landedCost?.total ? scaled(doc.charges?.total, VALUE_SCALE) : null;
  if (allocation === "manual") {
    if (total === null) return shares;
    const sum = lines.reduce((s, l) => s + (scaled(l.amount, VALUE_SCALE) ?? 0n), 0n);
    if (sum !== total) {
      throw new InventoryError(
        "CHARGES_MISMATCH",
        `The lines' amounts add up to ${format(sum, VALUE_SCALE)}, not the charges total ${format(total, VALUE_SCALE)}.`,
        400,
        { total: format(total, VALUE_SCALE), lines: format(sum, VALUE_SCALE) },
      );
    }
    return shares;
  }
  if (total === null) {
    throw new InventoryError("INVALID_INPUT", "The charges total is required.");
  }
  const amounts = allocateCharge(
    total,
    lines.map((l) => ({
      qty: scaled(l.input.qty, QTY_SCALE) ?? 0n,
      unitCost: scaled(l.input.unitCost, COST_SCALE) ?? 0n,
    })),
    allocation,
  );
  lines.forEach((line, i) => {
    const share = format(amounts[i] ?? 0n, VALUE_SCALE);
    line.amount = share;
    line.input.amount = baseAmount(share, line.rate);
    shares.set(line.input.lineId, share);
  });
  return shares;
}
