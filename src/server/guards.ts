import { Op, type Database, type Model, type Transaction } from "@nocobase/database";
import { InventoryError } from "./engine";
import { profileConfig } from "./profiles";

/** Write option that marks the plugin's own writes (status and cost write-back). */
export const OWN_WRITE = "mhdInventoryWrite";

interface WriteOptions {
  transaction?: Transaction;
  [OWN_WRITE]?: boolean;
  model?: { name: string; findAll: (options: object) => Promise<Model[]> };
  where?: object;
  attributes?: Record<string, unknown>;
}

interface DocumentWatch {
  statusField: string;
  /** The status a new document starts in when it is given none. */
  draft: string;
  /** Statuses only posting sets, after which the document is read-only. */
  locked: Set<string>;
}

interface LinesWatch {
  document: string;
  foreignKey: string;
  /** The document field the lines' foreign key holds (its primary key unless set). */
  sourceKey: string;
}

type Listener = (...args: never[]) => Promise<void>;

const TTL_MS = 30_000;

/**
 * Posted and cancelled documents are read-only, and so are their lines: their moves
 * are in the ledger. Only posting may set those statuses. Checked in database hooks,
 * so the UI, the REST API, imports and workflows are all covered; the plugin's own
 * writes carry `OWN_WRITE`.
 */
export class DocumentGuards {
  private documents = new Map<string, DocumentWatch>();
  /** Per line collection: every profile whose lines are in it. */
  private lines = new Map<string, LinesWatch[]>();
  private loadedAt = 0;
  private loading: Promise<void> | null = null;
  private readonly listeners: Array<[string, Listener]>;
  private active = false;

  constructor(private readonly db: Database) {
    this.listeners = [
      ["beforeSave", (i: Model, o: WriteOptions) => this.checkInstance(i, o, "save")],
      ["beforeDestroy", (i: Model, o: WriteOptions) => this.checkInstance(i, o, "destroy")],
      [
        "beforeBulkCreate",
        async (instances: Model[], o: WriteOptions) => {
          for (const instance of instances) await this.checkInstance(instance, o, "save");
        },
      ],
      ["beforeBulkUpdate", (o: WriteOptions) => this.checkBulk(o, "update")],
      ["beforeBulkDestroy", (o: WriteOptions) => this.checkBulk(o, "destroy")],
    ] as Array<[string, Listener]>;
  }

  start(): void {
    if (this.active) return;
    for (const [event, listener] of this.listeners) this.db.on(event, listener as never);
    this.active = true;
  }

  stop(): void {
    if (!this.active) return;
    for (const [event, listener] of this.listeners) this.db.off(event, listener as never);
    this.active = false;
  }

  /** Forget the cached profiles (after a profile is saved or deleted). */
  invalidate(): void {
    this.loadedAt = 0;
  }

  /** Every profile counts, enabled or not: posted documents stay posted. */
  private async refresh(transaction?: Transaction): Promise<void> {
    if (Date.now() - this.loadedAt <= TTL_MS) return;
    if (!this.loading) {
      this.loading = (async () => {
        const rows = await this.db.getModel("mhdInvDocumentProfiles").findAll({
          ...(transaction ? { transaction } : {}),
        });
        const documents = new Map<string, DocumentWatch>();
        const lines = new Map<string, LinesWatch[]>();
        for (const row of rows) {
          const name = String(row.get("collectionName"));
          const parsed = profileConfig.safeParse(row.get("config"));
          if (!parsed.success || !this.db.hasCollection(name)) continue;
          const config = parsed.data;
          documents.set(name, {
            statusField: config.statusField,
            draft: config.statuses.draft,
            locked: new Set([config.statuses.posted, config.statuses.cancelled]),
          });
          const field = this.db.getCollection(name).getField(config.linesField)?.options as
            { type?: string; target?: string; foreignKey?: string; sourceKey?: string } | undefined;
          if (field?.type === "hasMany" && field.target && field.foreignKey) {
            const watches = lines.get(field.target) ?? [];
            lines.set(field.target, watches);
            watches.push({
              document: name,
              foreignKey: field.foreignKey,
              sourceKey: field.sourceKey ?? this.db.getCollection(name).model.primaryKeyAttribute,
            });
          }
        }
        this.documents = documents;
        this.lines = lines;
        this.loadedAt = Date.now();
      })().finally(() => {
        this.loading = null;
      });
    }
    await this.loading;
  }

  private nameOf(model: unknown): string {
    const m = model as { collection?: { name: string }; name: string };
    return m.collection?.name ?? m.name;
  }

  private async checkInstance(instance: Model, options: WriteOptions, kind: "save" | "destroy") {
    const name = this.nameOf(instance.constructor);
    if (name.startsWith("mhdInv") || options[OWN_WRITE]) return;
    await this.refresh(options.transaction);
    const doc = this.documents.get(name);
    if (doc) await this.checkDocument(name, doc, instance, options, kind);
    // A collection can be a document and also the lines of another profile.
    const lineWatches = this.lines.get(name) ?? [];
    // A save that changes nothing, as when a line of another document links to a posted
    // line (a landed cost to its receipt line) and the association is saved with it.
    if (kind === "save" && !instance.isNewRecord && instance.changed() === false) return;
    for (const lines of lineWatches) {
      const parents = new Set<unknown>([instance.get(lines.foreignKey)]);
      if (!instance.isNewRecord) parents.add(instance.previous(lines.foreignKey));
      await this.checkParents(lines, [...parents], options.transaction);
    }
  }

  private async checkDocument(
    name: string,
    doc: DocumentWatch,
    instance: Model,
    options: WriteOptions,
    kind: "save" | "destroy",
  ) {
    const next = instance.get(doc.statusField);
    if (instance.isNewRecord) {
      // A new document given no status is a draft (the document pages leave it out),
      // whatever default the status field has: Sequelize sets defaults without marking
      // them changed.
      if (
        !instance.changed(doc.statusField) ||
        next === null ||
        next === undefined ||
        next === ""
      ) {
        instance.set(doc.statusField, doc.draft);
        return;
      }
      if (doc.locked.has(String(next))) throw statusError();
      return;
    }
    if (kind === "save" && instance.changed() === false) return;
    // The stored status, read with a row lock: a Post running now finishes first.
    const model = this.db.getCollection(name).model;
    const pk = model.primaryKeyAttribute;
    const current = await model.findOne({
      where: { [pk]: instance.get(pk) },
      attributes: [pk, doc.statusField],
      ...(options.transaction
        ? { transaction: options.transaction, lock: options.transaction.LOCK.UPDATE }
        : {}),
    });
    if (current && doc.locked.has(String(current.get(doc.statusField)))) throw lockedError();
    if (kind === "save" && instance.changed(doc.statusField) && doc.locked.has(String(next))) {
      throw statusError();
    }
  }

  /** Refuses the write when any of these documents is posted or cancelled. */
  private async checkParents(lines: LinesWatch, keys: unknown[], transaction?: Transaction) {
    const wanted = keys.filter((k) => k !== null && k !== undefined);
    if (wanted.length === 0) return;
    const doc = this.documents.get(lines.document);
    if (!doc) return;
    const model = this.db.getCollection(lines.document).model;
    const key = lines.sourceKey;
    const rows = await model.findAll({
      where: { [key]: { [Op.in]: wanted } },
      attributes: [key, doc.statusField],
      ...(transaction ? { transaction, lock: transaction.LOCK.SHARE } : {}),
    });
    if (rows.some((row) => doc.locked.has(String(row.get(doc.statusField))))) throw lockedError();
  }

  private async checkBulk(options: WriteOptions, kind: "update" | "destroy") {
    if (!options.model || options[OWN_WRITE]) return;
    const name = this.nameOf(options.model);
    if (name.startsWith("mhdInv")) return;
    await this.refresh(options.transaction);
    const doc = this.documents.get(name);
    const watches = this.lines.get(name) ?? [];
    if (!doc && watches.length === 0) return;
    const rows = await options.model.findAll({
      where: options.where,
      ...(options.transaction
        ? { transaction: options.transaction, lock: options.transaction.LOCK.UPDATE }
        : {}),
    });
    if (doc) {
      if (rows.some((row) => doc.locked.has(String(row.get(doc.statusField))))) throw lockedError();
      const next = options.attributes?.[doc.statusField];
      if (kind === "update" && next !== undefined && doc.locked.has(String(next))) {
        throw statusError();
      }
    }
    for (const lines of watches) {
      const keys = rows.map((row) => row.get(lines.foreignKey));
      const moved = options.attributes?.[lines.foreignKey];
      if (moved !== undefined) keys.push(moved);
      await this.checkParents(lines, keys, options.transaction);
    }
  }
}

function lockedError() {
  return new InventoryError(
    "DOCUMENT_POSTED",
    "This document is posted (or cancelled) and cannot be changed. Cancel it to reverse its stock moves.",
    409,
  );
}

function statusError() {
  return new InventoryError("STATUS_PROTECTED", "Only Post and Cancel can set this status.", 409);
}
