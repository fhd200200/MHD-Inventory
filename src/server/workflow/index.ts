import type PluginWorkflowServer from "@nocobase/plugin-workflow";
import type { InventoryService } from "../service";
import { PostDocumentInstruction, POST_INSTRUCTION } from "./instruction";
import { REORDER_TRIGGER, ReorderTrigger } from "./reorderTrigger";
import { EVENT_TRIGGER, InventoryEventTrigger } from "./trigger";

export { EVENT_TRIGGER, POST_INSTRUCTION, REORDER_TRIGGER };

/**
 * Adds the "Inventory event" and "Reorder level reached" triggers and the "Post document"
 * node to the workflow plugin.
 */
export function registerWorkflow(workflow: PluginWorkflowServer, service: InventoryService) {
  const trigger = new InventoryEventTrigger(workflow);
  workflow.registerTrigger(EVENT_TRIGGER, trigger);
  workflow.registerInstruction(
    POST_INSTRUCTION,
    new PostDocumentInstruction(workflow, () => service),
  );
  service.emit = (event, options) => trigger.emit(event, options);
  const reorder = new ReorderTrigger(workflow);
  workflow.registerTrigger(REORDER_TRIGGER, reorder);
  service.reorder = {
    wanted: () => reorder.wanted(),
    raise: (events, stack) =>
      void reorder.raise(events, stack).catch((error) => reorder.logFailure(null, error)),
  };
}
