import React, { useEffect, useId, useRef, useState } from "react";

import { useDocsUrl } from "../components/hooks/useDocsUrl";
import { DOCS_LINKS } from "../format/docsLinks";
import { ExternalLink } from "../components/text/ExternalLink";
import { raiseError } from "../components/alerts/raiseError";
import { ConfirmDialog } from "../components/dialog/ConfirmDialog";
import { useDialogAction } from "../components/dialog/dialogHooks";
import { useUnsavedChanges } from "../components/dialog/UnsavedChanges";
import { OptionSelect, type Option } from "../components/form/OptionSelect";
import { TextInput } from "../components/form/TextInput";
import { useFocusFirstInvalid, useValidationMarks } from "../components/form/useValidationMarks";
import { focusAfterModalCloses } from "../components/focus/modalFocus";
import type { Translate } from "../i18n/catalog";
import { InlineReference } from "../i18n/InlineReference";
import { Message, useT } from "../i18n/react";
import type { RemoteDaemonAuth, RemoteDaemonEntry, RemoteDaemonEntryInput, RemoteDaemonKeyGiveUp } from "../platform";
import { useOptionalPlatform } from "../platform/react";
import { BareButton, Button, Radio, RadioGroup } from "../primitives";
import { FormCard } from "../components/card/FormCard";
import { HelpTip } from "../components/hint/HelpTip";
import { ConnectionDetailsDialog } from "./ConnectionDetailsDialog";
import type { ConnectionDetails } from "./connectionDetails";
import { signInWithoutDeviceKey } from "./signInWithoutDeviceKey";
import { hasProvenKey } from "./useKeyLoans";
import { DEFAULT_KEY_FILE, DEFAULT_SSH_PORT, hostCarriesPort, parsePort, savedHost, signedInUser, SSH_CONFIG, SSH_FOLDER, userAtHost } from "./sshDestination";

/** What the fields show, formats that are the same in every language: examples of what to type, and, for the port and the
 * key file, the value a blank field stands for, which takes no "Ex." (`docs/standards/ui.md`). */
const EXAMPLES = {
  host: "server.example.com",
  port: String(DEFAULT_SSH_PORT),
  keyPath: DEFAULT_KEY_FILE,
} as const;

/** How a device signs in, as the form offers it: `lent` is with the key of another device, until it has its own, which
 * is saved as a password. */
type SignIn = RemoteDaemonAuth | "lent";

/** What the form edits. The pinned host key is shown and cleared, never typed. */
interface Fields {
  name: string;
  host: string;
  port: string;
  user: string;
  auth: SignIn;
  /** The device whose key it signs in with, for `lent`. */
  lentBy: string | null;
  keyPath: string;
  octoboarddPath: string;
  fingerprint: string | null;
}

/** The fields as `entry` holds them, with the key of `lentBy` where it signs in with that one, or as a new entry starts. */
function fieldsOf(entry: RemoteDaemonEntry | undefined, lentBy: string | undefined): Fields {
  return {
    name: entry?.name ?? "",
    host: entry?.host ?? "",
    port: entry?.port == null ? "" : String(entry.port),
    user: entry?.user ?? "",
    auth: lentBy === undefined ? entry?.auth ?? "auto" : "lent",
    lentBy: lentBy ?? null,
    keyPath: entry?.keyPath ?? "",
    octoboarddPath: entry?.octoboarddPath ?? "",
    fingerprint: entry?.fingerprint ?? null,
  };
}

/** What each field comes to once saved, so that two inputs that save the same are the same: text trimmed, a blank name
 * the host, a bracketed IPv6 address without its brackets, the port a number or none where blank, the key file only where it is the way to sign in, a blank path of the key file or of `octoboardd` none. */
const SAVED_AS: { [K in keyof Fields]: (fields: Fields) => unknown } = {
  name: (fields) => fields.name.trim() || savedHost(fields.host),
  host: (fields) => savedHost(fields.host),
  port: (fields) => (fields.port.trim() ? parsePort(fields.port) ?? fields.port : null),
  user: (fields) => fields.user.trim(),
  auth: (fields) => fields.auth,
  lentBy: (fields) => (fields.auth === "lent" ? fields.lentBy : null),
  keyPath: (fields) => (fields.auth === "key" ? fields.keyPath.trim() || null : null),
  octoboarddPath: (fields) => fields.octoboarddPath.trim() || null,
  fingerprint: (fields) => fields.fingerprint,
};

/** Whether `key` is saved differently by `left` and `right`. */
function differs(key: keyof Fields, left: Fields, right: Fields): boolean {
  return SAVED_AS[key](left) !== SAVED_AS[key](right);
}

/** What goes with the key and how `entry` signs in without it, then why the key goes, and how to keep it where another
 * remote device would. */
function giveUpMessage(t: Translate, entry: RemoteDaemonEntry, reason: RemoteDaemonKeyGiveUp["reason"]): string {
  const removed = t(signInWithoutDeviceKey(entry) === "keyText" ? "remoteDaemons.deviceKey.turnOff.message.keyText" : "remoteDaemons.deviceKey.turnOff.message");
  const keep = t("remoteDaemons.deviceKey.giveUp.keep");
  const sentences = {
    account: [removed, t("remoteDaemons.deviceKey.giveUp.account"), keep],
    host_key: [removed, t("remoteDaemons.deviceKey.giveUp.hostKey"), keep],
    // The save itself says how the entry signs in from then on.
    sign_in: [t("remoteDaemons.deviceKey.giveUp.message"), t("remoteDaemons.deviceKey.giveUp.signIn")],
  };
  return sentences[reason].join(t("common.sentenceSeparator"));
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
 * as the host. A small button at the trailing end of the first card's heading opens a dialog that takes the connection details `octoboardd
 * connection` printed on the server and fills the host, port, user, the path of `octoboardd`, the name where they carry
 * one, and the host key to pin; the details are not a field of the form, so only what they fill makes it dirty. A new entry signs in
 * automatically, as the `ssh` command does and asking nothing; the user and the port, like the key file's path, may be
 * left blank, the shell then taking them from the user's SSH config (the host may be an alias there), or the defaults:
 * this computer's user name, port 22 and `~/.ssh/id_ed25519`. The pinned host
 * key is shown and can be cleared, so that a server whose key has really changed can be confirmed again on the next
 * connection. An entry the shell has switched to this device's own key says so in place of the choice between an
 * automatic sign-in and the other choices, which comes back once the key is turned off (`RemoteDeviceKeyCard`): the shell installs the
 * key at a sign-in with a password or a pasted private key, once the owner agrees, and takes it back where it is turned off. Such
 * an entry keeps its key at another address of the same user and server. A save the key cannot serve (another user, the
 * pinned host key cleared or replaced) is not made: the shell answers it with what to ask (`onSave` resolves with it),
 * and the form asks the owner to agree to the key's removal, the draft kept where they do not. Where the shell offers the system's open dialog, the key file's field has a Browse
 * button beside it that puts the chosen file's path in the field, the dialog opening where the field points, or at
 * `~/.ssh` while it is blank. A new device can also sign in with the key of a saved one (`lenders`), chosen by the user, for
 * another address of the same computer: it is saved as one that signs in with a password, and the chosen device goes to
 * `onSave` beside it, which has its connections use that key until it has its own. The choice stays while that is so
 * (`lentBy`), and is not offered to any other saved device. A device whose key is not known to have signed in
 * (`hasProvenKey`) is listed but cannot be chosen, since nothing says whose key it is. `onSave` sends the entry, with the
 * `confirmation` of the question the owner agreed to; a rejection is shown and the draft kept. A
 * caller that shows another entry gives the form another `key`, which drops the draft.
 */
export function RemoteDaemonForm({ entry, lenders = [], lentBy, onSave, onCancel, autoFocus = false }: {
  entry?: RemoteDaemonEntry;
  /** The devices that have a key a new one may sign in with. */
  lenders?: RemoteDaemonEntry[];
  /** The one of them `entry` signs in with the key of. */
  lentBy?: string;
  /** `lentBy` is the device whose key the entry is to sign in with until it has its own; null for none. */
  onSave: (entry: RemoteDaemonEntryInput, confirmed: string | undefined, lentBy: string | null) => Promise<RemoteDaemonKeyGiveUp | undefined>;
  /** Given for a new entry, whose form has no saved state to revert to. */
  onCancel?: () => void;
  /** Puts focus in the form's first field (the name), for a new entry's. */
  autoFocus?: boolean;
}): React.ReactElement {
  const t = useT();
  const fromAnotherNetworkUrl = useDocsUrl(DOCS_LINKS.fromAnotherNetwork);
  const fingerprintLabelId = useId();
  const addingSsh = !!entry?.direct && !entry.host;
  const saved = fieldsOf(entry, lentBy);
  const [changedHost, setChangedHost] = useState<RemoteDaemonEntryInput>();
  const [draft, setDraft] = useState<Partial<Fields>>({});
  const [fillingIn, setFillingIn] = useState(false);
  // The fields that were edited and then left, which say what is wrong with them; and a Save pressed on a form that was
  // not valid, which says it of every field. Nothing says it of a field merely because another control changed.
  const marks = useValidationMarks();
  const formRef = useRef<HTMLFormElement>(null);
  useFocusFirstInvalid(formRef, marks.attempts);
  const { busy, run } = useDialogAction(undefined, t("remoteDaemons.form.saveFailedTitle"));
  const platform = useOptionalPlatform();
  const filePicker = platform?.filePicker;
  const [choosingKey, setChoosingKey] = useState(false);
  /** The fingerprint whose clearing is being confirmed: the question holds only while the form still shows that one. */
  const [clearing, setClearing] = useState<string | null>(null);
  /** The save that would give up this computer's key, and what the shell asks about it. */
  const [givingUp, setGivingUp] = useState<{ input: RemoteDaemonEntryInput; question: RemoteDaemonKeyGiveUp }>();
  /** The save the owner agreed to in that question is under way, which its dialog runs. */
  const [savingAgreed, setSavingAgreed] = useState(false);
  const fields: Fields = { ...saved, ...draft };
  // A question about a fingerprint the form no longer shows is dropped, not kept for when that one comes back.
  useEffect(() => {
    if (clearing !== null && clearing !== fields.fingerprint) setClearing(null);
  }, [clearing, fields.fingerprint]);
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
  }, [entry, lentBy]);
  const dirty = (Object.keys(fields) as (keyof Fields)[]).some((key) => differs(key, fields, saved));
  const portNumber = fields.port.trim() ? parsePort(fields.port) : null;
  const portReference = <InlineReference>{t("remoteDaemons.form.port")}</InlineReference>;
  const linkError = (value: string) => value.includes("octoboard+direct://")
    ? <Message id="remoteDaemons.direct.wrongField" params={{ direct: <InlineReference>{t("settings.direct.label")}</InlineReference> }} />
    : undefined;
  const nameError = linkError(fields.name);
  const userError = linkError(fields.user);
  const keyError = fields.auth === "key" ? linkError(fields.keyPath) : undefined;
  const pathError = linkError(fields.octoboarddPath);
  const hostError = linkError(fields.host) ?? (!fields.host.trim()
    ? t("remoteDaemons.form.host.required")
    : hostCarriesPort(fields.host)
      ? <Message id="remoteDaemons.form.host.withPort" params={{ port: portReference }} />
      : undefined);
  const portError = linkError(fields.port) ?? (portNumber === undefined ? t("remoteDaemons.form.port.invalid") : undefined);
  const lender = lenders.find((one) => one.id === fields.lentBy && hasProvenKey(one));
  const lenderError = fields.auth === "lent" && !lender ? t("remoteDaemons.lentKey.device.required") : undefined;
  const lenderOptions = lenders.map((one): Option<string> => {
    // What stands under a device's name: where it is, or why it cannot be chosen.
    const proven = hasProvenKey(one);
    const note = proven ? userAtHost({ host: one.host, user: signedInUser(one) }) : t("remoteDaemons.lentKey.device.notProven");
    return { value: one.id, label: one.name, detail: note, reason: { state: note }, isDisabled: !proven };
  });
  const valid = !nameError && !userError && !keyError && !pathError && !hostError && !portError && !lenderError;
  const example = (value: string) => t("common.example", { example: value });
  const sshConfig = <InlineReference monospace>{SSH_CONFIG}</InlineReference>;
  const hostDescription = <Message id="remoteDaemons.form.host.description" params={{ config: sshConfig }} />;
  // What the short hint under Host leaves out: reaching the host, and what a blank user or port stands for.
  const hostHelp = (
    <HelpTip label={t("remoteDaemons.form.host.helpLabel")}>
      <div className="flex max-w-80 flex-col gap-2">
        <p><Message id="remoteDaemons.form.host.help.reach" params={{ port: portReference, guide: <ExternalLink href={fromAnotherNetworkUrl}>{t("docs.fromAnotherNetwork")}</ExternalLink> }} /></p>
        <p><Message id="remoteDaemons.form.host.help.blank" params={{ user: <InlineReference>{t("remoteDaemons.form.user")}</InlineReference>, port: portReference, config: sshConfig }} /></p>
      </div>
    </HelpTip>
  );

  const fillIn = (parsed: ConnectionDetails) => {
    change({
      host: parsed.host,
      port: String(parsed.port),
      user: parsed.user,
      octoboarddPath: parsed.octoboarddPath ?? "",
      // Details that carry no fingerprint leave a pinned one in place: a pin is removed only by Clear.
      ...(parsed.fingerprint ? { fingerprint: parsed.fingerprint } : {}),
      ...(parsed.name && !addingSsh ? { name: parsed.name } : {}),
    });
  };

  // What was edited and left, or attempted, belongs to the draft: it goes with it, and with what a save has made of it.
  const revert = () => {
    setDraft({});
    marks.forget();
  };

  const chooseKeyFile = () => {
    if (!filePicker || choosingKey) return;
    setChoosingKey(true);
    filePicker
      .pick({ title: t("remoteDaemons.form.keyPath.choose"), initialPath: fields.keyPath.trim() || SSH_FOLDER })
      .then(
        (picked) => {
          if (picked === undefined) return;
          change({ keyPath: picked });
          marks.markLeft("keyPath");
        },
        (error: unknown) => raiseError(error, { title: t("remoteDaemons.form.keyPath.chooseFailedTitle") }),
      )
      .finally(() => setChoosingKey(false));
  };

  const submit = () => {
    if (!dirty || busy) return;
    if (!valid || portNumber === undefined) {
      marks.attempt();
      return;
    }
    const input: RemoteDaemonEntryInput = {
      id: entry?.id ?? null,
      name: fields.name.trim() || savedHost(fields.host),
      host: savedHost(fields.host),
      port: portNumber,
      user: fields.user.trim(),
      auth: fields.auth === "lent" ? "password" : fields.auth,
      keyPath: fields.auth === "key" ? fields.keyPath.trim() || null : null,
      fingerprint: fields.fingerprint,
      octoboarddPath: fields.octoboarddPath.trim() || null,
    };
    if (entry?.direct && entry.host && (entry.host !== input.host || entry.port !== input.port || entry.user !== input.user || entry.fingerprint !== input.fingerprint)) {
      setChangedHost(input);
      return;
    }
    void run(() => save(input, undefined, fields.auth === "lent" ? fields.lentBy : null));
  };

  /** Saves `input`, or asks what the shell wants agreed to first: again where the device changed since it was asked. */
  const save = async (input: RemoteDaemonEntryInput, confirmed: string | undefined, lender: string | null) => {
    const question = await onSave(input, confirmed, lender);
    setGivingUp(question && { input, question });
    if (question) return;
    marks.forget();
    // Save, which the question would give focus back to, is disabled once nothing is left to save.
    if (confirmed !== undefined) focusAfterModalCloses(() => formRef.current?.querySelector<HTMLElement>("input"));
  };
  // Asked only of a device that has a key, which signs in with no other's.
  const saveAgreed = (input: RemoteDaemonEntryInput, confirmed: string) => {
    setSavingAgreed(true);
    return save(input, confirmed, null).finally(() => setSavingAgreed(false));
  };

  // Held by the window's guard while it has changes that are not saved, so that leaving the page asks first.
  useUnsavedChanges({ unsaved: dirty, saving: busy || savingAgreed, discard: revert });

  return (
    <>
      {changedHost && <ConfirmDialog lending="local" title={t("remoteDaemons.direct.verifyHost")} message={t("remoteDaemons.direct.verifyMessage")} confirmLabel={t("common.save")} errorTitle={t("remoteDaemons.error.failed.title")} onCancel={() => setChangedHost(undefined)} onConfirm={async () => {
        await save(changedHost, undefined, fields.auth === "lent" ? fields.lentBy : null);
        setChangedHost(undefined);
      }} />}
      <form
        ref={formRef}
        className="flex flex-col gap-6"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <FormCard
          title={t(entry?.direct ? "remoteDaemons.direct.ssh" : "remoteDaemons.form.section.connection")}
          action={(
            <BareButton
              className="min-h-9 cursor-pointer rounded-sm px-3 text-sm text-(--tint-accent-fg) underline underline-offset-2 outline-none ui-keyboard-focus:ring-2 ui-keyboard-focus:ring-focus md:min-h-8"
              focusOnPress={false}
              onPress={() => setFillingIn(true)}
            >
              {t("remoteDaemons.form.details.fill")}
            </BareButton>
          )}
        >
          {!addingSsh && <TextInput label={t("remoteDaemons.form.name")} value={fields.name} errorMessage={marks.shown("name", nameError)} onBlur={() => marks.leave("name")} onChange={(name) => change({ name })} placeholder={t("remoteDaemons.form.name.placeholder")} autoFocus={autoFocus} />}
          {/* The address in the order it is written, user, host, port, in one row where it fits, and stacked where it does
              not; the row mirrors in right-to-left like any row of controls, the fields' own text staying left to right. */}
          <div className="flex flex-col gap-5 @md:flex-row">
            <div className="min-w-0 @md:w-40 @md:shrink-0">
              <TextInput label={t("remoteDaemons.form.user")} value={fields.user} errorMessage={marks.shown("user", userError)} onBlur={() => marks.leave("user")} onChange={(user) => change({ user })} placeholder={t("remoteDaemons.form.user.placeholder")} ltrValue />
            </div>
            <div className="min-w-0 flex-1">
              <TextInput autoFocus={addingSsh && autoFocus} label={t("remoteDaemons.form.host")} value={fields.host} onChange={(host) => change({ host })} placeholder={example(EXAMPLES.host)} labelHelp={hostHelp} description={hostDescription} ltrValue errorMessage={marks.shown("host", hostError)} onBlur={() => marks.leave("host")} />
            </div>
            <div className="@md:w-28 @md:shrink-0">
              <TextInput label={t("remoteDaemons.form.port")} value={fields.port} onChange={(port) => change({ port })} placeholder={EXAMPLES.port} dir="ltr" errorMessage={marks.shown("port", portError)} onBlur={() => marks.leave("port")} />
            </div>
          </div>
        </FormCard>
        <FormCard title={t("remoteDaemons.form.section.signIn")}>
          {entry?.auth === "device" ? (
            <p className="text-sm">{t(signInWithoutDeviceKey(entry) === "keyText" ? "remoteDaemons.deviceKey.signsIn.keyText" : "remoteDaemons.deviceKey.signsIn")}</p>
          ) : (
            <RadioGroup variant="secondary" hideLabel label={t("remoteDaemons.form.section.signIn")} value={fields.auth} onChange={(value) => change({ auth: value as SignIn })}>
              <Radio value="auto" description={<Message id="remoteDaemons.form.auth.auto.description" params={{ ssh: <InlineReference monospace>ssh</InlineReference> }} />}>{t("remoteDaemons.form.auth.auto")}</Radio>
              <Radio value="password" description={t("remoteDaemons.form.auth.password.description")}>{t("remoteDaemons.form.auth.password")}</Radio>
              <Radio value="key" description={t("remoteDaemons.form.auth.key.description")}>{t("remoteDaemons.form.auth.key")}</Radio>
              <Radio value="keyText" description={t("remoteDaemons.form.auth.keyText.description")}>{t("remoteDaemons.form.auth.keyText")}</Radio>
              {lenders.length > 0 && (!entry || lentBy !== undefined) && (
                <Radio value="lent" description={t("remoteDaemons.lentKey.option.description")}>{t("remoteDaemons.lentKey.option")}</Radio>
              )}
            </RadioGroup>
          )}
          {fields.auth === "lent" && (
            <OptionSelect
              label={t("remoteDaemons.lentKey.device")}
              options={lenderOptions}
              value={lender?.id ?? null}
              onChange={(chosen: string | null) => change({ lentBy: chosen })}
              placeholder={t("remoteDaemons.lentKey.device.placeholder")}
              errorMessage={marks.shown("lentBy", lenderError)}
            />
          )}
          {fields.auth === "key" && (
            <TextInput
              label={t("remoteDaemons.form.keyPath")}
              value={fields.keyPath} errorMessage={marks.shown("keyPath", keyError)} onBlur={() => marks.leave("keyPath")}
              onChange={(keyPath) => change({ keyPath })}
              placeholder={EXAMPLES.keyPath}
              dir="ltr"
              trailing={filePicker && (
                <Button type="button" variant="secondary" focusOnPress={false} pending={choosingKey} onPress={chooseKeyFile}>
                  {t("common.browse")}
                </Button>
              )}
            />
          )}
        </FormCard>
        <FormCard title={t("remoteDaemons.form.section.advanced")}>
          <TextInput
            label={t("remoteDaemons.form.octoboardd")}
            value={fields.octoboarddPath} errorMessage={marks.shown("octoboarddPath", pathError)} onBlur={() => marks.leave("octoboarddPath")}
            onChange={(octoboarddPath) => change({ octoboarddPath })}
            placeholder={t("remoteDaemons.form.octoboardd.placeholder")}
            description={<Message id="remoteDaemons.form.octoboardd.description" params={{ octoboardd: <InlineReference monospace>octoboardd</InlineReference> }} />}
            ltrValue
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
                    <Button type="button" size="sm" variant="danger-soft" onPress={() => setClearing(fields.fingerprint)}>{t("remoteDaemons.form.fingerprint.clear")}</Button>
                  </div>
                  <p className="text-app-muted">{t("remoteDaemons.form.fingerprint.clearHelp")}</p>
                </>
              )}
            </div>
          )}
          {/* Clearing changes the form alone, to be saved like any other field: nothing is saved, disconnected or
              signed in again here. The question goes once the form no longer shows the fingerprint it was asked
              about (another pin came in, or Revert), so it never clears a different one. */}
          {clearing !== null && clearing === fields.fingerprint && (
            <ConfirmDialog
              lending="local"
              title={t("remoteDaemons.form.fingerprint.clearConfirm.title")}
              errorTitle={t("remoteDaemons.form.saveFailedTitle")}
              message={t(entry?.auth === "device" ? "remoteDaemons.form.fingerprint.clearConfirm.message.deviceKey" : "remoteDaemons.form.fingerprint.clearConfirm.message")}
              confirmLabel={t("remoteDaemons.form.fingerprint.clear")}
              destructive
              onConfirm={async () => {
                if (fields.fingerprint === clearing) change({ fingerprint: null });
                setClearing(null);
                // Clearing takes away the Clear button the question would give focus back to: Save, which the
                // clearing has just enabled and which is what comes next, takes it instead.
                focusAfterModalCloses(() => formRef.current?.querySelector<HTMLElement>("button[type=submit]"));
              }}
              onCancel={() => setClearing(null)}
            />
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
      {givingUp && entry && (
        <ConfirmDialog
          lending="local"
          title={t("remoteDaemons.deviceKey.giveUp.title")}
          errorTitle={t("remoteDaemons.form.saveFailedTitle")}
          subject={<Message id="remoteDaemons.deviceKey.repoint.body" params={{ destination: <InlineReference monospace dir="ltr" wrap>{userAtHost(givingUp.question)}</InlineReference> }} />}
          message={giveUpMessage(t, entry, givingUp.question.reason)}
          confirmLabel={t("remoteDaemons.deviceKey.giveUp.confirm")}
          destructive
          unprompted
          resetKey={givingUp.question.confirmation}
          onConfirm={() => saveAgreed(givingUp.input, givingUp.question.confirmation)}
          onCancel={() => setGivingUp(undefined)}
        />
      )}
      {fillingIn && <ConnectionDetailsDialog onFill={fillIn} onClose={() => setFillingIn(false)} />}
    </>
  );
}
