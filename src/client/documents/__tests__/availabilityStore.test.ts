import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Availability, InventoryApi } from "../../api";
import { AvailabilityStore, type AvailabilityQuery } from "../availabilityStore";

const result = (available: string): Availability => ({
  open: true,
  lines: [{ index: 0, lineId: null, available, needed: "1", short: false }],
});

function setup(reloadOn?: string) {
  let query: AvailabilityQuery | null = { collection: "issues", values: { lines: [] } };
  const calls: AvailabilityQuery[] = [];
  const answers: Array<(r: Availability) => void> = [];
  const api = {
    available: (q: AvailabilityQuery) => {
      calls.push(q);
      return new Promise<Availability>((resolve) => answers.push(resolve));
    },
  } as unknown as InventoryApi;
  const store = new AvailabilityStore(api, () => ({ query }), reloadOn);
  return {
    store,
    calls,
    answers,
    setQuery: (q: AvailabilityQuery | null) => {
      query = q;
    },
  };
}

describe("AvailabilityStore", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("asks once typing pauses, and not again while nothing changes", async () => {
    const { store, calls, setQuery } = setup();
    const unsubscribe = store.subscribe(() => {});
    setQuery({ collection: "issues", values: { lines: [{ quantity: 1 }] } });
    store.check();
    setQuery({ collection: "issues", values: { lines: [{ quantity: 12 }] } });
    store.check();
    await vi.advanceTimersByTimeAsync(299);
    expect(calls).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toEqual([{ collection: "issues", values: { lines: [{ quantity: 12 }] } }]);
    // The watch keeps looking, but the form is the same.
    await vi.advanceTimersByTimeAsync(5000);
    expect(calls).toHaveLength(1);
    unsubscribe();
  });

  it("keeps the newest answer when an older one arrives late", async () => {
    const { store, answers, setQuery } = setup();
    const unsubscribe = store.subscribe(() => {});
    await vi.advanceTimersByTimeAsync(300);
    setQuery({ collection: "issues", values: { lines: [{ quantity: 2 }] } });
    await vi.advanceTimersByTimeAsync(1000);
    expect(answers).toHaveLength(2);
    answers[1]!(result("8"));
    await vi.advanceTimersByTimeAsync(0);
    answers[0]!(result("40"));
    await vi.advanceTimersByTimeAsync(0);
    expect(store.get()?.lines[0]?.available).toBe("8");
    unsubscribe();
  });

  it("forgets the answer without a document, and asks again on reload", async () => {
    const { store, calls, answers, setQuery } = setup();
    const unsubscribe = store.subscribe(() => {});
    await vi.advanceTimersByTimeAsync(300);
    answers[0]!(result("40"));
    await vi.advanceTimersByTimeAsync(0);
    expect(store.get()).not.toBeNull();
    store.reload();
    await vi.advanceTimersByTimeAsync(300);
    expect(calls).toHaveLength(2);
    setQuery(null);
    store.check();
    expect(store.get()).toBeNull();
    unsubscribe();
  });

  it("drops an answer that arrives after the document is gone", async () => {
    const { store, answers, setQuery } = setup();
    const unsubscribe = store.subscribe(() => {});
    await vi.advanceTimersByTimeAsync(300);
    setQuery(null);
    store.check();
    answers[0]!(result("40"));
    await vi.advanceTimersByTimeAsync(0);
    expect(store.get()).toBeNull();
    unsubscribe();
  });

  it("stops watching when no cell is shown", async () => {
    const { store, calls, setQuery } = setup();
    store.subscribe(() => {})();
    setQuery({ collection: "issues", values: { lines: [{ quantity: 3 }] } });
    await vi.advanceTimersByTimeAsync(5000);
    expect(calls).toHaveLength(0);
  });

  it("asks again after a Post or Cancel only while a cell is shown", async () => {
    const events = new EventTarget();
    vi.stubGlobal("window", events);
    try {
      const { store, calls } = setup("mhd-inventory:changed");
      const unsubscribe = store.subscribe(() => {});
      await vi.advanceTimersByTimeAsync(300);
      expect(calls).toHaveLength(1);
      events.dispatchEvent(new Event("mhd-inventory:changed"));
      await vi.advanceTimersByTimeAsync(300);
      expect(calls).toHaveLength(2);
      unsubscribe();
      // A column that is gone no longer listens, and is no longer kept in memory by the page.
      events.dispatchEvent(new Event("mhd-inventory:changed"));
      await vi.advanceTimersByTimeAsync(5000);
      expect(calls).toHaveLength(2);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("shows nothing for values that changed until their answer comes", async () => {
    const { store, answers, setQuery } = setup();
    const unsubscribe = store.subscribe(() => {});
    await vi.advanceTimersByTimeAsync(300);
    answers[0]!(result("40"));
    await vi.advanceTimersByTimeAsync(0);
    expect(store.get()).toEqual(result("40"));
    // Another warehouse: the 40 was for the old one.
    setQuery({ collection: "issues", values: { warehouse: { id: 2 }, lines: [] } });
    store.check();
    expect(store.get()).toBeNull();
    await vi.advanceTimersByTimeAsync(300);
    answers[1]!(result("0"));
    await vi.advanceTimersByTimeAsync(0);
    expect(store.get()).toEqual(result("0"));
    unsubscribe();
  });
});
