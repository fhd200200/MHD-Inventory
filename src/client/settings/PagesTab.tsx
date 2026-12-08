import { Alert, App, Button, List, Space, Tag, Typography } from "antd";
import React, { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ApiError, InventoryApi, InventoryPages } from "../api";
import { errorText } from "../documents/errorText";
import { NS } from "../locale";
import { createInventoryPages, DEFAULT_PAGES, type DefaultPageKey } from "./pages";

/**
 * "Create inventory pages": an "Inventory" menu with a page for the stock balances, the
 * stock ledger and the reconciliation. Only missing pages are made; the others, and any
 * change made to them in the UI editor, are left as they are.
 */
export function PagesTab({ api }: { api: InventoryApi }) {
  const { t } = useTranslation(NS);
  const { message } = App.useApp();
  const [pages, setPages] = useState<InventoryPages | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setPages(await api.getPages());
      setError(null);
    } catch (e) {
      setError(e as ApiError);
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  const create = async () => {
    setBusy(true);
    try {
      const { created } = await createInventoryPages(api, (text) => t(text));
      void message.success(
        created.length
          ? t("Pages made: {{count}}. Reload the page to see them in the menu.", {
              count: created.length,
            })
          : t("Every page is there already."),
      );
      setError(null);
    } catch (e) {
      setError(e as ApiError);
    } finally {
      setBusy(false);
      await load();
    }
  };

  // A page whose block is not saved yet is not made yet.
  const made = (key: "group" | DefaultPageKey) =>
    !!pages?.[key] && (key === "group" || !pages.pending?.[key]);
  const missing = !made("group") || DEFAULT_PAGES.some((p) => !made(p.key));
  return (
    <Space direction="vertical" style={{ width: "100%" }} data-testid="mhd-inv-pages">
      <Typography.Paragraph>
        {t(
          "Makes an Inventory menu with ready pages. They are ordinary pages: change them in the UI editor as you like. Pages already made are left as they are; a deleted one is made again.",
        )}
      </Typography.Paragraph>
      {error && <Alert type="error" showIcon message={errorText(t, error)} />}
      <List
        size="small"
        bordered
        loading={!pages && !error}
        dataSource={[{ key: "group" as const, title: "Inventory" }, ...DEFAULT_PAGES]}
        renderItem={(page) => (
          <List.Item>
            <span>{t(page.title)}</span>
            {made(page.key) ? <Tag color="green">{t("Made")}</Tag> : <Tag>{t("Not made")}</Tag>}
          </List.Item>
        )}
      />
      <Button type="primary" loading={busy} disabled={!missing} onClick={() => void create()}>
        {t("Create inventory pages")}
      </Button>
    </Space>
  );
}
