import React, { useEffect, useId, useRef, useState } from "react";

import { StatusAnnouncer } from "../../components/announce/StatusAnnouncer";
import { useHandoffAfterRemoval } from "../../components/focus/HandoffOnUnmount";
import { focusAfterModalCloses } from "../../components/focus/modalFocus";
import { MarkLineBox } from "../../components/status/MarkLineBox";
import { UpdatedAge } from "../../components/text/UpdatedAge";
import { isolate } from "../../i18n/isolate";
import { Message, useT } from "../../i18n/react";
import { InlineReference } from "../../i18n/InlineReference";
import { Button, Spinner } from "../../primitives";
import type { AddressChangedThrough, ConnectorSignIn as ConnectorSignInRecord, SignInExpiry } from "../../protocol";
import { trackConnectorSignIn, useDaemon } from "../../store";
import { knownValues } from "../../values/knownValue";
import { useCallbackPaste, useCallbackPasteFor } from "../CallbackAddressField";
import { AuthorizationPageDialog } from "../AuthorizationPageDialog";
import { ConnectorCallbackDialog } from "./ConnectorCallbackDialog";
import { useConnectorSignIns, type ConnectorSignIns, signInStateOf, signInWaits, type SignInTarget } from "./useConnectorSignIns";

/** The line under a server that signs in with OAuth: while a sign-in waits, that it waits for the browser (announced);
 * signed in, since when; signed out, that sessions cannot use it until it is signed in; nothing once expired, which the
 * status details explain (`ServerStatusBadge`). */
export function ConnectorSignInLine({ target, signIns }: { target: SignInTarget; signIns: ConnectorSignIns }): React.ReactElement | null {
  const t = useT();
  const run = signIns.runs.get(target.key);
  if (run?.preparation || signInWaits(target.signIn, run)) {
    const waiting = t(run?.preparation ? "settings.signInPage.preparing" : "settings.extensions.connector.signIn.waiting");
    return (
      <span className="flex items-start gap-2">
        <MarkLineBox size="text-xs"><Spinner size="sm" /></MarkLineBox>
        <span aria-hidden="true">{waiting}</span>
        <StatusAnnouncer text={waiting} element="span" />
      </span>
    );
  }
  const signIn = target.signIn;
  const state = signInStateOf(signIn);
  if (state === "signed_in") {
    return signIn?.signed_in_at !== undefined
      ? <UpdatedAge at={signIn.signed_in_at} copy={{ now: "settings.extensions.connector.signIn.signedInNow", age: "settings.extensions.connector.signIn.signedInAge" }} />
      : <span>{t("settings.extensions.connector.signIn.signedIn")}</span>;
  }
  if (state === "expired") return null;
  return <span>{t(target.server === undefined ? "settings.extensions.connector.signIn.signedOutNote" : "settings.extensions.pluginServer.signIn.signedOutNote")}</span>;
}

/** A server's Sign in (Sign in again while expired) or Sign out, with Cancel while a sign-in waits for the browser;
 * pending while its request is out. Sign in is unavailable, with `signInUnavailable` as the reason, where one is given.
 * A sign-in this window started whose browser is sent back to a loopback address of the daemon's machine, in any window
 * but the desktop app's own window on the local daemon, also has Paste address before Cancel, which opens
 * `ConnectorCallbackDialog`: a secondary button where that is the way to finish, a tertiary one where the redirect is
 * expected to come through (the callback forwarded) or in a browser page at a loopback address (`useCallbackPaste`).
 * When Cancel or Paste address goes, focus on it moves to the other button; when the sign-in ends while the dialog is
 * open, focus that the closing dialog leaves on the page goes to Sign in or Sign out. */
export function ConnectorSignInActions({ target, signIns, signInUnavailable }: { target: SignInTarget; signIns: ConnectorSignIns; signInUnavailable?: React.ReactNode }): React.ReactElement {
  const t = useT();
  const cancelId = useId();
  const pasteId = useId();
  const authButton = useRef<HTMLButtonElement>(null);
  const handoffFrom = useHandoffAfterRemoval(() => authButton.current);
  const run = signIns.runs.get(target.key);
  const waiting = signInWaits(target.signIn, run);
  const preparing = run?.preparation !== undefined;
  const browserRun = run?.browserPage && !run.requestedBySession && !run.cancelling ? run.daemonRun : undefined;
  const callback = waiting && !preparing ? run?.callback : undefined;
  const paste = useCallbackPaste({ kind: "connector_sign_in", key: target.key }, callback);
  const [pasting, setPasting] = useState(false);
  // A sign-in that ended takes its dialog with it, and the next one does not open it again.
  if (pasting && (!callback || paste === "hidden")) setPasting(false);
  const dialogOpen = Boolean(callback) && paste !== "hidden" && pasting;
  // React Aria gives focus back to the dialog's opener, Paste address, which a sign-in ending takes away too: focus left
  // on `<body>` then goes to the row's own Sign in or Sign out.
  useEffect(() => {
    if (!dialogOpen) return;
    return () => focusAfterModalCloses(() => authButton.current);
  }, [dialogOpen]);
  const state = signInStateOf(target.signIn);
  const signOut = run && !run.abandoned ? run.action === "sign_out" : state === "signed_in";
  const name = isolate(target.name);
  const label = signOut ? "settings.extensions.connector.signIn.signOutLabel" : state === "expired" ? "settings.extensions.connector.signIn.signInAgainLabel" : "settings.extensions.connector.signIn.signInLabel";
  const text = signOut ? "settings.extensions.connector.signIn.signOut" : state === "expired" ? "settings.extensions.connector.signIn.signInAgain" : "settings.extensions.connector.signIn.signIn";
  return (
    <span className="flex shrink-0 items-center gap-1">
      {(waiting || preparing) && handoffFrom(`#${CSS.escape(cancelId)}, #${CSS.escape(pasteId)}`)}
      {callback && paste !== "hidden" && (
        <Button id={pasteId} size="xs" variant={paste === "prompt" ? "secondary" : "tertiary"} focusOnPress={false} label={t("settings.signInCallback.openLabel", { name })} onPress={() => setPasting(true)}>
          {t("settings.signInCallback.open")}
        </Button>
      )}
      {callback && dialogOpen && <ConnectorCallbackDialog target={target} signIns={signIns} callback={callback} paste={paste} onClose={() => setPasting(false)} />}
      {browserRun !== undefined && (
        <ConnectorAuthorization target={target} signIns={signIns} browserRun={browserRun} />
      )}
      {(waiting || preparing) && (
        <Button id={cancelId} size="xs" variant="tertiary" focusOnPress={false} pending={run?.cancelling === true} label={t("settings.extensions.connector.signIn.cancelLabel", { name })} onPress={() => signIns.cancel(target)}>
          {t("common.cancel")}
        </Button>
      )}
      <Button
        ref={authButton}
        size="xs"
        variant="secondary"
        focusOnPress={false}
        pending={Boolean(run && !run.abandoned) || waiting}
        unavailable={signOut ? undefined : signInUnavailable}
        label={t(label, { name })}
        onPress={() => (signOut ? signIns.signOut(target) : signIns.signIn(target))}
      >
        {t(text)}
      </Button>
    </span>
  );
}

const isKnownExpiry = knownValues<SignInExpiry>({ address_changed: true });
const isKnownThrough = knownValues<AddressChangedThrough>({ variable: true, update: true, environment: true });

/** Why an expired sign-in expired and what to do, in the app's words: the daemon's code for it (the server's address moved,
 * and for a plugin's server what moved it), else the plain statement that it expired, which the daemon's or the server's own
 * words in `error` may go with. `error` is what a code this build does not know leaves. */
export function signInExpiryWords(t: ReturnType<typeof useT>, signIn: ConnectorSignInRecord | undefined, pluginServer: boolean): string {
  if (isKnownExpiry(signIn?.expiry)) {
    if (!pluginServer) return t("settings.extensions.connector.signIn.expiredAddress");
    const through = signIn?.address_changed_through;
    if (!isKnownThrough(through)) return t("settings.extensions.pluginServer.signIn.expiredAddress");
    switch (through) {
      case "variable": return t("settings.extensions.pluginServer.signIn.expiredVariable");
      case "update": return t("settings.extensions.pluginServer.signIn.expiredUpdate");
      case "environment": return t("settings.extensions.pluginServer.signIn.expiredEnvironment");
    }
  }
  return t(pluginServer ? "settings.extensions.pluginServer.signIn.expiredNoWhy" : "settings.extensions.connector.signIn.expiredNoWhy");
}


function ConnectorAuthorization({ target, signIns, browserRun }: { target: SignInTarget; signIns: ConnectorSignIns; browserRun: number }): React.ReactElement {
  return (
    <AuthorizationPageDialog
      key={browserRun}
      initiallyOpened={signIns.runs.get(target.key)?.browserPageOpened}
      subject={<Message id="settings.extensions.connector.signIn.signInLabel" params={{ name: <InlineReference dir="auto" wrap>{target.name}</InlineReference> }} />}
      onOpen={() => signIns.openPage(target, browserRun)}
      onConfirm={() => signIns.confirmPage(target, browserRun)}
      onFailure={(cause) => signIns.failPage(target, browserRun, cause)}
      onClose={() => signIns.cancel(target, browserRun)}
    />
  );
}

export function RequestedAuthorization(): React.ReactElement | null {
  const signIns = useConnectorSignIns();
  const { store } = useDaemon();
  const pasteFor = useCallbackPasteFor();
  let prompt: React.ReactElement | null = null;
  for (const [key, run] of signIns.runs) {
    if (!run.requestedBySession || run.cancelling || run.abandoned || run.daemonRun === undefined) continue;
    const target = { ...run.requestedBySession, key, name: run.name, signIn: undefined };
    if (run.browserPage) return <ConnectorAuthorization key={run.daemonRun} target={target} signIns={signIns} browserRun={run.daemonRun} />;
    if (!prompt && !run.preparation && run.callback && pasteFor({ kind: "connector_sign_in", key }, run.callback) === "prompt") {
      const close = () => {
        const held = store.getState().connectorSignIns.get(key);
        if (held && held.daemonRun === run.daemonRun) trackConnectorSignIn(store, key, { ...held, requestedBySession: undefined });
      };
      prompt = <ConnectorCallbackDialog key={run.daemonRun} target={target} signIns={signIns} callback={run.callback} paste="prompt" onClose={close} />;
    }
  }
  return prompt;
}
