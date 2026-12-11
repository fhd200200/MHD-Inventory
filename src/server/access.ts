import { createUserProvider, parseJsonTemplate, type ACL } from "@nocobase/acl";
import type { Context } from "@nocobase/actions";
import type { Database, Filter, Transaction } from "@nocobase/database";
import { InventoryError } from "./engine";
import { mayViewStock, STOCK_BALANCES } from "./stockViews";

/** The signed-in user calling an action. */
export interface Actor {
  userId: string;
  roleNames: string[];
  ctx: Context;
}

export function actorOf(ctx: Context): Actor {
  const user = ctx.state.currentUser as { id?: unknown } | undefined;
  if (!user || (typeof user.id !== "number" && typeof user.id !== "string")) {
    throw new InventoryError("FORBIDDEN", "Sign in to use inventory.", 401);
  }
  return { userId: String(user.id), roleNames: (ctx.state.currentRoles as string[]) ?? [], ctx };
}

/**
 * The actor's data scope on a collection for an action: `null` when the action is not
 * allowed, `undefined` when it is allowed on every record, or the scope's filter.
 */
export async function scopeOf(
  actor: Actor,
  db: Database,
  collectionName: string,
  action: string,
): Promise<Filter | null | undefined> {
  const access = actor.ctx.can({
    roles: actor.roleNames,
    resource: collectionName,
    action,
  }) as { params?: { filter?: Record<string, unknown> } } | null | undefined;
  if (!access) return null;
  const raw = access.params?.filter;
  if (!raw || Object.keys(raw).length === 0) return undefined;
  return (await parseJsonTemplate(raw, {
    state: actor.ctx.state,
    userProvider: createUserProvider({ db, currentUser: actor.ctx.state.currentUser }),
  })) as Filter;
}

/**
 * Throws unless the actor may view this record under their roles and data scope:
 * posting a document needs the right to see it, whatever the posting permission.
 */
export async function requireVisibleRecord(
  actor: Actor,
  db: Database,
  collectionName: string,
  key: string | number,
  transaction: Transaction,
): Promise<void> {
  const forbidden = () =>
    new InventoryError("FORBIDDEN", "The document does not exist or is outside your access.", 403);
  const filter = await scopeOf(actor, db, collectionName, "view");
  if (filter === null) throw forbidden();
  const pk = db.getCollection(collectionName).model.primaryKeyAttribute;
  const found = await db.getRepository(collectionName).findOne({
    filterByTk: key,
    ...(filter ? { filter } : {}),
    fields: [pk],
    transaction,
  });
  if (!found) throw forbidden();
}

/** The per-collection permissions, set in Data sources permissions like Add new or Edit. */
export const DOCUMENT_ACTIONS = { post: "mhdInvPost", cancel: "mhdInvCancel" } as const;

export type DocumentOperation = keyof typeof DOCUMENT_ACTIONS;

/**
 * The documents of a collection the actor may post (or cancel): `null` for none,
 * `undefined` for all, or the data scope's filter. The plugin-wide permission of earlier
 * versions (`legacyAction` on the plugin's resource) allows all.
 */
export async function operationScope(
  actor: Actor,
  db: Database,
  collectionName: string,
  operation: DocumentOperation,
  resource: string,
  legacyAction: string = operation,
): Promise<Filter | null | undefined> {
  if (actor.ctx.can({ roles: actor.roleNames, resource, action: legacyAction })) return undefined;
  return scopeOf(actor, db, collectionName, DOCUMENT_ACTIONS[operation]);
}

/**
 * Throws unless the actor may post (or cancel) this document: by the collection's
 * permission, within its data scope, or by the plugin-wide permission of earlier
 * versions (`pm.mhd-inventory.post`/`.cancel`), which covers every collection: its
 * `legacyAction` on the plugin's resource (the operation, or `preview`, which both had).
 */
export async function requireDocumentAction(
  actor: Actor,
  db: Database,
  collectionName: string,
  key: string | number,
  operation: DocumentOperation,
  resource: string,
  transaction: Transaction,
  legacyAction: string = operation,
): Promise<void> {
  const filter = await operationScope(actor, db, collectionName, operation, resource, legacyAction);
  if (filter === undefined) return;
  const verb = operation === "post" ? "post" : "cancel the posting of";
  const forbidden = () =>
    new InventoryError(
      "FORBIDDEN",
      `You may not ${verb} this document. Ask an administrator for the permission in the collection's permissions.`,
      403,
      { collection: collectionName, action: DOCUMENT_ACTIONS[operation] },
    );
  if (filter === null) throw forbidden();
  const pk = db.getCollection(collectionName).model.primaryKeyAttribute;
  const found = await db
    .getRepository(collectionName)
    .findOne({ filterByTk: key, filter, fields: [pk], transaction });
  if (!found) throw forbidden();
}

/**
 * Throws unless the actor may read the stock of this collection's document lines: by
 * the permission to read stock (or View on the Stock balances collection), or by Post
 * to stock on the collection. A saved document
 * (`key`) must be in that permission's data scope; a form's values cannot be checked
 * against a scope, so with a scoped permission only saved documents can be read.
 */
export async function requireLineStock(
  actor: Actor,
  db: Database,
  collectionName: string,
  key: string | number | undefined,
  resource: string,
  transaction: Transaction,
): Promise<void> {
  const can = (r: string, action: string) =>
    actor.ctx.can({ roles: actor.roleNames, resource: r, action });
  if (can(resource, "available") || mayViewStock(can(STOCK_BALANCES, "view"))) return;
  if (key !== undefined) {
    return requireDocumentAction(actor, db, collectionName, key, "post", resource, transaction);
  }
  const filter = await scopeOf(actor, db, collectionName, DOCUMENT_ACTIONS.post);
  if (filter === undefined) return;
  throw new InventoryError(
    "FORBIDDEN",
    filter === null
      ? "You may not read stock."
      : "Your permission to post covers some documents only: save the document to see the stock available to its lines.",
    403,
  );
}

/**
 * A user acting outside a request (a workflow node), with all of their roles: what
 * they may do is what they could do by switching to any role they have.
 */
export async function actorForUser(
  db: Database,
  acl: ACL,
  userId: string | number,
  transaction?: Transaction,
): Promise<Actor> {
  const user = await db
    .getRepository("users")
    .findOne({ filterByTk: userId, appends: ["roles"], transaction });
  if (!user) throw new InventoryError("FORBIDDEN", `User ${userId} does not exist.`, 403);
  const roles = (user.get("roles") as Array<{ get: (k: string) => unknown }> | undefined) ?? [];
  const roleNames = roles.map((r) => String(r.get("name")));
  const ctx = {
    state: { currentUser: user, currentRoles: roleNames },
    can: (options: { resource: string; action: string }) =>
      acl.can({ roles: roleNames, ...options }) ?? null,
  };
  return { userId: String(user.get("id")), roleNames, ctx: ctx as unknown as Context };
}
