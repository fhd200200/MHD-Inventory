import { createHash } from "node:crypto";
import { type Database, type Filter, type Model, Op, type Transaction } from "@nocobase/database";
import { z } from "zod";
import {
  type Actor,
  type DocumentOperation,
  operationScope,
  requireDocumentAction,
  requireLineStock,
  requireVisibleRecord,
  scopeOf,
} from "./access";
import {
  ACTIONS,
  checkDate,
  dimKeyOf,
  InventoryError,
  keyString,
  normalizeDimensions,
  parse as parseAmount,
  QTY_SCALE,
  VALUE_ACTIONS,
  type Action,
  type LineInput,
  type StockKey,
} from "./engine";
import { documentPagePlan } from "./documentPage";
import { ItemsFetcher } from "./getItems";
import { spreadCharges } from "./landedCost";
import { Returns } from "./returns";
import { StockAgeingReport } from "./ageing";
import { RESOURCE } from "./schema";
import { addStockFields, stockBalancesBlueprint } from "./stockViews";
import {
  checkReorderTargets,
  lockReorderLevels,
  reorderBlueprint,
  reorderCrossings,
  type ReorderEvent,
  syncCollections,
} from "./reorder";
import { fallbackScale, sameValue, scaleOf, writeBackValues } from "./rewrite";
import { ageingWorkbook, consistencyWorkbook, movementWorkbook, workbookTexts } from "./reportXlsx";
import { MovementSummarizer } from "./movements";
import { eventOf, type EventSink } from "./events";
import type { Ledger, MoveResult, PostingResult } from "./ledger";
import { OWN_WRITE } from "./guards";
import {
  documentFromValues,
  inLineUnit,
  loadDocument,
  profileConfig,
  validateProfile,
  type Profile,
} from "./profiles";
import {
  reconcileInput,
  Reconciler,
  reconciliationSettings,
  validateCostSource,
  type ReconciliationSettings,
} from "./reconcile";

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

type Row = Record<string, unknown>;
const plain = (row: { toJSON: () => unknown }) => row.toJSON() as Row;

const docInput = z
  .object({
    collection: z.string().min(1),
    filterByTk: z.union([z.string().min(1), z.number()]),
    /** Overrides the profile's posting date field (cancel: the reversal date). */
    postingDate: z.string().nullish(),
    reason: z.string().max(2000).nullish(),
    /** Post: the `planKey` of the preview the user confirmed; refused if the moves differ. */
    planKey: z.string().max(128).nullish(),
  })
  .strict();

const availableInput = z
  .object({
    collection: z.string().min(1),
    /** A saved document: its saved lines. */
    filterByTk: z.union([z.string().min(1), z.number()]).optional(),
    /** A form's values, with the lines field. */
    values: z.record(z.string(), z.unknown()).optional(),
  })
  .strict()
  .refine((v) => (v.filterByTk === undefined) !== (v.values === undefined), {
    message: "Give either filterByTk or values.",
  });

const getItemsInput = z
  .object({
    collection: z.string().min(1),
    /** Which of the profile's "Get items from" sources (0 first). */
    source: z.number().int().min(0),
    /** The form's values: the stock source reads the warehouse from them. */
    values: z.record(z.string(), z.unknown()).optional(),
    /** The source document, for a document source. */
    sourceKey: z.union([z.string().min(1), z.number()]).optional(),
  })
  .strict();

const sourceDocumentsInput = z
  .object({
    collection: z.string().min(1),
    source: z.number().int().min(0),
    q: z.string().max(200).nullish(),
  })
  .strict();

/** The most documents one run of "Rewrite after-posting values" goes through. */
export /** The most documents `allowedDocuments` checks at once: a page of a table. */
const ALLOWED_KEYS_LIMIT = 200;
const REWRITE_LIMIT = 500;

const rewriteInput = z
  .object({
    collection: z.string().min(1),
    /** One document; else every posted document of the collection in the dates. */
    filterByTk: z.union([z.string().min(1), z.number()]).nullish(),
    /** Posting dates, inclusive. */
    from: z.string().nullish(),
    to: z.string().nullish(),
    /** False (default): only list what would change. */
    apply: z.boolean().optional(),
  })
  .strict();

/** A value that "Rewrite after-posting values" changes, or would change. */
export interface RewriteChange {
  sourceId: string;
  /** The document's title field, or its key. */
  document: string;
  /** A line's key; absent for a field of the document. */
  lineId?: string;
  field: string;
  old: unknown;
  new: string;
}

/** The balance a line takes stock from, or null when it is not filled in enough. */
function stockKeyOf(line: LineInput): StockKey | null {
  const present = (v: unknown) =>
    (typeof v === "string" || typeof v === "number") && String(v).trim() !== "";
  if (!present(line.item) || !present(line.warehouse)) return null;
  try {
    return {
      item: String(line.item),
      warehouse: String(line.warehouse),
      dimKey: dimKeyOf(normalizeDimensions(line.dimensions)),
    };
  } catch {
    return null;
  }
}

/**
 * What a line takes out of its balance and puts into it, in base units, and the
 * balance a transfer puts its quantity into. Unfinished quantities count as nothing.
 */
function flowOf(
  action: Action,
  line: LineInput,
): { out: bigint; in: bigint; into: StockKey | null; counted?: bigint } {
  // Landed costs and revaluations change the value, not the quantity.
  if (VALUE_ACTIONS.has(action)) return { out: 0n, in: 0n, into: null };
  let qty: bigint;
  try {
    qty = parseAmount(line.qty, QTY_SCALE);
  } catch {
    return { out: 0n, in: 0n, into: null };
  }
  // A count sets the stock to what was found: its move depends on the stock itself.
  if (action === "count") return { out: 0n, in: 0n, into: null, counted: qty };
  const plus = qty > 0n ? qty : 0n;
  const minus = qty < 0n ? -qty : 0n;
  if (action === "receive") return { out: 0n, in: plus, into: null };
  if (action === "issue") return { out: plus, in: 0n, into: null };
  if (action === "adjust") return { out: minus, in: plus, into: null };
  const from = stockKeyOf(line);
  const to = line.toWarehouse;
  const into =
    from && plus > 0n && (typeof to === "string" || typeof to === "number") && String(to) !== ""
      ? { ...from, warehouse: String(to) }
      : null;
  return { out: plus, in: 0n, into };
}

/**
 * The lines a Post sends to the ledger: those that move stock. A document whose lines
 * are all left out by its line condition is posted with no moves.
 */
function stockLines(lines: Array<{ stock: boolean; input: LineInput }>) {
  const stock = lines.filter((l) => l.stock).map((l) => l.input);
  return { lines: stock, noStockLines: lines.length > 0 && stock.length === 0 };
}

/**
 * A short fingerprint of a plan as the user confirmed it: date, moves, costs, values, stock
 * after, and what goes to the cost side with each move (its attributes, such as the
 * project, and its variance, such as a landed cost's share of goods already issued).
 */
export function planKeyOf(moves: MoveResult[], postingDate: string): string {
  const parts = moves.map((m) => [
    m.lineId,
    m.item,
    m.warehouse,
    sorted(m.dimensions),
    sorted(m.attributes),
    m.qty,
    m.unitCost,
    m.value,
    m.variance,
    m.qtyAfter,
    m.valueAfter,
  ]);
  return createHash("sha256")
    .update(JSON.stringify([postingDate, parts]))
    .digest("hex")
    .slice(0, 32);
}

/** An object's entries in key order, so the fingerprint does not depend on it. */
const sorted = (o: Record<string, unknown> | null | undefined) =>
  Object.entries(o ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

const profileInput = z
  .object({
    collectionName: z.string().min(1),
    title: z.string().min(1).max(200),
    transactionType: z.string().min(1),
    config: profileConfig,
    enabled: z.boolean().default(true),
  })
  .strict();

const typeInput = z
  .object({
    code: z.string().regex(/^[A-Z0-9][A-Z0-9_-]{0,29}$/, "Use capitals, digits, - or _"),
    title: z.string().min(1).max(200),
    action: z.enum(ACTIONS),
    affectsCost: z.boolean().default(true),
    opening: z.boolean().default(false),
    enabled: z.boolean().default(true),
  })
  .strict()
  .refine((t) => !t.opening || t.action === "receive", {
    message: "Only a receive type can be an opening balance.",
    path: ["opening"],
  });

const settingsInput = z
  .object({
    lockedThrough: z.string().nullish(),
    itemsCollection: z.string().nullish(),
    warehousesCollection: z.string().nullish(),
    /** Clear the item or warehouse collection although stock has moves. */
    confirmClear: z.boolean().optional(),
  })
  .strict();

const ruleInput = z
  .object({ warehouse: z.union([z.string().min(1), z.number()]), allowNegative: z.boolean() })
  .strict();

export function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    const issue = result.error.issues[0];
    const path = issue?.path.join(".") || "input";
    throw new InventoryError("INVALID_INPUT", `${path}: ${issue?.message ?? "invalid"}`);
  }
  return result.data;
}

/** "YYYY-MM-DD" of today in the server's time zone. */
const today = () => {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

/** A Post or Cancel inside a transaction that is already open (a workflow's). */
export interface RunOptions {
  transaction?: Transaction;
  /** Executions of the workflows that led here, passed on to the event. */
  stack?: Array<string | number>;
}

/** Posting documents through their profiles, and the plugin's settings. */
export class InventoryService {
  /** Called after a profile is saved or deleted (the lock guards reload). */
  onProfilesChanged: () => void = () => undefined;
  /**
   * Raises the "Inventory event" of a Post or Cancel, inside its transaction: a
   * synchronous workflow that fails there undoes the whole posting.
   */
  emit: EventSink = async () => undefined;
  /**
   * Raises "Reorder level reached" for each item a Post or Cancel took below its level,
   * once the posting has committed. Unset without the workflow plugin; `wanted` tells
   * whether any enabled workflow listens, so nothing is read otherwise.
   */
  reorder: {
    wanted: () => boolean;
    raise: (events: ReorderEvent[], stack: Array<string | number>) => void;
  } | null = null;

  private readonly returns: Returns;

  constructor(
    private readonly db: Database,
    private readonly ledger: Ledger,
  ) {
    this.returns = new Returns(db, (transaction) => this.allProfiles(transaction));
  }

  /** Every profile, with its transaction type's action. */
  private async allProfiles(transaction?: Transaction) {
    const [rows, types] = await Promise.all([
      this.db.getModel("mhdInvDocumentProfiles").findAll({ transaction }),
      this.db.getModel("mhdInvTransactionTypes").findAll({ transaction }),
    ]);
    const actions = new Map(types.map((t: Model) => [String(t.get("code")), t.get("action")]));
    return rows.map((row: Model) => {
      const profile = toProfile(plain(row));
      return { ...profile, action: (actions.get(profile.transactionType) ?? "issue") as Action };
    });
  }

  // ---- Documents -------------------------------------------------------------

  /** Posts a document: checks, ledger moves, write-back and status, in one transaction. */
  post(actor: Actor, values: unknown, options: RunOptions = {}): Promise<PostingResult> {
    const input = parse(docInput, values);
    return this.within(options, async (transaction) => {
      const { profile, action } = await this.profile(input.collection, transaction);
      await requireVisibleRecord(
        actor,
        this.db,
        profile.collectionName,
        input.filterByTk,
        transaction,
      );
      await this.requireAction(
        actor,
        profile.collectionName,
        input.filterByTk,
        "post",
        transaction,
      );
      const doc = await loadDocument(this.db, profile, input.filterByTk, transaction);
      const { config } = profile;
      if (String(doc.status ?? "") !== config.statuses.draft) {
        throw new InventoryError(
          "WRONG_STATUS",
          `Only a document in status "${config.statuses.draft}" can be posted.`,
          409,
          { status: doc.status },
        );
      }
      await this.checkCondition(profile, doc.key, transaction);
      const shares = spreadCharges(profile, action, doc);
      await this.returns.prepare(profile, doc, transaction, true);
      const postingDate = input.postingDate ?? doc.postingDate ?? today();
      // Read once: the lock and the check of the levels go together.
      const reorder = !!this.reorder?.wanted();
      if (reorder) await lockReorderLevels(this.db, stockLines(doc.lines).lines, transaction);
      const result = await this.ledger.postIn(transaction, {
        sourceCollection: profile.collectionName,
        sourceId: doc.key,
        transactionType: profile.transactionType,
        postingDate,
        documentDate: doc.documentDate,
        ...stockLines(doc.lines),
        userId: actor.userId,
      });
      if (input.planKey && input.planKey !== planKeyOf(result.moves, postingDate)) {
        throw new InventoryError(
          "PLAN_CHANGED",
          "The document or the stock changed since the preview. Check the new values and post again.",
          409,
        );
      }
      const total = await this.writeBack(profile, action, doc, result, transaction, shares);
      await this.setStatus(profile, doc.key, config.statuses.posted, actor, transaction, total);
      const event = eventOf(result, {
        sourceCollection: profile.collectionName,
        sourceId: doc.key,
        postingDate,
        documentDate: doc.documentDate ?? null,
        reason: null,
        userId: actor.userId,
      });
      await this.emit(event, { transaction, stack: options.stack });
      if (reorder) {
        await this.raiseReorder(
          result,
          profile.collectionName,
          doc.key,
          transaction,
          options.stack,
        );
      }
      return result;
    });
  }

  /** Cancels a posted document with reversing moves. */
  cancel(actor: Actor, values: unknown, options: RunOptions = {}): Promise<PostingResult> {
    const input = parse(docInput, values);
    return this.within(options, async (transaction) => {
      const { profile } = await this.profile(input.collection, transaction, { any: true });
      await requireVisibleRecord(
        actor,
        this.db,
        profile.collectionName,
        input.filterByTk,
        transaction,
      );
      await this.requireAction(
        actor,
        profile.collectionName,
        input.filterByTk,
        "cancel",
        transaction,
      );
      const doc = await loadDocument(this.db, profile, input.filterByTk, transaction);
      const { config } = profile;
      if (String(doc.status ?? "") !== config.statuses.posted) {
        throw new InventoryError(
          "WRONG_STATUS",
          `Only a document in status "${config.statuses.posted}" can be cancelled.`,
          409,
          { status: doc.status },
        );
      }
      const postingDate = input.postingDate ?? today();
      const reason = input.reason ?? null;
      // Its posting first, as a return of it locks it: then no return is posted meanwhile.
      await this.db.getModel("mhdInvPostings").findOne({
        where: { sourceCollection: profile.collectionName, sourceId: doc.key, kind: "post" },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      await this.returns.checkCancel(profile, doc, transaction);
      // The moves the cancel reverses, which the lines may no longer give (a line
      // condition changed since).
      const reorder = !!this.reorder?.wanted();
      if (reorder) {
        await lockReorderLevels(
          this.db,
          await this.postedMoves(profile.collectionName, doc.key, transaction),
          transaction,
        );
      }
      const result = await this.ledger.cancelIn(transaction, {
        sourceCollection: profile.collectionName,
        sourceId: doc.key,
        postingDate,
        reason,
        userId: actor.userId,
      });
      await this.setStatus(profile, doc.key, config.statuses.cancelled, actor, transaction);
      const event = eventOf(result, {
        sourceCollection: profile.collectionName,
        sourceId: doc.key,
        postingDate,
        documentDate: null,
        reason,
        userId: actor.userId,
      });
      await this.emit(event, { transaction, stack: options.stack });
      if (reorder) {
        await this.raiseReorder(
          result,
          profile.collectionName,
          doc.key,
          transaction,
          options.stack,
        );
      }
      return result;
    });
  }

  /** The item and warehouse of each move a document's posting made. */
  private async postedMoves(sourceCollection: string, sourceId: string, transaction: Transaction) {
    const posting = await this.db.getModel("mhdInvPostings").findOne({
      attributes: ["id"],
      where: { sourceCollection, sourceId, kind: "post" },
      transaction,
    });
    if (!posting) return [];
    const moves = await this.db.getModel("mhdInvMoves").findAll({
      attributes: ["item", "warehouse"],
      where: { postingId: posting.get("id") },
      transaction,
    });
    return moves.map((m) => ({
      item: String(m.get("item")),
      warehouse: String(m.get("warehouse")),
    }));
  }

  /** The moves a Post would write now, with their cost; nothing is written. */
  async preview(
    actor: Actor,
    values: unknown,
  ): Promise<PostingResult & { postingDate: string; planKey: string }> {
    const input = parse(docInput, values);
    const transaction = await this.db.sequelize.transaction();
    try {
      const { profile, action } = await this.profile(input.collection, transaction);
      await requireVisibleRecord(
        actor,
        this.db,
        profile.collectionName,
        input.filterByTk,
        transaction,
      );
      // Earlier versions' plugin-wide Post and Cancel permissions both allowed previews.
      await this.requireAction(
        actor,
        profile.collectionName,
        input.filterByTk,
        "post",
        transaction,
        "preview",
      );
      const doc = await loadDocument(this.db, profile, input.filterByTk, transaction);
      // The moves show each line's share of the charges, as the Post will spread them.
      spreadCharges(profile, action, doc);
      await this.returns.prepare(profile, doc, transaction, false);
      const postingDate = input.postingDate ?? doc.postingDate ?? today();
      const result = await this.ledger.preview({
        sourceCollection: profile.collectionName,
        sourceId: doc.key,
        transactionType: profile.transactionType,
        postingDate,
        ...stockLines(doc.lines),
      });
      const labels = await this.labels(result.moves as unknown as Row[]);
      return {
        ...result,
        planKey: planKeyOf(result.moves, postingDate),
        postingDate,
        moves: result.moves.map((m) => ({
          ...m,
          itemLabel: labels.items.get(m.item) ?? m.item,
          warehouseLabel: labels.warehouses.get(m.warehouse) ?? m.warehouse,
        })),
      };
    } finally {
      await transaction.rollback();
    }
  }

  /**
   * "Rewrite after-posting values": computes again what posting wrote back to posted
   * documents (each line's unit cost and value, the document's total) from their moves
   * in the stock ledger, and lists what differs; with `apply`, writes it, as posting
   * does, and logs each document's changes. The moves, quantities and statuses stay as
   * they are. For values written wrong by an earlier version, or by a profile changed
   * since (as ERPNext's Repost Item Valuation and SAP's correction reports).
   */
  async rewriteValues(actor: Actor, values: unknown) {
    const input = parse(rewriteInput, values);
    const from = input.from ? checkDate(input.from, "From") : null;
    const to = input.to ? checkDate(input.to, "To") : null;
    const work = async (transaction: Transaction) => {
      const { profile } = await this.profile(input.collection, transaction, { any: true });
      const target = profile.config.writeBack;
      if (!target || !(target.unitCost || target.value || target.documentValue)) {
        throw new InventoryError(
          "NO_WRITE_BACK",
          "The profile writes nothing back after posting.",
          400,
        );
      }
      const dates = {
        ...(from ? { [Op.gte]: from } : {}),
        ...(to ? { [Op.lte]: to } : {}),
      };
      const postings = await this.db.getModel("mhdInvPostings").findAll({
        where: {
          kind: "post",
          sourceCollection: profile.collectionName,
          ...(input.filterByTk === null || input.filterByTk === undefined
            ? {}
            : { sourceId: String(input.filterByTk) }),
          ...(from || to ? { postingDate: dates } : {}),
        },
        order: [["id", "ASC"]],
        limit: REWRITE_LIMIT + 1,
        transaction,
      });
      const collection = this.db.getCollection(profile.collectionName);
      const titleField = (collection.options as { titleField?: string }).titleField;
      const changes: RewriteChange[] = [];
      let documents = 0;
      for (const posting of postings.slice(0, REWRITE_LIMIT)) {
        const sourceId = String(posting.get("sourceId"));
        const doc = await loadDocument(this.db, profile, sourceId, transaction, {
          lock: input.apply === true,
        }).catch((error: unknown) => {
          if (error instanceof InventoryError && error.code === "NOT_FOUND") return null;
          throw error;
        });
        if (!doc) continue;
        documents++;
        const moves = await this.db.getModel("mhdInvMoves").findAll({
          where: { postingId: posting.get("id") as string },
          order: [["id", "ASC"]],
          transaction,
        });
        const computed = writeBackValues(
          target,
          String(posting.get("action")),
          doc.lines.map((l) => ({ lineId: l.input.lineId, factor: l.factor })),
          moves.map((m) => ({
            lineId: String(m.get("sourceLineId")),
            qty: String(m.get("qty")),
            unitCost: String(m.get("unitCost")),
            value: String(m.get("value")),
          })),
        );
        const label = String((titleField && doc.record.get(titleField)) ?? sourceId);
        const differ = (collectionName: string, record: Model, wanted: Row) =>
          Object.entries(wanted).filter(
            ([field, value]) =>
              !sameValue(
                record.get(field),
                value as string,
                scaleOf(this.db, collectionName, field, fallbackScale(target, field)),
              ),
          );
        const docChanges: RewriteChange[] = [];
        const lineWrites: Array<[string, Row]> = [];
        for (const line of computed.lines) {
          const record = doc.lines.find((l) => l.input.lineId === line.lineId)?.record;
          if (!record) continue;
          const diff = differ(doc.lineCollection, record, line.values);
          if (diff.length === 0) continue;
          lineWrites.push([line.lineId, Object.fromEntries(diff)]);
          for (const [field, value] of diff) {
            docChanges.push({
              sourceId,
              document: label,
              lineId: line.lineId,
              field,
              old: record.get(field) ?? null,
              new: value as string,
            });
          }
        }
        const docDiff = differ(profile.collectionName, doc.record, computed.document);
        for (const [field, value] of docDiff) {
          docChanges.push({
            sourceId,
            document: label,
            field,
            old: doc.record.get(field) ?? null,
            new: value as string,
          });
        }
        changes.push(...docChanges);
        if (!input.apply || docChanges.length === 0) continue;
        const lineRepo = this.db.getRepository(doc.lineCollection);
        for (const [lineId, lineValues] of lineWrites) {
          await lineRepo.update({
            filterByTk: lineId as never,
            values: lineValues,
            transaction,
            [OWN_WRITE]: true,
          } as never);
        }
        if (docDiff.length > 0) {
          await this.db.getRepository(profile.collectionName).update({
            filterByTk: sourceId as never,
            values: Object.fromEntries(docDiff),
            context: { state: { currentUser: { id: actor.userId } } },
            transaction,
            [OWN_WRITE]: true,
          } as never);
        }
        await this.db.getRepository("mhdInvValueRewrites").create({
          values: {
            sourceCollection: profile.collectionName,
            sourceId,
            userId:
              actor.userId === null || actor.userId === undefined ? null : String(actor.userId),
            changes: docChanges.map(({ lineId, field, old, new: value }) => ({
              lineId: lineId ?? null,
              field,
              old: old === null ? null : String(old),
              new: value,
            })),
          },
          transaction,
        });
      }
      return {
        applied: input.apply === true,
        documents,
        changed: new Set(changes.map((c) => c.sourceId)).size,
        truncated: postings.length > REWRITE_LIMIT,
        changes,
      };
    };
    if (input.apply) return this.ledger.run(work);
    const transaction = await this.db.sequelize.transaction();
    try {
      return await work(transaction);
    } finally {
      await transaction.rollback();
    }
  }

  /**
   * Items the posting took below their reorder level, raised once it has committed,
   * with the executions that led here (a workflow that posts is not started again by
   * its own posting).
   */
  private async raiseReorder(
    result: PostingResult,
    sourceCollection: string,
    sourceId: string,
    transaction: Transaction,
    stack: Array<string | number> = [],
  ) {
    const reorder = this.reorder;
    if (!reorder) return;
    const events = await reorderCrossings(
      this.db,
      result,
      { sourceCollection, sourceId },
      transaction,
    );
    if (events.length === 0) return;
    // After the outermost transaction (a Post node runs inside its workflow's).
    let root = transaction as Transaction & { parent?: Transaction };
    while (root.parent) root = root.parent as Transaction & { parent?: Transaction };
    root.afterCommit(() => reorder.raise(events, stack));
  }

  /**
   * Runs a Post or Cancel in its own transaction (retried on deadlocks), or inside
   * the caller's under a savepoint, so a refusal leaves the caller's usable.
   */
  private within<T>(options: RunOptions, work: (t: Transaction) => Promise<T>): Promise<T> {
    if (!options.transaction) return this.ledger.run(work);
    return this.db.sequelize.transaction({ transaction: options.transaction }, work);
  }

  private async profile(
    collection: string,
    transaction: Transaction,
    options: { any?: boolean } = {},
  ) {
    // A shared lock: posts run side by side, while a profile edit (which takes the
    // exclusive lock) waits for them and sees their postings.
    const row = await this.db.getModel("mhdInvDocumentProfiles").findOne({
      where: { collectionName: collection },
      transaction,
      lock: transaction.LOCK.SHARE,
    });
    if (!row || (!options.any && !row.get("enabled"))) {
      throw new InventoryError(
        "NO_PROFILE",
        `${collection} has no enabled inventory profile.`,
        404,
      );
    }
    const profile = toProfile(plain(row));
    const type = await this.db
      .getRepository("mhdInvTransactionTypes")
      .findOne({ filter: { code: profile.transactionType }, transaction });
    const action = (type?.get("action") ?? "issue") as Action;
    return { profile, action };
  }

  private async checkCondition(profile: Profile, key: string, transaction: Transaction) {
    const condition = profile.config.condition;
    if (!condition || Object.keys(condition).length === 0) return;
    const found = await this.db.getRepository(profile.collectionName).findOne({
      filterByTk: key,
      filter: condition as Filter,
      transaction,
    });
    if (!found) {
      throw new InventoryError(
        "CONDITION_NOT_MET",
        "The document does not meet the profile's condition for posting (for example, it is not approved yet).",
        409,
      );
    }
  }

  /**
   * Writes each line's cost back to the line (issues), through the repository (hooks run),
   * and gives the document's total value to set with its status.
   */
  private async writeBack(
    profile: Profile,
    action: Action,
    doc: Awaited<ReturnType<typeof loadDocument>>,
    result: PostingResult,
    transaction: Transaction,
    shares: Map<string, string> = new Map(),
  ): Promise<Row> {
    const target = profile.config.writeBack;
    const values = target
      ? writeBackValues(
          target,
          action,
          doc.lines.map((l) => ({ lineId: l.input.lineId, factor: l.factor })),
          result.moves,
        )
      : { lines: [], document: {} };
    // A landed cost spread by quantity or value: each line's share, as its amount.
    const amountField = profile.config.line.amount;
    if (amountField && shares.size) {
      for (const [lineId, share] of shares) {
        let line = values.lines.find((l) => l.lineId === lineId);
        if (!line) values.lines.push((line = { lineId, values: {} }));
        line.values[amountField] = share;
      }
    }
    const repo = this.db.getRepository(doc.lineCollection);
    for (const line of values.lines) {
      await repo.update({
        filterByTk: line.lineId as never,
        values: line.values,
        transaction,
        [OWN_WRITE]: true,
      } as never);
    }
    return values.document;
  }

  private async setStatus(
    profile: Profile,
    key: string,
    status: string,
    actor: Actor,
    transaction: Transaction,
    values: Row = {},
  ) {
    // Through the repository, so "after record updated" workflows (cost control) run.
    // Other values written by the posting go in the same update, so they run once.
    await this.db.getRepository(profile.collectionName).update({
      filterByTk: key as never,
      values: { ...values, [profile.config.statusField]: status },
      context: { state: { currentUser: { id: actor.userId } } },
      transaction,
      [OWN_WRITE]: true,
    } as never);
  }

  /** Throws unless the actor may post (or cancel) this document. */
  private requireAction(
    actor: Actor,
    collectionName: string,
    key: string | number,
    operation: DocumentOperation,
    transaction: Transaction,
    legacyAction?: string,
  ): Promise<void> {
    return requireDocumentAction(
      actor,
      this.db,
      collectionName,
      key,
      operation,
      RESOURCE,
      transaction,
      legacyAction,
    );
  }

  // ---- Reading ---------------------------------------------------------------

  /** What the Post and Cancel buttons need: the collection's profile and the user's rights. */
  async profileInfo(actor: Actor, values: unknown) {
    const { collection } = parse(z.object({ collection: z.string().min(1) }).strict(), values);
    const row = await this.db
      .getRepository("mhdInvDocumentProfiles")
      .findOne({ filter: { collectionName: collection } });
    if (!row) return { profile: null };
    const profile = toProfile(plain(row));
    // Allowed on some documents only (a data scope): the buttons ask per document.
    const scope = (operation: DocumentOperation) =>
      operationScope(actor, this.db, profile.collectionName, operation, RESOURCE);
    const [post, cancel] = await Promise.all([scope("post"), scope("cancel")]);
    return {
      profile: {
        collectionName: profile.collectionName,
        title: profile.title,
        enabled: profile.enabled,
        statusField: profile.config.statusField,
        statuses: profile.config.statuses,
        linesField: profile.config.linesField,
        getItemsFrom: profile.config.getItemsFrom.map((source, index) => ({
          index,
          from: source.from,
          title: source.title ?? null,
          collection: source.from === "document" ? source.collection : null,
        })),
        canPost: post !== null,
        canCancel: cancel !== null,
        postScoped: !!post,
        cancelScoped: !!cancel,
      },
    };
  }

  /**
   * Which of these documents the user may post (or cancel) under the permission's data
   * scope, so the buttons show only where they work. Status is not checked here.
   */
  async allowedDocuments(actor: Actor, values: unknown) {
    const input = parse(
      z
        .object({
          collection: z.string().min(1),
          operation: z.enum(["post", "cancel"]),
          keys: z.array(z.union([z.string(), z.number()])).max(ALLOWED_KEYS_LIMIT),
        })
        .strict(),
      values,
    );
    const row = await this.db
      .getRepository("mhdInvDocumentProfiles")
      .findOne({ filter: { collectionName: input.collection } });
    if (!row)
      throw new InventoryError("NO_PROFILE", `${input.collection} has no inventory profile.`, 404);
    const name = input.collection;
    const filter = await operationScope(actor, this.db, name, input.operation, RESOURCE);
    if (filter === null || input.keys.length === 0) return { keys: [] };
    const pk = this.db.getCollection(name).model.primaryKeyAttribute;
    const viewable = await scopeOf(actor, this.db, name, "view");
    if (viewable === null) return { keys: [] };
    const and = [{ [pk]: { $in: input.keys } }, filter, viewable].filter(Boolean);
    const rows = await this.db
      .getRepository(name)
      .find({ filter: { $and: and } as Filter, fields: [pk] });
    return { keys: rows.map((r: Model) => r.get(pk) as string | number) };
  }

  /** A profile's "Get items from" source, by its position. */
  private async itemsSource(collection: string, index: number, transaction: Transaction) {
    const { profile, action } = await this.profile(collection, transaction, { any: true });
    const source = profile.config.getItemsFrom[index];
    if (!source) throw new InventoryError("INVALID_INPUT", "No such source of items.");
    return { profile, source, action };
  }

  /** The documents a "Get items from" source offers, for the user to pick one. */
  async sourceDocuments(actor: Actor, values: unknown) {
    const input = parse(sourceDocumentsInput, values);
    const transaction = await this.db.sequelize.transaction();
    try {
      const { source } = await this.itemsSource(input.collection, input.source, transaction);
      if (source.from !== "document") return [];
      return await new ItemsFetcher(this.db).documents(actor, source, input.q, transaction);
    } finally {
      await transaction.rollback();
    }
  }

  /**
   * The lines "Get items from" puts in a form: from the stock of its warehouse, or from
   * what is left of a source document's lines. Nothing is saved.
   */
  async getItems(actor: Actor, values: unknown) {
    const input = parse(getItemsInput, values);
    const transaction = await this.db.sequelize.transaction();
    try {
      const { profile, source, action } = await this.itemsSource(
        input.collection,
        input.source,
        transaction,
      );
      const fetcher = new ItemsFetcher(this.db);
      if (source.from === "stock") {
        return {
          ...(await fetcher.fromStock(actor, profile, input.values ?? {}, transaction)),
          document: null,
        };
      }
      if (input.sourceKey === undefined) {
        throw new InventoryError("INVALID_INPUT", "Choose the document to get the items from.");
      }
      return await fetcher.fromDocument(
        actor,
        profile,
        source,
        input.sourceKey,
        transaction,
        action === "landedCost",
      );
    } finally {
      await transaction.rollback();
    }
  }

  /**
   * The stock each line of a draft can take, for the "Available" column: the balance of
   * its item in its warehouse (and dimensions) left for it by the lines before it, and
   * whether it takes more than that (lines are applied in order, as a Post does). Reads
   * a saved document (`filterByTk`) or a form's values, saved or not. A posted or
   * cancelled document has nothing to check.
   */
  async available(actor: Actor, values: unknown) {
    const input = parse(availableInput, values);
    const transaction = await this.db.sequelize.transaction();
    try {
      const { profile, action } = await this.profile(input.collection, transaction, {
        any: true,
      });
      // Who may read stock, or post this collection's documents, sees what lines can take.
      await requireLineStock(
        actor,
        this.db,
        profile.collectionName,
        input.filterByTk,
        RESOURCE,
        transaction,
      );
      let doc: ReturnType<typeof documentFromValues>;
      if (input.filterByTk !== undefined) {
        await requireVisibleRecord(
          actor,
          this.db,
          profile.collectionName,
          input.filterByTk,
          transaction,
        );
        doc = await loadDocument(this.db, profile, input.filterByTk, transaction, {
          lock: false,
        });
      } else {
        doc = documentFromValues(this.db, profile, input.values ?? {});
      }
      const { draft } = profile.config.statuses;
      const open = doc.status === undefined || doc.status === null || doc.status === "";
      if (!open && String(doc.status) !== draft) return { open: false, lines: [] };

      const lines = doc.lines.map(({ factor, stock, input: line }, index) => ({
        index,
        lineId: line.lineId || null,
        factor,
        // A line the line condition leaves out moves no stock: nothing to check.
        key: stock ? stockKeyOf(line) : null,
        ...(stock ? flowOf(action, line) : { out: 0n, in: 0n, into: null }),
      }));
      // Every balance the lines touch: where they take from, and where transfers put.
      const keys = lines.flatMap((l) => [l.key, l.into].filter((k): k is StockKey => !!k));
      const running = new Map<string, bigint>();
      if (keys.length) {
        const rows = await this.db.getModel("mhdInvBalances").findAll({
          attributes: ["item", "warehouse", "dimKey", "qty"],
          where: {
            item: [...new Set(keys.map((k) => k.item))],
            warehouse: [...new Set(keys.map((k) => k.warehouse))],
          },
          transaction,
        });
        for (const row of rows) {
          const b = plain(row);
          running.set(
            keyString({
              item: String(b.item),
              warehouse: String(b.warehouse),
              dimKey: String(b.dimKey ?? ""),
            }),
            parseAmount(String(b.qty), QTY_SCALE),
          );
        }
      }
      const rules = await loadRules(this.db, transaction);
      const add = (key: StockKey, qty: bigint) =>
        running.set(keyString(key), (running.get(keyString(key)) ?? 0n) + qty);
      // In order, as a Post applies them: a line can take what earlier lines left or
      // brought (a transfer into the warehouse it takes from).
      return {
        open: true,
        lines: lines.map((l) => {
          if (!l.key) return { index: l.index, lineId: l.lineId, available: null, short: false };
          const negative = rules.warehouse(l.key.warehouse).allowNegative;
          const before = running.get(keyString(l.key)) ?? 0n;
          if (l.counted !== undefined) {
            // A count: the stock on the books, and how far what was found is from it.
            running.set(keyString(l.key), l.counted);
            return {
              index: l.index,
              lineId: l.lineId,
              available: inLineUnit(before, l.factor),
              difference: inLineUnit(l.counted - before, l.factor),
              short: false,
            };
          }
          // Without negative stock, below zero only follows a line that is short already.
          const available = before < 0n && !negative ? 0n : before;
          add(l.key, l.in - l.out);
          if (l.into) add(l.into, l.out);
          return {
            index: l.index,
            lineId: l.lineId,
            /** In the line's unit, like its quantity. */
            available: inLineUnit(available, l.factor),
            needed: inLineUnit(l.out, l.factor),
            short: l.out > available && !negative,
          };
        }),
      };
    } finally {
      await transaction.rollback();
    }
  }

  /** Stock balances with item and warehouse labels, newest change first. */
  async balances(values: unknown) {
    const input = parse(
      z
        .object({
          item: z.union([z.string(), z.number()]).nullish(),
          warehouse: z.union([z.string(), z.number()]).nullish(),
          nonZero: z.boolean().default(true),
          page: z.number().int().min(1).default(1),
          pageSize: z.number().int().min(1).max(200).default(50),
        })
        .strict(),
      values,
    );
    const filter: Row = {};
    if (input.item !== null && input.item !== undefined) filter.item = String(input.item);
    if (input.warehouse !== null && input.warehouse !== undefined) {
      filter.warehouse = String(input.warehouse);
    }
    if (input.nonZero) filter.qty = { $ne: 0 };
    const repo = this.db.getRepository("mhdInvBalances");
    const [rows, count] = await repo.findAndCount({
      filter: filter as Filter,
      sort: ["item", "warehouse", "dimKey"],
      offset: (input.page - 1) * input.pageSize,
      limit: input.pageSize,
    });
    const list = rows.map(plain);
    const labels = await this.labels(list);
    return {
      items: list.map((r) => ({
        ...r,
        itemLabel: labels.items.get(String(r.item)) ?? String(r.item),
        warehouseLabel: labels.warehouses.get(String(r.warehouse)) ?? String(r.warehouse),
      })),
      total: count,
    };
  }

  /**
   * The stock ledger: moves, newest first. Those of one document (`sourceCollection` and
   * `sourceId`), or of all documents narrowed by item, warehouse, transaction type,
   * document collection and posting dates.
   */
  async moves(values: unknown) {
    const id = z.union([z.string(), z.number()]).nullish();
    const input = parse(
      z
        .object({
          sourceCollection: z.string().nullish(),
          sourceId: id,
          item: id,
          warehouse: id,
          transactionType: z.string().nullish(),
          fromDate: z.string().nullish(),
          toDate: z.string().nullish(),
          page: z.number().int().min(1).default(1),
          pageSize: z.number().int().min(1).max(200).default(50),
        })
        .strict(),
      values,
    );
    const given = (v: unknown): v is string | number => v !== null && v !== undefined && v !== "";
    if (given(input.sourceId) && !input.sourceCollection) {
      throw new InventoryError("INVALID_INPUT", "A document needs its collection.");
    }
    const where: Row = {};
    if (input.sourceCollection) where.sourceCollection = input.sourceCollection;
    if (given(input.sourceId)) where.sourceId = String(input.sourceId);
    if (given(input.item)) where.item = String(input.item);
    if (given(input.warehouse)) where.warehouse = String(input.warehouse);
    if (input.transactionType) where.transactionType = input.transactionType;
    if (input.fromDate || input.toDate) {
      where.postingDate = {
        ...(input.fromDate ? { [Op.gte]: checkDate(input.fromDate, "From") } : {}),
        ...(input.toDate ? { [Op.lte]: checkDate(input.toDate, "To") } : {}),
      };
    }
    const { rows, count } = await this.db.getModel("mhdInvMoves").findAndCountAll({
      where,
      order: [["id", "DESC"]],
      offset: (input.page - 1) * input.pageSize,
      limit: input.pageSize,
    });
    const list = rows.map(plain);
    const labels = await this.labels(list);
    const documents = await this.documentLabels(list);
    return {
      items: list.map((r) => ({
        ...r,
        itemLabel: labels.items.get(String(r.item)) ?? String(r.item),
        warehouseLabel: labels.warehouses.get(String(r.warehouse)) ?? String(r.warehouse),
        documentLabel:
          documents.get(`${String(r.sourceCollection)}:${String(r.sourceId)}`) ??
          String(r.sourceId),
      })),
      total: count,
    };
  }

  /**
   * What the stock ledger can be narrowed by: the items and warehouses that have stock
   * (or had), and the transaction types, with their names.
   */
  async ledgerFilters() {
    const model = this.db.getModel("mhdInvBalances");
    const distinct = async (column: "item" | "warehouse") =>
      (
        (await model.findAll({
          attributes: [column],
          group: [column],
          raw: true,
        })) as unknown as Row[]
      ).map((r) => String(r[column]));
    const items = await distinct("item");
    const warehouses = await distinct("warehouse");
    const labels = await this.labels([
      ...items.map((item) => ({ item, warehouse: "" })),
      ...warehouses.map((warehouse) => ({ item: "", warehouse })),
    ]);
    const options = (keys: string[], names: Map<string, string>) =>
      keys
        .map((value) => ({ value, label: names.get(value) ?? value }))
        .sort((a, b) => a.label.localeCompare(b.label));
    const types = await this.db
      .getRepository("mhdInvTransactionTypes")
      .find({ fields: ["code", "title"], sort: ["code"] });
    return {
      items: options(items, labels.items),
      warehouses: options(warehouses, labels.warehouses),
      types: types.map((t: Model) => ({
        value: String(t.get("code")),
        label: `${String(t.get("code"))} · ${String(t.get("title"))}`,
      })),
    };
  }

  /** The title of each move's document (its collection's title field), by "collection:id". */
  private async documentLabels(rows: Row[]) {
    const map = new Map<string, string>();
    const byCollection = new Map<string, Set<string>>();
    for (const r of rows) {
      const name = String(r.sourceCollection);
      byCollection.set(name, (byCollection.get(name) ?? new Set()).add(String(r.sourceId)));
    }
    for (const [name, ids] of byCollection) {
      if (!this.db.hasCollection(name)) continue;
      const c = this.db.getCollection(name);
      const pk = c.model.primaryKeyAttribute;
      const titleField = c.options.titleField;
      if (typeof titleField !== "string" || !c.model.rawAttributes[titleField]) continue;
      const found = await c.model.findAll({
        where: { [pk]: [...ids] },
        attributes: [pk, titleField],
      });
      for (const f of found) {
        const title = f.get(titleField);
        if (title !== null && title !== undefined && title !== "") {
          map.set(`${name}:${String(f.get(pk))}`, String(title));
        }
      }
    }
    return map;
  }

  /**
   * Adds the names of the item and warehouse an error is about (`itemLabel`,
   * `warehouseLabel`), so the message shows them rather than their keys.
   */
  async labelError(error: InventoryError) {
    const d = error.details;
    if (d.item === undefined && d.warehouse === undefined) return;
    try {
      const row = { item: String(d.item ?? ""), warehouse: String(d.warehouse ?? "") };
      const labels = await this.labels([row]);
      if (d.item !== undefined) d.itemLabel = labels.items.get(row.item) ?? row.item;
      if (d.warehouse !== undefined) {
        d.warehouseLabel = labels.warehouses.get(row.warehouse) ?? row.warehouse;
      }
    } catch {
      // The keys are enough when the names cannot be read.
    }
  }

  /** Titles of the items and warehouses in these rows, from the collections in the settings. */
  async labels(rows: Row[]) {
    const settings = (await this.getSettings()) as Row;
    const lookup = async (collection: unknown, all: string[]) => {
      const map = new Map<string, string>();
      const keys = all.filter((k) => k !== "");
      if (typeof collection !== "string" || !this.db.hasCollection(collection) || !keys.length) {
        return map;
      }
      const c = this.db.getCollection(collection);
      const pk = c.model.primaryKeyAttribute;
      const titleField = [c.options.titleField, "name", "title", "code"].find(
        (f): f is string => typeof f === "string" && !!c.model.rawAttributes[f],
      );
      if (!titleField) return map;
      const found = await c.model.findAll({
        where: { [pk]: [...new Set(keys)] },
        attributes: [pk, titleField],
      });
      for (const r of found) map.set(String(r.get(pk)), String(r.get(titleField) ?? ""));
      return map;
    };
    return {
      items: await lookup(
        settings.itemsCollection,
        rows.map((r) => String(r.item)),
      ),
      warehouses: await lookup(
        settings.warehousesCollection,
        rows.map((r) => String(r.warehouse)),
      ),
    };
  }

  /** Collections and fields, for the profile editor. */
  async metadata() {
    const names: string[] = (
      await this.db.getRepository("collections").find({ fields: ["name"] })
    ).map((r: Model) => String(r.get("name")));
    const titleOf = (options: Row) =>
      String(
        (options.uiSchema as { title?: string } | undefined)?.title ??
          options.title ??
          options.name,
      );
    const fieldTypes = await this.db
      .getRepository("mhdInvTransactionTypes")
      .find({ sort: ["code"] });
    return {
      collections: names
        .filter((n) => this.db.hasCollection(n) && !n.startsWith("mhdInv"))
        .sort()
        .map((name) => {
          const c = this.db.getCollection(name);
          return {
            name,
            title: titleOf(c.options as Row),
            fields: [...c.fields.values()].map((f) => {
              const o = f.options as Row;
              return {
                name: String(o.name),
                title: titleOf(o),
                type: String(o.type),
                interface: o.interface ? String(o.interface) : null,
                target: o.target ? String(o.target) : null,
              };
            }),
          };
        }),
      transactionTypes: fieldTypes.map(plain),
    };
  }

  // ---- Reconciliation --------------------------------------------------------

  /** The reconciliation report up to a date: stock against itself, and against cost. */
  async reconcile(actor: Actor, values: unknown) {
    const input = parse(reconcileInput, values);
    const reconciler = new Reconciler(this.db, (rows) => this.labels(rows));
    return reconciler.run(actor, input, await this.getReconciliation(), today());
  }

  /**
   * The same report as an Excel workbook, named for its date. The texts come from the
   * client in the reader's language; the figures are read here, with the reader's access.
   */
  async reconcileExport(actor: Actor, values: unknown) {
    const { labels, rtl, ...query } = (values ?? {}) as Record<string, unknown>;
    const texts = parse(workbookTexts, { labels, rtl });
    const report = await this.reconcile(actor, query);
    return {
      fileName: `stock-consistency-check-${report.asOf}.xlsx`,
      content: await consistencyWorkbook(report, texts),
    };
  }

  // ---- Stock movement summary ------------------------------------------------

  /** Opening, In, Out and closing stock of a period (see movements.ts). */
  async movementSummary(values: unknown) {
    return new MovementSummarizer(this.db, (rows) => this.labels(rows)).run(values);
  }

  /** The same summary as an Excel workbook, named for its period. */
  async movementSummaryExport(values: unknown) {
    const { labels, rtl, ...query } = (values ?? {}) as Record<string, unknown>;
    const texts = parse(workbookTexts, { labels, rtl });
    const summary = await this.movementSummary(query);
    return {
      fileName: `stock-movement-summary-${summary.fromDate}-${summary.toDate}.xlsx`,
      content: await movementWorkbook(summary, texts),
    };
  }

  // ---- Stock ageing ----------------------------------------------------------

  /** The age of the stock on hand, and the slow-moving stock (see ageing.ts). */
  async stockAgeing(values: unknown) {
    return new StockAgeingReport(
      this.db,
      (rows) => this.labels(rows),
      async () =>
        new Set(
          (await this.allProfiles()).filter((p) => p.config.returnOf).map((p) => p.collectionName),
        ),
    ).run(values);
  }

  /** The same report as an Excel workbook, named for its day. */
  async stockAgeingExport(values: unknown) {
    const { labels, rtl, ...query } = (values ?? {}) as Record<string, unknown>;
    const texts = parse(workbookTexts, { labels, rtl });
    const report = await this.stockAgeing(query);
    return {
      fileName: `stock-ageing-${report.asOf}.xlsx`,
      content: await ageingWorkbook(report, texts),
    };
  }

  async getReconciliation(): Promise<ReconciliationSettings> {
    const row = await this.db.getRepository("mhdInvSettings").findOne({ filterByTk: 1 });
    const parsed = reconciliationSettings.safeParse(row?.get("reconciliation") ?? {});
    return parsed.success ? parsed.data : { cost: null };
  }

  async saveReconciliation(values: unknown) {
    const input = parse(reconciliationSettings, values);
    if (input.cost) {
      validateCostSource(this.db, input.cost);
      const known = new Set((await this.listTypes()).map((t: Row) => String(t.code)));
      for (const code of Object.keys(input.cost.types)) {
        if (!known.has(code)) {
          throw new InventoryError("UNKNOWN_TRANSACTION_TYPE", `Unknown transaction type: ${code}`);
        }
      }
    }
    const value = { cost: input.cost ?? null };
    const repo = this.db.getRepository("mhdInvSettings");
    if (await repo.findOne({ filterByTk: 1 })) {
      await repo.update({ filterByTk: 1, values: { reconciliation: value } });
    } else {
      await repo.create({ values: { id: 1, reconciliation: value } });
    }
    return this.getReconciliation();
  }

  // ---- Configuration ---------------------------------------------------------

  async listProfiles() {
    const rows = await this.db.getRepository("mhdInvDocumentProfiles").find({ sort: ["id"] });
    return rows.map(plain);
  }

  async saveProfile(values: unknown) {
    const input = parse(profileInput, values);
    const type = await this.db
      .getRepository("mhdInvTransactionTypes")
      .findOne({ filter: { code: input.transactionType } });
    if (!type) {
      throw new InventoryError(
        "UNKNOWN_TRANSACTION_TYPE",
        `Unknown transaction type: ${input.transactionType}`,
      );
    }
    validateProfile(this.db, input, type.get("action") as Action);
    await this.returns.validate(input, type.get("action") as Action);
    const repo = this.db.getRepository("mhdInvDocumentProfiles");
    const row = await this.db.sequelize.transaction(async (transaction) => {
      // Waits for posts in progress on this collection, so their postings are counted.
      const existing = await this.db.getModel("mhdInvDocumentProfiles").findOne({
        where: { collectionName: input.collectionName },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      if (existing) await this.keepLockSemantics(existing, input.config, transaction);
      return existing
        ? (
            await repo.update({
              filterByTk: existing.get("id") as never,
              values: input,
              transaction,
            })
          )[0]
        : await repo.create({ values: input, transaction });
    });
    this.onProfilesChanged();
    return plain(row as never);
  }

  /**
   * Once a collection has postings, the fields that mark its documents as posted stay
   * as they are: the guards read them to keep those documents read-only.
   */
  private async keepLockSemantics(
    existing: Model,
    config: z.infer<typeof profileConfig>,
    transaction: Transaction,
  ) {
    const before = profileConfig.parse(existing.get("config"));
    const same =
      before.statusField === config.statusField &&
      before.linesField === config.linesField &&
      before.statuses.posted === config.statuses.posted &&
      before.statuses.cancelled === config.statuses.cancelled;
    if (same) return;
    const postings = await this.db
      .getRepository("mhdInvPostings")
      .count({ filter: { sourceCollection: String(existing.get("collectionName")) }, transaction });
    if (postings > 0) {
      throw new InventoryError(
        "PROFILE_IN_USE",
        "Documents of this collection are posted: the lines field, status field and posted and cancelled values cannot change.",
        409,
        { postings, change: true },
      );
    }
  }

  async deleteProfile(values: unknown) {
    const { collectionName } = parse(
      z.object({ collectionName: z.string().min(1) }).strict(),
      values,
    );
    await this.db.sequelize.transaction(async (transaction) => {
      // Waits for posts in progress on this collection, so their postings are counted.
      const existing = await this.db.getModel("mhdInvDocumentProfiles").findOne({
        where: { collectionName },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      if (!existing)
        throw new InventoryError("NO_PROFILE", `${collectionName} has no profile.`, 404);
      // Posted documents of the collection stay read-only only while its profile exists.
      const postings = await this.db
        .getRepository("mhdInvPostings")
        .count({ filter: { sourceCollection: collectionName }, transaction });
      if (postings > 0) {
        throw new InventoryError(
          "PROFILE_IN_USE",
          `${collectionName} has postings; disable its profile instead of deleting it.`,
          409,
          { postings },
        );
      }
      await existing.destroy({ transaction });
    });
    this.onProfilesChanged();
    return { deleted: collectionName };
  }

  async listTypes() {
    const rows = await this.db.getRepository("mhdInvTransactionTypes").find({ sort: ["code"] });
    return rows.map(plain);
  }

  async saveType(values: unknown) {
    const input = parse(typeInput, values);
    const repo = this.db.getRepository("mhdInvTransactionTypes");
    const existing = await repo.findOne({ filter: { code: input.code } });
    if (!existing) return plain(await repo.create({ values: { ...input, builtIn: false } }));
    if (existing.get("action") !== input.action) {
      const used = await this.db
        .getRepository("mhdInvPostings")
        .count({ filter: { transactionType: input.code } });
      if (existing.get("builtIn") || used > 0) {
        throw new InventoryError(
          "INVALID_INPUT",
          "The action of a built-in or used transaction type cannot change.",
        );
      }
    }
    const [row] = await repo.update({ filterByTk: existing.get("id") as never, values: input });
    return plain(row as never);
  }

  async getSettings() {
    const row = await this.db.getRepository("mhdInvSettings").findOne({ filterByTk: 1 });
    if (!row) return { lockedThrough: null, itemsCollection: null, warehousesCollection: null };
    // The report's settings have their own actions.
    const settings = plain(row);
    delete settings.reconciliation;
    delete settings.pages;
    return settings;
  }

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

  /** Whether anything was ever posted: a balance or a stock move. */
  private async hasStock() {
    for (const name of ["mhdInvBalances", "mhdInvMoves"]) {
      if ((await this.db.getModel(name).count()) > 0) return true;
    }
    return false;
  }

  async saveSettings(values: unknown) {
    const input = parse(settingsInput, values);
    if (input.lockedThrough) checkDate(input.lockedThrough, "Locked through");
    for (const name of [input.itemsCollection, input.warehousesCollection]) {
      if (name && !this.db.hasCollection(name)) {
        throw new InventoryError("INVALID_INPUT", `Unknown collection: ${name}`);
      }
    }
    const repo = this.db.getRepository("mhdInvSettings");
    const { confirmClear, ...given } = input;
    // A field left out keeps its saved value; only an explicit null clears it.
    const saved = (await this.getSettings()) as Record<string, unknown>;
    const values1 = {
      lockedThrough: (saved.lockedThrough as string | null) ?? null,
      itemsCollection: (saved.itemsCollection as string | null) ?? null,
      warehousesCollection: (saved.warehousesCollection as string | null) ?? null,
      ...Object.fromEntries(Object.entries(given).filter(([, v]) => v !== undefined)),
    };
    // Clearing them turns item and warehouse names back into keys on every stock
    // page, so with stock on the books it needs a second, explicit request.
    const cleared = (["itemsCollection", "warehousesCollection"] as const).filter(
      (f) => saved[f] && !values1[f],
    );
    if (cleared.length && !confirmClear && (await this.hasStock())) {
      throw new InventoryError(
        "CONFIRM_CLEAR",
        `Stock has moves: clearing ${cleared.join(" and ")} shows keys in place of names. Send confirmClear: true to clear.`,
        409,
        { fields: cleared },
      );
    }
    await checkReorderTargets(this.db, values1);
    if (await repo.findOne({ filterByTk: 1 }))
      await repo.update({ filterByTk: 1, values: values1 });
    else await repo.create({ values: { id: 1, ...values1 } });
    // The stock collections link to the item and warehouse collections set here.
    await syncCollections(this.db, values1);
    return this.getSettings();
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
    const settings = (await this.getSettings()) as {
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
    const settings = (await this.getSettings()) as {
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

  async listWarehouseRules() {
    const rows = await this.db.getRepository("mhdInvWarehouseRules").find({ sort: ["warehouse"] });
    return rows.map(plain);
  }

  async saveWarehouseRule(values: unknown) {
    const input = parse(ruleInput, values);
    const warehouse = String(input.warehouse);
    const repo = this.db.getRepository("mhdInvWarehouseRules");
    const existing = await repo.findOne({ filter: { warehouse } });
    if (existing) {
      await repo.update({
        filterByTk: existing.get("id") as never,
        values: { allowNegative: input.allowNegative },
      });
    } else {
      await repo.create({ values: { warehouse, allowNegative: input.allowNegative } });
    }
    return { warehouse, allowNegative: input.allowNegative };
  }
}

function toProfile(row: Row): Profile {
  return {
    collectionName: String(row.collectionName),
    title: String(row.title),
    transactionType: String(row.transactionType),
    config: profileConfig.parse(row.config),
    enabled: Boolean(row.enabled),
  };
}

/** The stock rules from the settings, read inside the posting transaction. */
export async function loadRules(db: Database, transaction: Transaction) {
  const settings = await db.getRepository("mhdInvSettings").findOne({ filterByTk: 1, transaction });
  const rules = await db.getRepository("mhdInvWarehouseRules").find({ transaction });
  const negative = new Set(
    rules
      .filter((r: Model) => r.get("allowNegative"))
      .map((r: Model) => String(r.get("warehouse"))),
  );
  const locked = settings?.get("lockedThrough");
  return {
    lockedThrough: locked ? String(locked).slice(0, 10) : null,
    warehouse: (warehouse: string) => ({ allowNegative: negative.has(warehouse) }),
  };
}
