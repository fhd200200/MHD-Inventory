import { Tooltip, Typography } from "antd";
import React, { useEffect, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import type { Availability, LineAvailability } from "../api";
import { NS } from "../locale";
import type { AvailabilityStore } from "./availabilityStore";
import { amount } from "./MovesTable";

/**
 * One cell: the stock the line's item has in its warehouse, in the line's unit. Red,
 * with what the document needs, when the document takes more than there is. On a count,
 * the stock on the books and the difference the count posts.
 */
export function AvailableCell(props: {
  store: AvailabilityStore;
  pick: (result: Availability) => LineAvailability | undefined;
}) {
  const { store, pick } = props;
  const { t } = useTranslation(NS);
  const result = useSyncExternalStore(store.subscribe, store.get);
  useEffect(() => {
    store.check();
  });
  const line = result?.open ? pick(result) : undefined;
  if (!line || line.available === null) return null;
  const available = amount(line.available);
  if (line.difference !== undefined && line.difference !== null) {
    // A count: the stock on the books, and what the count posts against it.
    const difference = Number(line.difference);
    const signed = `${difference > 0 ? "+" : ""}${amount(line.difference)}`;
    return (
      <Tooltip
        title={t("On the books: {{book}}. Found: {{difference}} against it.", {
          book: available,
          difference: signed,
        })}
      >
        <span>
          <span data-testid="mhd-inv-book">{available}</span>{" "}
          <Typography.Text
            type={difference < 0 ? "danger" : difference > 0 ? "success" : "secondary"}
            data-testid="mhd-inv-difference"
          >
            ({signed})
          </Typography.Text>
        </span>
      </Tooltip>
    );
  }
  if (!line.short) return <span data-testid="mhd-inv-available">{available}</span>;
  return (
    <Tooltip
      title={t("This line needs {{needed}}; {{available}} available.", {
        needed: amount(line.needed ?? ""),
        available,
      })}
    >
      <Typography.Text type="danger" strong data-testid="mhd-inv-available-short">
        {available}
      </Typography.Text>
    </Tooltip>
  );
}
