import React, { useState } from "react";

import { Dialog } from "../components/dialog/Dialog";
import { useDialogAction, useSubmitValidation } from "../components/dialog/dialogHooks";
import { TextInput } from "../components/form/TextInput";
import { appDataRecovery } from "../errors/errorRecovery";
import { useT } from "../i18n/react";
import { parsePort } from "../remoteDaemons/sshDestination";

export function PortDialog({ initialPort, title, description, failure, save, onClose }: { initialPort: number; title: string; description: string; failure: string; save: (port: number) => Promise<void> | void; onClose: () => void }): React.ReactElement {
  const t = useT();
  const [value, setValue] = useState(String(initialPort));
  const { busy, run } = useDialogAction(undefined, failure, appDataRecovery);
  const { shown, attempt } = useSubmitValidation();
  const port = parsePort(value);
  const valueError = port === undefined ? t("settings.remoteAccess.port.invalid") : undefined;

  const submit = () => {
    if (!attempt(valueError) || port === undefined) return;
    void run(async () => {
      await save(port);
      onClose();
    });
  };

  return (
    <Dialog title={title} onClose={onClose} submitLabel={t("common.save")} busy={busy} onSubmit={submit} size="sm">
      <TextInput
        label={t("settings.remoteAccess.port.field")}
        description={description}
        value={value}
        onChange={setValue}
        placeholder={t("common.example", { example: String(initialPort) })}
        errorMessage={shown(valueError)}
        ltrValue
        autoFocus
      />
    </Dialog>
  );
}
