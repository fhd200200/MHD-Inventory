import { Alert, Button, DatePicker, Select, Space, Table, Typography } from "antd";
import dayjs, { type Dayjs } from "dayjs";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type {
  Amounts,
  ApiError,
  InventoryApi,
  MovementSummary,
  Option,
  SummaryGrouping,
  SummaryQuery,
  SummaryRow,
} from "../api";
import { amount, money } from "../documents/MovesTable";
import { errorText } from "../documents/errorText";
import { NS } from "../locale";
import { Tip } from "../Tip";
import { download } from "./ReconciliationReport";
import { StockLedger } from "./StockLedger";

type T = (key: string, options?: Record<string, unknown>) => string;

/** The texts of the Excel file, in the reader's language. */
export const SUMMARY_WORKBOOK_TEXTS = [
  "Stock movement summary",
  "Period",
  "Item",
  "Warehouse",
  "Opening quantity",
  "Opening value",
  "In quantity",
  "In value",
  "Out quantity",
  "Out value",
  "Closing quantity",
  "Closing value",
  "Average cost",
  "Total",
  "Only the first 2,000 rows are listed; the total covers all.",
  "Transfers between warehouses are left out of In and Out.",
  "In and Out hold only the chosen transaction type; opening and closing are the whole stock.",
];

const RANGE_FORMAT = "YYYY-MM-DD";

/**
 * The stock movement summary of a period: per item and warehouse, the stock at the start,
 * what came in, what went out and the stock at the end, in quantity and value (as SAP's
 * MB5B and ERPNext's Stock Balance). A row opens its moves in the stock ledger.
 */
export function MovementSummaryReport({ api }: { api: InventoryApi }) {
  const { t, i18n } = useTranslation(NS);
  const [range, setRange] = useState<[Dayjs, Dayjs]>([dayjs().startOf("month"), dayjs()]);
  const [groupBy, setGroupBy] = useState<SummaryGrouping>("itemWarehouse");
  const [item, setItem] = useState<string>();
  const [warehouse, setWarehouse] = useState<string>();
  const [type, setType] = useState<string>();
  const [options, setOptions] = useState<{
    items: Option[];
    warehouses: Option[];
    types: Option[];
  } | null>(null);
  const [report, setReport] = useState<MovementSummary | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    api.ledgerFilters().then(setOptions, (e: ApiError) => setError(e));
  }, [api]);

  const query = useCallback(
    (): SummaryQuery => ({
      fromDate: range[0].format(RANGE_FORMAT),
      toDate: range[1].format(RANGE_FORMAT),
      groupBy,
      ...(item ? { item } : {}),
      ...(warehouse ? { warehouse } : {}),
      ...(type ? { transactionType: type } : {}),
    }),
    [range, groupBy, item, warehouse, type],
  );

  // The query of the report on screen, for its rows' ledgers and its export.
  const [shownQuery, setShownQuery] = useState<SummaryQuery | null>(null);
  // A newer request wins: an answer to an older one, arriving later, is dropped.
  const latest = useRef(0);
  const run = useCallback(async () => {
    const asked = query();
    const id = ++latest.current;
    setBusy(true);
    try {
      const answer = await api.movementSummary(asked);
      if (id !== latest.current) return;
      setReport(answer);
      setShownQuery(asked);
      setError(null);
    } catch (e) {
      if (id === latest.current) setError(e as ApiError);
    } finally {
      if (id === latest.current) setBusy(false);
    }
  }, [api, query]);

  useEffect(() => {
    void run();
  }, [run]);

  const exportExcel = async () => {
    if (!report || !shownQuery) return;
    setExporting(true);
    try {
      const labels = Object.fromEntries(SUMMARY_WORKBOOK_TEXTS.map((k) => [k, (t as T)(k)]));
      const file = await api.movementSummaryExport(shownQuery, {
        labels,
        rtl: i18n.dir?.() === "rtl",
      });
      download(`stock-movement-summary-${report.fromDate}-${report.toDate}.xlsx`, file);
      setError(null);
    } catch (e) {
      setError(e as ApiError);
    } finally {
      setExporting(false);
    }
  };

  const pair = (title: string, key: "opening" | "in" | "out" | "closing") => ({
    title,
    children: [
      {
        title: t("Quantity"),
        key: `${key}Qty`,
        align: "end" as const,
        render: (_: unknown, r: { [k in typeof key]: Amounts }) => amount(r[key].qty),
      },
      {
        title: t("Value"),
        key: `${key}Value`,
        align: "end" as const,
        render: (_: unknown, r: { [k in typeof key]: Amounts }) => money(r[key].value),
      },
    ],
  });
  const shown = report?.groupBy ?? groupBy;
  const columns = [
    ...(shown !== "warehouse" ? [{ title: t("Item"), dataIndex: "itemLabel" }] : []),
    ...(shown !== "item" ? [{ title: t("Warehouse"), dataIndex: "warehouseLabel" }] : []),
    pair(t("Opening"), "opening"),
    pair(t("In"), "in"),
    pair(t("Out"), "out"),
    pair(t("Closing"), "closing"),
    {
      title: t("Average cost"),
      dataIndex: "averageCost",
      align: "end" as const,
      render: (v: string | null) => (v === null ? "" : amount(v, 6)),
    },
  ];
  const keyColumns = shown === "itemWarehouse" ? 2 : 1;

  const select = (
    testId: string,
    placeholder: string,
    choices: Option[] | undefined,
    value: string | undefined,
    set: (v?: string) => void,
  ) => (
    <Select
      data-testid={testId}
      style={{ minWidth: 170 }}
      allowClear
      showSearch
      optionFilterProp="label"
      placeholder={placeholder}
      options={choices ?? []}
      loading={!options && !error}
      value={value}
      onChange={(v?: string) => set(v)}
    />
  );

  const totals = report?.totals;
  return (
    <div data-testid="mhd-inv-movement-summary">
      <Space wrap style={{ marginBottom: 12 }}>
        <DatePicker.RangePicker
          data-testid="mhd-inv-summary-period"
          value={range}
          allowClear={false}
          onChange={(v) => v && v[0] && v[1] && setRange([v[0], v[1]])}
        />
        <Tip title={t("The period, both days included.")} />
        <Select<SummaryGrouping>
          data-testid="mhd-inv-summary-group"
          style={{ minWidth: 170 }}
          value={groupBy}
          onChange={setGroupBy}
          options={[
            { value: "itemWarehouse", label: t("By item and warehouse") },
            { value: "item", label: t("By item") },
            { value: "warehouse", label: t("By warehouse") },
          ]}
        />
        {select("mhd-inv-summary-item", t("Item"), options?.items, item, setItem)}
        {select(
          "mhd-inv-summary-warehouse",
          t("Warehouse"),
          options?.warehouses,
          warehouse,
          setWarehouse,
        )}
        {select("mhd-inv-summary-type", t("Transaction type"), options?.types, type, setType)}
        <Button onClick={() => void run()} loading={busy}>
          {t("Refresh")}
        </Button>
        <Button disabled={!report} loading={exporting} onClick={() => void exportExcel()}>
          {t("Export to Excel")}
        </Button>
      </Space>
      {error && <Alert type="error" showIcon message={errorText(t, error)} />}
      {report?.transfersLeftOut && (
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 8 }}
          message={t("Transfers between warehouses are left out of In and Out.")}
        />
      )}
      {report?.transactionType && (
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 8 }}
          message={t(
            "In and Out hold only the chosen transaction type; opening and closing are the whole stock.",
          )}
        />
      )}
      {report?.truncated && (
        <Alert
          type="warning"
          showIcon
          style={{ marginBottom: 8 }}
          message={t("Only the first 2,000 rows are listed; the total covers all.")}
        />
      )}
      <Table<SummaryRow>
        size="small"
        bordered
        loading={busy}
        rowKey={(r) => `${r.item}|${r.warehouse}`}
        dataSource={report?.items ?? []}
        locale={{ emptyText: t("No stock in this period.") }}
        pagination={{ pageSize: 50, showSizeChanger: false }}
        scroll={{ x: "max-content" }}
        columns={columns}
        expandable={{
          expandedRowRender: (r) => (
            <StockLedger
              api={api}
              initial={{
                fromDate: report?.fromDate,
                toDate: report?.toDate,
                // The row's item and warehouse, or the report's filter where the
                // grouping leaves one out.
                ...(r.item || shownQuery?.item ? { item: r.item || shownQuery?.item } : {}),
                ...(r.warehouse || shownQuery?.warehouse
                  ? { warehouse: r.warehouse || shownQuery?.warehouse }
                  : {}),
                ...(report?.transactionType ? { transactionType: report.transactionType } : {}),
              }}
            />
          ),
        }}
        summary={() =>
          totals && report?.items.length ? (
            <Table.Summary fixed>
              <Table.Summary.Row style={{ fontWeight: 600 }}>
                <Table.Summary.Cell index={0} />
                <Table.Summary.Cell index={1} colSpan={keyColumns}>
                  {t("Total")}
                </Table.Summary.Cell>
                {(["opening", "in", "out", "closing"] as const).flatMap((k, i) => [
                  <Table.Summary.Cell key={`${k}q`} index={2 + i * 2} align="end">
                    {amount(totals[k].qty)}
                  </Table.Summary.Cell>,
                  <Table.Summary.Cell key={`${k}v`} index={3 + i * 2} align="end">
                    {money(totals[k].value)}
                  </Table.Summary.Cell>,
                ])}
                <Table.Summary.Cell index={10} align="end">
                  {totals.averageCost === null ? "" : amount(totals.averageCost, 6)}
                </Table.Summary.Cell>
              </Table.Summary.Row>
            </Table.Summary>
          ) : null
        }
      />
      <Typography.Paragraph type="secondary" style={{ marginTop: 8 }}>
        {t(
          "Values are at each move's cost when it was posted. A cancellation lowers the column of what it reverses. Open a row to see its moves.",
        )}
      </Typography.Paragraph>
    </div>
  );
}
