import React, { useId, useRef } from "react";

import { StatusAnnouncer } from "../../components/announce/StatusAnnouncer";
import { useHandoffAfterRemoval } from "../../components/focus/HandoffOnUnmount";
import { DotStatusBadge } from "../../components/status/DotStatusBadge";
import { MarkLineBox } from "../../components/status/MarkLineBox";
import { StatusMark } from "../../components/status/StatusMark";
import { UpdatedAge } from "../../components/text/UpdatedAge";
import { isolate } from "../../i18n/isolate";
import { useT } from "../../i18n/react";
import { Button, Spinner } from "../../primitives";
import type { ExtensionPackage } from "../../protocol";
import { type ConnectorSignIns, signInStateOf, signInWaits } from "./useConnectorSignIns";

/** The badge of a connector that signs in with OAuth: Signed in, Sign-in expired or Not signed in. An expired sign-in has a
 * mark after its badge that says what to do and, under it, why in the server's or the daemon's words; with `markless` the
 * caller draws the one mark of the connector, which holds that too. */
export function ConnectorSignInBadge({ connector, markless = false }: { connector: ExtensionPackage; markless?: boolean }): React.ReactElement {
  const t = useT();
  const state = signInStateOf(connector);
  if (state === "signed_in") return <DotStatusBadge color="success">{t("settings.extensions.connector.signIn.signedIn")}</DotStatusBadge>;
  if (state === "expired") {
    return (
      <>
        <DotStatusBadge color="danger">{t("settings.extensions.connector.signIn.expired")}</DotStatusBadge>
        {!markless && <StatusMark inline label={t("settings.extensions.connector.signIn.expiredNoWhy")} detail={connector.connector_sign_in?.error} />}
      </>
    );
  }
  return <DotStatusBadge color="warning">{t("settings.extensions.connector.signIn.signedOut")}</DotStatusBadge>;
}

/** The line under a connector that signs in with OAuth: while a sign-in waits, that it waits for the browser (announced);
 * signed in, since when; signed out, that sessions cannot use it until it is signed in; nothing once expired, which the
 * mark after its badge explains. */
export function ConnectorSignInLine({ connector, signIns }: { connector: ExtensionPackage; signIns: ConnectorSignIns }): React.ReactElement | null {
  const t = useT();
  const run = signIns.runs.get(connector.id);
  if (signInWaits(connector, run)) {
    const waiting = t("settings.extensions.connector.signIn.waiting");
    return (
      <span className="flex items-start gap-2">
        <MarkLineBox size="text-xs"><Spinner size="sm" /></MarkLineBox>
        <span aria-hidden="true">{waiting}</span>
        <StatusAnnouncer text={waiting} element="span" />
      </span>
    );
  }
  const signIn = connector.connector_sign_in;
  const state = signInStateOf(connector);
  if (state === "signed_in") {
    return signIn?.signed_in_at !== undefined
      ? <UpdatedAge at={signIn.signed_in_at} copy={{ now: "settings.extensions.connector.signIn.signedInNow", age: "settings.extensions.connector.signIn.signedInAge" }} />
      : <span>{t("settings.extensions.connector.signIn.signedIn")}</span>;
  }
  if (state === "expired") return null;
  return <span>{t("settings.extensions.connector.signIn.signedOutNote")}</span>;
}

/** A connector's Sign in (Sign in again while expired) or Sign out, with Cancel while a sign-in waits for the browser;
 * pending while its request is out. When Cancel goes, focus on it moves to the other button. */
export function ConnectorSignInActions({ connector, signIns }: { connector: ExtensionPackage; signIns: ConnectorSignIns }): React.ReactElement {
  const t = useT();
  const cancelId = useId();
  const authButton = useRef<HTMLButtonElement>(null);
  const handoffFrom = useHandoffAfterRemoval(() => authButton.current);
  const run = signIns.runs.get(connector.id);
  const waiting = signInWaits(connector, run);
  const state = signInStateOf(connector);
  const signOut = run ? run.action === "sign_out" : state === "signed_in";
  const name = isolate(connector.name);
  const label = signOut ? "settings.extensions.connector.signIn.signOutLabel" : state === "expired" ? "settings.extensions.connector.signIn.signInAgainLabel" : "settings.extensions.connector.signIn.signInLabel";
  const text = signOut ? "settings.extensions.connector.signIn.signOut" : state === "expired" ? "settings.extensions.connector.signIn.signInAgain" : "settings.extensions.connector.signIn.signIn";
  return (
    <span className="flex shrink-0 items-center gap-1">
      {waiting && handoffFrom(`#${CSS.escape(cancelId)}`)}
      {waiting && (
        <Button id={cancelId} size="xs" variant="tertiary" focusOnPress={false} pending={run?.cancelling === true} label={t("settings.extensions.connector.signIn.cancelLabel", { name })} onPress={() => signIns.cancel(connector)}>
          {t("common.cancel")}
        </Button>
      )}
      <Button
        ref={authButton}
        size="xs"
        variant="secondary"
        focusOnPress={false}
        pending={run !== undefined || waiting}
        label={t(label, { name })}
        onPress={() => (signOut ? signIns.signOut(connector) : signIns.signIn(connector))}
      >
        {t(text)}
      </Button>
    </span>
  );
}
