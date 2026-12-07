import React, { useId, useRef } from "react";

import { StatusAnnouncer } from "../../components/announce/StatusAnnouncer";
import { useHandoffAfterRemoval } from "../../components/focus/HandoffOnUnmount";
import { MarkLineBox } from "../../components/status/MarkLineBox";
import { UpdatedAge } from "../../components/text/UpdatedAge";
import { isolate } from "../../i18n/isolate";
import { useT } from "../../i18n/react";
import { Button, Spinner } from "../../primitives";
import type { AddressChangedThrough, ConnectorSignIn as ConnectorSignInRecord, SignInExpiry } from "../../protocol";
import { knownValues } from "../../values/knownValue";
import { type ConnectorSignIns, signInStateOf, signInWaits, type SignInTarget } from "./useConnectorSignIns";

/** The line under a server that signs in with OAuth: while a sign-in waits, that it waits for the browser (announced);
 * signed in, since when; signed out, that sessions cannot use it until it is signed in; nothing once expired, which the
 * status details explain (`ServerStatusBadge`). */
export function ConnectorSignInLine({ target, signIns }: { target: SignInTarget; signIns: ConnectorSignIns }): React.ReactElement | null {
  const t = useT();
  const run = signIns.runs.get(target.key);
  if (signInWaits(target.signIn, run)) {
    const waiting = t("settings.extensions.connector.signIn.waiting");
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
 * When Cancel goes, focus on it moves to the other button. */
export function ConnectorSignInActions({ target, signIns, signInUnavailable }: { target: SignInTarget; signIns: ConnectorSignIns; signInUnavailable?: React.ReactNode }): React.ReactElement {
  const t = useT();
  const cancelId = useId();
  const authButton = useRef<HTMLButtonElement>(null);
  const handoffFrom = useHandoffAfterRemoval(() => authButton.current);
  const run = signIns.runs.get(target.key);
  const waiting = signInWaits(target.signIn, run);
  const state = signInStateOf(target.signIn);
  const signOut = run ? run.action === "sign_out" : state === "signed_in";
  const name = isolate(target.name);
  const label = signOut ? "settings.extensions.connector.signIn.signOutLabel" : state === "expired" ? "settings.extensions.connector.signIn.signInAgainLabel" : "settings.extensions.connector.signIn.signInLabel";
  const text = signOut ? "settings.extensions.connector.signIn.signOut" : state === "expired" ? "settings.extensions.connector.signIn.signInAgain" : "settings.extensions.connector.signIn.signIn";
  return (
    <span className="flex shrink-0 items-center gap-1">
      {waiting && handoffFrom(`#${CSS.escape(cancelId)}`)}
      {waiting && (
        <Button id={cancelId} size="xs" variant="tertiary" focusOnPress={false} pending={run?.cancelling === true} label={t("settings.extensions.connector.signIn.cancelLabel", { name })} onPress={() => signIns.cancel(target)}>
          {t("common.cancel")}
        </Button>
      )}
      <Button
        ref={authButton}
        size="xs"
        variant="secondary"
        focusOnPress={false}
        pending={run !== undefined || waiting}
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
