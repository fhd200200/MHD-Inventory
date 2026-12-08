/** A plain number, as the report's quantities and values are written ("-120.00"). */
const NUMBER = /^-?\d+(\.\d+)?$/;
/** Characters a spreadsheet may read as the start of a formula (OWASP CSV injection). */
const FORMULA = /^[=+\-@]/;
// eslint-disable-next-line no-control-regex
const LEADING = /^[\s\u0000-\u001f]+/;

/**
 * One CSV cell. A text that a spreadsheet could run as a formula (starting with
 * = + - or @, also after leading tabs, line breaks or spaces, or with any leading
 * control character) gets a ' in front so it stays text; plain numbers stay numbers.
 */
export function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? "" : String(value);
  if (!NUMBER.test(text)) {
    // eslint-disable-next-line no-control-regex
    const control = /^[\u0000-\u001f]/.test(text);
    if (control || FORMULA.test(text.replace(LEADING, ""))) text = `'${text}`;
  }
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** Byte order mark: tells Excel the file is UTF-8. */
const BOM = String.fromCharCode(0xfeff);

/** Rows as CSV that Excel opens: UTF-8 with a byte order mark (for Arabic), CRLF lines. */
export function toCsv(rows: unknown[][]): string {
  return `${BOM}${rows.map((r) => r.map(csvCell).join(",")).join("\r\n")}\r\n`;
}
