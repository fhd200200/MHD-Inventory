import type { InventoryApi, ProfileInfo } from "./api";

/** Profile info per collection, shared by all rows; kept briefly. */
const profiles = new Map<string, { at: number; info: Promise<ProfileInfo | null> }>();
const PROFILE_TTL = 30_000;

/** Forgets the cached profiles; the settings page calls it after a change. */
export function clearProfileCache(): void {
  profiles.clear();
}

export function profileOf(api: InventoryApi, collection: string): Promise<ProfileInfo | null> {
  const hit = profiles.get(collection);
  if (hit && Date.now() - hit.at < PROFILE_TTL) return hit.info;
  const info = api.profileInfo(collection).catch(() => null);
  profiles.set(collection, { at: Date.now(), info });
  return info;
}

/** The most documents `allowedDocuments` checks at once. */
const ALLOWED_KEYS = 200;

/** Keys asked for in the same moment, per collection and operation: one request. */
const pending = new Map<
  string,
  {
    keys: Map<string, Array<(allowed: boolean) => void>>;
    values: Map<string, string | number>;
    scheduled: boolean;
  }
>();

/**
 * Whether the user may post (or cancel) this document under a scoped permission. The
 * rows of a table ask together; their questions go in one request.
 */
export function allowedOn(
  api: InventoryApi,
  collection: string,
  operation: "post" | "cancel",
  key: string | number,
): Promise<boolean> {
  const id = `${collection}\u0000${operation}`;
  let batch = pending.get(id);
  if (!batch) {
    batch = { keys: new Map(), values: new Map(), scheduled: false };
    pending.set(id, batch);
  }
  const current = batch;
  return new Promise((resolve) => {
    const waiting = current.keys.get(String(key)) ?? [];
    waiting.push(resolve);
    current.keys.set(String(key), waiting);
    current.values.set(String(key), key);
    if (current.scheduled) return;
    current.scheduled = true;
    setTimeout(() => {
      pending.delete(id);
      const keys = [...current.values.values()];
      const settle = (allowed: Set<string>) => {
        for (const [k, done] of current.keys) for (const d of done) d(allowed.has(k));
      };
      // The server checks up to ALLOWED_KEYS documents a request.
      const chunks: Array<Array<string | number>> = [];
      for (let i = 0; i < keys.length; i += ALLOWED_KEYS)
        chunks.push(keys.slice(i, i + ALLOWED_KEYS));
      Promise.all(chunks.map((chunk) => api.allowedDocuments(collection, operation, chunk)))
        .then((ok) => settle(new Set(ok.flat().map(String))))
        .catch(() => settle(new Set()));
    }, 0);
  });
}
