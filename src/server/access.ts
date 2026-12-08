import { createUserProvider, parseJsonTemplate, type ACL } from "@nocobase/acl";
import type { Context } from "@nocobase/actions";
import type { Database, Filter, Transaction } from "@nocobase/database";
import { InventoryError } from "./engine";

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
