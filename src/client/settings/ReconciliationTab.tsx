import {
  Alert,
  App,
  Button,
  Form,
  Input,
  Popconfirm,
  Select,
  Space,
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
  InventoryApi,
  Metadata,
  TransactionType,
} from "../api";
import { errorText } from "../documents/errorText";
import { NS } from "../locale";

type FormValues = Omit<CostSource, "filter" | "types"> & { filter?: string };
type Choice = CostSign | "off";

const NUMBER = new Set(["decimal", "double", "float", "real", "integer", "bigInt", "formula"]);
const DATE = new Set(["date", "dateOnly", "datetime", "datetimeNoTz", "datetimeTz"]);
const TEXT = new Set(["string", "text"]);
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
  const [types, setTypes] = useState<Record<string, Choice>>({});
  const [configured, setConfigured] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const collection = Form.useWatch("collection", form);

  const load = useCallback(async () => {
    const [settings, meta] = await Promise.all([api.getReconciliation(), api.metadata()]);
    setMetadata(meta);
    const cost = settings.cost;
    setConfigured(!!cost);
    form.resetFields();
    if (cost) {
      form.setFieldsValue({
        ...cost,
        filter: cost.filter ? JSON.stringify(cost.filter, null, 2) : undefined,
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

  const fields = (allowed: Set<string>) =>
    (metadata?.collections.find((c) => c.name === collection)?.fields ?? [])
      .filter((f) => allowed.has(f.type))
      .map((f) => ({ value: f.name, label: `${f.title} (${f.name})` }));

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
    });
  };

  return (
    <div style={{ maxWidth: 720 }}>
      <Typography.Paragraph>
        {t(
          "The consistency check compares each stock document with its entries in your cost collection (written by a cost workflow). Choose where those entries are.",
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

        <Typography.Text strong>{t("Transaction types to compare")}</Typography.Text>
        <Typography.Paragraph type="secondary">
          {t(
            "An issue lowers the stock value and is a positive cost: choose Opposite sign. Types without cost entries are not compared.",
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
                    { value: "off", label: t("Not compared") },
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
            <Popconfirm title={t("Turn off the cost check?")} onConfirm={() => void save(null)}>
              <Button danger>{t("Turn off")}</Button>
            </Popconfirm>
          )}
        </Space>
      </Form>
    </div>
  );
}
