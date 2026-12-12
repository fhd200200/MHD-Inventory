import type { Database, Model, Transaction } from "@nocobase/database";
import { format, InventoryError, parse, QTY_SCALE, type Action } from "./engine";
import { fieldOf, lineCollectionOf, toBase, type LoadedDocument, type Profile } from "./profiles";

type Profiles = (transaction?: Transaction) => Promise<Array<Profile & { action: Action }>>;

/** What a return reverses: an issue returns a receipt (to the supplier), a receipt an issue (from a site). */
const RETURNS: Partial<Record<Action, Action>> = { issue: "receive", receive: "issue" };

const fail = (message: string) => new InventoryError("INVALID_INPUT", message);

/** The many-to-one field of a return's line that points to the line it returns. */
function linkOf(db: Database, profile: Profile) {
  const lineLink = profile.config.returnOf?.lineLink;
  if (!lineLink) return null;
  const lines = lineCollectionOf(db, profile).target;
  const field = fieldOf(db, lines, lineLink);
  if (field?.type !== "belongsTo" || !field.target || !field.foreignKey) return null;
  return { field: lineLink, foreignKey: field.foreignKey, target: field.target };
}

/** Line quantity in base units, as the line field holds it (0 when it is not a number). */
function baseQty(row: Model, profile: Profile): bigint {
  const { qty, factor } = profile.config.line;
  if (!qty || qty.startsWith("doc.")) return 0n;
  try {
    const factorField = factor && !factor.startsWith("doc.") ? factor : null;
    return toBase(
      parse(String(row.get(qty) ?? 0), QTY_SCALE),
      factorField ? row.get(factorField) : null,
    );
  } catch {
    return 0n;
  }
}

/**
 * Returns linked to the original document: the checks and the cost of each line when
 * one is posted, and the refusal to cancel a document whose lines were returned.
 */
export class Returns {
  constructor(
    private readonly db: Database,
    private readonly profiles: Profiles,
  ) {}

  /** Checks a profile's `returnOf` when it is saved: what it links to, and the actions. */
  async validate(profile: Profile, action: Action): Promise<void> {
    if (!profile.config.returnOf) return;
    const label = "Return against";
    const wanted = RETURNS[action];
    if (!wanted) throw fail(`${label}: only an issue or a receipt can be a return.`);
    const link = linkOf(this.db, profile);
    if (!link) {
      throw fail(
        `${label}: ${profile.config.returnOf.lineLink} must be a many-to-one field of the line.`,
      );
    }
    const original = (await this.profiles()).filter(
      (p) =>
        p.collectionName !== profile.collectionName &&
        lineCollectionOf(this.db, p)?.target === link.target,
    );
    if (original.length !== 1) {
      throw fail(`${label}: ${link.target} must be the lines of one other document profile.`);
    }
    if (original[0]?.action !== wanted) {
      throw fail(
        `${label}: a return ${action === "issue" ? "to the supplier returns a receipt" : "from a site returns an issue"}.`,
      );
    }
  }

  /** The profile whose lines a return profile links to. */
  private async originalOf(link: { target: string }, transaction?: Transaction) {
    const found = (await this.profiles(transaction)).find(
      (p) => lineCollectionOf(this.db, p)?.target === link.target,
    );
    if (!found) throw fail("The document profile of the returned lines no longer exists.");
    return found;
  }

  /**
   * Before a return is posted (or previewed): each line names a posted line of the same
   * item, takes at most what is left of it, and gets its unit cost (`returnCost`). With
   * `lock`, the original postings are locked, so two returns of the same document (or
   * a return and the original's cancel) wait for each other.
   */
  async prepare(
    profile: Profile,
    doc: LoadedDocument,
    transaction: Transaction,
    lock: boolean,
  ): Promise<void> {
    const link = linkOf(this.db, profile);
    if (!link) return;
    const original = await this.originalOf(link, transaction);
    const lines = doc.lines.filter((l) => l.stock);
    const ids = lines.map((line, index) => {
      const id = line.record.get(link.foreignKey);
      if (id === null || id === undefined || id === "") {
        throw new InventoryError(
          "RETURN_LINK_MISSING",
          `Line ${index + 1}: choose the line it returns.`,
          400,
          { line: index + 1 },
        );
      }
      return String(id);
    });
    if (ids.length === 0) return;

    const originalLines = lineCollectionOf(this.db, original) as {
      target: string;
      foreignKey: string;
    };
    const lineModel = this.db.getCollection(link.target).model;
    const linePk = lineModel.primaryKeyAttribute;
    const docOf = new Map<string, string>(
      (
        await lineModel.findAll({
          attributes: [linePk, originalLines.foreignKey],
          where: { [linePk]: [...new Set(ids)] },
          transaction,
        })
      ).map((r: Model) => [String(r.get(linePk)), String(r.get(originalLines.foreignKey))]),
    );
    const postings = await this.db.getModel("mhdInvPostings").findAll({
      attributes: ["id", "sourceId"],
      where: {
        sourceCollection: original.collectionName,
        sourceId: [...new Set(docOf.values())],
        kind: "post",
      },
      order: [["id", "ASC"]],
      transaction,
      ...(lock ? { lock: transaction.LOCK.UPDATE } : {}),
    });
    const postingIds = postings.map((p: Model) => String(p.get("id")));
    const cancelled = new Set(
      (
        await this.db.getModel("mhdInvPostings").findAll({
          attributes: ["cancelsId"],
          where: { kind: "cancel", cancelsId: postingIds },
          transaction,
        })
      ).map((r: Model) => String(r.get("cancelsId"))),
    );
    const live = postingIds.filter((id) => !cancelled.has(id));
    const moves = new Map<string, Model>(
      (
        await this.db.getModel("mhdInvMoves").findAll({
          where: { postingId: live, sourceLineId: [...new Set(ids)], reversalOfId: null },
          transaction,
        })
      ).map((m: Model) => [String(m.get("sourceLineId")), m]),
    );
    const before = await this.returned(
      link.target,
      [...new Set(ids)],
      doc.key,
      profile,
      transaction,
      lock,
    );

    lines.forEach((line, index) => {
      const label = `Line ${index + 1}`;
      const id = ids[index] ?? "";
      const move = moves.get(id);
      if (!move) {
        throw new InventoryError(
          "RETURN_NOT_POSTED",
          `${label}: the line it returns is not posted (or was cancelled).`,
          409,
          { line: index + 1 },
        );
      }
      if (String(move.get("item")) !== String(line.input.item)) {
        throw new InventoryError(
          "RETURN_ITEM_MISMATCH",
          `${label}: the item is not the one of the line it returns.`,
          400,
          { line: index + 1 },
        );
      }
      const moved = parse(String(move.get("qty")), QTY_SCALE);
      const left = (moved < 0n ? -moved : moved) - (before.get(id) ?? 0n);
      let qty = 0n;
      try {
        qty = parse(line.input.qty as string | number, QTY_SCALE);
      } catch {
        // The engine refuses a quantity that is not a number.
      }
      if (qty > left) {
        throw new InventoryError(
          "RETURN_QTY_EXCEEDED",
          `${label}: at most ${format(left > 0n ? left : 0n, QTY_SCALE)} is left to return of that line.`,
          409,
          { line: index + 1, left: format(left > 0n ? left : 0n, QTY_SCALE) },
        );
      }
      // Lines of this document returning the same line share what is left.
      before.set(id, (before.get(id) ?? 0n) + qty);
      line.input.returnCost = String(move.get("unitCost"));
    });
  }

  /**
   * What posted returns took from each line, in base units: the lines of every return
   * profile linking to these lines, in documents posted, other than `exceptKey`'s.
   */
  private async returned(
    target: string,
    ids: string[],
    exceptKey: string,
    self: Profile,
    transaction: Transaction,
    lock: boolean,
  ): Promise<Map<string, bigint>> {
    const result = new Map<string, bigint>();
    for (const profile of await this.profiles(transaction)) {
      const link = linkOf(this.db, profile);
      if (!link || link.target !== target) continue;
      const lines = lineCollectionOf(this.db, profile) as {
        target: string;
        foreignKey: string;
        sourceKey?: string;
      };
      // A locking read sees what committed while this one waited (MySQL's snapshot would not).
      const read = lock ? { lock: transaction.LOCK.SHARE } : {};
      const rows = await this.db.getModel(lines.target).findAll({
        where: { [link.foreignKey]: ids },
        transaction,
        ...read,
      });
      if (rows.length === 0) continue;
      const docModel = this.db.getCollection(profile.collectionName).model;
      const docKey = lines.sourceKey ?? docModel.primaryKeyAttribute;
      const posted = new Set(
        (
          await docModel.findAll({
            attributes: [docKey],
            where: {
              [docKey]: [...new Set(rows.map((r: Model) => r.get(lines.foreignKey)))] as never,
              [profile.config.statusField]: profile.config.statuses.posted,
            },
            transaction,
            ...read,
          })
        ).map((d: Model) => String(d.get(docKey))),
      );
      for (const row of rows) {
        const key = String(row.get(lines.foreignKey));
        if (!posted.has(key)) continue;
        if (profile.collectionName === self.collectionName && key === exceptKey) continue;
        const id = String(row.get(link.foreignKey));
        result.set(id, (result.get(id) ?? 0n) + baseQty(row, profile));
      }
    }
    return result;
  }

  /**
   * Before a document is cancelled: refused while a posted return takes from its lines
   * (as ERPNext), so the returns are cancelled first. The caller holds the lock on the
   * document's posting.
   */
  async checkCancel(profile: Profile, doc: LoadedDocument, transaction: Transaction) {
    const target = lineCollectionOf(this.db, profile)?.target;
    const ids = doc.lines.map((l) => l.input.lineId);
    if (!target || ids.length === 0) return;
    const returned = await this.returned(
      target,
      ids,
      "",
      { ...profile, collectionName: "" },
      transaction,
      true,
    );
    if ([...returned.values()].some((q) => q > 0n)) {
      throw new InventoryError(
        "HAS_RETURNS",
        "Posted returns take from this document's lines: cancel them first.",
        409,
      );
    }
  }
}
