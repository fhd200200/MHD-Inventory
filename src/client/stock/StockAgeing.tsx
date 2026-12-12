import {
  Alert,
  Button,
  DatePicker,
  Input,
  InputNumber,
  Select,
  Space,
  Table,
  Typography,
} from "antd";
import dayjs, { type Dayjs } from "dayjs";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type {
  AgeingGrouping,
  AgeingQuery,
  AgeingRow,
  ApiError,
  InventoryApi,
  Option,
  StockAgeing,
} from "../api";
import { amount, money } from "../documents/MovesTable";
import { errorText } from "../documents/errorText";
import { NS } from "../locale";
import { Tip } from "../Tip";
import { download } from "./ReconciliationReport";
import { StockLedger } from "./StockLedger";

type T = (key: string, options?: Record<string, unknown>) => string;

/** The texts of the Excel file, in the reader's language. */
export const AGEING_WORKBOOK_TEXTS = [
  "Stock ageing",
  "As of",
  "Item",
  "Warehouse",
  "Quantity",
  "Value",
  "Average age (days)",
  "Oldest (days)",
  "Last issue",
  "Days since last issue",
  "Over {{days}}",
  "Total",
  "Only the first 2,000 rows are listed; the total covers all.",
  "Only stock not issued for {{days}} days or more, or never issued and held that long.",
  "Transfers between warehouses are left out: stock keeps the age it came in with.",
];

const DAY_FORMAT = "YYYY-MM-DD";
const DEFAULT_RANGES = "30, 60, 90, 120";

/** "30, 60, 90" as [30, 60, 90]; null when it is not rising whole days (1 to 6 of them). */
export function parseRanges(text: string): number[] | null {
  const parts = text
    .split(/[,،\s]+/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length < 1 || parts.length > 6 || parts.some((p) => !/^\d+$/.test(p))) return null;
  const days = parts.map(Number);
  if (days.some((d, i) => d < 1 || d > 3650 || (i > 0 && d <= (days[i - 1] ?? 0)))) return null;
  return days;
}

/** The ranges' names: "0–30", "31–60", …, "Over 120". */
export function rangeNames(ranges: number[], over: string): string[] {
  return [
    ...ranges.map((d, i) => `${i === 0 ? 0 : (ranges[i - 1] ?? 0) + 1}–${d}`),
    over.replace("{{days}}", String(ranges[ranges.length - 1] ?? 0)),
  ];
}

/**
 * The age of the stock on hand on a day, in age ranges (as ERPNext's Stock Ageing and
 * Dynamics 365's Inventory aging), with each row's last issue: with "Not issued for",
 * only the slow-moving stock (as SAP's MC46). A row opens its moves in the stock ledger.
 */
export function StockAgeingReport({ api }: { api: InventoryApi }) {
  const { t, i18n } = useTranslation(NS);
  const [asOf, setAsOf] = useState<Dayjs>(dayjs());
  const [groupBy, setGroupBy] = useState<AgeingGrouping>("itemWarehouse");
  const [item, setItem] = useState<string>();
  const [warehouse, setWarehouse] = useState<string>();
  const [rangesText, setRangesText] = useState(DEFAULT_RANGES);
  const [notIssuedFor, setNotIssuedFor] = useState<number | null>(null);
  const [options, setOptions] = useState<{ items: Option[]; warehouses: Option[] } | null>(null);
  const [report, setReport] = useState<StockAgeing | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);
  const [exporting, setExporting] = useState(false);
  const ranges = parseRanges(rangesText);

  useEffect(() => {
    api.ledgerFilters().then(setOptions, (e: ApiError) => setError(e));
  }, [api]);

  // Wrong ranges keep the last good ones until they are fixed.
  const goodRanges = useRef<number[]>(parseRanges(DEFAULT_RANGES) ?? []);
  if (ranges) goodRanges.current = ranges;
  const rangesKey = (ranges ?? goodRanges.current).join(",");
  const query = useCallback(
    (): AgeingQuery => ({
      asOf: asOf.format(DAY_FORMAT),
      ranges: rangesKey.split(",").map(Number),
      groupBy,
      ...(item ? { item } : {}),
      ...(warehouse ? { warehouse } : {}),
      ...(notIssuedFor ? { notIssuedFor } : {}),
    }),
    [asOf, rangesKey, groupBy, item, warehouse, notIssuedFor],
  );

  // The query of the report on screen, for its rows' ledgers and its export.
  const [shownQuery, setShownQuery] = useState<AgeingQuery | null>(null);
  // A newer request wins: an answer to an older one, arriving later, is dropped.
  const latest = useRef(0);
  const run = useCallback(async () => {
    const asked = query();
    const id = ++latest.current;
    setBusy(true);
    try {
      const answer = await api.stockAgeing(asked);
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
      const labels = Object.fromEntries(AGEING_WORKBOOK_TEXTS.map((k) => [k, (t as T)(k)]));
      const file = await api.stockAgeingExport(shownQuery, {
        labels,
        rtl: i18n.dir?.() === "rtl",
      });
      download(`stock-ageing-${report.asOf}.xlsx`, file);
      setError(null);
    } catch (e) {
      setError(e as ApiError);
    } finally {
      setExporting(false);
    }
  };

  const names = rangeNames(report?.ranges ?? goodRanges.current, (t as T)("Over {{days}}"));
  const shown = report?.groupBy ?? groupBy;
  const columns = [
    { title: t("Item"), dataIndex: "itemLabel", fixed: "left" as const },
    ...(shown === "itemWarehouse" ? [{ title: t("Warehouse"), dataIndex: "warehouseLabel" }] : []),
    {
      title: t("On hand"),
      children: [
        {
          title: t("Quantity"),
          key: "qty",
          align: "end" as const,
          render: (_: unknown, r: AgeingRow) => amount(r.qty),
        },
        {
          title: t("Value"),
          key: "value",
          align: "end" as const,
          render: (_: unknown, r: AgeingRow) => money(r.value),
        },
      ],
    },
    {
      title: t("Age (days)"),
      children: names.map((name, i) => ({
        title: name,
        key: `range${i}`,
        align: "end" as const,
        render: (_: unknown, r: AgeingRow) => {
          const b = r.buckets[i];
          if (!b || Number(b.qty) === 0) return "";
          return (
            <span data-testid="mhd-inv-ageing-range">
              {amount(b.qty)}
              <Typography.Text type="secondary" style={{ display: "block", fontSize: 12 }}>
                {money(b.value)}
              </Typography.Text>
            </span>
          );
        },
      })),
    },
    {
      title: t("Average age (days)"),
      dataIndex: "averageAge",
      align: "end" as const,
      render: (v: string) => amount(v, 1),
    },
    { title: t("Oldest (days)"), dataIndex: "oldestAge", align: "end" as const },
    { title: t("Last issue"), dataIndex: "lastIssue", render: (v: string | null) => v ?? "" },
    {
      title: t("Days since last issue"),
      dataIndex: "daysSinceIssue",
      align: "end" as const,
      render: (v: number | null) => (v === null ? t("Never") : v),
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
    <div data-testid="mhd-inv-stock-ageing">
      <Space wrap style={{ marginBottom: 12 }}>
        <DatePicker
          data-testid="mhd-inv-ageing-as-of"
          value={asOf}
          allowClear={false}
          onChange={(v) => v && setAsOf(v)}
        />
        <Tip title={t("The stock on hand at the end of this day, and its age on it.")} />
        <Select<AgeingGrouping>
          data-testid="mhd-inv-ageing-group"
          style={{ minWidth: 170 }}
          value={groupBy}
          onChange={setGroupBy}
          options={[
            { value: "itemWarehouse", label: t("By item and warehouse") },
            { value: "item", label: t("By item") },
          ]}
        />
        {select("mhd-inv-ageing-item", t("Item"), options?.items, item, setItem)}
        {select(
          "mhd-inv-ageing-warehouse",
          t("Warehouse"),
          options?.warehouses,
          warehouse,
          setWarehouse,
        )}
        <Space.Compact>
          <Input
            data-testid="mhd-inv-ageing-ranges"
            addonBefore={t("Age ranges (days)")}
            style={{ width: 280 }}
            value={rangesText}
            status={ranges ? undefined : "error"}
            onChange={(e) => setRangesText(e.target.value)}
          />
        </Space.Compact>
        <Tip
          title={t(
            "The upper end of each range, rising, such as 30, 60, 90, 120. Older stock goes in the last column.",
          )}
        />
        <InputNumber
          data-testid="mhd-inv-ageing-not-issued"
          addonBefore={t("Not issued for (days)")}
          min={1}
          precision={0}
          style={{ width: 240 }}
          value={notIssuedFor}
          onChange={(v) => setNotIssuedFor(v ?? null)}
        />
        <Tip
          title={t(
            "Slow-moving stock: only what was not issued for this many days, or was never issued and held that long. Returns to the supplier and transfers are not issues.",
          )}
        />
        <Button onClick={() => void run()} loading={busy}>
          {t("Refresh")}
        </Button>
        <Button disabled={!report} loading={exporting} onClick={() => void exportExcel()}>
          {t("Export to Excel")}
        </Button>
      </Space>
      {!ranges && (
        <Alert
          type="error"
          showIcon
          style={{ marginBottom: 8 }}
          message={t("Enter up to six rising whole numbers of days, such as 30, 60, 90, 120.")}
        />
      )}
      {error && <Alert type="error" showIcon message={errorText(t, error)} />}
      {report?.transfersLeftOut && (
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 8 }}
          message={t(
            "Transfers between warehouses are left out: stock keeps the age it came in with.",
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
      <Table<AgeingRow>
        size="small"
        bordered
        loading={busy}
        rowKey={(r) => `${r.item}|${r.warehouse}`}
        dataSource={report?.items ?? []}
        locale={{ emptyText: t("No stock on hand.") }}
        pagination={{ pageSize: 50, showSizeChanger: false }}
        scroll={{ x: "max-content" }}
        columns={columns}
        expandable={{
          expandedRowRender: (r) => (
            <StockLedger
              api={api}
              initial={{
                toDate: report?.asOf,
                item: r.item,
                ...(r.warehouse || shownQuery?.warehouse
                  ? { warehouse: r.warehouse || shownQuery?.warehouse }
                  : {}),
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
                <Table.Summary.Cell index={2} align="end">
                  {amount(totals.qty)}
                </Table.Summary.Cell>
                <Table.Summary.Cell index={3} align="end">
                  {money(totals.value)}
                </Table.Summary.Cell>
                {totals.buckets.map((b, i) => (
                  <Table.Summary.Cell key={i} index={4 + i} align="end">
                    {Number(b.qty) === 0 ? "" : amount(b.qty)}
                    {Number(b.qty) === 0 ? null : (
                      <Typography.Text type="secondary" style={{ display: "block", fontSize: 12 }}>
                        {money(b.value)}
                      </Typography.Text>
                    )}
                  </Table.Summary.Cell>
                ))}
                <Table.Summary.Cell index={4 + totals.buckets.length} colSpan={4} />
              </Table.Summary.Row>
            </Table.Summary>
          ) : null
        }
      />
      <Typography.Paragraph type="secondary" style={{ marginTop: 8 }}>
        {t(
          "The stock on hand is taken from the latest receipts back, so each part is as old as the receipt it came with. Each range's value is its share of the stock value, at the moving average. Open a row to see its moves.",
        )}
      </Typography.Paragraph>
    </div>
  );
}
