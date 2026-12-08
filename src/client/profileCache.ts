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
