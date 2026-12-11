import { describe, expect, it } from "vitest";
import { columnOf } from "../movements";

describe("columnOf", () => {
  it("puts a move into stock in In and a move out in Out", () => {
    expect(columnOf(1, false)).toBe("in");
    expect(columnOf(-1, false)).toBe("out");
  });

  it("puts a reversal in the column of the move it reverses", () => {
    // A cancelled receipt takes stock out, but lowers In.
    expect(columnOf(-1, true)).toBe("in");
    // A cancelled issue brings stock back, but lowers Out.
    expect(columnOf(1, true)).toBe("out");
  });
});
