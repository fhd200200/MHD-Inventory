import { describe, expect, it } from "vitest";
import { csvCell, toCsv } from "../csv";

describe("csvCell", () => {
  it("keeps numbers and plain text", () => {
    expect(csvCell("-120.00")).toBe("-120.00");
    expect(csvCell("50.0000")).toBe("50.0000");
    expect(csvCell(3)).toBe("3");
    expect(csvCell("Receipts")).toBe("Receipts");
    expect(csvCell("أسمنت")).toBe("أسمنت");
    expect(csvCell(null)).toBe("");
  });

  it("keeps a formula as text", () => {
    for (const v of ["=1+1", "+1", "-1+1", "@SUM(A1)", "-x"]) expect(csvCell(v)).toBe(`'${v}`);
  });

  it("keeps a formula after leading tabs, line breaks or spaces as text", () => {
    expect(csvCell("\t=1+1")).toBe("'\t=1+1");
    expect(csvCell(" =1+1")).toBe("' =1+1");
    expect(csvCell("\r=1+1")).toBe('"\'\r=1+1"');
    expect(csvCell("\u0001abc")).toBe("'\u0001abc");
  });

  it("quotes commas, quotes and line breaks", () => {
    expect(csvCell('a,"b"')).toBe('"a,""b"""');
    expect(csvCell("a\nb")).toBe('"a\nb"');
  });
});

describe("toCsv", () => {
  it("starts with a byte order mark and ends lines with CRLF", () => {
    expect(toCsv([["a", "1"], ["b"]])).toBe("\uFEFFa,1\r\nb\r\n");
  });
});
