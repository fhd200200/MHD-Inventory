import { Alert, Space, Switch, Table, Typography } from "antd";
import React, { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ApiError, BalanceRow, InventoryApi } from "../api";
import { amount, money } from "../documents/MovesTable";
import { errorText } from "../documents/errorText";
import { NS } from "../locale";
import { Tip } from "../Tip";

/** Current stock per item, warehouse and dimensions, with its value and average cost. */
export function BalancesTable(props: { api: InventoryApi; warehouse?: string; pageSize?: number }) {
  const { api, warehouse } = props;
  const { t } = useTranslation(NS);
  const pageSize = props.pageSize ?? 20;
  const [page, setPage] = useState(1);
  const [nonZero, setNonZero] = useState(true);
  const [data, setData] = useState<{ items: BalanceRow[]; total: number } | null>(null);
  const [error, setError] = useState<ApiError | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await api.balances({ page, pageSize, nonZero, ...(warehouse ? { warehouse } : {}) }));
      setError(null);
    } catch (e) {
      setError(e as ApiError);
    }
  }, [api, page, pageSize, nonZero, warehouse]);

  useEffect(() => {
    void load();
  }, [load]);

  const dims = (d: Record<string, string>) =>
    Object.entries(d ?? {})
      .map(([k, v]) => `${k}: ${v}`)
      .join(", ");

  return (
    <div data-testid="mhd-inv-balances">
      <Space style={{ marginBottom: 12 }}>
        <Switch
          size="small"
          checked={!nonZero}
          onChange={(v) => {
            setNonZero(!v);
            setPage(1);
          }}
        />
        <Typography.Text>{t("Show empty balances")}</Typography.Text>
        <Tip title={t("Also list stock that is now zero.")} />
      </Space>
      {error && <Alert type="error" showIcon message={errorText(t, error)} />}
      <Table<BalanceRow>
        size="small"
        rowKey="id"
        loading={!data && !error}
        dataSource={data?.items ?? []}
        locale={{ emptyText: t("No stock yet.") }}
        pagination={{
          current: page,
          pageSize,
          total: data?.total ?? 0,
          onChange: setPage,
          showSizeChanger: false,
        }}
        columns={[
          { title: t("Item"), dataIndex: "itemLabel" },
          { title: t("Warehouse"), dataIndex: "warehouseLabel" },
          { title: t("Dimensions"), dataIndex: "dimensions", render: dims },
          {
            title: t("Quantity"),
            dataIndex: "qty",
            align: "end",
            render: (v: string) => amount(v),
          },
          {
            title: t("Average cost"),
            dataIndex: "unitCost",
            align: "end",
            render: (v: string) => amount(v, 6),
          },
          {
            title: t("Value"),
            dataIndex: "value",
            align: "end",
            render: (v: string) => money(v),
          },
          { title: t("Last move"), dataIndex: "lastPostingDate" },
        ]}
      />
    </div>
  );
}
