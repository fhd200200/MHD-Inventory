import type { Transactionable } from "@nocobase/database";
import { Trigger } from "@nocobase/plugin-workflow";
import type PluginWorkflowServer from "@nocobase/plugin-workflow";
import { z } from "zod";
import type { ReorderEvent } from "../reorder";
import { issues } from "./instruction";

/** The trigger's type, as stored on workflows. */
export const REORDER_TRIGGER = "mhd-inventory-reorder";

type WorkflowModel = Parameters<PluginWorkflowServer["trigger"]>[0];

const configSchema = z.object({
  /** Only these warehouses (their keys); empty: all. */
  warehouses: z.array(z.string()).nullish(),
});

export function reorderMatches(config: unknown, event: ReorderEvent): boolean {
  const parsed = configSchema.safeParse(config ?? {});
  if (!parsed.success) return false;
  const { warehouses } = parsed.data;
  return !warehouses?.length || warehouses.map(String).includes(event.warehouse);
}

/**
 * "Reorder level reached": runs a workflow for each item a posting took below its
 * reorder level in a warehouse, after the posting is saved. One run per item and
 * warehouse; staying below raises nothing more until the stock goes back up.
 */
export class ReorderTrigger extends Trigger {
  override validateConfig(config: Record<string, unknown>): Record<string, string> | null {
    return issues(configSchema.partial().safeParse(config));
  }

  override validateContext(values: unknown): Record<string, string> | null {
    const v = values as Partial<ReorderEvent> | null;
    if (!v?.item || !v.warehouse) return { item: "An item and a warehouse are required" };
    return null;
  }

  /** Runs the workflow by hand (the workflow editor's "Execute"), with a sample event. */
  override execute(workflow: WorkflowModel, values: unknown, options: Transactionable) {
    return this.workflow.trigger(workflow, values as object, options as never);
  }

  /** Whether any enabled workflow listens: otherwise postings read nothing for it. */
  wanted(): boolean {
    return [...this.workflow.enabledCache.values()].some((w) => w.type === REORDER_TRIGGER);
  }

  /** Starts the matching workflows, once per event (the posting has committed). */
  raise(events: ReorderEvent[]): void {
    const workflows = [...this.workflow.enabledCache.values()]
      .filter((w) => w.type === REORDER_TRIGGER)
      .sort((a, b) => Number(a.id) - Number(b.id));
    for (const event of events) {
      for (const workflow of workflows) {
        if (!reorderMatches(workflow.config, event)) continue;
        void this.workflow.trigger(workflow, event as never);
      }
    }
  }
}
