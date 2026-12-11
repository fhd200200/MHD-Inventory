import { Alert, App, Button, List, Space, Tag, Typography } from "antd";
import React, { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type {
  ApiError,
  InventoryApi,
  InventoryPages,
  PageName,
  ProfileRow,
  Settings,
} from "../api";
import { errorText } from "../documents/errorText";
import { NS } from "../locale";
import { createDocumentPage, documentPageKey } from "./documentPages";
import { canMake, createInventoryPages, DEFAULT_PAGES } from "./pages";

/**
 * "Create inventory pages": an "Inventory" menu with a page for the stock balances, the
 * stock ledger and the reconciliation. Only missing pages are made; the others, and any
 * change made to them in the UI editor, are left as they are. Below, a page for each
 * document collection with a profile: its documents, with Post and Cancel.
 */
export function PagesTab({ api }: { api: InventoryApi }) {
  const { t } = useTranslation(NS);
  const { message } = App.useApp();
  const [pages, setPages] = useState<InventoryPages | null>(null);
  const [profiles, setProfiles] = useState<ProfileRow[] | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  // The document page being made, if any.
  const [making, setMaking] = useState<string | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const [saved, rows, stock] = await Promise.all([
        api.getPages(),
        api.listProfiles(),
        api.getSettings(),
      ]);
      setPages(saved);
      setProfiles(rows);
      setSettings(stock);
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

  const createDocument = async (profile: ProfileRow) => {
    setMaking(profile.collectionName);
    try {
      const created = await createDocumentPage(api, (text) => t(text), profile);
      void message.success(
        created
          ? t("Page made. Reload the page to see it in the menu.")
          : t("Every page is there already."),
      );
      setError(null);
    } catch (e) {
      setError(e as ApiError);
    } finally {
      setMaking(null);
      await load();
    }
  };

  // A page that is not filled yet is not made yet.
  const made = (key: "group" | PageName) =>
    !!pages?.[key] && (key === "group" || !pages.pending?.[key]);
  const tag = (key: "group" | PageName) =>
    made(key) ? <Tag color="green">{t("Made")}</Tag> : <Tag>{t("Not made")}</Tag>;
  // A page that waits for the stock settings is not missing yet.
  const ready = (page: (typeof DEFAULT_PAGES)[number]) => !settings || canMake(page, settings);
  const missing = !made("group") || DEFAULT_PAGES.some((p) => ready(p) && !made(p.key));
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
        data-testid="mhd-inv-stock-pages"
        loading={!pages && !error}
        dataSource={[{ key: "group" as const, title: "Inventory" }, ...DEFAULT_PAGES]}
        renderItem={(page) => (
          <List.Item>
            <span>{t(page.title)}</span>
            {page.key !== "group" && !made(page.key) && !ready(page) ? (
              <Tag>{t("Needs the items and warehouses in Stock settings")}</Tag>
            ) : (
              tag(page.key)
            )}
          </List.Item>
        )}
      />
      <Button type="primary" loading={busy} disabled={!missing} onClick={() => void create()}>
        {t("Create inventory pages")}
      </Button>
      <Typography.Title level={5} style={{ marginTop: 16 }}>
        {t("Document pages")}
      </Typography.Title>
      <Typography.Paragraph>
        {t(
          "A page for each document type: its list with Post and Cancel, a form with its lines and the stock available, and a view with its stock moves. The status is set by posting and cancelling, and a posted document cannot be edited or deleted.",
        )}
      </Typography.Paragraph>
      <List
        size="small"
        bordered
        data-testid="mhd-inv-document-pages"
        loading={!profiles && !error}
        locale={{ emptyText: t("Set up a document profile first, on the Document profiles tab.") }}
        dataSource={profiles ?? []}
        renderItem={(profile) => {
          const key = documentPageKey(profile.collectionName);
          return (
            <List.Item
              data-testid={`mhd-inv-document-page-${profile.collectionName}`}
              actions={[
                <Button
                  key="make"
                  size="small"
                  loading={making === profile.collectionName}
                  disabled={made(key) || (making !== null && making !== profile.collectionName)}
                  onClick={() => void createDocument(profile)}
                >
                  {t("Make page")}
                </Button>,
              ]}
            >
              <Space>
                <span>{profile.title}</span>
                {tag(key)}
              </Space>
            </List.Item>
          );
        }}
      />
    </Space>
  );
}
