import { Alert, Button, Form, Radio, Select, Space, Typography } from "antd";
import React, { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ApiError, FilledItems, InventoryApi, ItemsSourceInfo } from "../api";
import { NS } from "../locale";
import { errorText } from "./errorText";

type Line = Record<string, unknown>;

/** A many-to-one value as a form holds it (the record, by `key`) or a plain value: its key. */
function keyOf(value: unknown, key: string | null): string {
  if (value && typeof value === "object") {
    const held = (value as Record<string, unknown>)[key ?? "id"];
    return held === null || held === undefined ? "" : String(held);
  }
  return value === null || value === undefined ? "" : String(value);
}

/** Whether the form already links to another source document than the one got. */
export function otherDocument(
  values: Record<string, unknown>,
  document: FilledItems["document"],
): boolean {
  if (!document) return false;
  const held = keyOf(values[document.field], document.key);
  return held !== "" && held !== keyOf(document.value, document.key);
}

/**
 * The form's lines after "Get items from": the new lines alone (replace), or the
 * current lines followed by the new ones that are not there yet (add).
 */
export function mergeLines(current: Line[], filled: FilledItems, mode: "replace" | "add"): Line[] {
  if (mode === "replace") return filled.lines;
  const key = (line: Line) =>
    filled.match
      .map((m) => keyOf(line[m.field] ?? (m.foreignKey ? line[m.foreignKey] : null), m.key))
      .join("\u0000");
  const present = new Set(current.map(key));
  return [...current, ...filled.lines.filter((line) => !present.has(key(line)))];
}

/** A source's name: its own title, else what it reads. */
export function sourceTitle(t: (k: string) => string, source: ItemsSourceInfo): string {
  if (source.title) return source.title;
  return source.from === "stock" ? t("Warehouse stock") : (source.collection ?? t("Document"));
}

/**
 * Picks where to get the items from (the warehouse stock, or a source document) and
 * whether they replace the lines or are added to them; returns the new lines.
 */
export function GetItemsDialog(props: {
  api: InventoryApi;
  collection: string;
  sources: ItemsSourceInfo[];
  values: Record<string, unknown>;
  currentLines: Line[];
  onCancel: () => void;
  onDone: (lines: Line[], filled: FilledItems) => void;
}) {
  const { t } = useTranslation(NS);
  const [sourceIndex, setSourceIndex] = useState(props.sources[0]?.index ?? 0);
  const source = props.sources.find((s) => s.index === sourceIndex);
  const [documents, setDocuments] = useState<Array<{ key: string | number; label: string }>>([]);
  const [sourceKey, setSourceKey] = useState<string | number | undefined>();
  const [mode, setMode] = useState<"replace" | "add">("add");
  const [error, setError] = useState<ApiError | null>(null);
  const [empty, setEmpty] = useState(false);
  const [busy, setBusy] = useState(false);
  const asked = useRef(0);

  const search = (q?: string) => {
    if (source?.from !== "document") return;
    const n = ++asked.current;
    props.api
      .sourceDocuments(props.collection, source.index, q)
      .then((rows) => n === asked.current && setDocuments(rows))
      .catch((e) => n === asked.current && setError(e as ApiError));
  };
  useEffect(() => {
    setSourceKey(undefined);
    setDocuments([]);
    search();
  }, [sourceIndex]);

  const submit = async () => {
    setBusy(true);
    setError(null);
    setEmpty(false);
    try {
      const filled = await props.api.getItems(
        props.collection,
        sourceIndex,
        source?.from === "document" ? { sourceKey } : { values: props.values },
      );
      if (filled.lines.length === 0) {
        setEmpty(true);
        return;
      }
      // Lines kept from another source document would be linked to this one.
      if (
        mode === "add" &&
        props.currentLines.length > 0 &&
        otherDocument(props.values, filled.document)
      ) {
        setError({
          status: 400,
          code: "GET_ITEMS_OTHER_DOCUMENT",
          message: t(
            "The lines come from another document: replace them, or get these into a new document.",
          ),
        });
        return;
      }
      props.onDone(mergeLines(props.currentLines, filled, mode), filled);
    } catch (e) {
      setError(e as ApiError);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div data-testid="mhd-inv-get-items-dialog">
      <Form name="mhdInvGetItems" layout="vertical">
        {props.sources.length > 1 && (
          <Form.Item label={t("Get items from")}>
            <Radio.Group value={sourceIndex} onChange={(e) => setSourceIndex(e.target.value)}>
              {props.sources.map((s) => (
                <Radio key={s.index} value={s.index}>
                  {sourceTitle(t, s)}
                </Radio>
              ))}
            </Radio.Group>
          </Form.Item>
        )}
        {source?.from === "stock" && (
          <Typography.Paragraph>
            {t(
              "Every item with stock in the document's warehouse is added, with the quantity left empty: write what you count.",
            )}
          </Typography.Paragraph>
        )}
        {source?.from === "document" && (
          <Form.Item
            label={sourceTitle(t, source)}
            tooltip={t(
              "Its lines are added with what is left of each: the quantity less what posted documents took from it.",
            )}
            required
          >
            <Select
              data-testid="mhd-inv-get-items-document"
              showSearch
              filterOption={false}
              onSearch={(q) => search(q)}
              value={sourceKey}
              onChange={setSourceKey}
              options={documents.map((d) => ({ value: d.key, label: d.label }))}
              style={{ width: "100%" }}
            />
          </Form.Item>
        )}
        {props.currentLines.length > 0 && (
          <Form.Item label={t("The lines already in the document")}>
            <Radio.Group value={mode} onChange={(e) => setMode(e.target.value)}>
              <Radio value="add">{t("Keep them, and add what is not there")}</Radio>
              <Radio value="replace">{t("Replace them")}</Radio>
            </Radio.Group>
          </Form.Item>
        )}
      </Form>
      {empty && <Alert type="info" showIcon message={t("Nothing to get.")} />}
      {error && <Alert type="error" showIcon message={errorText(t, error)} />}
      <Space style={{ marginTop: 16, display: "flex", justifyContent: "flex-end" }}>
        <Button onClick={props.onCancel}>{t("Close")}</Button>
        <Button
          type="primary"
          loading={busy}
          disabled={source?.from === "document" && sourceKey === undefined}
          onClick={submit}
          data-testid="mhd-inv-get-items-confirm"
        >
          {t("Get items")}
        </Button>
      </Space>
    </div>
  );
}
