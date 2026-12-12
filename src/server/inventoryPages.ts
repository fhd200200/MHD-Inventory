import type { Database } from "@nocobase/database";
import { z } from "zod";
import { documentPagePlan } from "./documentPage";
import { InventoryError } from "./engine";
import { parse, plain, type Row } from "./input";
import { toProfile } from "./profiles";
import { reorderBlueprint, syncCollections } from "./reorder";
import type { SettingsStore } from "./settings";
import { addStockFields, stockBalancesBlueprint } from "./stockViews";

/** The pages "Create inventory pages" makes: a menu group and the stock pages in it. */
export const PAGE_KEYS = [
  "group",
  "balances",
  "ledger",
  "reconciliation",
  "summary",
  "ageing",
  "reorderLevels",
  "reorderSuggestions",
] as const;
/** How long a run of "Create inventory pages" holds the pages after each of its calls. */
export const PAGES_RUN_MS = 2 * 60 * 1000;
/**
 * A page "Create inventory pages" makes: one of {@link PAGE_KEYS}, or the page of a
 * document collection with a profile, as `doc:<collection>`.
 */
export type PageKey = (typeof PAGE_KEYS)[number] | `doc:${string}`;
const PAGE_KEY = new RegExp(`^(${PAGE_KEYS.join("|")}|doc:[A-Za-z_][A-Za-z0-9_]{0,62})$`);
const isPageKey = (key: string): key is PageKey => PAGE_KEY.test(key);
/** The pages recorded: the fixed ones, and each document page saved so far. */
const pageKeys = (saved: Row): PageKey[] => [
  ...PAGE_KEYS,
  ...(Object.keys(saved)
    .filter((k) => k.startsWith("doc:") && isPageKey(k))
    .sort() as PageKey[]),
];

/**
 * "Create inventory pages": the pages it made and the run that holds them, and the
 * blueprints of the pages it makes.
 */
export class InventoryPages {
  constructor(
    private readonly db: Database,
    private readonly settings: SettingsStore,
  ) {}

  /**
   * The menu routes that "Create inventory pages" made and that still exist, by page:
   * a page the administrator deleted reads as null, and is made again. `pending` holds
   * the grid of each page that exists but whose block is not saved yet, so a run that
   * stopped there adds the block to that page rather than making another one. `planned`
   * holds the key a page is about to be made with: if it was made but not recorded, it
   * is found by that key, so a run that stopped there does not make it twice.
   */
  async getPages(): Promise<
    Partial<Record<PageKey, string | null>> & {
      pending: Record<string, string>;
      planned: Record<string, string>;
    }
  > {
    const row = await this.db.getRepository("mhdInvSettings").findOne({ filterByTk: 1 });
    const saved = ((row?.get("pages") as Row | null) ?? {}) as Row;
    const waiting = ((saved.pending as Row | undefined) ?? {}) as Row;
    const planned = ((saved.planned as Row | undefined) ?? {}) as Row;
    const routes = this.db.hasCollection("desktopRoutes")
      ? this.db.getRepository("desktopRoutes")
      : null;
    const pages = { pending: {}, planned: {} } as Partial<Record<PageKey, string | null>> & {
      pending: Record<string, string>;
      planned: Record<string, string>;
    };
    for (const key of pageKeys({ ...saved, ...planned })) {
      const id = saved[key];
      let route: string | null =
        (typeof id === "string" || typeof id === "number") &&
        (!routes || !!(await routes.findOne({ filterByTk: id as never })))
          ? String(id)
          : null;
      const uid = planned[key];
      if (typeof uid === "string") {
        // A page made with the planned key but not recorded yet is that page.
        const made = route ? null : await routes?.findOne({ filter: { schemaUid: uid } });
        if (made) route = String(made.get("id"));
        if (route) pages.planned[key] = uid;
      }
      pages[key] = route;
      if (route && typeof waiting[key] === "string") pages.pending[key] = waiting[key];
    }
    return pages;
  }

  /**
   * Records the routes of pages just made, the grids still waiting for their block
   * (`pending`, null once the block is saved), and the key each page is about to be
   * made with (`planned`, null once it is done). Only the pages given change.
   *
   * One run makes pages at a time: each call of a run carries its token (`run`), which
   * holds the pages for that run for {@link PAGES_RUN_MS}, renewed on each call, until it
   * ends (`done`). A call of another run in that time is refused with PAGES_BUSY, so two
   * administrators pressing the button together cannot both make a missing page.
   */
  async savePages(values: unknown) {
    const route = z.union([z.string().min(1), z.number()]).nullish();
    const key = z.string().regex(PAGE_KEY, "Not a page this plugin makes");
    const byPage = z.record(key, z.string().min(1).nullish());
    const known = new Set(["pending", "planned", "run", "done"]);
    const input = parse(
      z
        .object({
          pending: byPage.optional(),
          planned: byPage.optional(),
          run: z.string().min(1).max(64).optional(),
          done: z.boolean().optional(),
        })
        .catchall(route)
        .superRefine((value, ctx) => {
          for (const k of Object.keys(value)) {
            if (!known.has(k) && !isPageKey(k)) {
              ctx.addIssue({ code: "custom", path: [k], message: "Not a page this plugin makes" });
            }
          }
        }),
      values,
    ) as Partial<Record<PageKey, string | number | null>> & {
      pending?: Partial<Record<PageKey, string | null>>;
      planned?: Partial<Record<PageKey, string | null>>;
      run?: string;
      done?: boolean;
    };
    const repo = this.db.getRepository("mhdInvSettings");
    // The row to lock: made first if missing, by whichever call gets there first.
    if (!(await repo.findOne({ filterByTk: 1 }))) {
      await repo.create({ values: { id: 1 } }).catch(async (error: unknown) => {
        if (!(await repo.findOne({ filterByTk: 1 }))) throw error;
      });
    }
    await this.db.sequelize.transaction(async (transaction) => {
      const row = await this.db.getModel("mhdInvSettings").findOne({
        where: { id: 1 },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      const pages = { ...(((row?.get("pages") as Row | null) ?? {}) as Row) };
      const now = Date.now();
      const held = pages.run as { token?: string; until?: number } | undefined;
      if (held?.token && held.token !== input.run && Number(held.until) > now) {
        throw new InventoryError(
          "PAGES_BUSY",
          "Another administrator is making the inventory pages. Try again in a minute.",
          409,
        );
      }
      const keys = pageKeys({
        ...pages,
        ...(pages.pending as Row | undefined),
        ...(pages.planned as Row | undefined),
        ...input,
        ...input.pending,
        ...input.planned,
      });
      const merge = (before: unknown, change: Partial<Record<PageKey, string | null>> = {}) => {
        const out: Row = {};
        for (const key of keys) {
          const value =
            change[key] === undefined ? (before as Row | undefined)?.[key] : change[key];
          if (typeof value === "string") out[key] = value;
        }
        return out;
      };
      for (const key of keys) {
        const id = input[key];
        if (id !== undefined) pages[key] = id === null ? null : String(id);
      }
      pages.pending = merge(pages.pending, input.pending);
      pages.planned = merge(pages.planned, input.planned);
      // The run's hold is renewed with each of its calls, and let go when it is done.
      if (input.run)
        pages.run = input.done ? null : { token: input.run, until: now + PAGES_RUN_MS };
      await this.db
        .getRepository("mhdInvSettings")
        .update({ filterByTk: 1, values: { pages }, transaction });
    });
    return this.getPages();
  }

  /** The page of a document collection with a profile: see {@link documentPagePlan}. */
  async documentPagePlan(values: unknown) {
    const { collection, pageSchemaUid } = parse(
      z
        .object({ collection: z.string().min(1), pageSchemaUid: z.string().min(1).max(64) })
        .strict(),
      values,
    );
    const row = await this.db
      .getRepository("mhdInvDocumentProfiles")
      .findOne({ filter: { collectionName: collection } });
    if (!row) throw new InventoryError("NO_PROFILE", `${collection} has no profile.`, 404);
    return documentPagePlan(this.db, toProfile(plain(row)), pageSchemaUid);
  }

  /**
   * A page "Create inventory pages" makes from a blueprint: the Stock balances (see
   * {@link stockBalancesBlueprint}), or the reorder levels and what is below them.
   */
  async stockPagePlan(values: unknown) {
    const { pageSchemaUid, page } = parse(
      z
        .object({
          pageSchemaUid: z.string().min(1),
          page: z.enum(["balances", "reorderLevels", "reorderSuggestions"]).default("balances"),
        })
        .strict(),
      values,
    );
    const settings = (await this.settings.getSettings()) as {
      itemsCollection?: string | null;
      warehousesCollection?: string | null;
    };
    await syncCollections(this.db, settings);
    if (page !== "balances") {
      return { blueprint: await reorderBlueprint(this.db, settings, page, pageSchemaUid) };
    }
    return { blueprint: await stockBalancesBlueprint(this.db, settings, pageSchemaUid) };
  }

  /** Adds the stock fields to the item and warehouse collections of the settings. */
  async addStockFields() {
    const settings = (await this.settings.getSettings()) as {
      itemsCollection?: string | null;
      warehousesCollection?: string | null;
    };
    if (!settings.itemsCollection && !settings.warehousesCollection) {
      throw new InventoryError(
        "INVALID_INPUT",
        "Choose the item and warehouse collections in the stock settings first.",
      );
    }
    await syncCollections(this.db, settings);
    return addStockFields(this.db, settings);
  }
}
