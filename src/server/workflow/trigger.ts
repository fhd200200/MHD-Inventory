import type { Transactionable } from "@nocobase/database";
import { EXECUTION_STATUS, Trigger } from "@nocobase/plugin-workflow";
import type PluginWorkflowServer from "@nocobase/plugin-workflow";
import type { Transaction } from "sequelize";
import { z } from "zod";
import { InventoryError } from "../engine";
import { issues } from "./instruction";
import type { EmitOptions, InventoryEvent } from "../events";

/** The trigger's type, as stored on workflows. */
export const EVENT_TRIGGER = "mhd-inventory-event";

type WorkflowModel = Parameters<PluginWorkflowServer["trigger"]>[0];

const configSchema = z.object({
  /** Which events start the workflow: "post", "cancel" or both. */
  kinds: z.array(z.enum(["post", "cancel"])).min(1),
  /** Only documents of these collections; empty: all. */
  collections: z.array(z.string()).nullish(),
  /** Only these transaction types; empty: all. */
  transactionTypes: z.array(z.string()).nullish(),
  /** Only types that affect cost. */
  affectsCostOnly: z.boolean().nullish(),
});
type Config = z.infer<typeof configSchema>;

export function matches(config: unknown, event: InventoryEvent): boolean {
  const parsed = configSchema.safeParse(config);
  if (!parsed.success) return false;
  const c: Config = parsed.data;
  if (!c.kinds.includes(event.kind)) return false;
  if (c.collections?.length && !c.collections.includes(event.sourceCollection)) return false;
  if (c.transactionTypes?.length && !c.transactionTypes.includes(event.transactionType)) {
    return false;
  }
  if (c.affectsCostOnly && !event.affectsCost) return false;
  return true;
}

/**
 * "Inventory event": runs workflows when a document is posted or cancelled.
 *
 * A synchronous workflow runs inside the posting's transaction: what it writes (cost
 * entries) commits with the stock moves, and if it fails the posting is undone, so
 * stock and cost never disagree. An asynchronous one runs after the commit.
 */
export class InventoryEventTrigger extends Trigger {
  /** Checks what is set: a new workflow is saved before its trigger is configured. */
  override validateConfig(config: Record<string, unknown>): Record<string, string> | null {
    return issues(configSchema.partial().safeParse(config));
  }

  override validateContext(values: unknown): Record<string, string> | null {
    const v = values as Partial<InventoryEvent> | null;
    if (!v || (v.kind !== "post" && v.kind !== "cancel")) return { kind: "post or cancel" };
    if (!Array.isArray(v.moves)) return { moves: "A list of moves is required" };
    return null;
  }

  /** Runs the workflow by hand (the workflow editor's "Execute"), with a sample event. */
  override execute(workflow: WorkflowModel, values: unknown, options: Transactionable) {
    return this.workflow.trigger(workflow, values as object, options as never);
  }

  /** Raises an event inside the posting's transaction. */
  async emit(event: InventoryEvent, { transaction, stack = [] }: EmitOptions): Promise<void> {
    const plugin = this.workflow;
    const workflows = [...plugin.enabledCache.values()]
      .filter((w) => w.type === EVENT_TRIGGER && matches(w.config, event))
      .sort((a, b) => Number(a.id) - Number(b.id));
    // Asynchronous workflows start once the outermost transaction has committed.
    let root: Transaction = transaction;
    while ((root as unknown as { parent?: Transaction }).parent) {
      root = (root as unknown as { parent: Transaction }).parent;
    }
    for (const workflow of workflows) {
      if (await this.looping(workflow, stack)) continue;
      if (!plugin.isWorkflowSync(workflow)) {
        root.afterCommit(() => {
          void plugin.trigger(workflow, event, { stack } as never);
        });
        continue;
      }
      const processor = await plugin.trigger(workflow, event, { transaction, stack } as never);
      const execution = processor ? processor.execution : null;
      // Only a finished, successful run may commit with the posting: a run that waits
      // (a pending node) would leave the posting without what comes after the wait.
      if (!execution || execution.status !== EXECUTION_STATUS.RESOLVED) {
        const job = processor?.lastSavedJob as { result?: { message?: unknown } } | undefined;
        const reason = typeof job?.result?.message === "string" ? job.result.message : null;
        throw new InventoryError(
          "WORKFLOW_FAILED",
          `The workflow "${workflow.title}" failed, so nothing was posted.`,
          422,
          {
            workflowId: workflow.id,
            title: workflow.title,
            executionId: execution?.id ?? null,
            reason,
          },
        );
      }
    }
  }

  /** A workflow that already ran in this chain (a Post node posting again) is skipped. */
  private async looping(workflow: WorkflowModel, stack: Array<string | number>) {
    if (!stack.length) return false;
    const runs = await (
      workflow as unknown as { countExecutions: (o: object) => Promise<number> }
    ).countExecutions({ where: { id: stack } });
    return runs >= (workflow.options?.stackLimit || 1);
  }
}
