import { Table, Typography } from "antd";
import React from "react";
import { useTranslation } from "react-i18next";
import type { Move } from "../api";
import { NS } from "../locale";

/** Numbers as stored ("1234.5000"), shown with separators and without trailing zeros. */
export function amount(value: string | null | undefined, maxDecimals = 4): string {
  if (value === null || value === undefined || value === "") return "";
  const [whole = "0", fraction = ""] = value.replace(/^-/, "").split(".");
  const trimmed = fraction.slice(0, maxDecimals).replace(/0+$/, "");
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${value.startsWith("-") ? "-" : ""}${grouped}${trimmed ? `.${trimmed}` : ""}`;
}

/** Formats a money amount with exactly two decimals, e.g. "1,250.00". */
export function money(value: string | null | undefined): string {
  if (value === null || value === undefined || value === "") return "";
  const [whole = "0", fraction = ""] = value.replace(/^-/, "").split(".");
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${value.startsWith("-") ? "-" : ""}${grouped}.${fraction.padEnd(2, "0").slice(0, 2)}`;
}

/** Adds decimal strings exactly (as hundredths), for totals of money values. */
export function sumMoney(values: string[]): string {
  const cents = values.reduce((sum, v) => {
    const negative = v.startsWith("-");
    const [whole = "0", fraction = ""] = v.replace(/^-/, "").split(".");
    const c = BigInt(whole || "0") * 100n + BigInt(fraction.padEnd(2, "0").slice(0, 2));
    return sum + (negative ? -c : c);
  }, 0n);
  const abs = cents < 0n ? -cents : cents;
  return `${cents < 0n ? "-" : ""}${abs / 100n}.${String(abs % 100n).padStart(2, "0")}`;
}

/**
 * The moves of a posting (or a preview): item, warehouse, quantity, cost and value, and the
 * variance when a move has one (such as a landed cost's share of goods already issued).
 */
export function MovesTable({ moves, after = false }: { moves: Move[]; after?: boolean }) {
  const { t } = useTranslation(NS);
  const signed = (v: string) => (
    <Typography.Text type={v.startsWith("-") ? "danger" : "success"}>{amount(v)}</Typography.Text>
  );
  const variance = moves.some((m) => m.variance && !/^-?0*(\.0*)?$/.test(m.variance));
  return (
    <Table<Move>
      size="small"
      rowKey={(m, i) => m.id || `${m.lineId}-${m.warehouse}-${i}`}
      dataSource={moves}
      pagination={false}
      columns={[
        { title: t("Item"), key: "item", render: (_, m) => m.itemLabel ?? m.item },
        {
          title: t("Warehouse"),
          key: "warehouse",
          render: (_, m) => m.warehouseLabel ?? m.warehouse,
        },
        { title: t("Quantity"), dataIndex: "qty", align: "end", render: signed },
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
        ...(variance
          ? [
              {
                title: t("Variance"),
                dataIndex: "variance",
                align: "end" as const,
                render: (v: string) => money(v),
              },
            ]
          : []),
        ...(after
          ? [
              {
                title: t("Stock after"),
                dataIndex: "qtyAfter",
                align: "end" as const,
                render: (v: string) => amount(v),
              },
            ]
          : []),
      ]}
    />
  );
}
