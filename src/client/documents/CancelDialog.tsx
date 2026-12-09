import { Alert, Button, DatePicker, Form, Input, Space, Typography } from "antd";
import dayjs, { type Dayjs } from "dayjs";
import React, { useState } from "react";
import { useTranslation } from "react-i18next";
import type { ApiError, InventoryApi, PostingResult } from "../api";
import { NS } from "../locale";
import { errorText } from "./errorText";

/** Cancels a posted document: reversing moves dated the chosen day, with a reason. */
export function CancelDialog(props: {
  api: InventoryApi;
  collection: string;
  filterByTk: string | number;
  onCancel: () => void;
  onDone: (result: PostingResult) => void;
}) {
  const { t } = useTranslation(NS);
  const [date, setDate] = useState<Dayjs>(dayjs());
  const [reason, setReason] = useState("");
  const [error, setError] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      props.onDone(
        await props.api.cancel(
          props.collection,
          props.filterByTk,
          date.format("YYYY-MM-DD"),
          reason,
        ),
      );
    } catch (e) {
      setError(e as ApiError);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div data-testid="mhd-inv-cancel-dialog">
      <Typography.Paragraph>
        {t(
          "Cancelling writes reversing stock moves at the original cost. The document stays, marked cancelled, and cannot be posted again.",
        )}
      </Typography.Paragraph>
      <Form name="mhdInvCancel" layout="vertical">
        <Form.Item
          label={t("Cancel date")}
          tooltip={t(
            "The date of the reversing stock moves. Like a posting, it cannot fall in a closed stock period.",
          )}
          required
        >
          <DatePicker value={date} onChange={(d) => d && setDate(d)} allowClear={false} />
        </Form.Item>
        <Form.Item
          label={t("Reason")}
          tooltip={t("Why the posting is cancelled; kept with the cancellation.")}
        >
          <Input.TextArea
            rows={3}
            maxLength={2000}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </Form.Item>
      </Form>
      {error && <Alert type="error" showIcon message={errorText(t, error)} />}
      <Space style={{ marginTop: 16, display: "flex", justifyContent: "flex-end" }}>
        <Button onClick={props.onCancel}>{t("Close")}</Button>
        <Button
          danger
          type="primary"
          loading={busy}
          onClick={submit}
          data-testid="mhd-inv-confirm-cancel"
        >
          {t("Cancel posting")}
        </Button>
      </Space>
    </div>
  );
}
