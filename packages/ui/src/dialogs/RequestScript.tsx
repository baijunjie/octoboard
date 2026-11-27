import React, { useId } from "react";

import { DiagnosticBlock } from "../components/alerts/DiagnosticBlock";
import { TextDisclosure } from "../components/disclosure/TextDisclosure";
import { useT } from "../i18n/react";

/** The text of the inline script a session's request to create or change a scheduled task carries, in a
 * `TextDisclosure` folded away to begin with, under a label that says the session wrote it, as `RequestPrompt` shows a
 * prompt: opened, the script as written, plain, whitespace kept and long lines wrapped, in a bounded block that scrolls
 * on its own and copies whole, left to right whatever the UI's direction. The user can read all of it, since approving
 * runs it. */
export function RequestScript({ text }: { text: string }): React.ReactElement {
  const t = useT();
  const triggerId = useId();
  return (
    <TextDisclosure heading code id={triggerId} label={t("dialog.sessionRequest.script.text")}>
      <DiagnosticBlock dir="ltr" wrap labelledBy={triggerId} failedText={t("dialog.sessionRequest.prompt.copyFailed")}>{text}</DiagnosticBlock>
    </TextDisclosure>
  );
}
