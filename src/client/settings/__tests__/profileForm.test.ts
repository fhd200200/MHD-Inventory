import { describe, expect, it } from "vitest";
import type { ProfileRow } from "../../api";
import { initial, profileFromValues, type Values } from "../profileForm";

/** Every field the editor reads and writes, as the server sends them back. */
const issue: ProfileRow = {
  collectionName: "issues",
  title: "Material issue",
  transactionType: "ISS",
  enabled: true,
  config: {
    linesField: "lines",
    statusField: "status",
    statuses: { draft: "draft", posted: "posted", cancelled: "cancelled" },
    postingDateField: "posting_date",
    documentDateField: "doc_date",
    condition: { approval_status: "approved" },
    line: {
      item: "item",
      warehouse: "doc.warehouse",
      toWarehouse: null,
      qty: "quantity",
      factor: "factor",
      unitCost: "unit_cost",
      exchangeRate: "doc.rate",
      amount: null,
    },
    landedCost: null,
    returnOf: { lineLink: "receipt_line" },
    lineCondition: { field: "kind", values: ["stocked"] },
    dimensions: { batch: "batch" },
    attributes: { project: "doc.project", cost_code: "cost_code" },
    writeBack: { unitCost: "unit_cost", value: "amount", documentValue: "total" },
    getItemsFrom: [
      { from: "stock", title: "Stock" },
      {
        from: "document",
        title: "Order",
        collection: "orders",
        linesField: "lines",
        condition: { status: "approved" },
        link: "order",
        lineLink: "order_line",
        qty: "quantity",
        fields: { item: "item", warehouse: "doc.warehouse" },
      },
    ],
  },
};

const landed: ProfileRow = {
  ...issue,
  collectionName: "charges",
  transactionType: "LC",
  config: {
    ...issue.config,
    condition: null,
    line: { ...issue.config.line, amount: "amount" },
    landedCost: { total: "total", allocation: "manual", allocationField: "allocation" },
    returnOf: null,
    lineCondition: null,
    writeBack: null,
    getItemsFrom: [],
  },
};

describe("the profile editor's form", () => {
  it("saves a profile as it was read", () => {
    expect(profileFromValues(initial(issue) as Values, "issue")).toEqual(issue);
    expect(profileFromValues(initial(landed) as Values, "landedCost")).toEqual(landed);
  });

  it("keeps only what the action uses", () => {
    const saved = profileFromValues(initial(landed) as Values, "revalue");
    expect(saved?.config.line.qty).toBeNull();
    expect(saved?.config.landedCost).toBeNull();
    expect(profileFromValues(initial(issue) as Values, "transfer")?.config.returnOf).toBeNull();
  });

  it("refuses a condition that is not a JSON filter", () => {
    const values = initial(issue) as Values;
    expect(profileFromValues({ ...values, condition: "{status" }, "issue")).toBeNull();
    const sources = [{ ...values.sources![1]!, condition: "nope" }];
    expect(profileFromValues({ ...values, sources }, "issue")).toBeNull();
  });
});
