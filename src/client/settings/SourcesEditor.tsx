import { Button, Form, Input, Select, Space } from "antd";
import React from "react";
import { useTranslation } from "react-i18next";
import type { MetaCollection, Metadata } from "../api";
import { NS } from "../locale";
import { option, valueFields, type SourceValues, type Values } from "./profileForm";

/**
 * The "Get items from" sources of a profile, in the profile editor's form: warehouse
 * stock, or the lines of another document with the fields copied from them.
 */
export function SourcesEditor(props: {
  metadata: Metadata;
  /** The document collection and its lines collection. */
  doc?: MetaCollection;
  lines?: MetaCollection;
  /** The transaction type's action: a count gets its items from the stock. */
  action?: string;
}) {
  const { metadata, doc, lines, action } = props;
  const { t } = useTranslation(NS);
  const form = Form.useFormInstance<Values>();
  const required = [{ required: true, message: t("Required") }];
  const lineFields = valueFields(lines).map((f) => option(f));
  const sourceValues = (Form.useWatch("sources", form) ?? []) as SourceValues[];
  /** The many-to-one fields of a collection that point to `target`. */
  const linksTo = (c: MetaCollection | undefined, target?: string | null) =>
    (c?.fields ?? [])
      .filter((f) => f.type === "belongsTo" && f.target === target)
      .map((f) => option(f));

  return (
    <Form.List name="sources">
      {(items, { add, remove }) => (
        <>
          {items.map((item) => {
            const value = sourceValues[item.name] ?? ({} as SourceValues);
            const source = metadata.collections.find((c) => c.name === value.collection);
            const sourceLinesTarget = source?.fields.find(
              (f) => f.name === value.linesField,
            )?.target;
            const sourceLines = metadata.collections.find((c) => c.name === sourceLinesTarget);
            // The source line's fields, then its document's (such as a receipt's warehouse).
            const sourceLineFields = [
              { label: t("Source line"), options: valueFields(sourceLines).map((f) => option(f)) },
              {
                label: t("Source document"),
                options: valueFields(source).map((f) => option(f, "doc.")),
              },
            ];
            return (
              <div
                key={item.key}
                data-testid="mhd-inv-items-source"
                style={{
                  border: "1px solid rgba(0,0,0,0.1)",
                  borderRadius: 8,
                  padding: 12,
                  marginBottom: 12,
                }}
              >
                <Space wrap align="baseline">
                  <Form.Item
                    name={[item.name, "from"]}
                    label={t("Source")}
                    tooltip={t(
                      "Warehouse stock: every item with stock in the document's warehouse, the quantity left empty to be counted. Document: the lines of another document, with what is left of each.",
                    )}
                    rules={required}
                  >
                    <Select
                      style={{ width: 200 }}
                      options={[
                        { value: "stock", label: t("Warehouse stock") },
                        { value: "document", label: t("Document") },
                      ]}
                    />
                  </Form.Item>
                  <Form.Item
                    name={[item.name, "title"]}
                    label={t("Title")}
                    tooltip={t("The name users see for this source, such as Purchase order.")}
                  >
                    <Input style={{ width: 220 }} />
                  </Form.Item>
                  <Button type="link" danger onClick={() => remove(item.name)}>
                    {t("Remove")}
                  </Button>
                </Space>
                {value.from === "document" && (
                  <>
                    <Space wrap>
                      <Form.Item
                        name={[item.name, "collection"]}
                        label={t("Source collection")}
                        tooltip={t("The documents the lines come from, such as purchase orders.")}
                        rules={required}
                      >
                        <Select
                          showSearch
                          optionFilterProp="label"
                          style={{ width: 260 }}
                          options={metadata.collections.map((c) => ({
                            value: c.name,
                            label: `${c.title} (${c.name})`,
                          }))}
                        />
                      </Form.Item>
                      <Form.Item
                        name={[item.name, "linesField"]}
                        label={t("Its lines field")}
                        tooltip={t("The one-to-many field that holds the source document's lines.")}
                        rules={required}
                      >
                        <Select
                          style={{ width: 260 }}
                          options={(source?.fields ?? [])
                            .filter((f) => f.type === "hasMany")
                            .map((f) => option(f))}
                        />
                      </Form.Item>
                      <Form.Item
                        name={[item.name, "qty"]}
                        label={t("Its quantity")}
                        tooltip={t(
                          "The source line's quantity. The line gets what is left of it: less what posted documents of this type took from that line.",
                        )}
                        rules={required}
                      >
                        <Select options={sourceLineFields} showSearch style={{ width: 260 }} />
                      </Form.Item>
                    </Space>
                    <Space wrap>
                      <Form.Item
                        name={[item.name, "lineLink"]}
                        label={t("Line link")}
                        tooltip={t(
                          "A many-to-one field of the line to the source's lines: it keeps where each line came from, to know what is left.",
                        )}
                        rules={required}
                      >
                        <Select
                          options={linksTo(lines, sourceLinesTarget)}
                          style={{ width: 260 }}
                        />
                      </Form.Item>
                      <Form.Item
                        name={[item.name, "link"]}
                        label={t("Document link (optional)")}
                        tooltip={t(
                          "A many-to-one field of the document to the source documents: it is set to the document the items came from.",
                        )}
                      >
                        <Select
                          options={linksTo(doc, value.collection)}
                          allowClear
                          style={{ width: 260 }}
                        />
                      </Form.Item>
                      <Form.Item
                        name={[item.name, "condition"]}
                        label={t("Condition (optional)")}
                        tooltip={t(
                          "A NocoBase filter the source document must match, e.g. an approved order.",
                        )}
                      >
                        <Input style={{ width: 260 }} placeholder='{"status": "approved"}' />
                      </Form.Item>
                    </Space>
                    <Form.Item
                      label={t("Copied fields")}
                      tooltip={t(
                        "Line fields filled from the source line, such as the item and the unit cost from the price, or from the source document (doc.), such as its warehouse. The item is needed.",
                      )}
                    >
                      <Form.List name={[item.name, "fields"]}>
                        {(pairs, ops) => (
                          <>
                            {pairs.map((pair) => (
                              <Space key={pair.key} align="baseline">
                                <Form.Item name={[pair.name, "to"]} rules={required}>
                                  <Select
                                    options={lineFields}
                                    showSearch
                                    style={{ width: 240 }}
                                    placeholder={t("Line field")}
                                  />
                                </Form.Item>
                                <span>←</span>
                                <Form.Item name={[pair.name, "from"]} rules={required}>
                                  <Select
                                    options={sourceLineFields}
                                    showSearch
                                    style={{ width: 240 }}
                                    placeholder={t("Source line field")}
                                  />
                                </Form.Item>
                                <Button type="link" danger onClick={() => ops.remove(pair.name)}>
                                  {t("Remove")}
                                </Button>
                              </Space>
                            ))}
                            <Button type="dashed" onClick={() => ops.add({})}>
                              {t("Add")}
                            </Button>
                          </>
                        )}
                      </Form.List>
                    </Form.Item>
                  </>
                )}
              </div>
            );
          })}
          <Button
            type="dashed"
            data-testid="mhd-inv-add-items-source"
            onClick={() => add({ from: action === "count" ? "stock" : "document", fields: [] })}
          >
            {t("Add source")}
          </Button>
        </>
      )}
    </Form.List>
  );
}
