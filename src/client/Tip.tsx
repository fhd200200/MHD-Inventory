import { QuestionCircleOutlined } from "@ant-design/icons";
import { Tooltip } from "antd";
import React from "react";

/** A question mark that explains the control next to it, as a form field's tooltip does. */
export function Tip({ title }: { title: string }) {
  return (
    <Tooltip title={title}>
      <QuestionCircleOutlined
        aria-label={title}
        style={{ color: "rgba(0, 0, 0, 0.45)", cursor: "help" }}
      />
    </Tooltip>
  );
}
