import { DatabaseOutlined } from "@ant-design/icons";
import { Alert, Checkbox, Form, Radio, Select } from "antd";
import type { ComponentType } from "react";
import React, { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { InventoryApi, ProfileRow, TransactionType } from "./api";
import { NS } from "./locale";

/** The trigger and node types; the same on the server. */
export const EVENT_TRIGGER = "mhd-inventory-event";
export const POST_INSTRUCTION = "mhd-inventory-post";
export const REORDER_TRIGGER = "mhd-inventory-reorder";

/** What this file uses of `@nocobase/plugin-workflow/client-v2`, loaded at run time. */
interface WorkflowClientModule {
  Trigger: new () => object;
  Instruction: new () => object;
  WorkflowVariableInput: ComponentType<{
    value?: string;
    onChange?: (value: string) => void;
    placeholder?: string;
  }>;
}

interface WorkflowPlugin {
  registerTrigger(type: string, trigger: new () => object): void;
  registerInstruction(type: string, instruction: new () => object): void;
}

interface HostApp {
  pm: { get(name: string): unknown };
  i18n: { t(key: string, options?: object): string };
  requirejs?: {
    requirejs: (deps: string[], ok: (m: unknown) => void, fail: (e: unknown) => void) => void;
  };
}

type VariableType = "string" | "number" | "boolean" | "date";
interface VariableOption {
  value: string;
  label: string;
  children?: VariableOption[];
}

/** An event field, with the variable type the workflow editor filters by. */
interface EventField {
  key: string;
  label: string;
  type: VariableType | "list" | "object";
  children?: EventField[];
}

const MOVE_FIELDS: EventField[] = [
  { key: "id", label: "Move ID", type: "string" },
  { key: "lineId", label: "Line ID", type: "string" },
  { key: "item", label: "Item", type: "string" },
  { key: "warehouse", label: "Warehouse", type: "string" },
  { key: "qty", label: "Quantity", type: "number" },
  { key: "unitCost", label: "Unit cost", type: "number" },
  { key: "value", label: "Value", type: "number" },
  { key: "variance", label: "Variance", type: "number" },
];

const EVENT_FIELDS: EventField[] = [
  { key: "kind", label: "Event (post or cancel)", type: "string" },
  { key: "postingId", label: "Posting ID", type: "string" },
  { key: "cancelsPostingId", label: "Cancelled posting ID", type: "string" },
  { key: "sourceCollection", label: "Document collection", type: "string" },
  { key: "sourceId", label: "Document ID", type: "string" },
  { key: "transactionType", label: "Transaction type", type: "string" },
  { key: "action", label: "Action", type: "string" },
  { key: "affectsCost", label: "Affects cost", type: "boolean" },
  { key: "postingDate", label: "Posting date", type: "date" },
  { key: "documentDate", label: "Document date", type: "date" },
  { key: "reason", label: "Cancel reason", type: "string" },
  { key: "userId", label: "User ID", type: "string" },
  { key: "totalValue", label: "Total value", type: "number" },
  { key: "moves", label: "Moves", type: "list", children: MOVE_FIELDS },
];

/** Dimension and attribute names across profiles, for the moves' variables. */
let moveKeys: { dimensions: string[]; attributes: string[] } = { dimensions: [], attributes: [] };

/**
 * Variable options for the editor. A typed request (a number field…) gets only fields
 * of that type; lists and objects are offered to untyped inputs (a Loop's target).
 */
function toOptions(
  fields: EventField[],
  t: (s: string) => string,
  types?: unknown[],
): VariableOption[] {
  const wanted = types?.filter((x): x is string => typeof x === "string");
  const typed = wanted && wanted.length > 0;
  const out: VariableOption[] = [];
  for (const f of fields) {
    const label = t(f.label);
    if (f.children) {
      const children = [...f.children];
      if (f.key === "moves") {
        for (const [key, label] of [
          ["dimensions", "Dimensions"],
          ["attributes", "Attributes"],
        ] as const) {
          const names = moveKeys[key];
          if (!names.length) continue;
          children.push({
            key,
            label,
            type: "object",
            children: names.map((name) => ({ key: name, label: name, type: "string" })),
          });
        }
      }
      const nested = toOptions(children, t, types);
      if (nested.length || !typed) out.push({ value: f.key, label, children: nested });
    } else if (!typed || wanted.includes(f.type)) {
      out.push({ value: f.key, label });
    }
  }
  return out;
}

const REORDER_FIELDS: EventField[] = [
  { key: "item", label: "Item", type: "string" },
  { key: "warehouse", label: "Warehouse", type: "string" },
  { key: "quantity", label: "On hand", type: "number" },
  { key: "quantityBefore", label: "On hand before", type: "number" },
  { key: "minQty", label: "Reorder level", type: "number" },
  { key: "maxQty", label: "Maximum stock", type: "number" },
  { key: "suggestedQty", label: "Quantity to order", type: "number" },
  { key: "kind", label: "Event (post or cancel)", type: "string" },
  { key: "postingId", label: "Posting ID", type: "string" },
  { key: "sourceCollection", label: "Document collection", type: "string" },
  { key: "sourceId", label: "Document ID", type: "string" },
];

const RESULT_FIELDS: EventField[] = [
  { key: "postingId", label: "Posting ID", type: "string" },
  { key: "kind", label: "Event (post or cancel)", type: "string" },
  { key: "transactionType", label: "Transaction type", type: "string" },
  { key: "moves", label: "Moves", type: "list", children: MOVE_FIELDS },
];

const namesOf = (rows: ProfileRow[], key: "dimensions" | "attributes") =>
  [...new Set(rows.flatMap((p) => Object.keys(p.config?.[key] ?? {})))].sort();
const keysOf = (rows: ProfileRow[]) => ({
  dimensions: namesOf(rows, "dimensions"),
  attributes: namesOf(rows, "attributes"),
});

/** Profiles and transaction types for the selects. */
function useInventoryOptions(api: InventoryApi) {
  const [profiles, setProfiles] = useState<ProfileRow[]>([]);
  const [types, setTypes] = useState<TransactionType[]>([]);
  useEffect(() => {
    let live = true;
    void api
      .listProfiles()
      .then((rows) => {
        if (!live) return;
        setProfiles(rows);
        moveKeys = keysOf(rows);
      })
      .catch(() => undefined);
    void api
      .listTypes()
      .then((rows) => live && setTypes(rows))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [api]);
  return { profiles, types };
}

function makeTriggerFieldset(api: InventoryApi) {
  return function InventoryEventFieldset() {
    const { t } = useTranslation(NS);
    const { profiles, types } = useInventoryOptions(api);
    return (
      <>
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 16 }}
          message={t(
            "Synchronous: the workflow runs inside the posting; if it fails, nothing is posted. Use it for cost entries. Asynchronous: it runs after the posting is saved.",
          )}
        />
        <Form.Item
          name={["config", "kinds"]}
          label={t("Trigger on")}
          tooltip={t(
            "The events that start the workflow: a document posted, a posting cancelled, or both.",
          )}
          rules={[{ required: true, message: t("Choose at least one event.") }]}
        >
          <Checkbox.Group
            options={[
              { label: t("Document posted"), value: "post" },
              { label: t("Posting cancelled"), value: "cancel" },
            ]}
          />
        </Form.Item>
        <Form.Item
          name={["config", "collections"]}
          label={t("Documents")}
          tooltip={t("Only documents of these collections start the workflow.")}
          extra={t("Leave empty for all documents.")}
        >
          <Select
            mode="multiple"
            allowClear
            options={profiles.map((p) => ({ label: p.title, value: p.collectionName }))}
          />
        </Form.Item>
        <Form.Item
          name={["config", "transactionTypes"]}
          label={t("Transaction types")}
          tooltip={t("Only postings of these transaction types start the workflow.")}
          extra={t("Leave empty for all types.")}
        >
          <Select
            mode="multiple"
            allowClear
            options={types.map((x) => ({ label: `${x.code} — ${x.title}`, value: x.code }))}
          />
        </Form.Item>
        <Form.Item name={["config", "affectsCostOnly"]} valuePropName="checked">
          <Checkbox>{t("Only transaction types that affect cost")}</Checkbox>
        </Form.Item>
      </>
    );
  };
}

function makePostFieldset(api: InventoryApi, wf: WorkflowClientModule) {
  const VariableInput = wf.WorkflowVariableInput;
  return function PostDocumentFieldset() {
    const { t } = useTranslation(NS);
    const { profiles } = useInventoryOptions(api);
    const operation = Form.useWatch(["config", "operation"]) as string | undefined;
    return (
      <>
        <Form.Item
          name={["config", "operation"]}
          label={t("Action")}
          tooltip={t("Post the document, or cancel its posting.")}
          rules={[{ required: true }]}
        >
          <Radio.Group
            options={[
              { label: t("Post"), value: "post" },
              { label: t("Cancel posting"), value: "cancel" },
            ]}
          />
        </Form.Item>
        <Form.Item
          name={["config", "collection"]}
          label={t("Documents")}
          tooltip={t("The collection of the document to post.")}
          rules={[{ required: true }]}
        >
          <Select options={profiles.map((p) => ({ label: p.title, value: p.collectionName }))} />
        </Form.Item>
        <Form.Item
          name={["config", "recordId"]}
          label={t("Document ID")}
          tooltip={t(
            "The document to post, usually a variable from the trigger or an earlier node.",
          )}
          rules={[{ required: true }]}
        >
          <VariableInput placeholder={t("Document ID")} />
        </Form.Item>
        <Form.Item
          name={["config", "userId"]}
          label={t("Act as user")}
          rules={[{ required: true }]}
          extra={t(
            "The node posts as this user, and only if their roles allow it. Usually the user who started the workflow.",
          )}
        >
          <VariableInput placeholder={t("User ID")} />
        </Form.Item>
        <Form.Item
          name={["config", "postingDate"]}
          label={t("Posting date")}
          tooltip={t("The date of the stock moves.")}
          extra={t("Leave empty for the document's date (cancel: today).")}
        >
          <VariableInput />
        </Form.Item>
        {operation === "cancel" ? (
          <Form.Item
            name={["config", "reason"]}
            label={t("Cancel reason")}
            tooltip={t("Kept with the cancellation.")}
          >
            <VariableInput />
          </Form.Item>
        ) : null}
      </>
    );
  };
}

/** The warehouses, by name when the stock settings name their collection. */
function useWarehouseOptions(api: InventoryApi) {
  const [options, setOptions] = useState<Array<{ label: string; value: string }>>([]);
  useEffect(() => {
    let live = true;
    void (async () => {
      const { warehousesCollection: name } = await api.getSettings();
      if (!name) return;
      const meta = await api.request<{ filterTargetKey?: string; titleField?: string } | null>(
        "collections:get",
        { filterByTk: name },
        "get",
      );
      const key = meta?.filterTargetKey ?? "id";
      const rows = await api.request<Array<Record<string, unknown>>>(
        `${name}:list`,
        { paginate: false },
        "get",
      );
      // The collection's title field, else a name or title, else the key.
      const label = (r: Record<string, unknown>) =>
        [meta?.titleField, "name", "title"]
          .map((f) => (f ? r[f] : undefined))
          .find((v) => typeof v === "string" && v !== "") ?? r[key];
      if (live) {
        setOptions((rows ?? []).map((r) => ({ value: String(r[key]), label: String(label(r)) })));
      }
    })().catch(() => undefined);
    return () => {
      live = false;
    };
  }, [api]);
  return options;
}

function makeReorderFieldset(api: InventoryApi) {
  return function ReorderFieldset() {
    const { t } = useTranslation(NS);
    const warehouses = useWarehouseOptions(api);
    return (
      <>
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 16 }}
          message={t(
            "Runs once when a posting takes an item's stock in a warehouse below its reorder level, after the posting is saved. It runs again only after the stock has gone back up to the level.",
          )}
        />
        <Form.Item
          name={["config", "warehouses"]}
          label={t("Warehouses")}
          tooltip={t("Only these warehouses start the workflow.")}
          extra={t("Leave empty for all warehouses.")}
        >
          <Select mode="multiple" allowClear options={warehouses} optionFilterProp="label" />
        </Form.Item>
      </>
    );
  };
}

function loadWorkflowModule(app: HostApp): Promise<WorkflowClientModule | null> {
  const requirejs = app.requirejs?.requirejs;
  if (!requirejs) return Promise.resolve(null);
  return new Promise((resolve) => {
    requirejs(
      ["@nocobase/plugin-workflow/client-v2"],
      (m) => resolve(m as WorkflowClientModule),
      () => resolve(null),
    );
  });
}

/**
 * Adds the "Inventory event" and "Reorder level reached" triggers and the "Inventory: Post document" node to the
 * workflow editor, when the workflow plugin is enabled.
 */
export async function registerWorkflow(app: HostApp, api: InventoryApi): Promise<void> {
  const plugin = app.pm.get("workflow") as WorkflowPlugin | undefined;
  if (!plugin) return;
  const wf = await loadWorkflowModule(app);
  if (!wf) return;
  const t = (s: string) => app.i18n.t(s, { ns: NS });
  // Attribute names for the variables; refreshed whenever a fieldset opens.
  void api
    .listProfiles()
    .then((rows) => {
      moveKeys = keysOf(rows);
    })
    .catch(() => undefined);
  const TriggerFieldset = makeTriggerFieldset(api);
  const PostFieldset = makePostFieldset(api, wf);
  const ReorderFieldset = makeReorderFieldset(api);

  class InventoryEventTrigger extends (wf.Trigger as new () => object) {
    title = t("Inventory event");
    description = t(
      "Runs when a document is posted or its posting is cancelled, with the stock moves and their cost.",
    );
    FieldsetLoader = async () => ({ default: TriggerFieldset });
    createDefaultConfig() {
      return { kinds: ["post", "cancel"], affectsCostOnly: false };
    }
    validate(config: Record<string, unknown>) {
      return Array.isArray(config.kinds) && config.kinds.length > 0;
    }
    useVariables(_config: unknown, options?: { types?: unknown[] }) {
      return toOptions(EVENT_FIELDS, t, options?.types);
    }
  }

  class ReorderLevelTrigger extends (wf.Trigger as new () => object) {
    title = t("Reorder level reached");
    description = t(
      "Runs when a posting takes an item's stock in a warehouse below its reorder level, with the quantity to order.",
    );
    FieldsetLoader = async () => ({ default: ReorderFieldset });
    createDefaultConfig() {
      return { warehouses: [] };
    }
    useVariables(_config: unknown, options?: { types?: unknown[] }) {
      return toOptions(REORDER_FIELDS, t, options?.types);
    }
  }

  class PostDocumentInstruction extends (wf.Instruction as new () => object) {
    title = t("Inventory: Post document");
    type = POST_INSTRUCTION;
    group = "extended";
    icon = (<DatabaseOutlined />);
    description = t(
      "Posts a document, or cancels its posting, as a given user. In a synchronous workflow it is part of the same transaction.",
    );
    FieldsetLoader = async () => ({ default: PostFieldset });
    createDefaultConfig() {
      return { operation: "post" };
    }
    useVariables(node: { key: string; title?: string }, options?: { types?: unknown[] }) {
      const children = toOptions(RESULT_FIELDS, t, options?.types);
      if (options?.types?.length && !children.length) return null;
      return { value: node.key, label: node.title ?? this.title, children };
    }
  }

  // Classes, not instances: the main app checks instances against its own copy of the
  // base classes.
  plugin.registerTrigger(EVENT_TRIGGER, InventoryEventTrigger);
  plugin.registerTrigger(REORDER_TRIGGER, ReorderLevelTrigger);
  plugin.registerInstruction(POST_INSTRUCTION, PostDocumentInstruction);
}
