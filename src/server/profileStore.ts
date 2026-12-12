import type { Database, Model, Transaction } from "@nocobase/database";
import { z } from "zod";
import { ACTIONS, InventoryError, type Action } from "./engine";
import { parse, plain } from "./input";
import { profileConfig, validateProfile } from "./profiles";
import type { Returns } from "./returns";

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

/** Document profiles and transaction types: listed, saved and deleted from the settings. */
export class ProfileStore {
  constructor(
    private readonly db: Database,
    private readonly returns: Returns,
    /** Called after a profile is saved or deleted (the lock guards reload). */
    private readonly changed: () => void,
  ) {}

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
    this.changed();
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
    this.changed();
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
}
