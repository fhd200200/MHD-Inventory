import { Alert, Button, Divider, Form, Input, Modal, Select, Space, Switch } from "antd";
import React, { useState } from "react";
import { useTranslation } from "react-i18next";
import type { ApiError, InventoryApi, Metadata, ProfileRow } from "../api";
import { errorText } from "../documents/errorText";
import { NS } from "../locale";
import {
  canReturnWith,
  DATE_TYPES,
  initial,
  isValueAction,
  NUMBER_TYPES,
  option,
  profileFromValues,
  valueFields,
  type Values,
} from "./profileForm";
import { SourcesEditor } from "./SourcesEditor";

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
  const allocation = Form.useWatch("allocation", form);
  const allocationField = Form.useWatch("allocationField", form);

  const doc = metadata.collections.find((c) => c.name === collectionName);
  const linesTarget = doc?.fields.find((f) => f.name === linesField)?.target;
  const lines = metadata.collections.find((c) => c.name === linesTarget);
  const action = metadata.transactionTypes.find((x) => x.code === typeCode)?.action;
  const valueAction = isValueAction(action);
  const canReturn = canReturnWith(action);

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
    const input = profileFromValues(v, action);
    if (!input) {
      setError(t('The condition must be a JSON filter, e.g. {"approval_status": "approved"}.'));
      return;
    }
    setBusy(true);
    try {
      await api.saveProfile(input);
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

  /** The line's many-to-one fields: a return links to the line it returns. */
  const returnLinks = (lines?.fields ?? [])
    .filter((f) => f.type === "belongsTo")
    .map((f) => option(f));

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
            "What posting does to the stock (receive, issue, transfer, adjust, count, landed cost or revaluation) and the code on each stock move.",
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
          {action !== "revalue" && (
            <Form.Item
              name="qty"
              label={t("Quantity")}
              tooltip={
                action === "landedCost"
                  ? t("The quantity received: the line's charge is spread over it.")
                  : t("The line field with the quantity, in the line's unit.")
              }
              rules={required}
            >
              <Select options={refs} showSearch style={{ width: 260 }} />
            </Form.Item>
          )}
          {valueAction && (
            <Form.Item
              name="amount"
              label={t("Amount")}
              tooltip={
                action === "landedCost"
                  ? t(
                      "The line field with the line's share of the charges. Spread by quantity or value, posting writes the share here; by hand, enter it.",
                    )
                  : t(
                      "The line field with the value added to the stock; a negative amount takes value off.",
                    )
              }
              rules={required}
            >
              <Select options={lineFields} showSearch style={{ width: 260 }} />
            </Form.Item>
          )}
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
            tooltip={t(
              "Receipts need it; adjustments and counts use it when given. A landed cost spread by value uses it.",
            )}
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

        {action === "landedCost" && (
          <>
            <Divider>{t("Landed cost")}</Divider>
            <Space wrap>
              <Form.Item
                name="chargesTotal"
                label={t("Charges total")}
                tooltip={t(
                  "The document field with the total of the charges (freight, customs duty, insurance). Needed to spread them; by hand, the lines' amounts must add up to it.",
                )}
                rules={allocation !== "manual" || allocationField ? required : []}
              >
                <Select
                  options={numberFields.map((o) => ({ ...o, value: `doc.${o.value}` }))}
                  allowClear
                  style={{ width: 260 }}
                />
              </Form.Item>
              <Form.Item
                name="allocation"
                label={t("Distribute charges based on")}
                tooltip={t(
                  "Quantity: by each line's quantity. Value: by quantity times unit cost. Manually: each line's amount as entered.",
                )}
              >
                <Select
                  style={{ width: 200 }}
                  options={[
                    { value: "quantity", label: t("Quantity") },
                    { value: "value", label: t("Value") },
                    { value: "manual", label: t("Distribute manually") },
                  ]}
                />
              </Form.Item>
              <Form.Item
                name="allocationField"
                label={t("Chosen on the document (optional)")}
                tooltip={t(
                  "A document field whose value (quantity, value or manual) chooses for each document instead.",
                )}
              >
                <Select options={docFields} allowClear showSearch style={{ width: 260 }} />
              </Form.Item>
            </Space>
            <Alert
              type="info"
              style={{ marginBottom: 12 }}
              message={t(
                "The charges go to the stock received, as far as it is still on hand. The share of goods already issued is kept as the move's variance.",
              )}
            />
          </>
        )}

        {canReturn && (
          <>
            <Divider>{t("Return")}</Divider>
            <Form.Item
              name="returnLink"
              label={t("Return against")}
              tooltip={t(
                "For a return: the line field that links each line to the line it returns, such as a return to supplier's link to the receipt line. It comes back at that line's cost, and no more than its quantity.",
              )}
            >
              <Select options={returnLinks} allowClear showSearch style={{ width: 260 }} />
            </Form.Item>
          </>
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

        <Divider>{t("Get items from")}</Divider>
        <Alert
          type="info"
          style={{ marginBottom: 12 }}
          message={t(
            "Where the form's Get items from button fills the lines: the warehouse stock (for a count) or another document (a receipt from a purchase order).",
          )}
        />
        <SourcesEditor metadata={metadata} doc={doc} lines={lines} action={action} />
      </Form>
      {error && <Alert type="error" showIcon message={error} />}
    </Modal>
  );
}
