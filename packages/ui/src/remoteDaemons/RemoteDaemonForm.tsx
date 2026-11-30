import React, { useEffect, useId, useRef, useState } from "react";

import { useDocsUrl } from "../components/hooks/useDocsUrl";
import { DOCS_LINKS } from "../format/docsLinks";
import { ExternalLink } from "../components/text/ExternalLink";
import { ChoiceWarning } from "../components/alerts/ChoiceWarning";
import { PasteButton } from "../components/controls/PasteButton";
import { useDialogAction } from "../components/dialog/dialogHooks";
import { useUnsavedChanges } from "../components/dialog/UnsavedChanges";
import { TextInput } from "../components/form/TextInput";
import { useFocusFirstInvalid, useValidationMarks } from "../components/form/useValidationMarks";
import { InlineReference } from "../i18n/InlineReference";
import { Message, useT } from "../i18n/react";
import type { RemoteDaemonAuth, RemoteDaemonEntry, RemoteDaemonEntryInput } from "../platform";
import { Button, Radio, RadioGroup } from "../primitives";
import { FormCard } from "../components/card/FormCard";
import { parseConnectionDetails } from "./connectionDetails";
import { DEFAULT_SSH_PORT, hostCarriesPort, parsePort, savedHost } from "./port";

/** The examples the fields show, formats that are the same in every language. */
const EXAMPLES = {
  details: "octoboard+ssh://alex@server.example.com:22",
  host: "server.example.com",
  port: String(DEFAULT_SSH_PORT),
  user: "alex",
  keyPath: "~/.ssh/id_ed25519",
} as const;

/** The command that prints a server's connection details, the same in every language. */
const CONNECTION_COMMAND = "octoboardd connection";

/** What the form edits. The pinned host key is shown and cleared, never typed. */
interface Fields {
  name: string;
  host: string;
  port: string;
  user: string;
  auth: RemoteDaemonAuth;
  keyPath: string;
  octoboarddPath: string;
  fingerprint: string | null;
}

/** The fields as `entry` holds them, or as a new entry starts. */
function fieldsOf(entry: RemoteDaemonEntry | undefined): Fields {
  return {
    name: entry?.name ?? "",
    host: entry?.host ?? "",
    port: String(entry?.port ?? DEFAULT_SSH_PORT),
    user: entry?.user ?? "",
    auth: entry?.auth ?? "password",
    keyPath: entry?.keyPath ?? "",
    octoboarddPath: entry?.octoboarddPath ?? "",
    fingerprint: entry?.fingerprint ?? null,
  };
}

/** What each field comes to once saved, so that two inputs that save the same are the same: text trimmed, a blank name
 * the host, a bracketed IPv6 address without its brackets, the port a number, the key file only where it is the way to sign in, a blank path of `octoboardd` none. */
const SAVED_AS: { [K in keyof Fields]: (fields: Fields) => unknown } = {
  name: (fields) => fields.name.trim() || savedHost(fields.host),
  host: (fields) => savedHost(fields.host),
  port: (fields) => parsePort(fields.port) ?? fields.port,
  user: (fields) => fields.user.trim(),
  auth: (fields) => fields.auth,
  keyPath: (fields) => (fields.auth === "key" ? fields.keyPath.trim() : null),
  octoboarddPath: (fields) => fields.octoboarddPath.trim() || null,
  fingerprint: (fields) => fields.fingerprint,
};

/** Whether `key` is saved differently by `left` and `right`. */
function differs(key: keyof Fields, left: Fields, right: Fields): boolean {
  return SAVED_AS[key](left) !== SAVED_AS[key](right);
}

/**
 * The form that adds a remote daemon or edits one (`entry`), in the content area of the Remote devices page. It holds a
 * draft of the fields the user changed, over what `entry` holds, so a field the user has not touched follows the saved
 * entry (the shell pins the host key itself, and the path of `octoboardd` is saved from a question), and a field whose
 * draft the saved entry comes to equal follows it again. Save is available while the draft would save something other
 * than the entry holds; Revert drops the draft (Cancel, for a new entry, leaves it: `onCancel`); neither asks, each being the
 * user's own discard. While the draft would save something, the form is held by the window's guard
 * (`useUnsavedChanges`), so leaving the page by any other way asks first. A field says what is
 * wrong with it once it was edited and left, never merely because another control changed; a Save pressed with
 * something invalid saves nothing, says it of every invalid field and moves focus to the first. A blank name is saved
 * as the host. Connection details `octoboardd connection` printed on the server, pasted into the first field, fill the
 * host, port, user, the path of `octoboardd`, the name where they carry one, and the host key to pin. The pinned host
 * key is shown and can be cleared, so that a server whose key has really changed can be confirmed again on the next
 * connection. An entry the shell has switched to this device's own key says so in place of the choice between a
 * password and a key file, which comes back once the key is turned off (`RemoteDeviceKeyCard`): the shell installs the
 * key at a sign-in with one of the others, once the owner agrees, and takes it back where it is turned off. It takes
 * it back too when such an entry is saved for another host, port or user, where the key was never added: while the
 * draft holds such a change, a warning under the sign-in line says the save removes the key from where it is, and the
 * three fields are described by it. `onSave` sends the entry; a rejection is shown and the draft kept. A
 * caller that shows another entry gives the form another `key`, which drops the draft.
 */
export function RemoteDaemonForm({ entry, onSave, onCancel, autoFocus = false }: {
  entry?: RemoteDaemonEntry;
  onSave: (entry: RemoteDaemonEntryInput) => Promise<void>;
  /** Given for a new entry, whose form has no saved state to revert to. */
  onCancel?: () => void;
  /** Puts focus in the form's first field, for a new entry's. */
  autoFocus?: boolean;
}): React.ReactElement {
  const t = useT();
  const fromAnotherNetworkUrl = useDocsUrl(DOCS_LINKS.fromAnotherNetwork);
  const fingerprintLabelId = useId();
  const repointWarningId = useId();
  const saved = fieldsOf(entry);
  const [draft, setDraft] = useState<Partial<Fields>>({});
  const [details, setDetails] = useState("");
  // The fields that were edited and then left, which say what is wrong with them; and a Save pressed on a form that was
  // not valid, which says it of every field. Nothing says it of a field merely because another control changed.
  const marks = useValidationMarks();
  const formRef = useRef<HTMLFormElement>(null);
  useFocusFirstInvalid(formRef, marks.attempts);
  const { busy, run } = useDialogAction(undefined, t("remoteDaemons.form.saveFailedTitle"));
  const fields: Fields = { ...saved, ...draft };
  const change = (patch: Partial<Fields>) => {
    setDraft((current) => ({ ...current, ...patch }));
    marks.edit(Object.keys(patch));
  };
  // A field whose saved value changed to what its draft holds (the draft was saved, or the shell made the same change)
  // follows the entry again. A field whose saved value did not change keeps its draft, whatever else made the entry a
  // new object (an unrelated reload), so what is being typed is never overwritten.
  const previousSaved = useRef(saved);
  useEffect(() => {
    const before = previousSaved.current;
    previousSaved.current = saved;
    setDraft((current) => {
      const kept = (Object.keys(current) as (keyof Fields)[]).filter(
        (key) => !differs(key, before, saved) || differs(key, { ...saved, ...current }, saved),
      );
      return kept.length === Object.keys(current).length ? current : Object.fromEntries(kept.map((key) => [key, current[key]]));
    });
  }, [entry]);
  const dirty = (Object.keys(fields) as (keyof Fields)[]).some((key) => differs(key, fields, saved));
  // The key was added for the saved destination alone: saving another one takes it back from there first.
  const repointed = entry?.auth === "device" && (["host", "port", "user"] as const).some((key) => differs(key, fields, saved)) ? entry : undefined;
  const repointDescribedBy = repointed ? repointWarningId : undefined;
  const portNumber = parsePort(fields.port);
  const portReference = <InlineReference>{t("remoteDaemons.form.port")}</InlineReference>;
  const hostError = !fields.host.trim()
    ? t("remoteDaemons.form.host.required")
    : hostCarriesPort(fields.host)
      ? <Message id="remoteDaemons.form.host.withPort" params={{ port: portReference }} />
      : undefined;
  const portError = portNumber === undefined ? t("remoteDaemons.form.port.invalid") : undefined;
  const userError = fields.user.trim() ? undefined : t("remoteDaemons.form.user.required");
  const keyPathError = fields.auth === "key" && !fields.keyPath.trim() ? t("remoteDaemons.form.keyPath.required") : undefined;
  const detailsInvalid = !!details.trim() && !parseConnectionDetails(details);
  const detailsError = detailsInvalid ? t("remoteDaemons.form.details.invalid", { command: CONNECTION_COMMAND }) : undefined;
  const valid = !detailsError && !hostError && !portError && !userError && !keyPathError;
  const hostDescription = (
    <Message id="remoteDaemons.form.host.description" params={{ port: portReference, guide: <ExternalLink href={fromAnotherNetworkUrl}>{t("docs.fromAnotherNetwork")}</ExternalLink> }} />
  );
  const example = (value: string) => t("common.example", { example: value });

  const changeDetails = (text: string) => {
    setDetails(text);
    marks.edit(["details"]);
    const parsed = parseConnectionDetails(text);
    if (!parsed) return;
    change({
      host: parsed.host,
      port: String(parsed.port),
      user: parsed.user,
      octoboarddPath: parsed.octoboarddPath ?? "",
      // Details that carry no fingerprint leave a pinned one in place: a pin is removed only by Clear.
      ...(parsed.fingerprint ? { fingerprint: parsed.fingerprint } : {}),
      ...(parsed.name ? { name: parsed.name } : {}),
    });
  };

  // What was edited and left, or attempted, belongs to the draft: it goes with it, and with what a save has made of it.
  const forgetMarks = () => {
    setDetails("");
    marks.forget();
  };
  const revert = () => {
    setDraft({});
    forgetMarks();
  };
  // A pasted text is as good as an edited and left field: what is not connection details says so at once.
  const pasteDetails = (text: string) => {
    changeDetails(text.trim());
    marks.markLeft("details");
  };

  const submit = () => {
    if (!dirty || busy) return;
    if (!valid || portNumber === undefined) {
      marks.attempt();
      return;
    }
    void run(async () => {
      await onSave({
        id: entry?.id ?? null,
        name: fields.name.trim() || savedHost(fields.host),
        host: savedHost(fields.host),
        port: portNumber,
        user: fields.user.trim(),
        auth: fields.auth,
        keyPath: fields.auth === "key" ? fields.keyPath.trim() : null,
        fingerprint: fields.fingerprint,
        octoboarddPath: fields.octoboarddPath.trim() || null,
      });
      forgetMarks();
    });
  };

  // Held by the window's guard while it has changes that are not saved, so that leaving the page asks first.
  useUnsavedChanges({ unsaved: dirty, saving: busy, discard: revert });

  return (
    <form
      ref={formRef}
      className="flex flex-col gap-6"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <FormCard title={t("remoteDaemons.form.section.connection")}>
        <TextInput
          label={t("remoteDaemons.form.details")}
          value={details}
          onChange={changeDetails}
          placeholder={example(EXAMPLES.details)}
          description={<Message id="remoteDaemons.form.details.description" params={{ command: <InlineReference monospace>{CONNECTION_COMMAND}</InlineReference> }} />}
          dir="ltr"
          errorMessage={marks.shown("details", detailsError) && <Message id="remoteDaemons.form.details.invalid" params={{ command: <InlineReference monospace>{CONNECTION_COMMAND}</InlineReference> }} />}
          autoFocus={autoFocus}
          onBlur={() => marks.leave("details")}
          trailing={<PasteButton variant="secondary" besideField focusOnPress={false} failedText={t("remoteDaemons.form.details.pasteFailedTitle")} onPaste={pasteDetails} />}
        />
        <TextInput label={t("remoteDaemons.form.name")} value={fields.name} onChange={(name) => change({ name })} placeholder={t("remoteDaemons.form.name.placeholder")} />
        {/* The address in the order it is written, user, host, port, in one row where it fits, and stacked where it does
            not; the row mirrors in right-to-left like any row of controls, the fields' own text staying left to right. */}
        <div className="flex flex-col gap-5 @md:flex-row">
          <div className="min-w-0 @md:w-40 @md:shrink-0">
            <TextInput label={t("remoteDaemons.form.user")} value={fields.user} onChange={(user) => change({ user })} placeholder={example(EXAMPLES.user)} dir="ltr" describedBy={repointDescribedBy} errorMessage={marks.shown("user", userError)} onBlur={() => marks.leave("user")} />
          </div>
          <div className="min-w-0 flex-1">
            <TextInput label={t("remoteDaemons.form.host")} value={fields.host} onChange={(host) => change({ host })} placeholder={example(EXAMPLES.host)} description={hostDescription} dir="ltr" describedBy={repointDescribedBy} errorMessage={marks.shown("host", hostError)} onBlur={() => marks.leave("host")} />
          </div>
          <div className="@md:w-28 @md:shrink-0">
            <TextInput label={t("remoteDaemons.form.port")} value={fields.port} onChange={(port) => change({ port })} placeholder={example(EXAMPLES.port)} dir="ltr" describedBy={repointDescribedBy} errorMessage={marks.shown("port", portError)} onBlur={() => marks.leave("port")} />
          </div>
        </div>
      </FormCard>
      <FormCard title={t("remoteDaemons.form.section.signIn")}>
        {entry?.auth === "device" ? (
          <>
            <p className="text-sm">{t("remoteDaemons.deviceKey.signsIn")}</p>
            {repointed && (
              <ChoiceWarning id={repointWarningId} title={t("remoteDaemons.deviceKey.repoint.title")} remedy={t("remoteDaemons.deviceKey.repoint.remedy")}>
                <Message id="remoteDaemons.deviceKey.repoint.body" params={{ destination: <InlineReference monospace dir="ltr" wrap>{`${repointed.user}@${repointed.host}`}</InlineReference> }} />
              </ChoiceWarning>
            )}
          </>
        ) : (
          <RadioGroup variant="secondary" label={t("remoteDaemons.form.auth")} value={fields.auth} onChange={(value) => change({ auth: value as RemoteDaemonAuth })}>
            <Radio value="password">{t("remoteDaemons.form.auth.password")}</Radio>
            <Radio value="key">{t("remoteDaemons.form.auth.key")}</Radio>
          </RadioGroup>
        )}
        {fields.auth === "key" && (
          <TextInput
            label={t("remoteDaemons.form.keyPath")}
            value={fields.keyPath}
            onChange={(keyPath) => change({ keyPath })}
            placeholder={example(EXAMPLES.keyPath)}
            description={<Message id="remoteDaemons.form.keyPath.description" params={{ tilde: <InlineReference monospace>~</InlineReference> }} />}
            dir="ltr"
            errorMessage={marks.shown("keyPath", keyPathError)} onBlur={() => marks.leave("keyPath")}
          />
        )}
      </FormCard>
      <FormCard title={t("remoteDaemons.form.section.advanced")}>
        <TextInput
          label={t("remoteDaemons.form.octoboardd")}
          value={fields.octoboarddPath}
          onChange={(octoboarddPath) => change({ octoboarddPath })}
          placeholder={t("remoteDaemons.form.octoboardd.placeholder")}
          description={<Message id="remoteDaemons.form.octoboardd.description" params={{ octoboardd: <InlineReference monospace>octoboardd</InlineReference> }} />}
          dir="ltr"
        />
        {(entry || fields.fingerprint !== null) && (
          <div role="group" aria-labelledby={fingerprintLabelId} className="flex flex-col gap-2 text-sm">
            <span id={fingerprintLabelId} className="font-medium">{t("remoteDaemons.form.fingerprint")}</span>
            {fields.fingerprint === null ? (
              <p className="text-app-muted">{t("remoteDaemons.form.fingerprint.none")}</p>
            ) : (
              <>
                <div className="flex items-center justify-between gap-3">
                  <span dir="ltr" className="min-w-0 align-match-parent font-mono [overflow-wrap:anywhere]">{fields.fingerprint}</span>
                  <Button type="button" size="sm" variant="secondary" onPress={() => change({ fingerprint: null })}>{t("common.clear")}</Button>
                </div>
                <p className="text-app-muted">{t("remoteDaemons.form.fingerprint.description")}</p>
              </>
            )}
          </div>
        )}
      </FormCard>
      <div className="flex items-center gap-2">
        <Button type="submit" size="sm" variant="primary" focusOnPress={false} pending={busy} disabled={!dirty}>
          {t("common.save")}
        </Button>
        {onCancel ? (
          <Button type="button" size="sm" variant="secondary" focusOnPress={false} disabled={busy} onPress={onCancel}>{t("common.cancel")}</Button>
        ) : (
          <Button type="button" size="sm" variant="secondary" focusOnPress={false} disabled={!dirty || busy} onPress={revert}>{t("remoteDaemons.form.revert")}</Button>
        )}
      </div>
    </form>
  );
}
