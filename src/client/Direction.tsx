import { ConfigProvider } from "antd";
import React from "react";
import { useTranslation } from "react-i18next";
import { NS } from "./locale";

/** Right-to-left layout for Arabic, even where the host page stays left-to-right. */
export function Direction({ children }: { children: React.ReactNode }) {
  const { i18n } = useTranslation(NS);
  const rtl = (i18n.language ?? "").toLowerCase().startsWith("ar");
  return (
    <ConfigProvider direction={rtl ? "rtl" : "ltr"}>
      <div dir={rtl ? "rtl" : "ltr"}>{children}</div>
    </ConfigProvider>
  );
}
