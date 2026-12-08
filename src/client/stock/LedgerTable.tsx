import { Alert, Table, Tag } from "antd";
import React, { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ApiError, InventoryApi, LedgerRow } from "../api";
import { amount, money } from "../documents/MovesTable";
import { errorText } from "../documents/errorText";
import { NS } from "../locale";

/** The ledger moves of one document (in its popup), newest first. */
export function LedgerTable(props: {
  api: InventoryApi;
  sourceCollection?: string;
  sourceId?: string | number;
}) {
  const { api, sourceCollection, sourceId } = props;
  const { t } = useTranslation(NS);
  const [page, setPage] = useState(1);
  const [data, setData] = useState<{ items: LedgerRow[]; total: number } | null>(null);
  const [error, setError] = useState<ApiError | null>(null);

  const load = useCallback(async () => {
    if (!sourceCollection || sourceId === undefined) return;
    try {
      setData(await api.moves({ sourceCollection, sourceId, page, pageSize: 20 }));
      setError(null);
    } catch (e) {
      setError(e as ApiError);
    }
  }, [api, sourceCollection, sourceId, page]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!sourceCollection || sourceId === undefined) {
    return <Alert type="info" message={t("Add this block to a document's popup.")} />;
  }
  return (
    <div data-testid="mhd-inv-ledger">
      {error && <Alert type="error" showIcon message={errorText(t, error)} />}
      <Table<LedgerRow>
        size="small"
        rowKey="id"
        loading={!data && !error}
        dataSource={data?.items ?? []}
        locale={{ emptyText: t("Not posted yet.") }}
        pagination={{
          current: page,
          pageSize: 20,
          total: data?.total ?? 0,
          onChange: setPage,
          showSizeChanger: false,
        }}
        columns={[
          { title: t("Date"), dataIndex: "postingDate" },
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
            title: t("Quantity"),
            dataIndex: "qty",
            align: "end",
            render: (v: string) => amount(v),
          },
          {
            title: t("Unit cost"),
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
          {
            title: t("Stock after"),
            dataIndex: "qtyAfter",
            align: "end",
            render: (v: string) => amount(v),
          },
        ]}
      />
    </div>
  );
}
