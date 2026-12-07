import { createUserProvider, parseJsonTemplate } from "@nocobase/acl";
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
  const access = actor.ctx.can({
    roles: actor.roleNames,
    resource: collectionName,
    action: "view",
  }) as { params?: { filter?: Record<string, unknown> } } | null | undefined;
  const forbidden = () =>
    new InventoryError("FORBIDDEN", "The document does not exist or is outside your access.", 403);
  if (!access) throw forbidden();
  const raw = access.params?.filter;
  const filter =
    raw && Object.keys(raw).length > 0
      ? ((await parseJsonTemplate(raw, {
          state: actor.ctx.state,
          userProvider: createUserProvider({ db, currentUser: actor.ctx.state.currentUser }),
        })) as Filter)
      : undefined;
  const pk = db.getCollection(collectionName).model.primaryKeyAttribute;
  const found = await db.getRepository(collectionName).findOne({
    filterByTk: key,
    ...(filter ? { filter } : {}),
    fields: [pk],
    transaction,
  });
  if (!found) throw forbidden();
}
