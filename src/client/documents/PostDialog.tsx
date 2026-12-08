import { Alert, Button, Space, Spin, Typography } from "antd";
import React, { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ApiError, InventoryApi, PostingResult } from "../api";
import { NS } from "../locale";
import { errorText } from "./errorText";
import { money, MovesTable, sumMoney } from "./MovesTable";

/** Shows what posting will do (a preview), then posts on confirmation. */
export function PostDialog(props: {
  api: InventoryApi;
  collection: string;
  filterByTk: string | number;
  onCancel: () => void;
  onDone: (result: PostingResult) => void;
}) {
  const { api, collection, filterByTk } = props;
  const { t } = useTranslation(NS);
  const [preview, setPreview] = useState<PostingResult | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    api
      .preview(collection, filterByTk)
      .then((p) => live && setPreview(p))
      .catch((e: ApiError) => live && setError(e));
    return () => {
      live = false;
    };
  }, [api, collection, filterByTk]);

  const post = async () => {
    setBusy(true);
    setError(null);
    try {
      props.onDone(await api.post(collection, filterByTk));
    } catch (e) {
      setError(e as ApiError);
    } finally {
      setBusy(false);
    }
  };

  const total = sumMoney((preview?.moves ?? []).map((m) => m.value));
  return (
    <div data-testid="mhd-inv-post-dialog">
      {!preview && !error && <Spin />}
      {preview && (
        <>
          <Typography.Paragraph>
            {t("Posting date")}: <b>{preview.postingDate}</b>
          </Typography.Paragraph>
          <MovesTable moves={preview.moves} after />
          <Typography.Paragraph style={{ marginTop: 12 }}>
            {t("Total value")}: <b>{money(total)}</b>
          </Typography.Paragraph>
        </>
      )}
      {error && (
        <Alert type="error" showIcon message={errorText(t, error)} style={{ marginTop: 12 }} />
      )}
      <Space style={{ marginTop: 16, display: "flex", justifyContent: "flex-end" }}>
        <Button onClick={props.onCancel}>{t("Close")}</Button>
        <Button
          type="primary"
          loading={busy}
          disabled={!preview}
          onClick={post}
          data-testid="mhd-inv-confirm-post"
        >
          {t("Post")}
        </Button>
      </Space>
    </div>
  );
}
