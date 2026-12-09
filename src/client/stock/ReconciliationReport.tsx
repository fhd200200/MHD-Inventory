import { Alert, Button, DatePicker, Space, Switch, Table, Tag, Typography } from "antd";
import dayjs, { type Dayjs } from "dayjs";
import React, { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ApiError, CostCheckRow, InventoryApi, Reconciliation, StockCheckRow } from "../api";
import { amount, money } from "../documents/MovesTable";
import { errorText } from "../documents/errorText";
import { NS } from "../locale";
import { toCsv } from "./csv";
import { LedgerTable } from "./LedgerTable";
import { Tip } from "../Tip";

type T = (key: string, options?: Record<string, unknown>) => string;

const dims = (d: Record<string, string>) =>
  Object.entries(d ?? {})
    .map(([k, v]) => `${k}: ${v}`)
    .join(", ");

/** The report as a CSV file that Excel opens (UTF-8 with a byte order mark, for Arabic). */
export function reportCsv(t: T, report: Reconciliation): string {
  const lines: unknown[][] = [
    [t("Stock consistency check"), t("As of"), report.asOf],
    [],
    [t("Stock against its moves")],
    [
      t("Item"),
      t("Warehouse"),
      t("Dimensions"),
      t("Quantity from moves"),
      t("Quantity on last move"),
      t("Balance quantity"),
      t("Value from moves"),
      t("Value on last move"),
      t("Balance value"),
      t("Result"),
    ],
    ...report.stock.rows.map((r) => [
      r.itemLabel ?? r.item,
      r.warehouseLabel ?? r.warehouse,
      dims(r.dimensions),
      r.movesQty,
      r.runningQty,
      r.balanceQty,
      r.movesValue,
      r.runningValue,
      r.balanceValue,
      r.ok ? t("Matches") : t("Differs"),
    ]),
  ];
  if (report.cost.status === "done") {
    lines.push(
      [],
      [t("Stock against cost")],
      [
        t("Document collection"),
        t("Document key"),
        t("Transaction type"),
        t("Stock value"),
        t("Cost entries"),
        t("Cost value"),
        t("Difference"),
        t("Result"),
      ],
      ...report.cost.rows.map((r) => [
        r.sourceCollectionTitle,
        r.sourceId,
        r.transactionType,
        r.stockValue,
        r.costCount,
        r.costValue,
        r.difference,
        r.ok ? t("Matches") : r.posted ? t("Differs") : t("Not posted"),
      ]),
    );
  }
  return toCsv(lines);
}

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function Summary(props: { t: T; checked: number; differences: number; what: string }) {
  const { t, checked, differences, what } = props;
  return differences === 0 ? (
    <Alert
      type="success"
      showIcon
      message={t("{{checked}} {{what}} checked: everything matches.", { checked, what })}
    />
  ) : (
    <Alert
      type="error"
      showIcon
      message={t("{{checked}} {{what}} checked: {{differences}} with a difference.", {
        checked,
        what,
        differences,
      })}
    />
  );
}

const result = (t: T) => ({
  title: t("Result"),
  dataIndex: "ok",
  render: (ok: boolean) =>
    ok ? <Tag color="success">{t("Matches")}</Tag> : <Tag color="error">{t("Differs")}</Tag>,
});

/**
 * The reconciliation report: stock against its own moves, and the value of each stock
 * document against its cost entries, up to a date. It finds differences and shows them;
 * correcting one is a deliberate entry by someone, never automatic.
 */
export function ReconciliationReport({ api }: { api: InventoryApi }) {
  const { t } = useTranslation(NS);
  const [asOf, setAsOf] = useState<Dayjs>(dayjs());
  const [all, setAll] = useState(false);
  const [report, setReport] = useState<Reconciliation | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);

  const run = useCallback(async () => {
    setBusy(true);
    try {
      setReport(await api.reconcile({ asOf: asOf.format("YYYY-MM-DD"), all }));
      setError(null);
    } catch (e) {
      setError(e as ApiError);
    } finally {
      setBusy(false);
    }
  }, [api, asOf, all]);
  useEffect(() => {
    void run();
  }, [run]);

  const qty = (v: string) => amount(v);
  const stockColumns = [
    { title: t("Item"), dataIndex: "itemLabel" },
    { title: t("Warehouse"), dataIndex: "warehouseLabel" },
    { title: t("Dimensions"), dataIndex: "dimensions", render: dims },
    { title: t("Quantity from moves"), dataIndex: "movesQty", align: "end" as const, render: qty },
    {
      title: t("Quantity on last move"),
      dataIndex: "runningQty",
      align: "end" as const,
      render: qty,
    },
    { title: t("Balance quantity"), dataIndex: "balanceQty", align: "end" as const, render: qty },
    { title: t("Value from moves"), dataIndex: "movesValue", align: "end" as const, render: money },
    {
      title: t("Value on last move"),
      dataIndex: "runningValue",
      align: "end" as const,
      render: money,
    },
    { title: t("Balance value"), dataIndex: "balanceValue", align: "end" as const, render: money },
    result(t),
  ];
  const costColumns = [
    { title: t("Document collection"), dataIndex: "sourceCollectionTitle" },
    { title: t("Document key"), dataIndex: "sourceId" },
    {
      title: t("Transaction type"),
      dataIndex: "transactionType",
      render: (v: string | null) => (v ? <Tag>{v}</Tag> : "—"),
    },
    { title: t("Stock value"), dataIndex: "stockValue", align: "end" as const, render: money },
    { title: t("Cost value"), dataIndex: "costValue", align: "end" as const, render: money },
    {
      title: t("Difference"),
      dataIndex: "difference",
      align: "end" as const,
      render: (v: string) => (
        <Typography.Text type={/^-?0\.00$/.test(v) ? undefined : "danger"}>
          {money(v)}
        </Typography.Text>
      ),
    },
    { title: t("Cost entries"), dataIndex: "costCount", align: "end" as const },
    {
      ...result(t),
      render: (ok: boolean, r: CostCheckRow) =>
        ok ? (
          <Tag color="success">{t("Matches")}</Tag>
        ) : (
          <Tag color="error">{r.posted ? t("Differs") : t("Not posted")}</Tag>
        ),
    },
  ];

  const cost = report?.cost;
  return (
    <div data-testid="mhd-inv-reconciliation">
      <Space wrap style={{ marginBottom: 12 }}>
        <Typography.Text>{t("As of")}</Typography.Text>
        <Tip title={t("Checks the stock and the cost up to the end of this day.")} />
        <DatePicker
          value={asOf}
          allowClear={false}
          onChange={(d) => d && setAsOf(d)}
          data-testid="mhd-inv-reconcile-date"
        />
        <Switch size="small" checked={all} onChange={setAll} />
        <Typography.Text>{t("Show matching rows")}</Typography.Text>
        <Tip title={t("Off: only rows with a difference. On: every row.")} />
        <Button onClick={() => void run()} loading={busy}>
          {t("Refresh")}
        </Button>
        <Button
          disabled={!report}
          onClick={() =>
            report &&
            download(`stock-consistency-check-${report.asOf}.csv`, reportCsv(t as T, report))
          }
        >
          {t("Export for Excel")}
        </Button>
      </Space>
      {error && <Alert type="error" showIcon message={errorText(t, error)} />}
      {report && (
        <>
          <Typography.Title level={5}>{t("Stock against its moves")}</Typography.Title>
          <Typography.Paragraph type="secondary">
            {t(
              "For each item and warehouse, the moves must add up to the balance, and to the running balance on the last move.",
            )}
          </Typography.Paragraph>
          <Summary
            t={t as T}
            checked={report.stock.checked}
            differences={report.stock.differences}
            what={t("balances")}
          />
          {report.stock.truncated && (
            <Alert type="warning" showIcon message={t("Only the first 2,000 rows are listed.")} />
          )}
          {report.stock.rows.length > 0 && (
            <Table<StockCheckRow>
              size="small"
              style={{ marginTop: 8 }}
              rowKey={(r) => `${r.item}|${r.warehouse}|${r.dimKey}`}
              dataSource={report.stock.rows}
              pagination={{ pageSize: 20, showSizeChanger: false }}
              columns={stockColumns}
            />
          )}

          <Typography.Title level={5} style={{ marginTop: 24 }}>
            {t("Stock against cost")}
          </Typography.Title>
          {cost?.status === "notConfigured" && (
            <Alert
              type="info"
              showIcon
              message={t(
                "The cost check is not set up. An administrator sets where the cost entries are in Inventory settings, Consistency check.",
              )}
            />
          )}
          {cost?.status === "forbidden" && (
            <Alert
              type="info"
              showIcon
              message={t("You cannot read the cost entries, so the cost check is not shown.")}
            />
          )}
          {cost?.status === "done" && (
            <>
              <Typography.Paragraph type="secondary">
                {t(
                  "For each stock document, the value of its moves must equal the total of its cost entries.",
                )}
              </Typography.Paragraph>
              <Summary
                t={t as T}
                checked={cost.checked}
                differences={cost.differences}
                what={t("documents")}
              />
              {cost.scoped && (
                <Alert
                  type="warning"
                  showIcon
                  style={{ marginTop: 8 }}
                  message={t(
                    "Only the cost entries you can see are counted, so a difference may be an entry outside your access.",
                  )}
                />
              )}
              {cost.truncated && (
                <Alert
                  type="warning"
                  showIcon
                  message={t("Only the first 2,000 rows are listed.")}
                />
              )}
              {cost.rows.length > 0 && (
                <Table<CostCheckRow>
                  size="small"
                  style={{ marginTop: 8 }}
                  rowKey={(r) => `${r.sourceCollection}|${r.sourceId}`}
                  dataSource={cost.rows}
                  pagination={{ pageSize: 20, showSizeChanger: false }}
                  columns={costColumns}
                  expandable={{
                    expandedRowRender: (r) => (
                      <LedgerTable
                        api={api}
                        sourceCollection={r.sourceCollection}
                        sourceId={r.sourceId}
                      />
                    ),
                  }}
                />
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}
