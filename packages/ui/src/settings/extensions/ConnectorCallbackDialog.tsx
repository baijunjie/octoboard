import React from "react";

import { Dialog } from "../../components/dialog/Dialog";
import { InlineReference } from "../../i18n/InlineReference";
import { Message, useT } from "../../i18n/react";
import type { LoopbackCallback } from "../../protocol";
import { CallbackAddressInput, useCallbackSubmission, type CallbackPaste } from "../CallbackAddressField";
import { useDaemon } from "../../store";
import type { ConnectorSignIns, SignInTarget } from "./useConnectorSignIns";

/** The dialog in which the address a server's waiting sign-in sent the browser back to is pasted, from any window but
 * the desktop app's own window on the local daemon (`useCallbackPaste`): the sentence naming the server, then the field
 * (`CallbackAddressInput`), with Cancel and Send. Delivered, it closes, saying so in a notice; the sign-in's outcome
 * follows as it always does. A refusal stands under the field. Mounted only while the sign-in waits, so a sign-in that
 * ends meanwhile takes it away. */
export function ConnectorCallbackDialog({ target, signIns, callback, paste, onClose }: {
  target: SignInTarget;
  signIns: ConnectorSignIns;
  callback: LoopbackCallback;
  paste: Exclude<CallbackPaste, "hidden">;
  onClose: () => void;
}): React.ReactElement {
  const t = useT();
  const { showNotice } = useDaemon();
  const submission = useCallbackSubmission((address) => signIns.submitCallback(target, address));
  const submit = () => {
    void submission.submit().then((sent) => {
      if (!sent) return;
      showNotice(t("settings.signInCallback.sent"));
      onClose();
    });
  };
  return (
    <Dialog
      title={t("settings.signInCallback.title")}
      onClose={onClose}
      busy={submission.busy}
      submitLabel={t("settings.signInCallback.send")}
      onSubmit={submit}
    >
      <p><Message id="settings.signInCallback.connectorLead" params={{ name: <InlineReference dir="auto" wrap>{target.name}</InlineReference> }} /></p>
      <CallbackAddressInput submission={submission} callback={callback} paste={paste} autoFocus />
    </Dialog>
  );
}
