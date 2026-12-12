import { createHash } from "node:crypto";
import { type Database, type Filter, type Model, Op, type Transaction } from "@nocobase/database";
import { z } from "zod";
import {
  type Actor,
  type DocumentOperation,
  operationScope,
  requireDocumentAction,
  requireVisibleRecord,
  scopeOf,
} from "./access";
import { StockAgeingReport } from "./ageing";
import { Availability } from "./availability";
import { postCost } from "./costPosting";
import { checkDate, InventoryError, type Action, type LineInput } from "./engine";
import { eventOf, type EventSink } from "./events";
import { ItemsFetcher } from "./getItems";
import { OWN_WRITE } from "./guards";
import { parse, plain, today, type Row } from "./input";
import { InventoryPages } from "./inventoryPages";
import { spreadCharges } from "./landedCost";
import type { Ledger, MoveResult, PostingResult } from "./ledger";
import { MovementSummarizer } from "./movements";
import { ProfileStore } from "./profileStore";
import { allProfiles, loadDocument, profileOf, toProfile, type Profile } from "./profiles";
import { reconcileInput, Reconciler } from "./reconcile";
import { lockReorderLevels, reorderCrossings, type ReorderEvent } from "./reorder";
import { ageingWorkbook, consistencyWorkbook, movementWorkbook, workbookTexts } from "./reportXlsx";
import { Returns } from "./returns";
import { fallbackScale, sameValue, scaleOf, writeBackValues } from "./rewrite";
import { RESOURCE } from "./schema";
import { SettingsStore } from "./settings";
import { StockQueries } from "./stockQueries";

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

/** The most documents `allowedDocuments` checks at once: a page of a table. */
export const ALLOWED_KEYS_LIMIT = 200;
/** The most documents one run of "Rewrite after-posting values" goes through. */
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

/** A Post or Cancel inside a transaction that is already open (a workflow's). */
export interface RunOptions {
  transaction?: Transaction;
  /** Executions of the workflows that led here, passed on to the event. */
  stack?: Array<string | number>;
}

/**
 * Posting documents through their profiles, and the actions of the document pages. The
 * settings, profiles, pages and stock queries have their own classes, reached from here.
 */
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
  readonly settings: SettingsStore;
  readonly profiles: ProfileStore;
  readonly pages: InventoryPages;
  readonly queries: StockQueries;
  readonly availability: Availability;

  constructor(
    private readonly db: Database,
    private readonly ledger: Ledger,
  ) {
    this.returns = new Returns(db, (transaction) => allProfiles(db, transaction));
    this.settings = new SettingsStore(db);
    this.profiles = new ProfileStore(db, this.returns, () => this.onProfilesChanged());
    this.pages = new InventoryPages(db, this.settings);
    this.queries = new StockQueries(db, this.settings);
    this.availability = new Availability(db);
  }

  // ---- Documents -------------------------------------------------------------

  /** Posts a document: checks, ledger moves, write-back and status, in one transaction. */
  post(actor: Actor, values: unknown, options: RunOptions = {}): Promise<PostingResult> {
    const input = parse(docInput, values);
    return this.within(options, async (transaction) => {
      const { profile, action } = await profileOf(this.db, input.collection, transaction);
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
      await postCost(
        this.db,
        (await this.settings.getReconciliation()).cost,
        result,
        { sourceCollection: profile.collectionName, sourceId: doc.key, postingDate },
        transaction,
      );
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
      const { profile } = await profileOf(this.db, input.collection, transaction, { any: true });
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
      await postCost(
        this.db,
        (await this.settings.getReconciliation()).cost,
        result,
        { sourceCollection: profile.collectionName, sourceId: doc.key, postingDate },
        transaction,
      );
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
      const { profile, action } = await profileOf(this.db, input.collection, transaction);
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
      const labels = await this.queries.labels(result.moves as unknown as Row[]);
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
      const { profile } = await profileOf(this.db, input.collection, transaction, { any: true });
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
    const { profile, action } = await profileOf(this.db, collection, transaction, { any: true });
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

  // ---- Reconciliation --------------------------------------------------------

  /** The reconciliation report up to a date: stock against itself, and against cost. */
  async reconcile(actor: Actor, values: unknown) {
    const input = parse(reconcileInput, values);
    const reconciler = new Reconciler(this.db, (rows) => this.queries.labels(rows));
    return reconciler.run(actor, input, await this.settings.getReconciliation(), today());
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
    return new MovementSummarizer(this.db, (rows) => this.queries.labels(rows)).run(values);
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
      (rows) => this.queries.labels(rows),
      async () =>
        new Set(
          (await allProfiles(this.db))
            .filter((p) => p.config.returnOf)
            .map((p) => p.collectionName),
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
}
