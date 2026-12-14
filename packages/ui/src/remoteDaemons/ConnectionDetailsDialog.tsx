import React, { useState } from "react";

import { PasteButton } from "../components/controls/PasteButton";
import { Dialog } from "../components/dialog/Dialog";
import { useSubmitValidation } from "../components/dialog/dialogHooks";
import { TextAreaInput } from "../components/form/TextAreaInput";
import { InlineReference } from "../i18n/InlineReference";
import { Message, useT } from "../i18n/react";
import { type ConnectionDetails, parseConnectionDetails } from "./connectionDetails";

/** What connection details look like, the same in every language: a format, which the field's placeholder gives as an example. */
const DETAILS_EXAMPLE = "octoboard+ssh://alex@server.example.com:22";

/** The command that prints a server's connection details, the same in every language. */
const CONNECTION_COMMAND = "octoboardd connection";

/** Takes the connection details `octoboardd connection` printed on a server, typed or pasted into one field, and hands
 * what they hold to `onFill` once they are valid, which fills the entry's form; the dialog then closes through
 * `onClose`, as it does for Cancel, which hands over nothing. Details that are not valid say so under the field. */
export function ConnectionDetailsDialog({ onFill, onClose }: {
  onFill: (details: ConnectionDetails) => void;
  onClose: () => void;
}): React.ReactElement {
  const t = useT();
  const [text, setText] = useState("");
  const { shown, attempt } = useSubmitValidation();
  const details = parseConnectionDetails(text);
  // The text gates the submit; the field shows the same message with the command as a chip.
  const error = details ? undefined : t("remoteDaemons.form.details.invalid", { command: CONNECTION_COMMAND });
  return (
    <Dialog
      title={t("remoteDaemons.form.details")}
      onClose={onClose}
      submitLabel={t("remoteDaemons.form.details.submit")}
      size="md"
      onSubmit={() => {
        if (!attempt(error) || !details) return;
        onFill(details);
        onClose();
      }}
    >
      <TextAreaInput
        label={t("remoteDaemons.form.details")}
        hideLabel
        value={text}
        onChange={setText}
        placeholder={t("common.example", { example: DETAILS_EXAMPLE })}
        description={<Message id="remoteDaemons.form.details.description" params={{ command: <InlineReference monospace>{CONNECTION_COMMAND}</InlineReference> }} />}
        errorMessage={shown(error) && <Message id="remoteDaemons.form.details.invalid" params={{ command: <InlineReference monospace>{CONNECTION_COMMAND}</InlineReference> }} />}
        rows={3}
        code
        noAssist
        autoFocus
        trailing={<PasteButton variant="secondary" failedText={t("remoteDaemons.form.details.pasteFailedTitle")} onPaste={(pasted) => setText(pasted.trim())} />}
      />
    </Dialog>
  );
}
