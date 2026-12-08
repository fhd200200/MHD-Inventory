import { Tooltip, Typography } from "antd";
import React, { useEffect, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import type { Availability, LineAvailability } from "../api";
import { NS } from "../locale";
import type { AvailabilityStore } from "./availabilityStore";
import { amount } from "./MovesTable";

/**
 * One cell: the stock the line's item has in its warehouse, in the line's unit. Red,
 * with what the document needs, when the document takes more than there is.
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
  if (!line.short) return <span data-testid="mhd-inv-available">{available}</span>;
  return (
    <Tooltip
      title={t("The document needs {{needed}}; {{available}} available.", {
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
