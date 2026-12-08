import type PluginWorkflowServer from "@nocobase/plugin-workflow";
import type { InventoryService } from "../service";
import { PostDocumentInstruction, POST_INSTRUCTION } from "./instruction";
import { EVENT_TRIGGER, InventoryEventTrigger } from "./trigger";

export { EVENT_TRIGGER, POST_INSTRUCTION };

/** Adds the "Inventory event" trigger and the "Post document" node to the workflow plugin. */
export function registerWorkflow(workflow: PluginWorkflowServer, service: InventoryService) {
  const trigger = new InventoryEventTrigger(workflow);
  workflow.registerTrigger(EVENT_TRIGGER, trigger);
  workflow.registerInstruction(
    POST_INSTRUCTION,
    new PostDocumentInstruction(workflow, () => service),
  );
  service.emit = (event, options) => trigger.emit(event, options);
}
