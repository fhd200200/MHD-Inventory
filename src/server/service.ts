import type { Database, Filter, Model, Transaction } from "@nocobase/database";
import { z } from "zod";
import { type Actor, requireVisibleRecord } from "./access";
import { ACTIONS, checkDate, InventoryError, type Action } from "./engine";
import type { Ledger, PostingResult } from "./ledger";
import { loadDocument, profileConfig, validateProfile, type Profile } from "./profiles";

type Row = Record<string, unknown>;
const plain = (row: { toJSON: () => unknown }) => row.toJSON() as Row;

const docInput = z
  .object({
    collection: z.string().min(1),
    filterByTk: z.union([z.string().min(1), z.number()]),
    /** Overrides the profile's posting date field (cancel: the reversal date). */
    postingDate: z.string().nullish(),
    reason: z.string().max(2000).nullish(),
  })
  .strict();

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
    enabled: z.boolean().default(true),
  })
  .strict();

const settingsInput = z
  .object({
    lockedThrough: z.string().nullish(),
    itemsCollection: z.string().nullish(),
    warehousesCollection: z.string().nullish(),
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

/** Posting documents through their profiles, and the plugin's settings. */
export class InventoryService {
  constructor(
    private readonly db: Database,
    private readonly ledger: Ledger,
  ) {}

  // ---- Documents -------------------------------------------------------------

  /** Posts a document: checks, ledger moves, write-back and status, in one transaction. */
  post(actor: Actor, values: unknown): Promise<PostingResult> {
    const input = parse(docInput, values);
    return this.ledger.run(async (transaction) => {
      const { profile, action } = await this.profile(input.collection, transaction);
      await requireVisibleRecord(
        actor,
        this.db,
        profile.collectionName,
        input.filterByTk,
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
      const result = await this.ledger.postIn(transaction, {
        sourceCollection: profile.collectionName,
        sourceId: doc.key,
        transactionType: profile.transactionType,
        postingDate: input.postingDate ?? doc.postingDate ?? today(),
        documentDate: doc.documentDate,
        lines: doc.lines.map((l) => l.input),
        userId: actor.userId,
      });
      await this.writeBack(profile, action, doc, result, transaction);
      await this.setStatus(profile, doc.key, config.statuses.posted, actor, transaction);
      return result;
    });
  }

  /** Cancels a posted document with reversing moves. */
  cancel(actor: Actor, values: unknown): Promise<PostingResult> {
    const input = parse(docInput, values);
    return this.ledger.run(async (transaction) => {
      const { profile } = await this.profile(input.collection, transaction, { any: true });
      await requireVisibleRecord(
        actor,
        this.db,
        profile.collectionName,
        input.filterByTk,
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
      const result = await this.ledger.cancelIn(transaction, {
        sourceCollection: profile.collectionName,
        sourceId: doc.key,
        postingDate: input.postingDate ?? today(),
        reason: input.reason ?? null,
        userId: actor.userId,
      });
      await this.setStatus(profile, doc.key, config.statuses.cancelled, actor, transaction);
      return result;
    });
  }

  /** The moves a Post would write now, with their cost; nothing is written. */
  async preview(actor: Actor, values: unknown): Promise<PostingResult> {
    const input = parse(docInput, values);
    const transaction = await this.db.sequelize.transaction();
    try {
      const { profile } = await this.profile(input.collection, transaction);
      await requireVisibleRecord(
        actor,
        this.db,
        profile.collectionName,
        input.filterByTk,
        transaction,
      );
      const doc = await loadDocument(this.db, profile, input.filterByTk, transaction);
      return await this.ledger.preview({
        sourceCollection: profile.collectionName,
        sourceId: doc.key,
        transactionType: profile.transactionType,
        postingDate: input.postingDate ?? doc.postingDate ?? today(),
        lines: doc.lines.map((l) => l.input),
      });
    } finally {
      await transaction.rollback();
    }
  }

  private async profile(
    collection: string,
    transaction: Transaction,
    options: { any?: boolean } = {},
  ) {
    const row = await this.db
      .getRepository("mhdInvDocumentProfiles")
      .findOne({ filter: { collectionName: collection }, transaction });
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

  /** Writes each line's cost back to the line (issues), through the repository (hooks run). */
  private async writeBack(
    profile: Profile,
    action: Action,
    doc: Awaited<ReturnType<typeof loadDocument>>,
    result: PostingResult,
    transaction: Transaction,
  ) {
    const target = profile.config.writeBack;
    if (!target || (!target.unitCost && !target.value)) return;
    const repo = this.db.getRepository(doc.lineCollection);
    for (const line of doc.lines) {
      // A transfer writes two moves per line: the cost is the outgoing one.
      const move = result.moves.find(
        (m) => m.lineId === line.input.lineId && (action !== "transfer" || m.qty.startsWith("-")),
      );
      if (!move) continue;
      const values: Row = {};
      if (target.unitCost) values[target.unitCost] = move.unitCost;
      if (target.value) values[target.value] = move.value.replace(/^-/, "");
      await repo.update({ filterByTk: line.input.lineId as never, values, transaction });
    }
  }

  private async setStatus(
    profile: Profile,
    key: string,
    status: string,
    actor: Actor,
    transaction: Transaction,
  ) {
    // Through the repository, so "after record updated" workflows (cost control) run.
    await this.db.getRepository(profile.collectionName).update({
      filterByTk: key as never,
      values: { [profile.config.statusField]: status },
      context: { state: { currentUser: { id: actor.userId } } },
      transaction,
    });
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
    const repo = this.db.getRepository("mhdInvDocumentProfiles");
    const existing = await repo.findOne({ filter: { collectionName: input.collectionName } });
    const row = existing
      ? (await repo.update({ filterByTk: existing.get("id") as never, values: input }))[0]
      : await repo.create({ values: input });
    return plain(row as never);
  }

  async deleteProfile(values: unknown) {
    const { collectionName } = parse(
      z.object({ collectionName: z.string().min(1) }).strict(),
      values,
    );
    const count = await this.db
      .getRepository("mhdInvDocumentProfiles")
      .destroy({ filter: { collectionName } });
    if (!count) throw new InventoryError("NO_PROFILE", `${collectionName} has no profile.`, 404);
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
    return row
      ? plain(row)
      : { lockedThrough: null, itemsCollection: null, warehousesCollection: null };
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
    const values1 = {
      lockedThrough: null,
      itemsCollection: null,
      warehousesCollection: null,
      ...input,
    };
    if (await repo.findOne({ filterByTk: 1 }))
      await repo.update({ filterByTk: 1, values: values1 });
    else await repo.create({ values: { id: 1, ...values1 } });
    return this.getSettings();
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
