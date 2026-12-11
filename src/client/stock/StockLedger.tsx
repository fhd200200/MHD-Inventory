import { Alert, DatePicker, Select, Space, Table, Tag } from "antd";
import dayjs from "dayjs";
import React, { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ApiError, InventoryApi, LedgerRow, Option } from "../api";
import { amount, money } from "../documents/MovesTable";
import { errorText } from "../documents/errorText";
import { NS } from "../locale";
import { Tip } from "../Tip";

const PAGE_SIZE = 20;

/** A date picker's value: only its day is sent. */
type Day = { format: (pattern: string) => string } | null;

export type Filters = {
  item?: string;
  warehouse?: string;
  transactionType?: string;
  fromDate?: string;
  toDate?: string;
};

/**
 * The stock ledger of every document, newest first, narrowed by item, warehouse,
 * transaction type and posting dates (as ERPNext's Stock Ledger or SAP's MB51).
 */
export function StockLedger(props: { api: InventoryApi; initial?: Filters }) {
  const { api, initial } = props;
  const { t } = useTranslation(NS);
  const [filters, setFilters] = useState<Filters>(initial ?? {});
  const [page, setPage] = useState(1);
  const [options, setOptions] = useState<{
    items: Option[];
    warehouses: Option[];
    types: Option[];
  } | null>(null);
  const [data, setData] = useState<{ items: LedgerRow[]; total: number } | null>(null);
  // Each request keeps its own error: moves that load do not hide filters that did not.
  const [error, setError] = useState<ApiError | null>(null);
  const [filtersError, setFiltersError] = useState<ApiError | null>(null);
  const request = useRef(0);
  // True from each request until its own answer: rows still shown are the last answer's.
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    api.ledgerFilters().then(setOptions, (e: ApiError) => setFiltersError(e));
  }, [api]);

  useEffect(() => {
    // Answers can come back out of order: only the one for what is shown now counts.
    const mine = ++request.current;
    setLoading(true);
    api.moves({ ...filters, page, pageSize: PAGE_SIZE }).then(
      (result) => {
        if (mine !== request.current) return;
        setData(result);
        setError(null);
        setLoading(false);
      },
      (e: ApiError) => {
        if (mine !== request.current) return;
        setError(e);
        setLoading(false);
      },
    );
  }, [api, filters, page]);

  const narrow = (change: Filters) => {
    setFilters((f) => ({ ...f, ...change }));
    setPage(1);
  };
  const day = (value: Day) => (value ? value.format("YYYY-MM-DD") : undefined);
  const select = (
    testId: string,
    placeholder: string,
    choices: Option[] | undefined,
    key: "item" | "warehouse" | "transactionType",
  ) => (
    <Select
      data-testid={testId}
      style={{ minWidth: 180 }}
      allowClear
      showSearch
      optionFilterProp="label"
      placeholder={placeholder}
      options={choices ?? []}
      loading={!options && !filtersError}
      value={filters[key]}
      onChange={(value?: string) => narrow({ [key]: value })}
    />
  );

  return (
    <div data-testid="mhd-inv-stock-ledger">
      <Space wrap style={{ marginBottom: 12 }}>
        {select("mhd-inv-ledger-item", t("Item"), options?.items, "item")}
        {select("mhd-inv-ledger-warehouse", t("Warehouse"), options?.warehouses, "warehouse")}
        {select("mhd-inv-ledger-type", t("Transaction type"), options?.types, "transactionType")}
        <DatePicker
          data-testid="mhd-inv-ledger-from"
          placeholder={t("From")}
          defaultValue={initial?.fromDate ? dayjs(initial.fromDate) : undefined}
          onChange={(value: Day) => narrow({ fromDate: day(value) })}
        />
        <DatePicker
          data-testid="mhd-inv-ledger-to"
          placeholder={t("To")}
          defaultValue={initial?.toDate ? dayjs(initial.toDate) : undefined}
          onChange={(value: Day) => narrow({ toDate: day(value) })}
        />
        <Tip
          title={t(
            "Narrow the moves by item, warehouse, transaction type and posting dates; both dates are included.",
          )}
        />
      </Space>
      {filtersError && <Alert type="error" showIcon message={errorText(t, filtersError)} />}
      {error && <Alert type="error" showIcon message={errorText(t, error)} />}
      <Table<LedgerRow>
        size="small"
        rowKey="id"
        loading={loading}
        dataSource={data?.items ?? []}
        locale={{ emptyText: t("No moves.") }}
        pagination={{
          current: page,
          pageSize: PAGE_SIZE,
          total: data?.total ?? 0,
          onChange: setPage,
          showSizeChanger: false,
        }}
        columns={[
          { title: t("Date"), dataIndex: "postingDate" },
          {
            title: t("Document"),
            key: "document",
            render: (_, r) => r.documentLabel ?? r.sourceId,
          },
          {
            title: t("Type"),
            key: "type",
            render: (_, r) => (
              <Tag color={r.reversalOfId ? "red" : "blue"}>
                {r.reversalOfId ? t("Reversal") : r.transactionType}
              </Tag>
            ),
          },
          { title: t("Item"), dataIndex: "itemLabel" },
          { title: t("Warehouse"), dataIndex: "warehouseLabel" },
          {
            title: t("In"),
            key: "in",
            align: "end",
            render: (_, r) => (r.qty.startsWith("-") ? "" : amount(r.qty)),
          },
          {
            title: t("Out"),
            key: "out",
            align: "end",
            render: (_, r) => (r.qty.startsWith("-") ? amount(r.qty.slice(1)) : ""),
          },
          {
            title: t("Stock after"),
            dataIndex: "qtyAfter",
            align: "end",
            render: (v: string) => amount(v),
          },
          {
            title: t("Value"),
            dataIndex: "value",
            align: "end",
            render: (v: string) => money(v),
          },
          {
            title: t("Value after"),
            dataIndex: "valueAfter",
            align: "end",
            render: (v: string) => money(v),
          },
        ]}
      />
    </div>
  );
}
