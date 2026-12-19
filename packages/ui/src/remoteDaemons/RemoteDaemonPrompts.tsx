import React, { useState } from "react";

import { Dialog } from "../components/dialog/Dialog";
import { useDialogAction, useSubmitValidation } from "../components/dialog/dialogHooks";
import { PasteButton } from "../components/controls/PasteButton";
import { TextAreaInput } from "../components/form/TextAreaInput";
import { TextInput } from "../components/form/TextInput";
import { InlineReference } from "../i18n/InlineReference";
import { Message, useT } from "../i18n/react";

/** The beginning of a private key, the same in every language: a format, which the field's placeholder gives as an example. */
const KEY_TEXT_EXAMPLE = "-----BEGIN OPENSSH PRIVATE KEY-----";

/** Asks for the password of a server, the passphrase of a key, or the text of a private key, for one connection to the
 * remote daemon `name` as `user` (none where the entry leaves the user to the SSH config): it is not stored, and the
 * dialog only hands it to `onSubmit`, clearing it from its own state as it does. The key's text is written in a
 * monospace area that asks the browser for no spell check or autofill, hidden as a password is until its toggle shows
 * it, and growing with what is pasted into it. `message` says why it is asked for, where that is
 * not plain. */
export function RemoteDaemonSecretDialog({ kind, name, user, message, onSubmit, onClose }: {
  kind: "password" | "passphrase" | "keyText";
  name: string;
  user?: string;
  message?: string;
  onSubmit: (secret: string) => void;
  onClose: () => void;
}): React.ReactElement {
  const t = useT();
  const [secret, setSecret] = useState("");
  const { shown, attempt } = useSubmitValidation();
  const error = (kind === "keyText" ? secret.trim() : secret) ? undefined : t(`remoteDaemons.secret.${kind}.required`);
  return (
    <Dialog
      title={t(`remoteDaemons.secret.${kind}.title`)}
      onClose={() => {
        setSecret("");
        onClose();
      }}
      submitLabel={t("remoteDaemons.connect")}
      onSubmit={() => {
        if (!attempt(error)) return;
        const given = secret;
        setSecret("");
        onSubmit(given);
      }}
      size={kind === "keyText" ? "md" : "sm"}
    >
      <p className="text-sm">
        {user === undefined
          ? <Message id="remoteDaemons.secret.subject.noUser" params={{ name: <InlineReference dir="auto" wrap>{name}</InlineReference> }} />
          : <Message id="remoteDaemons.secret.subject" params={{ name: <InlineReference dir="auto" wrap>{name}</InlineReference>, user: <InlineReference monospace>{user}</InlineReference> }} />}
      </p>
      {message && <p className="text-sm">{message}</p>}
      {kind === "keyText" ? (
        <TextAreaInput
          label={t("remoteDaemons.secret.keyText.label")}
          hideLabel
          value={secret}
          onChange={setSecret}
          placeholder={t("common.example", { example: KEY_TEXT_EXAMPLE })}
          description={t("remoteDaemons.secret.description")}
          errorMessage={shown(error)}
          rows={4}
          code
          noAssist
          secret
          autoFocus
          trailing={<PasteButton variant="secondary" failedText={t("remoteDaemons.secret.keyText.pasteFailedTitle")} onPaste={setSecret} />}
        />
      ) : (
        <TextInput
          type="password"
          label={t(`remoteDaemons.secret.${kind}.label`)}
          hideLabel
          value={secret}
          onChange={setSecret}
          placeholder={t(`remoteDaemons.secret.${kind}.placeholder`)}
          description={t("remoteDaemons.secret.description")}
          errorMessage={shown(error)}
          autoFocus
        />
      )}
    </Dialog>
  );
}

/** Where `octoboardd` might be on a server, as the path field's example: the same in every language. */
const OCTOBOARDD_EXAMPLE = "/usr/local/bin/octoboardd";

/** Asks where `octoboardd` is on the server, which the shell did not find in `tried`. `onSave` stores the path and
 * connects again; the dialog closes when it resolves and shows its rejection otherwise. */
export function RemoteDaemonPathDialog({ tried, onSave, onClose }: {
  tried: string[];
  onSave: (path: string) => Promise<void>;
  onClose: () => void;
}): React.ReactElement {
  const t = useT();
  const [path, setPath] = useState("");
  const { busy, run } = useDialogAction(undefined, t("remoteDaemons.form.saveFailedTitle"));
  const { shown, attempt } = useSubmitValidation();
  const error = path ? undefined : t("remoteDaemons.notFound.required");
  return (
    <Dialog
      title={t("remoteDaemons.notFound.title")}
      onClose={onClose}
      submitLabel={t("remoteDaemons.notFound.save")}
      busy={busy}
      onSubmit={() => {
        if (!attempt(error)) return;
        void run(async () => {
          await onSave(path);
          onClose();
        });
      }}
    >
      <p className="text-sm"><Message id="remoteDaemons.notFound.description" params={{ octoboardd: <InlineReference monospace>octoboardd</InlineReference> }} /></p>
      {tried.length > 0 && (
        <div className="flex flex-col gap-1 text-sm">
          <span className="font-medium">{t("remoteDaemons.notFound.tried")}</span>
          <ul dir="ltr" className="flex flex-col items-start gap-1 font-mono [overflow-wrap:anywhere]">
            {tried.map((place) => <li key={place}>{place}</li>)}
          </ul>
        </div>
      )}
      <TextInput
        label={t("remoteDaemons.form.octoboardd")}
        value={path}
        onChange={setPath}
        placeholder={t("common.example", { example: OCTOBOARDD_EXAMPLE })}
        ltrValue
        errorMessage={shown(error)}
        autoFocus
      />
    </Dialog>
  );
}
