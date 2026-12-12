import {
  Alert,
  App,
  Button,
  Card,
  DatePicker,
  Form,
  Input,
  Modal,
  Popconfirm,
  Select,
  Space,
  Switch,
  Table,
  Tabs,
  Tag,
} from "antd";
import dayjs from "dayjs";
import React, { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type {
  ApiError,
  InventoryApi,
  Metadata,
  ProfileRow,
  Settings,
  TransactionType,
  WarehouseRule,
} from "../api";
import { errorText } from "../documents/errorText";
import { NS } from "../locale";
import { clearProfileCache } from "../profileCache";
import { PagesTab } from "./PagesTab";
import { ProfileEditor } from "./ProfileEditor";
import { ReconciliationTab } from "./ReconciliationTab";
import { RewriteValues, writesBack } from "./RewriteValues";
import { Tip } from "../Tip";

const ACTIONS = [
  "receive",
  "issue",
  "transfer",
  "adjust",
  "count",
  "landedCost",
  "revalue",
] as const;
/** How an action reads (the stored names of the newer ones are not words). */
const actionLabel = (action: string) =>
  action === "landedCost" ? "landed cost" : action === "revalue" ? "revaluation" : action;

/** Plugin settings: document profiles, transaction types, stock settings. */
export function SettingsPage({ api }: { api: InventoryApi }) {
  const { t } = useTranslation(NS);
  return (
    <Card>
      <Tabs
        items={[
          { key: "profiles", label: t("Document profiles"), children: <ProfilesTab api={api} /> },
          { key: "types", label: t("Transaction types"), children: <TypesTab api={api} /> },
          { key: "settings", label: t("Stock settings"), children: <StockSettingsTab api={api} /> },
          {
            key: "reconciliation",
            label: t("Consistency check"),
            children: <ReconciliationTab api={api} />,
          },
          { key: "pages", label: t("Pages"), children: <PagesTab api={api} /> },
        ]}
      />
    </Card>
  );
}

/** Runs an action, shows success or the translated error, then reloads. */
function useAct(reload: () => Promise<void>) {
  const { t } = useTranslation(NS);
  const { message } = App.useApp();
  return async (fn: () => Promise<unknown>, done = "Saved.") => {
    try {
      await fn();
      // Record actions read the profiles: let them see the change.
      clearProfileCache();
      message.success(t(done));
      await reload();
      return true;
    } catch (e) {
      message.error(errorText(t, e as ApiError));
      return false;
    }
  };
}

function ProfilesTab({ api }: { api: InventoryApi }) {
  const { t } = useTranslation(NS);
  const [rows, setRows] = useState<ProfileRow[] | null>(null);
  const [metadata, setMetadata] = useState<Metadata | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [editing, setEditing] = useState<ProfileRow | "new" | null>(null);
  const [rewriting, setRewriting] = useState<ProfileRow | null>(null);

  const load = useCallback(async () => {
    try {
      const [list, meta] = await Promise.all([api.listProfiles(), api.metadata()]);
      setRows(list);
      setMetadata(meta);
      setError(null);
    } catch (e) {
      setError(e as ApiError);
    }
  }, [api]);
  useEffect(() => {
    void load();
  }, [load]);
  const act = useAct(load);
  /** Opens the editor on fresh metadata (types or fields may have changed since). */
  const edit = async (row: ProfileRow | "new") => {
    await load();
    setEditing(row);
  };
  const titleOf = (name: string) =>
    metadata?.collections.find((c) => c.name === name)?.title ?? name;

  return (
    <>
      {error && (
        <Alert type="error" showIcon message={errorText(t, error)} style={{ marginBottom: 12 }} />
      )}
      <Space style={{ marginBottom: 12 }}>
        <Button
          type="primary"
          disabled={!metadata}
          onClick={() => void edit("new")}
          data-testid="mhd-inv-add-profile"
        >
          {t("Add document profile")}
        </Button>
      </Space>
      <Table<ProfileRow>
        rowKey="collectionName"
        loading={rows === null && !error}
        dataSource={rows ?? []}
        pagination={false}
        locale={{ emptyText: t("No document profiles yet.") }}
        columns={[
          { title: t("Title"), dataIndex: "title" },
          { title: t("Document collection"), dataIndex: "collectionName", render: titleOf },
          {
            title: t("Transaction type"),
            dataIndex: "transactionType",
            render: (v: string) => <Tag>{v}</Tag>,
          },
          {
            title: t("Enabled"),
            dataIndex: "enabled",
            render: (enabled: boolean, row) => (
              <Switch
                size="small"
                checked={enabled}
                onChange={(v) =>
                  act(() =>
                    api.saveProfile({
                      collectionName: row.collectionName,
                      title: row.title,
                      transactionType: row.transactionType,
                      config: row.config,
                      enabled: v,
                    }),
                  )
                }
              />
            ),
          },
          {
            title: t("Actions"),
            key: "actions",
            render: (_, row) => (
              <Space>
                <Button type="link" onClick={() => void edit(row)}>
                  {t("Edit")}
                </Button>
                {writesBack(row) && (
                  <Button
                    type="link"
                    disabled={!metadata}
                    onClick={() => setRewriting(row)}
                    data-testid="mhd-inv-rewrite"
                  >
                    {t("Rewrite after-posting values")}
                  </Button>
                )}
                <Popconfirm
                  title={t("Delete this profile?")}
                  description={t(
                    "Posted documents stay posted and read-only; new ones cannot be posted.",
                  )}
                  onConfirm={() => act(() => api.deleteProfile(row.collectionName), "Deleted.")}
                >
                  <Button type="link" danger>
                    {t("Delete")}
                  </Button>
                </Popconfirm>
              </Space>
            ),
          },
        ]}
      />
      {rewriting && metadata && (
        <RewriteValues
          api={api}
          metadata={metadata}
          profile={rewriting}
          onClose={() => setRewriting(null)}
        />
      )}
      {editing && metadata && (
        <ProfileEditor
          api={api}
          metadata={metadata}
          profile={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void act(async () => undefined);
          }}
        />
      )}
    </>
  );
}

function TypesTab({ api }: { api: InventoryApi }) {
  const { t } = useTranslation(NS);
  const [rows, setRows] = useState<TransactionType[] | null>(null);
  const [editing, setEditing] = useState<TransactionType | "new" | null>(null);
  const [form] = Form.useForm<TransactionType>();
  const load = useCallback(async () => setRows(await api.listTypes()), [api]);
  useEffect(() => {
    void load();
  }, [load]);
  const act = useAct(load);

  const open = (row: TransactionType | "new") => {
    // One form serves every type: clear what the last one left.
    form.resetFields();
    form.setFieldsValue(
      row === "new" ? { action: "issue", affectsCost: true, opening: false, enabled: true } : row,
    );
    setEditing(row);
  };

  return (
    <>
      <Space style={{ marginBottom: 12 }}>
        <Button type="primary" onClick={() => open("new")}>
          {t("Add transaction type")}
        </Button>
      </Space>
      <Table<TransactionType>
        rowKey="code"
        loading={rows === null}
        dataSource={rows ?? []}
        pagination={false}
        columns={[
          { title: t("Code"), dataIndex: "code" },
          {
            title: t("Title"),
            dataIndex: "title",
            render: (v: string, row) => (
              <>
                {v} {row.opening && <Tag color="blue">{t("Opening balance")}</Tag>}
              </>
            ),
          },
          {
            title: t("Action"),
            dataIndex: "action",
            render: (v: string) => <Tag>{t(actionLabel(v))}</Tag>,
          },
          {
            title: t("Feeds cost control"),
            dataIndex: "affectsCost",
            render: (v: boolean) => (v ? t("Yes") : t("No")),
          },
          {
            title: t("Enabled"),
            dataIndex: "enabled",
            render: (v: boolean, row) => (
              <Switch
                size="small"
                checked={v}
                onChange={(enabled) => act(() => api.saveType({ ...row, enabled }))}
              />
            ),
          },
          {
            title: t("Actions"),
            key: "actions",
            render: (_, row) => (
              <Button type="link" onClick={() => open(row)}>
                {t("Edit")}
              </Button>
            ),
          },
        ]}
      />
      <Modal
        open={!!editing}
        title={editing === "new" ? t("Add transaction type") : t("Edit transaction type")}
        onCancel={() => setEditing(null)}
        okText={t("Save")}
        cancelText={t("Close")}
        onOk={async () => {
          const values = await form.validateFields();
          if (await act(() => api.saveType(values))) setEditing(null);
        }}
      >
        <Form form={form} name="mhdInvType" layout="vertical">
          <Form.Item
            name="code"
            label={t("Code")}
            tooltip={t(
              "A short unique code, such as RCV-MAT, kept on each stock move. It cannot change later.",
            )}
            rules={[
              {
                required: true,
                pattern: /^[A-Z0-9][A-Z0-9_-]{0,29}$/,
                message: t("Capitals, digits, - or _"),
              },
            ]}
          >
            <Input disabled={editing !== "new"} />
          </Form.Item>
          <Form.Item
            name="title"
            label={t("Title")}
            tooltip={t("The name users see for this transaction type.")}
            rules={[{ required: true }]}
          >
            <Input />
          </Form.Item>
          <Form.Item
            name="action"
            label={t("Action")}
            tooltip={t(
              "Receive adds stock, issue takes it out, transfer moves it between warehouses, adjust corrects it up or down, count sets it to the quantity found and posts the difference.",
            )}
            rules={[{ required: true }]}
          >
            <Select
              disabled={!!editing && editing !== "new" && editing.builtIn}
              options={ACTIONS.map((a) => ({ value: a, label: t(actionLabel(a)) }))}
            />
          </Form.Item>
          <Form.Item
            name="affectsCost"
            label={t("Feeds cost control")}
            tooltip={t(
              "Its postings count as cost: workflows on the Inventory event can take only these, and the consistency check compares them with the cost entries.",
            )}
            valuePropName="checked"
          >
            <Switch />
          </Form.Item>
          <Form.Item noStyle dependencies={["action"]}>
            {({ getFieldValue }) =>
              getFieldValue("action") === "receive" ? (
                <Form.Item
                  name="opening"
                  label={t("Opening balance")}
                  tooltip={t(
                    "Stock from before the system: only as the first move of an item in a warehouse, with a unit cost above zero.",
                  )}
                  valuePropName="checked"
                >
                  <Switch />
                </Form.Item>
              ) : null
            }
          </Form.Item>
          <Form.Item
            name="enabled"
            label={t("Enabled")}
            tooltip={t("When off, documents of this type cannot be posted.")}
            valuePropName="checked"
          >
            <Switch />
          </Form.Item>
        </Form>
      </Modal>
    </>
  );
}

/**
 * The stock collections (Stock balances, Item stock) and the button that links them
 * from the items and warehouses, so their pages can show the stock.
 */
function StockFieldsCard({ api, ready }: { api: InventoryApi; ready: boolean }) {
  const { t } = useTranslation(NS);
  const { message } = App.useApp();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{
    added: string[];
    kept: string[];
    conflicts: string[];
  } | null>(null);
  const run = async () => {
    setBusy(true);
    try {
      setResult(await api.addStockFields());
    } catch (e) {
      message.error(errorText(t, e as ApiError));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card
      size="small"
      style={{ maxWidth: 720, marginTop: 24 }}
      title={
        <Space>
          {t("Stock collections")}
          <Tip
            title={t(
              "Stock balances (an item in a warehouse) and Item stock (an item in all warehouses) are read-only collections of the stock ledger's balances. Use them like any collection: in tables, charts, filters and workflows. Who sees them is set in the roles' collection permissions.",
            )}
          />
        </Space>
      }
    >
      <Space direction="vertical">
        <Button
          data-testid="mhd-inv-add-stock-fields"
          onClick={() => void run()}
          loading={busy}
          disabled={!ready}
        >
          {t("Add stock fields to items and warehouses")}
        </Button>
        <span style={{ opacity: 0.65 }}>
          {t(
            "Adds Stock (balances per warehouse) and On hand (the total) to the items, and Stock to the warehouses, so their pages can show them.",
          )}
        </span>
        {result && (
          <Alert
            data-testid="mhd-inv-stock-fields-result"
            type={result.conflicts.length ? "warning" : "success"}
            message={[
              result.added.length ? `${t("Added")}: ${result.added.join(", ")}` : "",
              result.kept.length ? `${t("Already there")}: ${result.kept.join(", ")}` : "",
              result.conflicts.length
                ? `${t("Not added, another field has this name")}: ${result.conflicts.join(", ")}`
                : "",
            ]
              .filter(Boolean)
              .join(". ")}
          />
        )}
      </Space>
    </Card>
  );
}

function StockSettingsTab({ api }: { api: InventoryApi }) {
  const { t } = useTranslation(NS);
  const { modal } = App.useApp();
  const [settings, setSettings] = useState<Settings | null>(null);
  const [rules, setRules] = useState<WarehouseRule[]>([]);
  const [metadata, setMetadata] = useState<Metadata | null>(null);
  const [newRule, setNewRule] = useState("");
  const [form] = Form.useForm<{
    lockedThrough?: dayjs.Dayjs | null;
    itemsCollection?: string;
    warehousesCollection?: string;
  }>();

  const load = useCallback(async () => {
    const [s, r, m] = await Promise.all([
      api.getSettings(),
      api.listWarehouseRules(),
      api.metadata(),
    ]);
    setSettings(s);
    setRules(r);
    setMetadata(m);
    form.setFieldsValue({
      lockedThrough: s.lockedThrough ? dayjs(s.lockedThrough) : null,
      itemsCollection: s.itemsCollection ?? undefined,
      warehousesCollection: s.warehousesCollection ?? undefined,
    });
  }, [api, form]);
  useEffect(() => {
    void load();
  }, [load]);
  const act = useAct(load);
  const collections = (metadata?.collections ?? []).map((c) => ({
    value: c.name,
    label: `${c.title} (${c.name})`,
  }));

  return (
    <>
      <Form
        name="mhdInvSettings"
        form={form}
        layout="vertical"
        style={{ maxWidth: 520 }}
        onFinish={async (v) => {
          const values = {
            lockedThrough: v.lockedThrough ? v.lockedThrough.format("YYYY-MM-DD") : null,
            itemsCollection: v.itemsCollection ?? null,
            warehousesCollection: v.warehousesCollection ?? null,
          };
          // Stock with moves needs a second yes before a collection is cleared.
          const refused = await api.saveSettings(values).then(
            () => null,
            (e: ApiError) => e,
          );
          if (refused?.code === "CONFIRM_CLEAR") {
            const yes = await modal.confirm({
              title: t("Clear the collection?"),
              content: t(
                "Stock has moves. Without the items or warehouses collection, stock pages and reports show keys in place of names, and the stock collections lose their Item and Warehouse links.",
              ),
              okText: t("Clear"),
              okButtonProps: { danger: true },
              cancelText: t("Cancel"),
            });
            if (yes) await act(() => api.saveSettings({ ...values, confirmClear: true }));
            else await load();
            return;
          }
          await act(() => (refused ? Promise.reject(refused) : Promise.resolve()));
        }}
      >
        <Form.Item
          name="lockedThrough"
          label={t("Stock period closed through")}
          tooltip={t("Postings dated on or before this day are refused.")}
        >
          <DatePicker allowClear />
        </Form.Item>
        <Form.Item
          name="itemsCollection"
          label={t("Items collection")}
          tooltip={t("For item names in stock lists, and the Item link of the stock collections.")}
        >
          <Select options={collections} allowClear showSearch />
        </Form.Item>
        <Form.Item
          name="warehousesCollection"
          label={t("Warehouses collection")}
          tooltip={t(
            "For warehouse names in stock lists, and the Warehouse link of the stock collections.",
          )}
        >
          <Select options={collections} allowClear showSearch />
        </Form.Item>
        <Button type="primary" htmlType="submit" disabled={!settings}>
          {t("Save")}
        </Button>
      </Form>

      <StockFieldsCard
        api={api}
        ready={!!(settings?.itemsCollection || settings?.warehousesCollection)}
      />

      <Card
        size="small"
        title={
          <Space>
            {t("Negative stock")}
            <Tip
              title={t(
                "By default no warehouse may go below zero. A warehouse listed here may: an issue can take more than the stock on hand.",
              )}
            />
          </Space>
        }
        style={{ marginTop: 24, maxWidth: 520 }}
      >
        <Table<WarehouseRule>
          size="small"
          rowKey="warehouse"
          dataSource={rules}
          pagination={false}
          locale={{ emptyText: t("No warehouse allows negative stock.") }}
          columns={[
            { title: t("Warehouse (key)"), dataIndex: "warehouse" },
            {
              title: t("Allow negative stock"),
              dataIndex: "allowNegative",
              render: (v: boolean, row) => (
                <Switch
                  size="small"
                  checked={v}
                  onChange={(allowNegative) =>
                    act(() => api.saveWarehouseRule({ ...row, allowNegative }))
                  }
                />
              ),
            },
          ]}
        />
        <Space style={{ marginTop: 12 }}>
          <Input
            placeholder={t("Warehouse key")}
            value={newRule}
            onChange={(e) => setNewRule(e.target.value)}
          />
          <Tip title={t("The warehouse's key, as stored in the documents' warehouse field.")} />
          <Button
            disabled={!newRule.trim()}
            onClick={async () => {
              if (
                await act(() =>
                  api.saveWarehouseRule({ warehouse: newRule.trim(), allowNegative: true }),
                )
              )
                setNewRule("");
            }}
          >
            {t("Allow negative stock")}
          </Button>
        </Space>
      </Card>
    </>
  );
}
