import {
  Alert,
  App,
  Button,
  Form,
  Input,
  AutoComplete,
  Popconfirm,
  Select,
  Space,
  Switch,
  Table,
  Tag,
  Typography,
} from "antd";
import React, { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type {
  ApiError,
  CostSign,
  CostSource,
  CostValue,
  InventoryApi,
  Metadata,
  ProfileRow,
  TransactionType,
} from "../api";
import { errorText } from "../documents/errorText";
import { NS } from "../locale";

type FormValues = Omit<CostSource, "filter" | "types" | "posting"> & {
  filter?: string;
  postCost?: boolean;
  moveField?: string;
  reversalField?: string | null;
  values?: Array<Partial<CostValue>>;
};
type Choice = CostSign | "off";

const NUMBER = new Set(["decimal", "double", "float", "real", "integer", "bigInt", "formula"]);
const DATE = new Set(["date", "dateOnly", "datetime", "datetimeNoTz", "datetimeTz"]);
const TEXT = new Set(["string", "text"]);
/** What can hold a stock move's key (cost posting refuses a second entry for it). */
const MOVE_KEY = new Set(["string", "text", "bigInt", "integer"]);
const BOOLEAN = new Set(["boolean"]);
const NOT_WRITTEN = new Set(["hasMany", "belongsToMany", "hasOne", "formula", "virtual"]);
const KEY = new Set([
  "belongsTo",
  "string",
  "text",
  "bigInt",
  "integer",
  "snowflakeId",
  "uuid",
  "nanoid",
]);

/** A first guess for a type: issues, adjustments and counts are compared, as a cost of the opposite sign. */
const guess = (type: TransactionType): Choice =>
  type.affectsCost && ["issue", "adjust", "count"].includes(type.action) ? "opposite" : "off";

/** Where the cost entries of stock documents are, for the reconciliation report. */
export function ReconciliationTab({ api }: { api: InventoryApi }) {
  const { t } = useTranslation(NS);
  const { message } = App.useApp();
  const [form] = Form.useForm<FormValues>();
  const [metadata, setMetadata] = useState<Metadata | null>(null);
  const [profiles, setProfiles] = useState<ProfileRow[]>([]);
  const [types, setTypes] = useState<Record<string, Choice>>({});
  const [configured, setConfigured] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const collection = Form.useWatch("collection", form);
  const postCost = Form.useWatch("postCost", form);

  const load = useCallback(async () => {
    const [settings, meta, list] = await Promise.all([
      api.getReconciliation(),
      api.metadata(),
      api.listProfiles(),
    ]);
    setMetadata(meta);
    setProfiles(list);
    const cost = settings.cost;
    setConfigured(!!cost);
    form.resetFields();
    if (cost) {
      const { posting, ...rest } = cost;
      form.setFieldsValue({
        ...rest,
        filter: cost.filter ? JSON.stringify(cost.filter, null, 2) : undefined,
        postCost: !!posting,
        moveField: posting?.moveField,
        reversalField: posting?.reversalField ?? undefined,
        values: posting?.values ?? [],
      });
    }
    setTypes(
      Object.fromEntries(
        meta.transactionTypes.map((type) => [
          type.code,
          cost ? (cost.types[type.code] ?? "off") : guess(type),
        ]),
      ),
    );
  }, [api, form]);
  useEffect(() => {
    void load();
  }, [load]);

  const costFields = metadata?.collections.find((c) => c.name === collection)?.fields ?? [];
  const fields = (allowed: Set<string>) =>
    costFields
      .filter((f) => allowed.has(f.type))
      .map((f) => ({ value: f.name, label: `${f.title} (${f.name})` }));
  const writable = costFields
    .filter((f) => !NOT_WRITTEN.has(f.type) && f.interface !== "formula")
    .map((f) => ({ value: f.name, label: `${f.title} (${f.name})` }));
  // What an entry's value can come from: the profiles' line attributes, or a field of the
  // posted documents.
  const unique = (names: string[]) => [...new Set(names)].sort().map((value) => ({ value }));
  const attributeOptions = unique(profiles.flatMap((p) => Object.keys(p.config.attributes ?? {})));
  const documentOptions = unique(
    profiles.flatMap(
      (p) =>
        metadata?.collections
          .find((c) => c.name === p.collectionName)
          ?.fields.filter((f) => !NOT_WRITTEN.has(f.type))
          .map((f) => f.name) ?? [],
    ),
  );

  const save = async (cost: CostSource | null) => {
    try {
      await api.saveReconciliation({ cost });
      message.success(t("Saved."));
      setError(null);
      await load();
    } catch (e) {
      message.error(errorText(t, e as ApiError));
    }
  };

  const submit = async (v: FormValues) => {
    let filter: Record<string, unknown> | null = null;
    if (v.filter?.trim()) {
      try {
        filter = JSON.parse(v.filter) as Record<string, unknown>;
      } catch {
        setError(t('The filter must be a JSON filter, e.g. {"entry_type": "actual"}.'));
        return;
      }
    }
    const compared = Object.fromEntries(
      Object.entries(types).filter((e): e is [string, CostSign] => e[1] !== "off"),
    );
    await save({
      collection: v.collection,
      documentCollectionField: v.documentCollectionField,
      documentIdField: v.documentIdField,
      amountField: v.amountField,
      dateField: v.dateField ?? null,
      filter,
      types: compared,
      posting: v.postCost
        ? {
            moveField: v.moveField ?? "",
            reversalField: v.reversalField ?? null,
            values: (v.values ?? [])
              .flatMap((x) => (x.field ? [{ ...x, field: x.field }] : []))
              .map((x) => ({
                field: x.field,
                from: x.from ?? "attribute",
                value: (x.value ?? "").trim(),
              })),
          }
        : null,
    });
  };

  return (
    <div style={{ maxWidth: 720 }}>
      <Typography.Paragraph>
        {t(
          "Choose where the cost entries of stock documents are. The consistency check compares each document with its entries; with Post cost automatically on, posting a document writes them too.",
        )}
      </Typography.Paragraph>
      {error && <Alert type="error" showIcon message={error} style={{ marginBottom: 12 }} />}
      <Form form={form} name="mhdInvReconciliation" layout="vertical" onFinish={submit}>
        <Form.Item
          name="collection"
          label={t("Cost collection")}
          tooltip={t("The collection where your cost workflow writes the cost entries.")}
          rules={[{ required: true }]}
        >
          <Select
            showSearch
            options={(metadata?.collections ?? []).map((c) => ({
              value: c.name,
              label: `${c.title} (${c.name})`,
            }))}
          />
        </Form.Item>
        <Form.Item
          name="documentCollectionField"
          label={t("Field with the document's collection")}
          tooltip={t("Holds the name of the stock document's collection, such as issues.")}
          rules={[{ required: true }]}
        >
          <Select showSearch options={fields(TEXT)} />
        </Form.Item>
        <Form.Item
          name="documentIdField"
          label={t("Field with the document")}
          tooltip={t("Holds the key of the stock document.")}
          rules={[{ required: true }]}
        >
          <Select showSearch options={fields(KEY)} />
        </Form.Item>
        <Form.Item
          name="amountField"
          label={t("Amount field")}
          tooltip={t("The field with each cost entry's amount.")}
          rules={[{ required: true }]}
        >
          <Select showSearch options={fields(NUMBER)} />
        </Form.Item>
        <Form.Item
          name="dateField"
          label={t("Date field")}
          tooltip={t("For the report's date. Without one, every entry counts.")}
        >
          <Select showSearch allowClear options={fields(DATE)} />
        </Form.Item>
        <Form.Item
          name="filter"
          label={t("Only entries matching (optional)")}
          tooltip={t('A JSON filter, e.g. {"entry_type": "actual"}.')}
        >
          <Input.TextArea rows={3} placeholder='{"entry_type": "actual"}' />
        </Form.Item>

        <Form.Item
          name="postCost"
          label={t("Post cost automatically")}
          valuePropName="checked"
          tooltip={t(
            "Posting a document writes one cost entry per stock move, in the same transaction: if an entry cannot be written, nothing is posted. Cancelling writes the reversing entries. Turn off the cost workflows that wrote these entries before.",
          )}
        >
          <Switch />
        </Form.Item>
        {postCost && (
          <>
            <Form.Item
              name="moveField"
              label={t("Stock move field")}
              tooltip={t(
                "Holds the stock move each entry is for, so a move never gets a second entry. Make it unique in the collection.",
              )}
              rules={[{ required: true }]}
            >
              <Select showSearch options={fields(MOVE_KEY)} />
            </Form.Item>
            <Form.Item
              name="reversalField"
              label={t("Reversal field")}
              tooltip={t("A yes/no field set to yes on the entries a cancel writes.")}
            >
              <Select showSearch allowClear options={fields(BOOLEAN)} />
            </Form.Item>
            <Typography.Text strong>{t("Other fields of each entry")}</Typography.Text>
            <Typography.Paragraph type="secondary">
              {t(
                "The document, amount, date and stock move are filled in already. A line attribute is set in the document profile (such as project or cost code); a fixed value of a link field is the linked record's ID.",
              )}
            </Typography.Paragraph>
            <Form.List name="values">
              {(rows, { add, remove }) => (
                <>
                  {rows.map(({ key, name }) => (
                    <CostValueRow
                      key={key}
                      name={name}
                      remove={() => remove(name)}
                      fields={writable}
                      attributes={attributeOptions}
                      documentFields={documentOptions}
                    />
                  ))}
                  <Button
                    onClick={() => add({ from: "attribute", value: "" })}
                    style={{ marginBottom: 16 }}
                  >
                    {t("Add field")}
                  </Button>
                </>
              )}
            </Form.List>
          </>
        )}

        <Typography.Text strong>{t("Transaction types with cost entries")}</Typography.Text>
        <Typography.Paragraph type="secondary">
          {t(
            "An issue lowers the stock value and is a positive cost: choose Opposite sign. Types without cost entries are not compared or posted.",
          )}
        </Typography.Paragraph>
        <Table<TransactionType>
          size="small"
          rowKey="code"
          pagination={false}
          dataSource={metadata?.transactionTypes ?? []}
          columns={[
            { title: t("Code"), dataIndex: "code", render: (v: string) => <Tag>{v}</Tag> },
            { title: t("Title"), dataIndex: "title" },
            { title: t("Action"), dataIndex: "action", render: (v: string) => t(v) },
            {
              title: t("In cost"),
              key: "sign",
              render: (_, row) => (
                <Select<Choice>
                  size="small"
                  style={{ width: 180 }}
                  value={types[row.code] ?? "off"}
                  onChange={(v) => setTypes((prev) => ({ ...prev, [row.code]: v }))}
                  options={[
                    { value: "off", label: t("No cost entries") },
                    { value: "opposite", label: t("Opposite sign") },
                    { value: "same", label: t("Same sign") },
                  ]}
                />
              ),
            },
          ]}
        />
        <Space style={{ marginTop: 16 }}>
          <Button type="primary" htmlType="submit" disabled={!metadata}>
            {t("Save")}
          </Button>
          {configured && (
            <Popconfirm
              title={t("Turn off the cost check and cost posting?")}
              onConfirm={() => void save(null)}
            >
              <Button danger>{t("Turn off")}</Button>
            </Popconfirm>
          )}
        </Space>
      </Form>
    </div>
  );
}

type Option = { value: string; label?: string };

/** One field of a cost entry and where its value comes from. */
function CostValueRow(props: {
  name: number;
  remove: () => void;
  fields: Option[];
  attributes: Option[];
  documentFields: Option[];
}) {
  const { t } = useTranslation(NS);
  const from = Form.useWatch(["values", props.name, "from"]) as CostValue["from"] | undefined;
  const choices =
    from === "attribute" ? props.attributes : from === "document" ? props.documentFields : [];
  return (
    <Space align="start" style={{ display: "flex" }} wrap>
      <Form.Item name={[props.name, "field"]} rules={[{ required: true }]}>
        <Select showSearch style={{ width: 220 }} placeholder={t("Field")} options={props.fields} />
      </Form.Item>
      <Form.Item name={[props.name, "from"]} rules={[{ required: true }]}>
        <Select<CostValue["from"]>
          style={{ width: 170 }}
          options={[
            { value: "attribute", label: t("Line attribute") },
            { value: "document", label: t("Document field") },
            { value: "fixed", label: t("Fixed value") },
          ]}
        />
      </Form.Item>
      <Form.Item
        name={[props.name, "value"]}
        rules={from === "fixed" ? [] : [{ required: true, whitespace: true }]}
      >
        <AutoComplete style={{ width: 200 }} options={choices} placeholder={t("Value")} />
      </Form.Item>
      <Button onClick={props.remove}>{t("Remove")}</Button>
    </Space>
  );
}
