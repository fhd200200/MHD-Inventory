import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AR } from "../locale";

/** Every file of the client, tests left out. */
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "__tests__" ? [] : sources(path);
    return /\.tsx?$/.test(name) ? [path] : [];
  });
}

/** The literal texts passed to t(…) and tExpr(…), on one line or wrapped. */
function texts(code: string): string[] {
  const found: string[] = [];
  for (const m of code.matchAll(/\b(?:t|tExpr)\(\s*("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')/g)) {
    const literal = m[1]!;
    found.push(literal.startsWith('"') ? JSON.parse(literal) : literal.slice(1, -1));
  }
  return found;
}

describe("Arabic texts", () => {
  const all = sources(join(__dirname, "..")).flatMap((file) => texts(readFileSync(file, "utf8")));

  it("cover every text of the UI, tips included", () => {
    expect(all.length).toBeGreaterThan(100);
    expect([...new Set(all)].filter((text) => !(text in AR))).toEqual([]);
  });

  it("are Modern Standard Arabic, not a dialect", () => {
    const dialect = /(مفيش|مش |لسه|علشان|عشان|اللي|ازاي|دلوقتي|كده|النهارده|بتاع)/;
    expect(Object.values(AR).filter((text) => dialect.test(text))).toEqual([]);
  });
});
