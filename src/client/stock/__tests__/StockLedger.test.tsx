// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ApiError, InventoryApi, LedgerRow } from "../../api";
import { StockLedger } from "../StockLedger";

// What antd needs from a browser that jsdom does not have.
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
window.matchMedia ??= ((query: string) => ({
  matches: false,
  media: query,
  onchange: null,
  addListener: () => undefined,
  removeListener: () => undefined,
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
  dispatchEvent: () => false,
})) as typeof window.matchMedia;

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

type Moves = { items: LedgerRow[]; total: number };
const move = (id: string, warehouseLabel: string) =>
  ({
    id,
    postingDate: "2026-12-01",
    transactionType: "RCV-PO",
    reversalOfId: null,
    sourceId: "1",
    documentLabel: `GRN-${id}`,
    itemLabel: "Cement",
    warehouseLabel,
    qty: "1",
    qtyAfter: "1",
    value: "1",
    valueAfter: "1",
  }) as unknown as LedgerRow;

/** An API whose answers the test gives, in the order it chooses. */
function server() {
  const moves: Array<{ query: Record<string, unknown>; answer: (m: Moves) => void }> = [];
  let filters: { resolve: (v: never) => void; reject: (e: ApiError) => void } | undefined;
  const api = {
    moves: (query: Record<string, unknown>) =>
      new Promise<Moves>((resolve) => moves.push({ query, answer: resolve })),
    ledgerFilters: () =>
      new Promise((resolve, reject) => {
        filters = { resolve, reject };
      }),
  } as unknown as InventoryApi;
  return { api, moves, filters: () => filters! };
}

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const rows = () =>
  [...container.querySelectorAll(".ant-table-tbody tr.ant-table-row")].map(
    (r) => r.querySelectorAll("td")[1]?.textContent,
  );

describe("StockLedger", () => {
  it("shows the answer for the filters on screen, not one that comes back late", async () => {
    const { api, moves } = server();
    act(() => root.render(<StockLedger api={api} />));
    await act(async () => moves[0]!.answer({ items: [move("1", "Main")], total: 40 }));
    act(() => {
      (container.querySelector(".ant-pagination-item-2") as HTMLElement).click();
    });
    expect(moves.map((m) => m.query.page)).toEqual([1, 2]);
    await act(async () => moves[1]!.answer({ items: [move("2", "Site")], total: 40 }));
    expect(rows()).toEqual(["GRN-2"]);
    // An earlier request answering last does not replace what page 2 shows.
    act(() => {
      (container.querySelector(".ant-pagination-item-1") as HTMLElement).click();
    });
    act(() => {
      (container.querySelector(".ant-pagination-item-2") as HTMLElement).click();
    });
    expect(moves.map((m) => m.query.page)).toEqual([1, 2, 1, 2]);
    await act(async () => moves[3]!.answer({ items: [move("4", "Site")], total: 40 }));
    await act(async () => moves[2]!.answer({ items: [move("3", "Main")], total: 40 }));
    expect(rows()).toEqual(["GRN-4"]);
  });

  it("shows that it is loading while new rows are on their way", async () => {
    const { api, moves } = server();
    act(() => root.render(<StockLedger api={api} />));
    const spinning = () => !!container.querySelector(".ant-table-wrapper .ant-spin-spinning");
    expect(spinning()).toBe(true);
    await act(async () => moves[0]!.answer({ items: [move("1", "Main")], total: 40 }));
    expect(spinning()).toBe(false);
    act(() => {
      (container.querySelector(".ant-pagination-item-2") as HTMLElement).click();
    });
    // Page 1's rows are still there, but not presented as page 2's.
    expect(rows()).toEqual(["GRN-1"]);
    // antd turns its spinner on after a zero-delay timer.
    await act(() => new Promise((done) => setTimeout(done, 0)));
    expect(spinning()).toBe(true);
    await act(async () => moves[1]!.answer({ items: [move("2", "Site")], total: 40 }));
    expect(spinning()).toBe(false);
    expect(rows()).toEqual(["GRN-2"]);
  });

  it("keeps showing that the filters did not load when the moves did", async () => {
    const { api, moves, filters } = server();
    act(() => root.render(<StockLedger api={api} />));
    await act(async () =>
      filters().reject({ status: 403, message: "No access to the filters" } as ApiError),
    );
    await act(async () => moves[0]!.answer({ items: [move("1", "Main")], total: 1 }));
    expect(container.querySelectorAll(".ant-alert-error")).toHaveLength(1);
    expect(rows()).toEqual(["GRN-1"]);
  });
});
