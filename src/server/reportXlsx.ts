import ExcelJS from "exceljs";
import { z } from "zod";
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
  asOf: string,
  columns: Array<{ header: string; width: number; format?: string }>,
  rows: unknown[][],
  notes: string[],
) {
  const t = (key: string) => texts.labels[key] ?? key;
  const sheet = book.addWorksheet(sheetName(t(title)), {
    views: [{ rightToLeft: texts.rtl, state: "frozen", ySplit: 3 }],
  });
  sheet.addRow([t(title)]).font = { bold: true, size: 13 };
  sheet.addRow([t("As of"), asOf]);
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
    report.asOf,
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
      report.asOf,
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
