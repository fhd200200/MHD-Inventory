import { Alert, App, Button, DatePicker, Modal, Popconfirm, Space, Table, Typography } from "antd";
import type { Dayjs } from "dayjs";
import React, { useState } from "react";
import { useTranslation } from "react-i18next";
import type {
  ApiError,
  InventoryApi,
  Metadata,
  ProfileRow,
  RewriteChange,
  RewriteResult,
} from "../api";
import { errorText } from "../documents/errorText";
import { NS } from "../locale";
import { Tip } from "../Tip";

/** Whether a profile writes anything back after posting, so it has values to rewrite. */
export const writesBack = (row: ProfileRow) => {
  const w = row.config.writeBack;
  return !!(w && (w.unitCost || w.value || w.documentValue));
};

/**
 * "Rewrite after-posting values" of a profile: lists the posted documents whose
 * written-back values differ from their moves in the stock ledger, then writes them.
 */
export function RewriteValues({
  api,
  metadata,
  profile,
  onClose,
}: {
  api: InventoryApi;
  metadata: Metadata;
  profile: ProfileRow;
  onClose: () => void;
}) {
  const { t } = useTranslation(NS);
  const { message } = App.useApp();
  const [range, setRange] = useState<[Dayjs | null, Dayjs | null] | null>(null);
  const [result, setResult] = useState<RewriteResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const doc = metadata.collections.find((c) => c.name === profile.collectionName);
  const linesTarget = doc?.fields.find((f) => f.name === profile.config.linesField)?.target;
  const lines = metadata.collections.find((c) => c.name === linesTarget);
  const fieldTitle = (field: string, line: boolean) =>
    (line ? lines : doc)?.fields.find((f) => f.name === field)?.title ?? field;

  const input = () => ({
    collection: profile.collectionName,
    from: range?.[0]?.format("YYYY-MM-DD") ?? null,
    to: range?.[1]?.format("YYYY-MM-DD") ?? null,
  });
  const run = async (apply: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const res = await api.rewriteValues({ ...input(), apply });
      if (apply) {
        message.success(t("Values rewritten in {{count}} documents.", { count: res.changed }));
        // Listed again: nothing should be left.
        setResult(await api.rewriteValues(input()));
      } else {
        setResult(res);
      }
    } catch (e) {
      setError(errorText(t, e as ApiError));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      width={900}
      title={`${t("Rewrite after-posting values")}: ${profile.title}`}
      onCancel={onClose}
      footer={<Button onClick={onClose}>{t("Close")}</Button>}
    >
      <Typography.Paragraph type="secondary">
        {t(
          "Computes again what posting wrote back (unit costs, line values, the document total) from the stock ledger, for posted documents, and lists what differs. Rewriting changes only those values: the moves, quantities and statuses stay as they are, and each change is logged.",
        )}
      </Typography.Paragraph>
      <Space style={{ marginBottom: 12 }} wrap>
        <span>
          {t("Posting date")}{" "}
          <Tip title={t("Leave empty for every posted document of this profile.")} />
        </span>
        <DatePicker.RangePicker
          value={range}
          allowEmpty={[true, true]}
          onChange={(v) => {
            setRange(v as [Dayjs | null, Dayjs | null] | null);
            setResult(null);
          }}
        />
        <Button loading={busy} onClick={() => void run(false)} data-testid="mhd-inv-rewrite-check">
          {t("Check")}
        </Button>
        <Popconfirm
          title={t("Rewrite the values of {{count}} documents?", {
            count: result?.changed ?? 0,
          })}
          description={t(
            "Workflows on the documents and lines whose values change run as after any update.",
          )}
          disabled={!result || result.changed === 0}
          onConfirm={() => void run(true)}
        >
          <Button
            type="primary"
            danger
            loading={busy}
            disabled={!result || result.changed === 0}
            data-testid="mhd-inv-rewrite-apply"
          >
            {t("Rewrite")}
          </Button>
        </Popconfirm>
      </Space>
      {error && <Alert type="error" showIcon message={error} style={{ marginBottom: 12 }} />}
      {result?.truncated && (
        <Alert
          type="warning"
          showIcon
          style={{ marginBottom: 12 }}
          message={t("More than 500 documents: only the first 500 were checked. Narrow the dates.")}
        />
      )}
      {result && (
        <>
          <Typography.Paragraph>
            {t("{{documents}} posted documents checked; {{changed}} with values that differ.", {
              documents: result.documents,
              changed: result.changed,
            })}
          </Typography.Paragraph>
          <Table<RewriteChange>
            size="small"
            rowKey={(r) => `${r.sourceId}:${r.lineId ?? ""}:${r.field}`}
            dataSource={result.changes}
            pagination={{ pageSize: 20, hideOnSinglePage: true }}
            locale={{ emptyText: t("Every value matches the stock ledger.") }}
            columns={[
              { title: t("Document"), dataIndex: "document" },
              {
                title: t("Field"),
                key: "field",
                render: (_, r) =>
                  r.lineId
                    ? `${t("Line")} ${r.lineId}: ${fieldTitle(r.field, true)}`
                    : fieldTitle(r.field, false),
              },
              {
                title: t("Current value"),
                dataIndex: "old",
                render: (v: unknown) => (v === null || v === undefined ? "—" : String(v)),
              },
              { title: t("From the stock ledger"), dataIndex: "new" },
            ]}
          />
        </>
      )}
    </Modal>
  );
}
