import { Alert, Button, Divider, Form, Input, Modal, Select, Space, Switch } from "antd";
import React, { useState } from "react";
import { useTranslation } from "react-i18next";
import type { ApiError, InventoryApi, Metadata, ProfileRow } from "../api";
import { errorText } from "../documents/errorText";
import { NS } from "../locale";

interface Pair {
  name: string;
  field: string;
}

interface Values {
  collectionName: string;
  title: string;
  transactionType: string;
  enabled: boolean;
  linesField: string;
  statusField: string;
  draft: string;
  posted: string;
  cancelled: string;
  postingDateField?: string;
  documentDateField?: string;
  item: string;
  warehouse: string;
  toWarehouse?: string;
  qty: string;
  factor?: string;
  unitCost?: string;
  exchangeRate?: string;
  lineConditionField?: string;
  lineConditionValues?: string[];
  attributes: Pair[];
  dimensions: Pair[];
  writeUnitCost?: string;
  writeValue?: string;
  writeDocumentValue?: string;
  condition?: string;
}

const MANY = new Set(["hasMany", "belongsToMany", "hasOne"]);
const DATE_TYPES = new Set(["date", "dateOnly", "datetime", "datetimeTz", "datetimeNoTz"]);
const NUMBER_TYPES = new Set(["decimal", "float", "double", "real", "integer", "bigInt"]);

const toPairs = (map: Record<string, string> | undefined): Pair[] =>
  Object.entries(map ?? {}).map(([name, field]) => ({ name, field }));
const fromPairs = (pairs: Pair[] | undefined) =>
  Object.fromEntries(
    (pairs ?? []).filter((p) => p?.name && p?.field).map((p) => [p.name, p.field]),
  );
const orNull = (v: string | undefined) => (v ? v : null);

function initial(profile: ProfileRow | null): Partial<Values> {
  if (!profile) {
    return {
      enabled: true,
      draft: "draft",
      posted: "posted",
      cancelled: "cancelled",
      attributes: [],
      dimensions: [],
    };
  }
  const c = profile.config;
  return {
    collectionName: profile.collectionName,
    title: profile.title,
    transactionType: profile.transactionType,
    enabled: profile.enabled,
    linesField: c.linesField,
    statusField: c.statusField,
    draft: c.statuses.draft,
    posted: c.statuses.posted,
    cancelled: c.statuses.cancelled,
    postingDateField: c.postingDateField ?? undefined,
    documentDateField: c.documentDateField ?? undefined,
    item: c.line.item,
    warehouse: c.line.warehouse,
    toWarehouse: c.line.toWarehouse ?? undefined,
    qty: c.line.qty,
    factor: c.line.factor ?? undefined,
    unitCost: c.line.unitCost ?? undefined,
    exchangeRate: c.line.exchangeRate ?? undefined,
    lineConditionField: c.lineCondition?.field ?? undefined,
    lineConditionValues: c.lineCondition?.values ?? undefined,
    attributes: toPairs(c.attributes),
    dimensions: toPairs(c.dimensions),
    writeUnitCost: c.writeBack?.unitCost ?? undefined,
    writeValue: c.writeBack?.value ?? undefined,
    writeDocumentValue: c.writeBack?.documentValue ?? undefined,
    condition: c.condition ? JSON.stringify(c.condition, null, 2) : undefined,
  };
}

/** Creates or edits a document profile: how a collection's documents post to stock. */
export function ProfileEditor(props: {
  api: InventoryApi;
  metadata: Metadata;
  profile: ProfileRow | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { api, metadata, profile } = props;
  const { t } = useTranslation(NS);
  const [form] = Form.useForm<Values>();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const collectionName = Form.useWatch("collectionName", form) ?? profile?.collectionName;
  const linesField = Form.useWatch("linesField", form) ?? profile?.config.linesField;
  const typeCode = Form.useWatch("transactionType", form) ?? profile?.transactionType;
  const lineConditionField = Form.useWatch("lineConditionField", form);

  const doc = metadata.collections.find((c) => c.name === collectionName);
  const linesTarget = doc?.fields.find((f) => f.name === linesField)?.target;
  const lines = metadata.collections.find((c) => c.name === linesTarget);
  const action = metadata.transactionTypes.find((x) => x.code === typeCode)?.action;

  const option = (f: { name: string; title: string }, prefix = "") => ({
    value: `${prefix}${f.name}`,
    label: `${f.title} (${f.name})`,
  });
  const valueFields = (c?: typeof doc) => (c?.fields ?? []).filter((f) => !MANY.has(f.type));
  /** Line fields first, then the document's, for references that may be on either. */
  const refs = [
    { label: t("Line"), options: valueFields(lines).map((f) => option(f)) },
    { label: t("Document"), options: valueFields(doc).map((f) => option(f, "doc.")) },
  ];
  const docFields = valueFields(doc).map((f) => option(f));
  const dateFields = valueFields(doc)
    .filter((f) => DATE_TYPES.has(f.type))
    .map((f) => option(f));
  const lineFields = valueFields(lines).map((f) => option(f));
  const numberFields = valueFields(doc)
    .filter((f) => NUMBER_TYPES.has(f.type))
    .map((f) => option(f));
  const required = [{ required: true, message: t("Required") }];

  const save = async () => {
    setError(null);
    let v: Values;
    try {
      v = await form.validateFields();
    } catch {
      return;
    }
    let condition: Record<string, unknown> | null = null;
    if (v.condition?.trim()) {
      try {
        condition = JSON.parse(v.condition) as Record<string, unknown>;
      } catch {
        setError(t('The condition must be a JSON filter, e.g. {"approval_status": "approved"}.'));
        return;
      }
    }
    setBusy(true);
    try {
      await api.saveProfile({
        collectionName: v.collectionName,
        title: v.title,
        transactionType: v.transactionType,
        enabled: v.enabled,
        config: {
          linesField: v.linesField,
          statusField: v.statusField,
          statuses: { draft: v.draft, posted: v.posted, cancelled: v.cancelled },
          postingDateField: orNull(v.postingDateField),
          documentDateField: orNull(v.documentDateField),
          condition,
          line: {
            item: v.item,
            warehouse: v.warehouse,
            toWarehouse: orNull(v.toWarehouse),
            qty: v.qty,
            factor: orNull(v.factor),
            unitCost: orNull(v.unitCost),
            exchangeRate: orNull(v.exchangeRate),
          },
          lineCondition:
            v.lineConditionField && v.lineConditionValues?.length
              ? { field: v.lineConditionField, values: v.lineConditionValues }
              : null,
          dimensions: fromPairs(v.dimensions),
          attributes: fromPairs(v.attributes),
          writeBack:
            v.writeUnitCost || v.writeValue || v.writeDocumentValue
              ? {
                  unitCost: orNull(v.writeUnitCost),
                  value: orNull(v.writeValue),
                  documentValue: orNull(v.writeDocumentValue),
                }
              : null,
        },
      });
      props.onSaved();
    } catch (e) {
      setError(errorText(t, e as ApiError));
    } finally {
      setBusy(false);
    }
  };

  const pairs = (name: "attributes" | "dimensions", label: string, help: string) => (
    <Form.Item label={label} tooltip={help}>
      <Form.List name={name}>
        {(items, { add, remove }) => (
          <>
            {items.map((item) => (
              <Space key={item.key} align="baseline">
                <Form.Item name={[item.name, "name"]} rules={required}>
                  <Input placeholder={t("Name, e.g. project")} style={{ width: 180 }} />
                </Form.Item>
                <Form.Item name={[item.name, "field"]} rules={required}>
                  <Select
                    options={refs}
                    style={{ width: 280 }}
                    showSearch
                    placeholder={t("Field")}
                  />
                </Form.Item>
                <Button type="link" danger onClick={() => remove(item.name)}>
                  {t("Remove")}
                </Button>
              </Space>
            ))}
            <Button type="dashed" onClick={() => add({ name: "", field: undefined })}>
              {t("Add")}
            </Button>
          </>
        )}
      </Form.List>
    </Form.Item>
  );

  return (
    <Modal
      open
      width={820}
      title={profile ? t("Edit document profile") : t("Add document profile")}
      onCancel={props.onClose}
      onOk={save}
      okText={t("Save")}
      cancelText={t("Close")}
      confirmLoading={busy}
      okButtonProps={{ "data-testid": "mhd-inv-save-profile" } as never}
    >
      <Form form={form} name="mhdInvProfile" layout="vertical" initialValues={initial(profile)}>
        <Form.Item
          name="collectionName"
          label={t("Document collection")}
          tooltip={t("The collection of the documents to post, such as goods receipts.")}
          rules={required}
        >
          <Select
            disabled={!!profile}
            showSearch
            optionFilterProp="label"
            options={metadata.collections.map((c) => ({
              value: c.name,
              label: `${c.title} (${c.name})`,
            }))}
          />
        </Form.Item>
        <Form.Item
          name="title"
          label={t("Title")}
          tooltip={t("The name users see for this document type.")}
          rules={required}
        >
          <Input />
        </Form.Item>
        <Form.Item
          name="transactionType"
          label={t("Transaction type")}
          tooltip={t(
            "What posting does to the stock (receive, issue, transfer or adjust) and the code on each stock move.",
          )}
          rules={required}
        >
          <Select
            options={metadata.transactionTypes
              .filter((x) => x.enabled)
              .map((x) => ({ value: x.code, label: `${x.code} — ${x.title}` }))}
          />
        </Form.Item>
        <Form.Item
          name="enabled"
          label={t("Enabled")}
          tooltip={t("When off, new documents cannot be posted; posted ones stay as they are.")}
          valuePropName="checked"
        >
          <Switch />
        </Form.Item>

        <Divider>{t("Document")}</Divider>
        <Form.Item
          name="linesField"
          label={t("Lines field")}
          tooltip={t("The one-to-many field that holds the document's lines.")}
          rules={required}
        >
          <Select
            options={(doc?.fields ?? []).filter((f) => f.type === "hasMany").map((f) => option(f))}
          />
        </Form.Item>
        <Form.Item
          name="statusField"
          label={t("Status field")}
          tooltip={t(
            "The field that holds the document's status. Only posting and cancelling change it.",
          )}
          rules={required}
        >
          <Select options={docFields} showSearch />
        </Form.Item>
        <Space wrap>
          <Form.Item
            name="draft"
            label={t("Draft value")}
            tooltip={t("The status of a document not posted yet. A new document starts with it.")}
            rules={required}
          >
            <Input />
          </Form.Item>
          <Form.Item
            name="posted"
            label={t("Posted value")}
            tooltip={t("The status posting sets. A posted document cannot be edited or deleted.")}
            rules={required}
          >
            <Input />
          </Form.Item>
          <Form.Item
            name="cancelled"
            label={t("Cancelled value")}
            tooltip={t("The status cancelling sets. A cancelled document cannot be posted again.")}
            rules={required}
          >
            <Input />
          </Form.Item>
        </Space>
        <Space wrap>
          <Form.Item
            name="postingDateField"
            label={t("Posting date field")}
            tooltip={t("Empty: the day of posting.")}
          >
            <Select options={dateFields} allowClear style={{ width: 260 }} />
          </Form.Item>
          <Form.Item
            name="documentDateField"
            label={t("Document date field")}
            tooltip={t("The document's own date, shown with its moves in the stock ledger.")}
          >
            <Select options={dateFields} allowClear style={{ width: 260 }} />
          </Form.Item>
        </Space>
        <Form.Item
          name="condition"
          label={t("Condition for posting (optional)")}
          tooltip={t("A NocoBase filter the document must match, e.g. an approval status.")}
        >
          <Input.TextArea rows={2} placeholder='{"approval_status": "approved"}' />
        </Form.Item>

        <Divider>{t("Lines")}</Divider>
        <Space wrap>
          <Form.Item
            name="item"
            label={t("Item")}
            tooltip={t("The line field with the item (a many-to-one field to the items).")}
            rules={required}
          >
            <Select options={refs} showSearch style={{ width: 260 }} />
          </Form.Item>
          <Form.Item
            name="warehouse"
            label={t("Warehouse")}
            tooltip={t(
              "The warehouse of each line: a field of the line, or of the document such as doc.warehouse.",
            )}
            rules={required}
          >
            <Select options={refs} showSearch style={{ width: 260 }} />
          </Form.Item>
          {action === "transfer" && (
            <Form.Item
              name="toWarehouse"
              label={t("Receiving warehouse")}
              tooltip={t("For a transfer: the warehouse the stock moves into.")}
              rules={required}
            >
              <Select options={refs} showSearch style={{ width: 260 }} />
            </Form.Item>
          )}
          <Form.Item
            name="qty"
            label={t("Quantity")}
            tooltip={t("The line field with the quantity, in the line's unit.")}
            rules={required}
          >
            <Select options={refs} showSearch style={{ width: 260 }} />
          </Form.Item>
          <Form.Item
            name="factor"
            label={t("Conversion factor")}
            tooltip={t("Base units in one unit of the line, e.g. 1000 for t to kg.")}
          >
            <Select options={refs} showSearch allowClear style={{ width: 260 }} />
          </Form.Item>
          <Form.Item
            name="unitCost"
            label={t("Unit cost")}
            rules={action === "receive" ? required : []}
            tooltip={t("Receipts need it; adjustments use it when given.")}
          >
            <Select options={refs} showSearch allowClear style={{ width: 260 }} />
          </Form.Item>
          <Form.Item
            name="exchangeRate"
            label={t("Exchange rate")}
            tooltip={t(
              "When the unit cost is in the document's currency: the field with base currency per unit of it, such as doc.fx_rate. The unit cost is multiplied by it.",
            )}
          >
            <Select options={refs} showSearch allowClear style={{ width: 260 }} />
          </Form.Item>
        </Space>
        <Space wrap>
          <Form.Item
            name="lineConditionField"
            label={t("Line condition (optional)")}
            tooltip={t(
              "Only lines whose field has one of the values move stock, such as stock mode = stocked. The other lines are left out.",
            )}
          >
            <Select options={lineFields} showSearch allowClear style={{ width: 260 }} />
          </Form.Item>
          <Form.Item
            name="lineConditionValues"
            label={t("Values")}
            tooltip={t("The values of the field that make a line move stock.")}
            rules={lineConditionField ? required : []}
          >
            <Select mode="tags" open={false} style={{ width: 260 }} placeholder="stocked" />
          </Form.Item>
        </Space>
        {pairs(
          "attributes",
          t("Attributes"),
          t("Stored on each move, such as the project or cost code an issue is charged to."),
        )}
        {pairs(
          "dimensions",
          t("Stock dimensions"),
          t("They split the stock balance, such as project stock."),
        )}

        <Divider>{t("After posting")}</Divider>
        <Space wrap>
          <Form.Item
            name="writeUnitCost"
            label={t("Write the unit cost to")}
            tooltip={t(
              "After posting, the unit cost the posting used is written to this line field.",
            )}
          >
            <Select options={lineFields} allowClear style={{ width: 260 }} />
          </Form.Item>
          <Form.Item
            name="writeValue"
            label={t("Write the value to")}
            tooltip={t(
              "After posting, the line's stock value (quantity times unit cost) is written to this line field.",
            )}
          >
            <Select options={lineFields} allowClear style={{ width: 260 }} />
          </Form.Item>
          <Form.Item
            name="writeDocumentValue"
            label={t("Write the document total to")}
            tooltip={t(
              "After posting, the total stock value of the document's moves is written to this document field. Cancelling leaves it as it is: the reversal is in the stock ledger.",
            )}
          >
            <Select options={numberFields} allowClear style={{ width: 260 }} />
          </Form.Item>
        </Space>
      </Form>
      {error && <Alert type="error" showIcon message={error} />}
    </Modal>
  );
}
