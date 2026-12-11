import { describe, expect, it } from "vitest";
import type { FilledItems } from "../../api";
import { mergeLines, otherDocument } from "../GetItemsDialog";

const byCode = { field: "item", key: "code", foreignKey: "item_code" };

describe("mergeLines", () => {
  it("adds only the lines not there yet, by the key of the record each holds", () => {
    const filled: FilledItems = {
      lines: [{ item: { code: "A", name: "A" } }, { item: { code: "B", name: "B" } }],
      match: [byCode],
      document: null,
    };
    // A line saved before holds the record with other fields, or just its foreign key.
    const current = [{ item: { code: "A", name: "A", unit: "kg" } }, { item_code: "C" }];
    const merged = mergeLines(current, filled, "add");
    expect(
      merged.map((l) => (l.item as { code: string } | undefined)?.code ?? l.item_code),
    ).toEqual(["A", "C", "B"]);
    expect(mergeLines(current, filled, "replace")).toBe(filled.lines);
  });
});

describe("otherDocument", () => {
  const document = { field: "order", key: "id", value: { id: 8 } };
  it("tells a form already linked to another source document", () => {
    expect(otherDocument({ order: { id: 7 } }, document)).toBe(true);
    expect(otherDocument({ order: { id: 8 } }, document)).toBe(false);
    expect(otherDocument({ order: null }, document)).toBe(false);
    expect(otherDocument({}, null)).toBe(false);
  });
});
