import ExcelJS from "exceljs";
import { z } from "zod";
import type { StockAgeing } from "./ageing";
import type { MovementSummary } from "./movements";
import type { Reconciliation } from "./reconcile";

/**
 * The texts of the workbook in the reader's language, sent by the client (which holds the
 * translations), keyed by their English text. Missing ones stay in English.
 */
export const workbookTexts = z
  .object({
    labels: z.record(z.string().max(200), z.string().max(500)).default({}),
    /** Lay the sheets out right to left (Arabic). */
    rtl: z.boolean().default(false),
  })
  .refine((v) => Object.keys(v.labels).length <= 100, { message: "Too many labels." });

type Texts = z.infer<typeof workbookTexts>;

const QTY = "#,##0.####";
const MONEY = "#,##0.00";

/** Excel keeps 15 significant digits; a longer number would be rounded. */
const EXCEL_DIGITS = 15;

/**
 * A decimal string as an Excel number, so it can be summed and filtered. One with more
 * significant digits than Excel keeps stays text, so the workbook never shows a rounded amount.
 */
export function num(v: string): number | string | null {
  if (v === "") return null;
  const digits = v.replace(/^-/, "").replace(".", "").replace(/^0+/, "");
  const significant = (v.includes(".") ? digits.replace(/0+$/, "") : digits).length;
  return significant > EXCEL_DIGITS ? v : Number(v);
}

/** Excel refuses sheet names over 31 characters or with []:*?/\ in them. */
const sheetName = (name: string) => name.replace(/[[\]:*?/\\]/g, " ").slice(0, 31);

function addSheet(
  book: ExcelJS.Workbook,
  texts: Texts,
  title: string,
  /** The line under the title: a label (translated) and its value, such as the date. */
  subtitle: [string, string],
  columns: Array<{ header: string; width: number; format?: string }>,
  rows: unknown[][],
  notes: string[],
) {
  const t = (key: string) => texts.labels[key] ?? key;
  const sheet = book.addWorksheet(sheetName(t(title)), {
    views: [{ rightToLeft: texts.rtl, state: "frozen", ySplit: 3 }],
  });
  sheet.addRow([t(title)]).font = { bold: true, size: 13 };
  sheet.addRow([t(subtitle[0]), subtitle[1]]);
  const header = sheet.addRow(columns.map((c) => t(c.header)));
  header.font = { bold: true };
  header.eachCell((cell) => {
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFEFEFEF" } };
    cell.border = { bottom: { style: "thin" } };
  });
  columns.forEach((c, i) => {
    const column = sheet.getColumn(i + 1);
    column.width = c.width;
    if (c.format) column.numFmt = c.format;
  });
  for (const row of rows) sheet.addRow(row);
  if (rows.length) {
    sheet.autoFilter = {
      from: { row: 3, column: 1 },
      to: { row: 3 + rows.length, column: columns.length },
    };
  }
  for (const note of notes) sheet.addRow([t(note)]).font = { italic: true };
  return sheet;
}

/**
 * The stock consistency check as an Excel workbook: one sheet for the stock against its
 * moves and, when the reader may see the cost entries, one for the stock against cost.
 * Amounts are numbers, so they can be summed and filtered in Excel.
 */
export async function consistencyWorkbook(report: Reconciliation, texts: Texts): Promise<Buffer> {
  const t = (key: string) => texts.labels[key] ?? key;
  const book = new ExcelJS.Workbook();
  book.created = new Date();
  const truncated = "Only the first 2,000 rows are listed.";

  const dims = (d: Record<string, string>) =>
    Object.entries(d ?? {})
      .map(([k, v]) => `${k}: ${v}`)
      .join(", ");
  addSheet(
    book,
    texts,
    "Stock against its moves",
    ["As of", report.asOf],
    [
      { header: "Item", width: 28 },
      { header: "Warehouse", width: 22 },
      { header: "Dimensions", width: 20 },
      { header: "Quantity from moves", width: 16, format: QTY },
      { header: "Quantity on last move", width: 16, format: QTY },
      { header: "Balance quantity", width: 16, format: QTY },
      { header: "Value from moves", width: 16, format: MONEY },
      { header: "Value on last move", width: 16, format: MONEY },
      { header: "Balance value", width: 16, format: MONEY },
      { header: "Result", width: 12 },
    ],
    report.stock.rows.map((r) => [
      r.itemLabel ?? r.item,
      r.warehouseLabel ?? r.warehouse,
      dims(r.dimensions),
      num(r.movesQty),
      num(r.runningQty),
      num(r.balanceQty),
      num(r.movesValue),
      num(r.runningValue),
      num(r.balanceValue),
      r.ok ? t("Matches") : t("Differs"),
    ]),
    report.stock.truncated ? [truncated] : [],
  );

  const cost = report.cost;
  if (cost.status === "done") {
    addSheet(
      book,
      texts,
      "Stock against cost",
      ["As of", report.asOf],
      [
        { header: "Document collection", width: 24 },
        { header: "Document key", width: 14 },
        { header: "Transaction type", width: 16 },
        { header: "Stock value", width: 16, format: MONEY },
        { header: "Cost entries", width: 12 },
        { header: "Cost value", width: 16, format: MONEY },
        { header: "Difference", width: 16, format: MONEY },
        { header: "Result", width: 12 },
      ],
      cost.rows.map((r) => [
        r.sourceCollectionTitle,
        r.sourceId,
        r.transactionType,
        num(r.stockValue),
        r.costCount,
        num(r.costValue),
        num(r.difference),
        r.ok ? t("Matches") : r.posted ? t("Differs") : t("Not posted"),
      ]),
      [
        ...(cost.truncated ? [truncated] : []),
        ...(cost.scoped
          ? [
              "Only the cost entries you can see are counted, so a difference may be an entry outside your access.",
            ]
          : []),
      ],
    );
  }
  return Buffer.from(await book.xlsx.writeBuffer());
}

const COST = "#,##0.00####";

/**
 * The stock movement summary as an Excel workbook: one sheet, a row per item and
 * warehouse (or per item, or per warehouse) and a total row.
 */
export async function movementWorkbook(summary: MovementSummary, texts: Texts): Promise<Buffer> {
  const t = (key: string) => texts.labels[key] ?? key;
  const book = new ExcelJS.Workbook();
  book.created = new Date();
  const withItem = summary.groupBy !== "warehouse";
  const withWarehouse = summary.groupBy !== "item";
  const figures = (
    r: Omit<
      MovementSummary["items"][number],
      "item" | "warehouse" | "itemLabel" | "warehouseLabel"
    >,
  ) => [
    num(r.opening.qty),
    num(r.opening.value),
    num(r.in.qty),
    num(r.in.value),
    num(r.out.qty),
    num(r.out.value),
    num(r.closing.qty),
    num(r.closing.value),
    r.averageCost === null ? null : num(r.averageCost),
  ];
  const rows: unknown[][] = summary.items.map((r) => [
    ...(withItem ? [r.itemLabel] : []),
    ...(withWarehouse ? [r.warehouseLabel] : []),
    ...figures(r),
  ]);
  const keyColumns = (withItem ? 1 : 0) + (withWarehouse ? 1 : 0);
  rows.push([t("Total"), ...Array(keyColumns - 1).fill(null), ...figures(summary.totals)]);
  const sheet = addSheet(
    book,
    texts,
    "Stock movement summary",
    ["Period", `${summary.fromDate} – ${summary.toDate}`],
    [
      ...(withItem ? [{ header: "Item", width: 28 }] : []),
      ...(withWarehouse ? [{ header: "Warehouse", width: 22 }] : []),
      { header: "Opening quantity", width: 14, format: QTY },
      { header: "Opening value", width: 16, format: MONEY },
      { header: "In quantity", width: 14, format: QTY },
      { header: "In value", width: 16, format: MONEY },
      { header: "Out quantity", width: 14, format: QTY },
      { header: "Out value", width: 16, format: MONEY },
      { header: "Closing quantity", width: 14, format: QTY },
      { header: "Closing value", width: 16, format: MONEY },
      { header: "Average cost", width: 14, format: COST },
    ],
    rows,
    [
      ...(summary.truncated ? ["Only the first 2,000 rows are listed; the total covers all."] : []),
      ...(summary.transfersLeftOut
        ? ["Transfers between warehouses are left out of In and Out."]
        : []),
      ...(summary.transactionType
        ? [
            "In and Out hold only the chosen transaction type; opening and closing are the whole stock.",
          ]
        : []),
    ],
  );
  const totalRow = sheet.getRow(3 + rows.length);
  totalRow.font = { bold: true };
  totalRow.eachCell((cell) => (cell.border = { top: { style: "thin" } }));
  // The total row is not a data row of the filter.
  sheet.autoFilter = {
    from: { row: 3, column: 1 },
    to: { row: 2 + rows.length, column: keyColumns + 9 },
  };
  return Buffer.from(await book.xlsx.writeBuffer());
}

/** The ranges' names: "0–30", "31–60", …, "Over 120". */
export function rangeNames(ranges: number[], over: string): string[] {
  return [
    ...ranges.map((d, i) => `${i === 0 ? 0 : (ranges[i - 1] ?? 0) + 1}–${d}`),
    over.replace("{{days}}", String(ranges[ranges.length - 1] ?? 0)),
  ];
}

/**
 * The stock ageing report as an Excel workbook: a row per item and warehouse (or per
 * item), the quantity and value in each age range, and a total row.
 */
export async function ageingWorkbook(report: StockAgeing, texts: Texts): Promise<Buffer> {
  const t = (key: string) => texts.labels[key] ?? key;
  const book = new ExcelJS.Workbook();
  book.created = new Date();
  const withWarehouse = report.groupBy === "itemWarehouse";
  const names = rangeNames(report.ranges, t("Over {{days}}"));
  const buckets = (b: StockAgeing["totals"]["buckets"]) =>
    b.flatMap((x) => [num(x.qty), num(x.value)]);
  const rows: unknown[][] = report.items.map((r) => [
    r.itemLabel,
    ...(withWarehouse ? [r.warehouseLabel] : []),
    num(r.qty),
    num(r.value),
    Number(r.averageAge),
    r.oldestAge,
    r.lastIssue,
    r.daysSinceIssue,
    ...buckets(r.buckets),
  ]);
  const keyColumns = withWarehouse ? 2 : 1;
  rows.push([
    t("Total"),
    ...Array(keyColumns - 1).fill(null),
    num(report.totals.qty),
    num(report.totals.value),
    null,
    null,
    null,
    null,
    ...buckets(report.totals.buckets),
  ]);
  const columns = [
    { header: "Item", width: 28 },
    ...(withWarehouse ? [{ header: "Warehouse", width: 22 }] : []),
    { header: "Quantity", width: 14, format: QTY },
    { header: "Value", width: 16, format: MONEY },
    { header: "Average age (days)", width: 12, format: "0.0" },
    { header: "Oldest (days)", width: 12 },
    { header: "Last issue", width: 12 },
    { header: "Days since last issue", width: 12 },
    ...names.flatMap((n) => [
      { header: `${n} ${t("Quantity")}`, width: 14, format: QTY },
      { header: `${n} ${t("Value")}`, width: 16, format: MONEY },
    ]),
  ];
  const sheet = addSheet(book, texts, "Stock ageing", ["As of", report.asOf], columns, rows, [
    ...(report.truncated ? ["Only the first 2,000 rows are listed; the total covers all."] : []),
    ...(report.notIssuedFor !== null
      ? [
          t(
            "Only stock not issued for {{days}} days or more, or never issued and held that long.",
          ).replace("{{days}}", String(report.notIssuedFor)),
        ]
      : []),
    ...(report.transfersLeftOut
      ? ["Transfers between warehouses are left out: stock keeps the age it came in with."]
      : []),
  ]);
  const totalRow = sheet.getRow(3 + rows.length);
  totalRow.font = { bold: true };
  totalRow.eachCell((cell) => (cell.border = { top: { style: "thin" } }));
  sheet.autoFilter = {
    from: { row: 3, column: 1 },
    to: { row: 2 + rows.length, column: columns.length },
  };
  return Buffer.from(await book.xlsx.writeBuffer());
}
