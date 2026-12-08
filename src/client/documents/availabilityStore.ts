import type { Availability, InventoryApi } from "../api";

/** What to ask the server: a saved document, or a form's values. */
export type AvailabilityQuery = {
  collection: string;
  filterByTk?: string | number;
  values?: Record<string, unknown>;
};

/** How often a shown column looks at the form or the lines again (ms). */
const WATCH_MS = 700;
/** Wait after the last change before asking the server (ms). */
const DEBOUNCE_MS = 300;

function signatureOf(value: unknown): string {
  try {
    return JSON.stringify(value) ?? "";
  } catch {
    return "";
  }
}

/**
 * The availability of one document's lines, shared by every cell of an "Available"
 * column. While cells are shown it watches the form (or the saved lines) and asks the
 * server again, once typing pauses, whenever what it would send changes.
 */
export class AvailabilityStore {
  private result: Availability | null = null;
  private signature = "";
  private debounce: ReturnType<typeof setTimeout> | undefined;
  private watch: ReturnType<typeof setInterval> | undefined;
  private listeners = new Set<() => void>();
  private request = 0;

  constructor(
    private readonly api: InventoryApi,
    /** The query as things are now, and anything that should trigger a new request. */
    private readonly current: () => { query: AvailabilityQuery | null; stamp?: unknown },
    /** A window event after which to ask again even if nothing changed (a Post or Cancel). */
    private readonly reloadOn?: string,
  ) {}

  private onReload = () => this.reload();

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    if (this.listeners.size === 1) {
      this.check();
      this.watch = setInterval(() => this.check(), WATCH_MS);
      if (this.reloadOn && typeof window !== "undefined") {
        window.addEventListener(this.reloadOn, this.onReload);
      }
    }
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) {
        clearInterval(this.watch);
        clearTimeout(this.debounce);
        if (this.reloadOn && typeof window !== "undefined") {
          window.removeEventListener(this.reloadOn, this.onReload);
        }
        this.signature = "";
      }
    };
  };

  get = () => this.result;

  /** Asks again even if nothing changed (after a Post or Cancel). */
  reload() {
    this.signature = "";
    this.check();
  }

  check() {
    const { query, stamp } = this.current();
    const signature = query ? signatureOf([query, stamp]) : "";
    if (signature === this.signature) return;
    this.signature = signature;
    clearTimeout(this.debounce);
    // An answer still on its way, and the one shown, are for what was there before: a cell
    // shows nothing rather than numbers for another item, warehouse or quantity.
    this.request++;
    if (this.result !== null) this.set(null);
    if (!query) return;
    this.debounce = setTimeout(() => void this.load(query), DEBOUNCE_MS);
  }

  private async load(query: AvailabilityQuery) {
    const request = ++this.request;
    let result: Availability | null;
    try {
      result = await this.api.available(query);
    } catch {
      // No profile, no permission, or a document outside the user's access: show nothing.
      result = null;
    }
    if (request === this.request) this.set(result);
  }

  private set(result: Availability | null) {
    this.result = result;
    for (const listener of this.listeners) listener();
  }
}
