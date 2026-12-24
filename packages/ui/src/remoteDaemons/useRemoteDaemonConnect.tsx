import React, { useRef, useState } from "react";

import { DiagnosticBlock } from "../components/alerts/DiagnosticBlock";
import { DetailsDisclosure } from "../components/alerts/ErrorDetailsDisclosure";
import { alertFailure, raiseError } from "../components/alerts/raiseError";
import { ConfirmDialog } from "../components/dialog/ConfirmDialog";
import { TextDisclosure } from "../components/disclosure/TextDisclosure";
import { settle as settleAction } from "../components/hooks/settle";
import { ActionableError } from "../errors/actionableError";
import { InlineReference } from "../i18n/InlineReference";
import { isolate } from "../i18n/isolate";
import { Message, useT } from "../i18n/react";
import type { RemoteDaemonConnectOutcome, RemoteDaemonEntry, RemoteDaemonsCapability } from "../platform";
import { RemoteDaemonMismatchDialog, type GenerationMismatch, type UpdateStage } from "./RemoteDaemonMismatchDialog";
import { signInWithoutDeviceKey } from "./signInWithoutDeviceKey";
import { hostAndPort, SSH_CONFIG, SSH_FOLDER, signedInUser, userAtHost } from "./sshDestination";
import { RemoteDaemonPathDialog, RemoteDaemonSecretDialog } from "./RemoteDaemonPrompts";
import { RemoteDaemonRestartDialog, type RestartWouldInterrupt } from "./RemoteDaemonRestartDialog";

type UpdateFailed = Extract<RemoteDaemonConnectOutcome, { outcome: "update_failed" }>;

/** The sentences an update's failure is told in. */
type UpdateFailureKey =
  | "remoteDaemons.update.failed.noRelease"
  | "remoteDaemons.update.failed.busy"
  | "remoteDaemons.update.failed.notWritable"
  | "remoteDaemons.update.failed.download"
  | "remoteDaemons.update.failed.refused"
  | "remoteDaemons.update.failed.restartFailed"
  | "remoteDaemons.update.failed.body";

/** The failures of an update whose cause is known, by the daemon's code, and the sentence each is told in: it says what
 * to do about it, so its alert offers no report. */
const KNOWN_UPDATE_FAILURES: Record<string, UpdateFailureKey> = {
  no_release: "remoteDaemons.update.failed.noRelease",
  busy: "remoteDaemons.update.failed.busy",
  not_writable: "remoteDaemons.update.failed.notWritable",
  lookup_failed: "remoteDaemons.update.failed.download",
  download_failed: "remoteDaemons.update.failed.download",
  refused: "remoteDaemons.update.failed.refused",
};

/** What a connection waits on from the owner, between two attempts. */
type Step =
  /** `pending`: an update the owner asked for, which the shell answered by asking for a secret (a restart question
   * handed back with none in hand): it runs with the secret, from the dialog that asked for it. */
  | { kind: "secret"; secretKind: "password" | "passphrase" | "keyText"; deviceKey?: DeviceKeyUnused; pending?: PendingUpdate }
  | { kind: "host_key"; fingerprint: string }
  | { kind: "no_daemon" }
  | { kind: "application_not_running"; detail: string }
  | { kind: "path"; tried: string[] }
  | { kind: "device_key"; mark: string; file: string; browser: boolean }
  | { kind: "mismatch"; mismatch: GenerationMismatch; update?: UpdateStage }
  /** A restart an update left for the owner, handed back with no mismatch dialog to ask it in. */
  | { kind: "restart"; restart: RestartWouldInterrupt };

/** An update waiting on the secret the shell asked for: what it does, and the step whose question started it. */
interface PendingUpdate {
  action: "update" | "update_and_restart";
  step: Step;
}

/** One connection in progress: what the owner has given so far, which the retries of this one connection reuse and
 * which is dropped as the connection ends. */
interface Flow {
  entry: RemoteDaemonEntry;
  secret: string | null;
  /** The passphrase of a private key file or of a pasted key (`secret` then holds its text), once the shell has asked for it. */
  passphrase: string | null;
  confirmFingerprint: string | null;
  /** The owner's answer about this computer's key, once given. */
  deviceKey?: boolean;
  step: Step;
}

/** Why this computer's key does not sign in: the server refused it, or it was added for `user` at `host` and the
 * connection signs in as `signsInAs`, whom the entry read before the SSH config changed may not say. */
type DeviceKeyUnused = "refused" | { host: string; user: string; signsInAs: string };

/** Says why a password or a private key is asked for although this computer's key was added. */
function DeviceKeyUnusedMessage({ kind, unused }: { kind: "password" | "keyText"; unused: DeviceKeyUnused }): React.ReactElement {
  const suffix = kind === "keyText" ? ".keyText" : "";
  return unused === "refused"
    ? <Message id={`remoteDaemons.secret.deviceKeyRefused.signIn${suffix}`} />
    : <Message id={`remoteDaemons.secret.deviceKeyElsewhere.signIn${suffix}`} params={{ destination: <InlineReference monospace dir="ltr" wrap>{userAtHost(unused)}</InlineReference> }} />;
}

/** The command that prints a server's host key fingerprint, as the host key dialog tells the owner to run it. */
const FINGERPRINT_COMMAND = "ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub";

/** The ending of a name that only the computers of one local network can look up, the same in every language. */
const LOCAL_SUFFIX = ".local";

/**
 * Connecting to a remote daemon, from the press on Connect to the daemon's window opening: asks for the password first
 * (a private key's passphrase only when the shell asks, and nothing for this device's own key unless the server refuses it, when the
 * password signs in again), and each outcome that is not the window opening is an
 * alert or a question to answer before a retry (see `RemoteDaemonConnectOutcome`). After a sign-in with the password or
 * a pasted private key the shell asks before it installs this computer's own key on the server (`device_key_offered`): the
 * question says what is added and where, Add key and Do not add both connect again with the answer, which the shell
 * remembers, and closing it ends the connection with nothing installed. It comes after the seconds a connection
 * takes, so it does not start with focus on its confirm button. The password, the pasted private key's text, the passphrase, the
 * fingerprint just confirmed and that answer live in the flow's state alone, for the retries of this one connection. A version mismatch
 * offers to open the daemon's own web interface in the system browser (the shell holds the connection for it and opens
 * the browser itself, `opened_in_browser`). Where the daemon is behind and updates itself (`updateOffered`), it also
 * offers to update the daemon to this app's version, which the shell does over the same connection before it connects
 * (`runUpdate`): the dialog stays busy meanwhile, asks before a restart that would interrupt work on the server, says
 * when the version is installed and waits for a restart, raises an alert over itself for a failure (one that installed
 * the version and only failed to restart into it saying so), and closes as the daemon's window opens. An update's
 * question or failure the shell hands back (the page loaded again while it ran) is asked or told the same way, the
 * restart question on its own. The window opened on a daemon can also bring it to this app's version, from its Settings,
 * and nothing here updates this app. One entry is connected at a time. `connecting` is the id of the entry being connected, to show its row pending and the
 * others' Connect disabled, and `dialogs` is what the flow has in front, to render beside the list; `onChanged` runs
 * when the shell may have changed the list (it pins the host key itself), and `onAttention` when a connection ended in
 * something to tell or ask the owner, so that the page showing it can be brought up. A connection asked for elsewhere
 * (a menu's saved daemon) is made by the shell, which hands what has to be shown to the Remote devices page as an
 * outcome, which `resume` takes up where `attempt` would have.
 */
export function useRemoteDaemonConnect(capability: RemoteDaemonsCapability, onChanged: () => void, onAttention?: () => void): {
  connecting: string | undefined;
  /** Starts a connection; `held` for an entry the shell already holds a connection to, by a window it brings forward or
   * for the browser it opens again, which so asks for no password. */
  connect: (entry: RemoteDaemonEntry, held?: boolean) => void;
  /** Continues a connection the shell made away from the page, which ended with a question or a failure `outcome`
   * (`onHandedOver`), as if it had been started here; refused while a connection of this page is under way. */
  resume: (entry: RemoteDaemonEntry, outcome: RemoteDaemonConnectOutcome) => void;
  /** Whether no connection is under way and no question is open, so a handed-over outcome can be taken. */
  idle: boolean;
  dialogs: React.ReactElement | null;
} {
  const t = useT();
  const [connecting, setConnecting] = useState<string>();
  const [flow, setFlow] = useState<Flow>();
  // One connection attempt at a time: the rows' Connect is disabled while one runs (`connecting`), and this holds the
  // line in the moment before that renders.
  const running = useRef(false);

  const fail = (title: string, message: string, detail?: string, content?: React.ReactNode) => {
    raiseError(new ActionableError(message, "none", { detail }), { title, keepTitle: true, content });
  };

  /** What the owner is told or asked once a connection has ended with `outcome`, whoever asked for it. */
  const settle = (entry: RemoteDaemonEntry, secret: string | null, passphrase: string | null, confirmFingerprint: string | null, outcome: RemoteDaemonConnectOutcome, browser = false, deviceKey?: boolean) => {
    const address = hostAndPort(entry);
    if (outcome.outcome !== "opened" && outcome.outcome !== "opened_in_browser") onAttention?.();
    const ask = (step: Step) => setFlow({ entry, secret, passphrase, confirmFingerprint, deviceKey, step });
    switch (outcome.outcome) {
      // The daemon's window is open or focused, or the shell has opened the browser: nothing more to do.
      case "opened":
      case "opened_in_browser":
        break;
      case "secret_needed":
        ask({ kind: "secret", secretKind: outcome.kind });
        break;
      case "host_key_unknown":
        ask({ kind: "host_key", fingerprint: outcome.fingerprint });
        break;
      case "host_key_mismatch":
        fail(
          t("remoteDaemons.error.hostKeyMismatch.title"),
          `${t("remoteDaemons.error.hostKeyMismatch.body")}${t("common.sentenceSeparator")}${t("remoteDaemons.error.hostKeyMismatch.remedy")}`,
          t("remoteDaemons.error.hostKeyMismatch.details", { expected: outcome.expected, actual: outcome.actual }),
        );
        break;
      case "unreachable":
        // The address is a chip in the alert's body; the message keeps it as text for the report.
        fail(
          t("remoteDaemons.error.unreachable.title"),
          t("remoteDaemons.error.unreachable.body", { address: isolate(address) }),
          outcome.detail,
          <Message id="remoteDaemons.error.unreachable.body" params={{ address: <InlineReference monospace dir="ltr" wrap>{address}</InlineReference> }} />,
        );
        break;
      case "host_not_found":
        // The host is a chip in the alert's body; the message keeps it as text for the report.
        fail(
          t("remoteDaemons.error.hostNotFound.title"),
          t("remoteDaemons.error.hostNotFound.body", { host: isolate(entry.host), suffix: LOCAL_SUFFIX }),
          outcome.detail,
          <Message id="remoteDaemons.error.hostNotFound.body" params={{ host: <InlineReference monospace dir="ltr" wrap>{entry.host}</InlineReference>, suffix: <InlineReference monospace dir="ltr">{LOCAL_SUFFIX}</InlineReference> }} />,
        );
        break;
      case "config_unsupported":
        // The host, the keyword and the configuration are chips in the alert's body, the host once only, the remedy naming it
        // as plain text; the message keeps them all as text for the report.
        fail(
          t("remoteDaemons.error.configUnsupported.title"),
          `${t("remoteDaemons.error.configUnsupported.body", { host: isolate(outcome.host), keyword: isolate(outcome.keyword), config: isolate(SSH_CONFIG) })}${t("common.sentenceSeparator")}${t("remoteDaemons.error.configUnsupported.remedy", { host: isolate(outcome.host) })}`,
          undefined,
          <>
            <Message id="remoteDaemons.error.configUnsupported.body" params={{ host: <InlineReference monospace dir="ltr" wrap>{outcome.host}</InlineReference>, keyword: <InlineReference monospace dir="ltr">{outcome.keyword}</InlineReference>, config: <InlineReference monospace dir="ltr">{SSH_CONFIG}</InlineReference> }} />
            {t("common.sentenceSeparator")}
            <Message id="remoteDaemons.error.configUnsupported.remedy" params={{ host: <bdi dir="auto">{outcome.host}</bdi> }} />
          </>,
        );
        break;
      case "user_unknown": {
        // The field and the configuration are chips in the alert's body, as they are in the form; the message keeps them as text for the report.
        const user = t("remoteDaemons.form.user");
        fail(
          t("remoteDaemons.error.userUnknown.title"),
          `${t("remoteDaemons.error.userUnknown.body", { user: isolate(user), config: isolate(SSH_CONFIG) })}${t("common.sentenceSeparator")}${t("remoteDaemons.error.userUnknown.remedy")}`,
          undefined,
          <>
            <Message id="remoteDaemons.error.userUnknown.body" params={{ user: <InlineReference>{user}</InlineReference>, config: <InlineReference monospace dir="ltr">{SSH_CONFIG}</InlineReference> }} />
            {t("common.sentenceSeparator")}
            {t("remoteDaemons.error.userUnknown.remedy")}
          </>,
        );
        break;
      }
      case "device_key_refused":
        ask({ kind: "secret", secretKind: outcome.kind, deviceKey: "refused" });
        break;
      case "device_key_elsewhere":
        ask({ kind: "secret", secretKind: outcome.kind, deviceKey: { host: outcome.host, user: outcome.user, signsInAs: outcome.signsInAs } });
        break;
      case "device_key_offered":
        ask({ kind: "device_key", mark: outcome.mark, file: outcome.file, browser });
        break;
      case "auth_failed":
        if (entry.auth === "auto") {
          // The folder is a chip in the alert's body; the message keeps it as text for the report.
          fail(
            t("remoteDaemons.error.authFailed.title"),
            t("remoteDaemons.error.authFailed.body.auto", { folder: isolate(SSH_FOLDER) }),
            outcome.detail,
            <Message id="remoteDaemons.error.authFailed.body.auto" params={{ folder: <InlineReference monospace dir="ltr">{SSH_FOLDER}</InlineReference> }} />,
          );
        } else {
          // An entry whose key is installed failed with what it signed in with instead: a password or a pasted key.
          fail(t("remoteDaemons.error.authFailed.title"), t(`remoteDaemons.error.authFailed.body.${entry.auth === "key" ? "key" : signInWithoutDeviceKey(entry)}`), outcome.detail);
        }
        break;
      case "key_unreadable":
        fail(t("remoteDaemons.error.keyUnreadable.title"), t(entry.auth !== "key" && signInWithoutDeviceKey(entry) === "keyText" ? "remoteDaemons.error.keyUnreadable.body.keyText" : "remoteDaemons.error.keyUnreadable.body.key"), outcome.detail);
        break;
      case "octoboardd_not_found":
        ask({ kind: "path", tried: outcome.tried });
        break;
      case "no_daemon":
        ask({ kind: "no_daemon" });
        break;
      case "application_not_running":
        ask({ kind: "application_not_running", detail: outcome.detail });
        break;
      case "no_owner_endpoint":
        fail(t("remoteDaemons.error.noOwnerEndpoint.title"), t("remoteDaemons.error.noOwnerEndpoint.body"), outcome.detail);
        break;
      case "endpoint_unreachable":
        fail(t("remoteDaemons.error.endpointUnreachable.title"), t("remoteDaemons.error.endpointUnreachable.body"), outcome.detail);
        break;
      case "generation_mismatch":
        ask({ kind: "mismatch", mismatch: outcome });
        break;
      case "restart_would_interrupt":
        ask({ kind: "restart", restart: outcome });
        break;
      case "update_failed":
        raiseUpdateFailure(entry, outcome);
        break;
      case "action_failed":
        fail(t(`remoteDaemons.error.${outcome.action}Failed.title`), t(`remoteDaemons.error.${outcome.action}Failed.body`), outcome.detail);
        break;
      // A failure the app does not recognise is unexpected: the alert says so and offers to report it, with what the
      // shell said behind Error details.
      case "failed":
        raiseError(new Error(outcome.detail || "connection failed"), { title: t("remoteDaemons.error.failed.title") });
        break;
    }
  };

  const attempt = async (entry: RemoteDaemonEntry, secret: string | null, passphrase: string | null, confirmFingerprint: string | null, action: "start" | null, browser = false, deviceKey?: boolean) => {
    if (running.current) return;
    running.current = true;
    setFlow(undefined);
    setConnecting(entry.id);
    // The answer about this computer's key goes with the request only once the owner has given one.
    const answered = deviceKey === undefined ? {} : { deviceKey };
    // A passphrase goes with the request only for a private key that has one.
    const unlocked = passphrase === null ? {} : { passphrase };
    await settleAction(
      async () => settle(entry, secret, passphrase, confirmFingerprint, await capability.connect({ id: entry.id, secret, confirmFingerprint, action, browser, ...answered, ...unlocked }), browser, deviceKey),
      (error) => raiseError(error, { title: t("remoteDaemons.error.failed.title") }),
      () => {
        running.current = false;
        setConnecting(undefined);
        onChanged();
      },
    );
  };

  /** Runs an update of the daemon `flow` asks about, offered by its dialog, which stays open and busy while it runs:
   * the shell installs this app's version and restarts the daemon into it, unless that would interrupt work (`update`)
   * or all the same (`update_and_restart`), then connects as usual. A restart left for the owner, a mismatch again, or
   * an update that failed (whose alert is raised here, a version with no build for servers ending the offer) keeps the
   * dialog at that; anything else closes it and is settled as a connection's outcome is. A failure to ask the shell
   * rejects, for the dialog's alert. */
  const runUpdate = async (flow: Flow, action: "update" | "update_and_restart") => {
    if (running.current) return;
    running.current = true;
    setConnecting(flow.entry.id);
    const { entry, secret, passphrase, confirmFingerprint, deviceKey, step } = flow;
    const answered = deviceKey === undefined ? {} : { deviceKey };
    const unlocked = passphrase === null ? {} : { passphrase };
    const at = (next: Step) => setFlow({ ...flow, step: next });
    // A stage of the update in the mismatch dialog that offered it; the restart question on its own has none.
    const update = (stage: UpdateStage) => {
      if (step.kind === "mismatch") at({ ...step, update: stage });
    };
    await settleAction(
      async () => {
        const outcome = await capability.connect({ id: entry.id, secret, confirmFingerprint, action, browser: false, ...answered, ...unlocked });
        switch (outcome.outcome) {
          case "restart_would_interrupt":
            if (step.kind === "mismatch") update({ kind: "interrupts", restart: outcome });
            else at({ kind: "restart", restart: outcome });
            break;
          case "update_failed":
            if (outcome.code === "no_release") update({ kind: "unavailable" });
            raiseUpdateFailure(entry, outcome);
            break;
          case "generation_mismatch":
            at({ kind: "mismatch", mismatch: outcome });
            break;
          // The update goes on once the owner gives the secret, rather than as a plain connection.
          case "secret_needed":
            at({ kind: "secret", secretKind: outcome.kind, pending: { action, step } });
            break;
          case "device_key_refused":
            at({ kind: "secret", secretKind: outcome.kind, deviceKey: "refused", pending: { action, step } });
            break;
          case "device_key_elsewhere":
            at({ kind: "secret", secretKind: outcome.kind, deviceKey: { host: outcome.host, user: outcome.user, signsInAs: outcome.signsInAs }, pending: { action, step } });
            break;
          default:
            setFlow(undefined);
            settle(entry, secret, passphrase, confirmFingerprint, outcome, false, deviceKey);
        }
      },
      // The dialog's alert says it, under the update's title.
      (error) => {
        throw error;
      },
      () => {
        running.current = false;
        setConnecting(undefined);
        onChanged();
      },
    );
  };

  /** Raises the alert for the failure an update ended with, in the app's words, the server and the versions as chips and
   * what the server said under Error details. A failure of a known cause says what to do about it (no build for
   * servers, another update running, an executable this user cannot replace, a download that failed) or that the
   * version is installed and the daemon refused to restart into it; a restart refused or failed says so under its own
   * title. Any other is unexpected, and the alert offers to report it. */
  const raiseUpdateFailure = (entry: RemoteDaemonEntry, failed: UpdateFailed) => {
    const isKnown = Object.hasOwn(KNOWN_UPDATE_FAILURES, failed.code);
    const key: UpdateFailureKey = isKnown ? KNOWN_UPDATE_FAILURES[failed.code] : (failed.code === "restart_failed" ? "remoteDaemons.update.failed.restartFailed" : "remoteDaemons.update.failed.body");
    // The generic body names the version the daemon still runs.
    const version = key === "remoteDaemons.update.failed.body" ? failed.remoteVersion : failed.version;
    const details = t("error.diagnostics");
    const message = t(key, { name: isolate(entry.name), version: isolate(version), remoteVersion: isolate(failed.remoteVersion), octoboardd: isolate("octoboardd"), details });
    const content = (
      <Message
        id={key}
        params={{
          name: <InlineReference dir="auto" wrap>{entry.name}</InlineReference>,
          version: <InlineReference monospace>{version}</InlineReference>,
          remoteVersion: <InlineReference monospace>{failed.remoteVersion}</InlineReference>,
          octoboardd: <InlineReference monospace>octoboardd</InlineReference>,
          details: <InlineReference>{details}</InlineReference>,
        }}
      />
    );
    const restartFailed = failed.code === "refused" || failed.code === "restart_failed";
    const title = t(restartFailed ? "remoteDaemons.update.restartFailed.title" : "remoteDaemons.update.failed.title");
    const detail = failed.detail || undefined;
    if (isKnown) raiseError(new ActionableError(message, "none", { detail }), { title, keepTitle: true, content });
    // The report names the code the daemon gave, ahead of what it said.
    else raiseError(new Error(detail ? `${failed.code}: ${detail}` : failed.code), { title, keepTitle: true, content });
  };

  const connect = (entry: RemoteDaemonEntry, held = false) => {
    if (running.current) return;
    if ((entry.auth === "password" || entry.auth === "keyText") && !held) setFlow({ entry, secret: null, passphrase: null, confirmFingerprint: null, step: { kind: "secret", secretKind: entry.auth === "password" ? "password" : "keyText" } });
    else void attempt(entry, null, null, null, null);
  };

  const resume = (entry: RemoteDaemonEntry, outcome: RemoteDaemonConnectOutcome) => {
    if (running.current) return;
    settle(entry, null, null, null, outcome);
  };

  const end = () => setFlow(undefined);
  const name = flow ? <InlineReference dir="auto" wrap>{flow.entry.name}</InlineReference> : null;
  let dialogs: React.ReactElement | null = null;
  if (flow) {
    const { entry, secret, passphrase, confirmFingerprint, deviceKey, step } = flow;
    const errorTitle = t("remoteDaemons.error.failed.title");
    switch (step.kind) {
      case "secret":
        dialogs = <RemoteDaemonSecretDialog kind={step.secretKind} name={entry.name} user={(typeof step.deviceKey === "object" ? step.deviceKey.signsInAs : signedInUser(entry)) || undefined} message={step.deviceKey && <DeviceKeyUnusedMessage kind={step.secretKind === "keyText" ? "keyText" : "password"} unused={step.deviceKey} />} onSubmit={(value) => {
          // A passphrase unlocks the key the flow already has; anything else is the secret itself.
          const given = step.secretKind === "passphrase" ? { secret, passphrase: value } : { secret: value, passphrase };
          const pending = step.pending;
          if (!pending) {
            void attempt(entry, given.secret, given.passphrase, confirmFingerprint, null, false, deviceKey);
            return;
          }
          // Back to the question that started the update, which goes on with the secret, busy until it ends (`connecting`).
          const resumed: Flow = { ...flow, ...given, step: pending.step };
          setFlow(resumed);
          runUpdate(resumed, pending.action).catch((error: unknown) => raiseError(error, { title: t("remoteDaemons.update.failed.title") }));
        }} onClose={end} />;
        break;
      case "device_key":
        // Both buttons answer the question and connect again; the close button ends the connection, nothing installed.
        dialogs = (
          <ConfirmDialog
            title={t("remoteDaemons.deviceKey.offer.title")}
            errorTitle={errorTitle}
            unprompted
            hideCancel
            otherAction={{ label: t("remoteDaemons.deviceKey.offer.decline"), onPress: () => void attempt(entry, secret, passphrase, confirmFingerprint, null, step.browser, false) }}
            subject={<Message id={signInWithoutDeviceKey(entry) === "keyText" ? "remoteDaemons.deviceKey.offer.subject.keyText" : "remoteDaemons.deviceKey.offer.subject"} params={{ name }} />}
            message={
              <>
                <p>{t("remoteDaemons.deviceKey.offer.keep")}</p>
                {/* What is written where, what takes it back and what a no means, for whoever wants them: opening it
                    answers nothing. */}
                <TextDisclosure label={t("remoteDaemons.prompt.learnMore")} contentClassName="flex flex-col gap-2">
                  <p>
                    <Message
                      id="remoteDaemons.deviceKey.offer.what"
                      params={{
                        file: <InlineReference monospace dir="ltr" wrap>{step.file}</InlineReference>,
                        destination: <InlineReference monospace dir="ltr" wrap>{userAtHost({ host: entry.host, user: signedInUser(entry) })}</InlineReference>,
                        // Literal text the owner looks for in the file, in whatever script the computer's name is written.
                        mark: <InlineReference monospace dir="auto" wrap>{step.mark}</InlineReference>,
                      }}
                    />
                  </p>
                  <p>{t("remoteDaemons.deviceKey.offer.cleanup")}</p>
                  <p>{t("remoteDaemons.deviceKey.offer.later")}</p>
                </TextDisclosure>
              </>
            }
            confirmLabel={t("remoteDaemons.deviceKey.offer.confirm")}
            onConfirm={async () => void attempt(entry, secret, passphrase, confirmFingerprint, null, step.browser, true)}
            onCancel={end}
          />
        );
        break;
      case "host_key":
        dialogs = (
          <ConfirmDialog
            title={t("remoteDaemons.hostKey.title")}
            errorTitle={errorTitle}
            subject={<Message id="remoteDaemons.hostKey.subject" params={{ name }} />}
            message={
              <>
                {/* The whole fingerprint on a line of its own, breaking anywhere rather than cut short. */}
                <p dir="ltr" className="align-match-parent select-text font-mono [overflow-wrap:anywhere]">{step.fingerprint}</p>
                <p>{t("remoteDaemons.hostKey.matchOnly")}</p>
                <TextDisclosure label={t("remoteDaemons.prompt.learnMore")} contentClassName="flex flex-col gap-2">
                  <p><Message id="remoteDaemons.hostKey.more.compare" params={{ command: <InlineReference monospace dir="ltr" wrap>{FINGERPRINT_COMMAND}</InlineReference> }} /></p>
                  <p><Message id="remoteDaemons.hostKey.more.pin" params={{ name }} /></p>
                  <p>{t("remoteDaemons.hostKey.more.clear")}</p>
                </TextDisclosure>
              </>
            }
            confirmLabel={t("remoteDaemons.connect")}
            onConfirm={async () => void attempt(entry, secret, passphrase, step.fingerprint, null, false, deviceKey)}
            onCancel={end}
          />
        );
        break;
      case "no_daemon":
        dialogs = (
          <ConfirmDialog
            title={t("remoteDaemons.noDaemon.title")}
            errorTitle={errorTitle}
            subject={<Message id="remoteDaemons.noDaemon.subject" params={{ name }} />}
            message={t("remoteDaemons.noDaemon.message")}
            confirmLabel={t("remoteDaemons.noDaemon.confirm")}
            onConfirm={async () => void attempt(entry, secret, passphrase, confirmFingerprint, "start", false, deviceKey)}
            onCancel={end}
          />
        );
        break;
      case "application_not_running":
        dialogs = (
          <ConfirmDialog
            title={t("remoteDaemons.applicationNotRunning.title")}
            errorTitle={errorTitle}
            subject={<Message id="remoteDaemons.applicationNotRunning.subject" params={{ name }} />}
            message={
              <>
                <p><Message id="remoteDaemons.applicationNotRunning.message" /></p>
                {step.detail !== "" && (
                  <DetailsDisclosure>
                    <DiagnosticBlock>{step.detail}</DiagnosticBlock>
                  </DetailsDisclosure>
                )}
              </>
            }
            confirmLabel={t("error.tryAgain")}
            onConfirm={async () => void attempt(entry, secret, passphrase, confirmFingerprint, null, false, deviceKey)}
            onCancel={end}
          />
        );
        break;
      case "path":
        dialogs = (
          <RemoteDaemonPathDialog
            tried={step.tried}
            onSave={async (path) => {
              const saved = await capability.save({ ...entry, octoboarddPath: path });
              // The path alone gives up no key: the device was changed since this connection read it.
              if ("keyGiveUp" in saved) throw new Error("Saving the path of octoboardd would have given up this computer's key, so nothing was saved.");
              void attempt(saved.entry, secret, passphrase, confirmFingerprint, null, false, deviceKey);
            }}
            onClose={end}
          />
        );
        break;
      case "mismatch":
        dialogs = (
          <RemoteDaemonMismatchDialog
            name={name}
            mismatch={step.mismatch}
            update={step.update}
            busy={connecting === entry.id}
            onOpenInBrowser={() => void attempt(entry, secret, passphrase, confirmFingerprint, null, true, deviceKey)}
            onShowUpdates={() => {
              end();
              capability.showUpdates().catch(alertFailure({ title: t("remoteDaemons.mismatch.goToUpdatesFailedTitle") }));
            }}
            onUpdate={(action) => runUpdate(flow, action)}
            onLater={() => setFlow({ ...flow, step: { ...step, update: { kind: "installed" } } })}
            onClose={end}
          />
        );
        break;
      case "restart":
        dialogs = <RemoteDaemonRestartDialog name={name} restart={step.restart} busy={connecting === entry.id} onRestart={() => runUpdate(flow, "update_and_restart")} onLater={end} />;
        break;
    }
  }
  return { connecting, connect, resume, idle: connecting === undefined && flow === undefined, dialogs };
}
