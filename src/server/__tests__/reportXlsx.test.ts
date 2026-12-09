import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import type { Reconciliation } from "../reconcile";
import { consistencyWorkbook, num } from "../reportXlsx";

const row = (balanceValue: string) => ({
  item: "1",
  warehouse: "1",
  dimKey: "",
  dimensions: {},
  itemLabel: "Cement",
  warehouseLabel: "Main",
  movesQty: "1",
  movesValue: balanceValue,
  moveCount: 1,
  runningQty: "1",
  runningValue: balanceValue,
  balanceQty: "1",
  balanceValue,
  ok: true,
});

const report = (values: string[]): Reconciliation => ({
  asOf: "2026-12-01",
  stock: { checked: values.length, differences: 0, rows: values.map(row), truncated: true },
  cost: { status: "notConfigured" },
});

async function sheet(r: Reconciliation) {
  const book = new ExcelJS.Workbook();
  await book.xlsx.load((await consistencyWorkbook(r, { labels: {}, rtl: false })) as never);
  const ws = book.getWorksheet(1);
  if (!ws) throw new Error("no sheet");
  return ws;
}

describe("num", () => {
  it("writes amounts Excel can hold as numbers", () => {
    expect(num("")).toBeNull();
    expect(num("2500.50")).toBe(2500.5);
    expect(num("-0.0001")).toBe(-0.0001);
    expect(num("123456789012345")).toBe(123456789012345);
    expect(num("1234567890123.4500")).toBe(1234567890123.45);
  });

  it("keeps an amount with more digits than Excel holds as exact text", () => {
    expect(num("123456789012345678.99")).toBe("123456789012345678.99");
    expect(num("-1234567890123456.7")).toBe("-1234567890123456.7");
  });
});

describe("consistencyWorkbook", () => {
  it("keeps large amounts exact", async () => {
    const ws = await sheet(report(["123456789012345678.99"]));
    expect(ws.getRow(4).getCell(9).value).toBe("123456789012345678.99");
  });

  it("filters over the data rows, not the notes below them", async () => {
    const ws = await sheet(report(["10", "20", "30"]));
    expect(ws.autoFilter).toBe("A3:J6");
    expect(ws.getRow(7).getCell(1).value).toBe("Only the first 2,000 rows are listed.");
  });
});
