import { Instruction, JOB_STATUS, type Processor } from "@nocobase/plugin-workflow";
import type PluginWorkflowServer from "@nocobase/plugin-workflow";
import { z } from "zod";
import { actorForUser } from "../access";
import { InventoryError } from "../engine";
import { RESOURCE } from "../schema";
import type { InventoryService } from "../service";

/** The node's type, as stored on workflow nodes. */
export const POST_INSTRUCTION = "mhd-inventory-post";

const configSchema = z.object({
  /** Post, or cancel a posted document. */
  operation: z.enum(["post", "cancel"]),
  collection: z.string().min(1),
  /** The document's key; usually a variable. */
  recordId: z.union([z.string().min(1), z.number()]),
  /** The user the node acts as; usually a variable. Their roles must allow it. */
  userId: z.union([z.string().min(1), z.number()]),
  postingDate: z.string().nullish(),
  reason: z.string().nullish(),
});

type Node = { id: string | number; config: Record<string, unknown> };

/**
 * "Inventory: Post document": posts or cancels a document from a workflow, as the
 * user it is given and only if that user's roles allow it. In a synchronous workflow
 * it joins the workflow's transaction.
 */
export class PostDocumentInstruction extends Instruction {
  constructor(
    workflow: PluginWorkflowServer,
    private readonly service: () => InventoryService,
  ) {
    super(workflow);
  }

  override validateConfig(config: Record<string, unknown>): Record<string, string> | null {
    const shape = configSchema.pick({ operation: true, collection: true });
    const result = shape.safeParse(config);
    const missing = (v: unknown) => v === null || v === undefined || v === "";
    if (result.success && !missing(config.recordId) && !missing(config.userId)) return null;
    const errors: Record<string, string> = {};
    for (const issue of result.success ? [] : result.error.issues) {
      errors[issue.path.join(".")] ??= issue.message;
    }
    if (missing(config.recordId)) errors.recordId = "Required";
    if (missing(config.userId)) errors.userId = "Required";
    return errors;
  }

  async run(node: Node, _input: unknown, processor: Processor) {
    const parsed = configSchema.safeParse(processor.getParsedValue(node.config, node.id));
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return failed("INVALID_INPUT", `${issue?.path.join(".")}: ${issue?.message}`);
    }
    const c = parsed.data;
    const plugin = this.workflow;
    const transaction = plugin.useDataSourceTransaction("main", processor.transaction);
    const execution = processor.execution;
    const stack = [...((execution.stack as Array<string | number>) ?? []), execution.id];
    try {
      const actor = await actorForUser(plugin.db, plugin.app.acl, c.userId, transaction);
      if (!actor.ctx.can({ resource: RESOURCE, action: c.operation })) {
        throw new InventoryError(
          "FORBIDDEN",
          `User ${c.userId} may not ${c.operation} inventory documents.`,
          403,
        );
      }
      const values = {
        collection: c.collection,
        filterByTk: c.recordId,
        postingDate: c.postingDate || null,
        ...(c.operation === "cancel" ? { reason: c.reason || null } : {}),
      };
      const service = this.service();
      const options = { transaction: transaction ?? undefined, stack };
      const result =
        c.operation === "post"
          ? await service.post(actor, values, options)
          : await service.cancel(actor, values, options);
      return { status: JOB_STATUS.RESOLVED, result };
    } catch (error) {
      if (error instanceof InventoryError) {
        return failed(error.code, error.message, error.details);
      }
      throw error;
    }
  }
}

const failed = (code: string, message: string, details: Record<string, unknown> = {}) => ({
  status: JOB_STATUS.FAILED,
  result: { code, message, details },
});
