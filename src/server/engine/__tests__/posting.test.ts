import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  allocateCharge,
  documentTotal,
  format,
  InventoryError,
  keyString,
  keysOf,
  parse,
  planPosting,
  planReversal,
  type Balance,
  type Plan,
  type PostingRequest,
  type Rules,
  type StockKey,
} from "..";

const strict: Rules = { lockedThrough: null, warehouse: () => ({ allowNegative: false }) };
const loose: Rules = { lockedThrough: null, warehouse: () => ({ allowNegative: true }) };
const empty = (): Balance => ({ qty: 0n, value: 0n, unitCost: 0n, lastPostingDate: null });

/** A tiny in-memory ledger: applies plans to balances, like the service does. */
class Book {
  balances = new Map<string, Balance>();
  constructor(private rules: Rules = strict) {}
  get = (key: StockKey) => this.balances.get(keyString(key)) ?? empty();
  post(request: PostingRequest) {
    return this.commit(planPosting(request, this.get, this.rules));
  }
  reverse(plan: Plan, date: string) {
    const moves = plan.moves.map((m, i) => ({ ...m, id: String(i + 1) }));
    return this.commit(planReversal(moves, date, this.get, this.rules));
  }
  commit(plan: Plan) {
    for (const [k, entry] of plan.balances) this.balances.set(k, entry.balance);
    return plan;
  }
  show(item: string, warehouse: string) {
    const b = this.get({ item, warehouse, dimKey: "" });
    return { qty: format(b.qty, 4), value: format(b.value, 2), unitCost: format(b.unitCost, 6) };
  }
}

const receive = (qty: string, unitCost: string, date = "2026-12-01"): PostingRequest => ({
  action: "receive",
  postingDate: date,
  lines: [{ lineId: "1", item: "rebar", warehouse: "w1", qty, unitCost }],
});
const issue = (qty: string, date = "2026-12-02"): PostingRequest => ({
  action: "issue",
  postingDate: date,
  lines: [{ lineId: "1", item: "rebar", warehouse: "w1", qty }],
});

const codeOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (error) {
    if (error instanceof InventoryError) return error.code;
    throw error;
  }
  return null;
};

describe("moving average", () => {
  it("averages receipts and issues at the average (10 @ 2,000 + 30 @ 2,400)", () => {
    const book = new Book();
    book.post(receive("10", "2000"));
    book.post(receive("30", "2400"));
    expect(book.show("rebar", "w1")).toEqual({
      qty: "40.0000",
      value: "92000.00",
      unitCost: "2300.000000",
    });
    const plan = book.post(issue("15"));
    expect(format(plan.moves[0]!.value, 2)).toBe("-34500.00");
    expect(format(plan.moves[0]!.unitCost, 6)).toBe("2300.000000");
    expect(format(plan.moves[0]!.qtyAfter, 4)).toBe("25.0000");
    expect(format(plan.moves[0]!.valueAfter, 2)).toBe("57500.00");
  });

  it("gives the last units all the value left", () => {
    const book = new Book();
    book.post(receive("3", "33.333333"));
    // 3 units worth 100.00 (rounded); issuing 1, 1, 1 must empty the value exactly.
    const values = ["1", "1", "1"].map((q) => format(book.post(issue(q)).moves[0]!.value, 2));
    expect(values).toEqual(["-33.33", "-33.34", "-33.33"]);
    expect(book.show("rebar", "w1")).toMatchObject({ qty: "0.0000", value: "0.00" });
  });

  it("keeps the last unit cost when the stock is empty", () => {
    const book = new Book();
    book.post(receive("2", "10"));
    book.post(issue("2"));
    expect(book.show("rebar", "w1").unitCost).toBe("10.000000");
  });
});

describe("returns", () => {
  const giveBack = (qty: string, returnCost: string): PostingRequest => ({
    action: "issue",
    postingDate: "2026-12-03",
    lines: [{ lineId: "1", item: "rebar", warehouse: "w1", qty, returnCost }],
  });

  it("send stock back at the returned line's cost, not the average", () => {
    const book = new Book();
    book.post(receive("10", "5"));
    book.post(receive("10", "8"));
    const plan = book.post(giveBack("4", "5"));
    expect(format(plan.moves[0]!.value, 2)).toBe("-20.00");
    expect(book.show("rebar", "w1")).toEqual({
      qty: "16.0000",
      value: "110.00",
      unitCost: "6.875000",
    });
  });

  it("bring stock back at the returned line's cost, whatever the line's unit cost", () => {
    const book = new Book();
    const plan = book.post({
      action: "receive",
      postingDate: "2026-12-01",
      lines: [
        { lineId: "1", item: "rebar", warehouse: "w1", qty: "2", unitCost: "9", returnCost: "6.5" },
      ],
    });
    expect(format(plan.moves[0]!.value, 2)).toBe("13.00");
  });

  it("never leave a negative value: the rest is the move's variance", () => {
    const book = new Book();
    book.post(receive("10", "5"));
    book.post(receive("10", "8"));
    book.post(issue("10"));
    // 10 left worth 65.00; returning them at 8 would take 80.00.
    const plan = book.post(giveBack("10", "8"));
    expect(book.show("rebar", "w1")).toMatchObject({ qty: "0.0000", value: "0.00" });
    expect(format(plan.moves[0]!.value, 2)).toBe("-65.00");
    expect(format(plan.moves[0]!.variance, 2)).toBe("-15.00");
  });

  it("refuse more than the stock", () => {
    const book = new Book();
    book.post(receive("2", "5"));
    expect(codeOf(() => book.post(giveBack("3", "5")))).toBe("INSUFFICIENT_STOCK");
  });
});

describe("checks", () => {
  it("refuses a quantity or amount too large to store", () => {
    const book = new Book();
    // 16 digits before the point fit a quantity (4 decimals), 17 do not.
    expect(() => book.post(receive("9999999999999999", "0.01"))).not.toThrow();
    expect(codeOf(() => new Book().post(receive("10000000000000000", "1")))).toBe(
      "AMOUNT_TOO_LARGE",
    );
    // The value, a quantity times a cost, is checked too.
    expect(codeOf(() => new Book().post(receive("10000000", "100000000000")))).toBe(
      "AMOUNT_TOO_LARGE",
    );
  });

  it("refuses an issue above the stock", () => {
    const book = new Book();
    book.post(receive("5", "10"));
    expect(codeOf(() => book.post(issue("6")))).toBe("INSUFFICIENT_STOCK");
  });

  it("adds up the same item on two lines", () => {
    const book = new Book();
    book.post(receive("5", "10"));
    const request: PostingRequest = {
      action: "issue",
      postingDate: "2026-12-02",
      lines: [
        { lineId: "1", item: "rebar", warehouse: "w1", qty: "3" },
        { lineId: "2", item: "rebar", warehouse: "w1", qty: "3" },
      ],
    };
    expect(codeOf(() => book.post(request))).toBe("INSUFFICIENT_STOCK");
  });

  it("allows negative stock where the warehouse allows it, at the last cost", () => {
    const book = new Book(loose);
    book.post(receive("2", "10"));
    book.post(issue("2"));
    const plan = book.post(issue("3"));
    expect(format(plan.moves[0]!.value, 2)).toBe("-30.00");
    expect(book.show("rebar", "w1")).toMatchObject({ qty: "-3.0000", value: "-30.00" });
  });

  it("refuses a posting dated before the item's last move", () => {
    const book = new Book();
    book.post(receive("5", "10", "2026-12-10"));
    expect(codeOf(() => book.post(issue("1", "2026-12-09")))).toBe("BACKDATED");
    expect(codeOf(() => book.post(issue("1", "2026-12-10")))).toBeNull();
  });

  it("refuses a posting in a closed period", () => {
    const book = new Book({ ...strict, lockedThrough: "2026-11-30" });
    expect(codeOf(() => book.post(receive("1", "1", "2026-11-30")))).toBe("PERIOD_CLOSED");
    expect(codeOf(() => book.post(receive("1", "1", "2026-12-01")))).toBeNull();
  });

  it.each([
    ["no lines", { action: "issue", postingDate: "2026-12-01", lines: [] }],
    ["a bad date", { ...issue("1"), postingDate: "01/12/2026" }],
    ["an unknown action", { ...issue("1"), action: "steal" }],
    ["a zero quantity", issue("0")],
    ["a negative quantity", issue("-1")],
    ["a text quantity", issue("abc")],
    [
      "a missing item",
      { ...issue("1"), lines: [{ lineId: "1", item: "", warehouse: "w1", qty: "1" }] },
    ],
    [
      "a receipt without cost",
      { ...receive("1", "1"), lines: [{ lineId: "1", item: "a", warehouse: "w1", qty: "1" }] },
    ],
    ["a negative cost", receive("1", "-1")],
    [
      "bad dimensions",
      {
        ...issue("1"),
        lines: [
          { lineId: "1", item: "a", warehouse: "w1", qty: "1", dimensions: { "bad name": 1 } },
        ],
      },
    ],
    ["a day that does not exist", { ...issue("1"), postingDate: "2026-02-31" }],
    ["February 29 outside a leap year", { ...issue("1"), postingDate: "2026-02-29" }],
    ["month 13", { ...issue("1"), postingDate: "2026-13-01" }],
  ])("refuses %s", (_label, request) => {
    const book = new Book();
    book.post(receive("10", "1", "2026-11-01"));
    expect(codeOf(() => book.post(request as PostingRequest))).toBe("INVALID_INPUT");
  });
});

describe("transfer", () => {
  it("moves quantity and value between warehouses", () => {
    const book = new Book();
    book.post(receive("40", "2300"));
    const plan = book.post({
      action: "transfer",
      postingDate: "2026-12-03",
      lines: [{ lineId: "1", item: "rebar", warehouse: "w1", toWarehouse: "w2", qty: "10" }],
    });
    expect(plan.moves.map((m) => [m.warehouse, format(m.qty, 4), format(m.value, 2)])).toEqual([
      ["w1", "-10.0000", "-23000.00"],
      ["w2", "10.0000", "23000.00"],
    ]);
    expect(book.show("rebar", "w2").unitCost).toBe("2300.000000");
  });

  it("refuses a transfer to the same warehouse or without a target", () => {
    const book = new Book();
    book.post(receive("4", "1"));
    const line = { lineId: "1", item: "rebar", warehouse: "w1", qty: "1" };
    const t = (toWarehouse: string | null): PostingRequest => ({
      action: "transfer",
      postingDate: "2026-12-03",
      lines: [{ ...line, toWarehouse }],
    });
    expect(codeOf(() => book.post(t("w1")))).toBe("INVALID_INPUT");
    expect(codeOf(() => book.post(t(null)))).toBe("INVALID_INPUT");
  });
});

describe("adjust", () => {
  it("adds at the current average by default, or at a given cost", () => {
    const book = new Book();
    book.post(receive("10", "5"));
    const plus = (unitCost?: string): PostingRequest => ({
      action: "adjust",
      postingDate: "2026-12-04",
      lines: [{ lineId: "1", item: "rebar", warehouse: "w1", qty: "2", unitCost }],
    });
    expect(format(book.post(plus()).moves[0]!.value, 2)).toBe("10.00");
    expect(format(book.post(plus("8")).moves[0]!.value, 2)).toBe("16.00");
    expect(codeOf(() => book.post(plus("-1")))).toBe("INVALID_INPUT");
  });

  it("removes a shortage at the average, and refuses zero", () => {
    const book = new Book();
    book.post(receive("10", "5"));
    const adj = (qty: string): PostingRequest => ({
      action: "adjust",
      postingDate: "2026-12-04",
      lines: [{ lineId: "1", item: "rebar", warehouse: "w1", qty }],
    });
    expect(format(book.post(adj("-4")).moves[0]!.value, 2)).toBe("-20.00");
    expect(codeOf(() => book.post(adj("0")))).toBe("INVALID_INPUT");
  });
});

describe("count", () => {
  const count = (lines: Array<{ qty: string; unitCost?: string; item?: string }>) =>
    ({
      action: "count",
      postingDate: "2026-12-05",
      lines: lines.map((l, i) => ({
        lineId: String(i + 1),
        item: l.item ?? "rebar",
        warehouse: "w1",
        qty: l.qty,
        unitCost: l.unitCost,
      })),
    }) satisfies PostingRequest;

  it("posts the difference from the stock, at the average", () => {
    const book = new Book();
    book.post(receive("10", "5"));
    // Found 7 of 10: 3 leave at 5.
    const short = book.post(count([{ qty: "7" }]));
    expect(short.moves.map((m) => [format(m.qty, 4), format(m.value, 2)])).toEqual([
      ["-3.0000", "-15.00"],
    ]);
    // Found 9 of 7: 2 come in at the average, 5.
    const over = book.post(count([{ qty: "9" }]));
    expect(over.moves.map((m) => [format(m.qty, 4), format(m.value, 2)])).toEqual([
      ["2.0000", "10.00"],
    ]);
    expect(book.show("rebar", "w1")).toEqual({
      qty: "9.0000",
      value: "45.00",
      unitCost: "5.000000",
    });
  });

  it("moves nothing when the count matches, and takes all when nothing is found", () => {
    const book = new Book();
    book.post(receive("10", "5"));
    expect(book.post(count([{ qty: "10" }])).moves).toEqual([]);
    const none = book.post(count([{ qty: "0" }]));
    expect(format(none.moves[0]!.value, 2)).toBe("-50.00");
    expect(book.show("rebar", "w1").qty).toBe("0.0000");
  });

  it("values found stock at a given cost, and needs one where there is no average", () => {
    const book = new Book();
    book.post(receive("10", "5"));
    expect(format(book.post(count([{ qty: "12", unitCost: "8" }])).moves[0]!.value, 2)).toBe(
      "16.00",
    );
    // Cement was never received: found stock has nothing to be valued at.
    expect(codeOf(() => book.post(count([{ item: "cement", qty: "3" }])))).toBe(
      "COUNT_COST_MISSING",
    );
    expect(
      format(book.post(count([{ item: "cement", qty: "3", unitCost: "4" }])).moves[0]!.value, 2),
    ).toBe("12.00");
  });

  it("refuses a negative count and a balance counted twice", () => {
    const book = new Book();
    book.post(receive("10", "5"));
    expect(codeOf(() => book.post(count([{ qty: "-1" }])))).toBe("INVALID_INPUT");
    expect(codeOf(() => book.post(count([{ qty: "4" }, { qty: "5" }])))).toBe("INVALID_INPUT");
  });

  it("refuses a line left uncounted, and takes 0 as counted", () => {
    const book = new Book();
    book.post(receive("10", "5"));
    for (const empty of ["", "  ", NaN as unknown as string, null as unknown as string]) {
      expect(codeOf(() => book.post(count([{ qty: "3" }, { qty: empty, item: "cement" }])))).toBe(
        "COUNT_QTY_MISSING",
      );
    }
    expect(book.show("rebar", "w1").qty).toBe("10.0000");
    book.post(count([{ qty: "0" }]));
    expect(book.show("rebar", "w1").qty).toBe("0.0000");
  });

  it("raises a negative stock to what was found", () => {
    const book = new Book(loose);
    book.post(receive("10", "5"));
    book.post(issue("12"));
    const found = book.post(count([{ qty: "1" }]));
    expect(format(found.moves[0]!.qty, 4)).toBe("3.0000");
    expect(book.show("rebar", "w1").qty).toBe("1.0000");
  });
});

describe("reversal", () => {
  it("reverses an issue at its original value", () => {
    const book = new Book();
    book.post(receive("10", "2000"));
    book.post(receive("30", "2400"));
    const issued = book.post(issue("15"));
    book.reverse(issued, "2026-12-05");
    expect(book.show("rebar", "w1")).toEqual({
      qty: "40.0000",
      value: "92000.00",
      unitCost: "2300.000000",
    });
  });

  it("refuses to cancel a receipt that was already issued", () => {
    const book = new Book();
    const received = book.post(receive("10", "5"));
    book.post(issue("6"));
    expect(codeOf(() => book.reverse(received, "2026-12-05"))).toBe("INSUFFICIENT_STOCK");
  });

  it("reports a price difference instead of a negative value", () => {
    const book = new Book();
    const dear = book.post(receive("10", "100"));
    book.post(receive("100", "1", "2026-12-02"));
    book.post(issue("50", "2026-12-03"));
    // 60 units worth 600.00 are left; taking the dear receipt's 1,000.00 would go negative.
    const plan = book.reverse(dear, "2026-12-04");
    expect(format(plan.moves[0]!.value, 2)).toBe("-600.00");
    expect(format(plan.moves[0]!.variance, 2)).toBe("-400.00");
    expect(book.show("rebar", "w1")).toMatchObject({ qty: "50.0000", value: "0.00" });
  });

  it("follows the period and date rules", () => {
    const book = new Book();
    const plan = book.post(receive("1", "1", "2026-12-10"));
    expect(codeOf(() => book.reverse(plan, "2026-12-09"))).toBe("BACKDATED");
    expect(codeOf(() => book.reverse(plan, "bad"))).toBe("INVALID_INPUT");
  });
});

describe("keys", () => {
  it("lists every balance a request touches, once", () => {
    const keys = keysOf({
      action: "transfer",
      postingDate: "2026-12-01",
      lines: [
        {
          lineId: "1",
          item: "a",
          warehouse: "w1",
          toWarehouse: "w2",
          qty: 1,
          dimensions: { project: 7 },
        },
        {
          lineId: "2",
          item: "a",
          warehouse: "w1",
          toWarehouse: "w2",
          qty: 1,
          dimensions: { project: "7" },
        },
      ],
    });
    expect(keys).toEqual([
      { item: "a", warehouse: "w1", dimKey: "project=7" },
      { item: "a", warehouse: "w2", dimKey: "project=7" },
    ]);
  });

  it("keeps balances apart by dimension", () => {
    const book = new Book();
    const at = (project: string | null): PostingRequest => ({
      action: "receive",
      postingDate: "2026-12-01",
      lines: [
        {
          lineId: "1",
          item: "a",
          warehouse: "w1",
          qty: "1",
          unitCost: "1",
          dimensions: { project },
        },
      ],
    });
    book.post(at("1"));
    book.post(at("2"));
    book.post(at(null));
    expect(book.balances.size).toBe(3);
  });
});

describe("attributes", () => {
  it("do not split the stock, and go with the reversal", () => {
    const book = new Book();
    book.post(receive("10", "1"));
    const plan = book.post({
      ...issue("4"),
      lines: [
        { lineId: "1", item: "rebar", warehouse: "w1", qty: "4", attributes: { project: 7 } },
      ],
    });
    expect(book.balances.size).toBe(1);
    expect(plan.moves[0]!.attributes).toEqual({ project: "7" });
    const reversal = book.reverse(plan, "2026-12-05");
    expect(reversal.moves[0]!.attributes).toEqual({ project: "7" });
  });

  it("must be an object", () => {
    const book = new Book();
    book.post(receive("10", "1"));
    const bad = {
      ...issue("1"),
      lines: [{ lineId: "1", item: "rebar", warehouse: "w1", qty: "1", attributes: [1] }],
    };
    expect(codeOf(() => book.post(bad))).toBe("INVALID_INPUT");
  });
});

describe("invariants", () => {
  const op = fc.oneof(
    fc.record({
      kind: fc.constant("receive" as const),
      qty: fc.integer({ min: 1, max: 10_000_000 }),
      cost: fc.integer({ min: 0, max: 100_000_000 }),
    }),
    fc.record({
      kind: fc.constant("issue" as const),
      qty: fc.integer({ min: 1, max: 10_000_000 }),
    }),
  );

  it("keep value = sum of moves, zero value at zero stock, and no negative value", () => {
    fc.assert(
      fc.property(fc.array(op, { maxLength: 40 }), (ops) => {
        const book = new Book();
        let qty = 0n;
        let value = 0n;
        for (const o of ops) {
          const q = format(BigInt(o.qty), 4);
          let plan: Plan;
          try {
            plan =
              o.kind === "receive"
                ? book.post(receive(q, format(BigInt(o.cost), 6)))
                : book.post(issue(q, "2026-12-01"));
          } catch (error) {
            expect((error as InventoryError).code).toBe("INSUFFICIENT_STOCK");
            continue;
          }
          for (const m of plan.moves) {
            qty += m.qty;
            value += m.value;
            expect(m.variance).toBe(0n);
          }
          const b = book.get({ item: "rebar", warehouse: "w1", dimKey: "" });
          expect(b.qty).toBe(qty);
          expect(b.value).toBe(value);
          expect(b.qty >= 0n && b.value >= 0n).toBe(true);
          if (b.qty === 0n) expect(b.value).toBe(0n);
        }
      }),
    );
  });

  it("reversing every posting, last first, returns to an empty balance", () => {
    fc.assert(
      fc.property(fc.array(op, { maxLength: 20 }), (ops) => {
        const book = new Book();
        const plans: Plan[] = [];
        for (const o of ops) {
          const q = format(BigInt(o.qty), 4);
          try {
            plans.push(
              o.kind === "receive"
                ? book.post(receive(q, format(BigInt(o.cost), 6)))
                : book.post(issue(q, "2026-12-01")),
            );
          } catch {
            // Refused issues are not posted.
          }
        }
        for (const plan of plans.reverse()) book.reverse(plan, "2026-12-31");
        expect(book.get({ item: "rebar", warehouse: "w1", dimKey: "" })).toMatchObject({
          qty: 0n,
          value: 0n,
        });
      }),
    );
  });

  it("parses what it formats", () => {
    expect(parse(format(123456789n, 4), 4)).toBe(123456789n);
  });
});

describe("documentTotal", () => {
  it("adds the moves' values without their sign", () => {
    expect(documentTotal(["-34500.00"])).toBe("34500.00");
    // An adjustment's in and out do not cancel out.
    expect(documentTotal(["500.00", "-300.00"])).toBe("800.00");
    expect(documentTotal([])).toBe("0.00");
  });
});

describe("landed cost", () => {
  const charge = (
    lines: Array<{ qty: string; amount: string; item?: string }>,
  ): PostingRequest => ({
    action: "landedCost",
    postingDate: "2026-12-05",
    lines: lines.map((l, i) => ({
      lineId: String(i + 1),
      item: l.item ?? "rebar",
      warehouse: "w1",
      qty: l.qty,
      amount: l.amount,
    })),
  });

  it("adds the charge to stock still on hand, with no quantity", () => {
    const book = new Book();
    book.post(receive("10", "5"));
    const plan = book.post(charge([{ qty: "10", amount: "20" }]));
    expect(plan.moves[0]).toMatchObject({ qty: 0n, unitCost: 0n, value: 2000n, variance: 0n });
    expect(book.show("rebar", "w1")).toEqual({
      qty: "10.0000",
      value: "70.00",
      unitCost: "7.000000",
    });
  });

  it("keeps the share of goods already issued off the stock, as variance", () => {
    const book = new Book();
    book.post(receive("10", "5"));
    book.post(issue("6"));
    const plan = book.post(charge([{ qty: "10", amount: "20" }]));
    // 4 of 10 still here: 8 goes to the stock, 12 is the variance.
    expect(plan.moves[0]).toMatchObject({ value: 800n, variance: 1200n });
    expect(book.show("rebar", "w1")).toEqual({
      qty: "4.0000",
      value: "28.00",
      unitCost: "7.000000",
    });
  });

  it("takes the lines of one balance together", () => {
    const book = new Book();
    book.post(receive("10", "5"));
    book.post(issue("4"));
    const plan = book.post(
      charge([
        { qty: "4", amount: "10" },
        { qty: "6", amount: "10" },
      ]),
    );
    // 6 of 10 on hand: 12 of the 20, split 6 and 6; the variance is the rest.
    expect(plan.moves.map((m) => [m.value, m.variance])).toEqual([
      [600n, 400n],
      [600n, 400n],
    ]);
    expect(book.show("rebar", "w1").value).toBe("42.00");
  });

  it("puts all of it in variance when nothing is left, and reverses it whole", () => {
    const book = new Book();
    book.post(receive("10", "5"));
    book.post(issue("10"));
    const plan = book.post(charge([{ qty: "10", amount: "20" }]));
    expect(plan.moves[0]).toMatchObject({ value: 0n, variance: 2000n });
    const reversal = book.reverse(plan, "2026-12-06");
    expect(reversal.moves[0]).toMatchObject({ qty: 0n, value: 0n, variance: -2000n });
  });

  it("is cancelled at its value, the stock going back", () => {
    const book = new Book();
    book.post(receive("10", "5"));
    const plan = book.post(charge([{ qty: "10", amount: "20" }]));
    book.reverse(plan, "2026-12-06");
    expect(book.show("rebar", "w1")).toEqual({
      qty: "10.0000",
      value: "50.00",
      unitCost: "5.000000",
    });
  });

  it("refuses a line without a quantity or an amount", () => {
    const book = new Book();
    book.post(receive("10", "5"));
    expect(codeOf(() => book.post(charge([{ qty: "0", amount: "20" }])))).toBe("INVALID_INPUT");
    expect(codeOf(() => book.post(charge([{ qty: "10", amount: "" }])))).toBe("INVALID_INPUT");
  });
});

describe("allocateCharge", () => {
  it("spreads by quantity, the last line taking the cents left", () => {
    const lines = [
      { qty: 10000n, unitCost: 0n },
      { qty: 10000n, unitCost: 0n },
      { qty: 10000n, unitCost: 0n },
    ];
    expect(allocateCharge(10000n, lines, "quantity")).toEqual([3333n, 3333n, 3334n]);
  });

  it("spreads by value (quantity × unit cost) and skips lines with none", () => {
    const lines = [
      { qty: 10000n, unitCost: 1000000n }, // 1 × 1
      { qty: 10000n, unitCost: 3000000n }, // 1 × 3
      { qty: 10000n, unitCost: 0n },
    ];
    expect(allocateCharge(40000n, lines, "value")).toEqual([10000n, 30000n, 0n]);
  });

  it("refuses lines with nothing to spread over", () => {
    expect(() => allocateCharge(100n, [{ qty: 0n, unitCost: 0n }], "quantity")).toThrow(
      InventoryError,
    );
  });

  it("always adds up to the charge", () => {
    fc.assert(
      fc.property(
        fc.bigInt({ min: -(10n ** 9n), max: 10n ** 9n }),
        fc.array(
          fc.record({
            qty: fc.bigInt({ min: 1n, max: 10n ** 8n }),
            unitCost: fc.bigInt({ min: 1n, max: 10n ** 9n }),
          }),
          { minLength: 1, maxLength: 8 },
        ),
        fc.constantFrom("quantity" as const, "value" as const),
        (charge, lines, basis) => {
          const sum = allocateCharge(charge, lines, basis).reduce((a, b) => a + b, 0n);
          expect(sum).toBe(charge);
        },
      ),
    );
  });
});

describe("revalue", () => {
  const revalue = (amount: string): PostingRequest => ({
    action: "revalue",
    postingDate: "2026-12-05",
    lines: [{ lineId: "1", item: "rebar", warehouse: "w1", qty: "", amount }],
  });

  it("changes the value of the stock on hand, not its quantity", () => {
    const book = new Book();
    book.post(receive("10", "5"));
    book.post(revalue("-10"));
    expect(book.show("rebar", "w1")).toEqual({
      qty: "10.0000",
      value: "40.00",
      unitCost: "4.000000",
    });
  });

  it("refuses an item with no stock, or a value below zero", () => {
    const book = new Book();
    expect(codeOf(() => book.post(revalue("10")))).toBe("NO_STOCK");
    book.post(receive("10", "5"));
    expect(codeOf(() => book.post(revalue("-60")))).toBe("INVALID_INPUT");
    expect(codeOf(() => book.post(revalue("0")))).toBe("INVALID_INPUT");
  });
});
