import type { z } from "zod";
import { InventoryError } from "./engine";

/** A row as plain values. */
export type Row = Record<string, unknown>;
/** A model's values, as a plain object. */
export const plain = (row: { toJSON: () => unknown }) => row.toJSON() as Row;

/** Checks an action's input against its schema; the first problem is the message. */
export function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    const issue = result.error.issues[0];
    const path = issue?.path.join(".") || "input";
    throw new InventoryError("INVALID_INPUT", `${path}: ${issue?.message ?? "invalid"}`);
  }
  return result.data;
}

/** "YYYY-MM-DD" of today in the server's time zone. */
export const today = () => {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
