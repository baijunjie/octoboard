import { raiseError } from "../../components/alerts/raiseError";
import { reportExternalLinkFailure } from "../../components/text/ExternalLink";
import { CodedError } from "../../errors/codedError";
import { isolate } from "../../i18n/isolate";
import { useT } from "../../i18n/react";
import { useOptionalPlatform } from "../../platform/react";
import type { ConnectorSignInState, ExtensionPackage } from "../../protocol";
import { trackConnectorSignIn, useDaemon, useDaemonStore, type ConnectorSignInRun } from "../../store";
import { knownValues } from "../../values/knownValue";

/** What the connectors' rows know of their sign-ins: the runs under way by connector id (this window's, from the store),
 * and the actions. */
export interface ConnectorSignIns {
  runs: ReadonlyMap<string, ConnectorSignInRun>;
  signIn: (connector: ExtensionPackage) => void;
  signOut: (connector: ExtensionPackage) => void;
  cancel: (connector: ExtensionPackage) => void;
}

const isKnownState = knownValues<ConnectorSignInState>({ signed_out: true, signed_in: true, expired: true });

/** Whether a browser sign-in to `connector`'s server waits now: as the daemon's listing says (`waiting_run`), or as this
 * window knows from its own run (which is ahead of the listing between the answer to the request and the broadcast). */
export function signInWaits(connector: ExtensionPackage, run: ConnectorSignInRun | undefined): boolean {
  return connector.connector_sign_in?.waiting_run !== undefined || (run?.action === "sign_in" && run.daemonRun !== undefined);
}

/** Whether `connector`'s server signs in with OAuth. */
export function signsInWithOAuth(connector: ExtensionPackage): boolean {
  return connector.connector?.type === "remote" && connector.connector.oauth !== undefined;
}

/** Where `connector`'s sign-in stands, an unknown state read as signed out. */
export function signInStateOf(connector: ExtensionPackage): ConnectorSignInState {
  const state = connector.connector_sign_in?.state;
  return state !== undefined && isKnownState(state) ? state : "signed_out";
}

/**
 * Starts and cancels the sign-ins to and sign-outs of the connectors' servers, one per connector. A sign-in asks the daemon
 * to start it and opens the server's sign-in page it answers with in the user's browser; this window's runs are kept in
 * the store (`connectorSignIns`) from the press until `connector_sign_in_ended`, which `ConnectorSignInAlerts` words for
 * the window's life, so Settings closing mid-sign-in loses neither the run nor its outcome. A refusal of any of the
 * requests is raised as an error alert, except a cancel that comes after the sign-in ended, which is answered by its own
 * end. The connector's state itself comes with the library's listing (`connector_sign_in`).
 */
export function useConnectorSignIns(): ConnectorSignIns {
  const t = useT();
  const { request, store, showNotice } = useDaemon();
  const platform = useOptionalPlatform();
  const runs = useDaemonStore((s) => s.connectorSignIns);
  const failedTitle = t("settings.extensions.connector.signIn.failedTitle");
  // The store is read at the press, never the render's copy, so a second press before the first re-renders is ignored too.
  const held = (id: string) => store.getState().connectorSignIns.get(id);
  const patch = (id: string, changed: Partial<ConnectorSignInRun>) => {
    const run = held(id);
    if (run) trackConnectorSignIn(store, id, { ...run, ...changed });
  };

  const signIn = (connector: ExtensionPackage) => {
    if (held(connector.id)) return;
    trackConnectorSignIn(store, connector.id, { action: "sign_in", name: connector.name, daemonRun: undefined, cancelling: false });
    request({ type: "sign_in_connector", extension: connector.id }).then(
      (reply) => {
        // An end that came before this reply was ignored, as it could not be told from an earlier run's end; in
        // practice the reply comes first, as the browser round trip takes far longer than the reply.
        patch(connector.id, { daemonRun: reply.run });
        const url = reply.authorization_url;
        void platform?.links?.open(url).catch((cause: unknown) => reportExternalLinkFailure(t, url, cause));
      },
      (error: unknown) => {
        trackConnectorSignIn(store, connector.id, undefined);
        raiseError(error, { title: failedTitle });
      },
    );
  };

  const signOut = (connector: ExtensionPackage) => {
    if (held(connector.id)) return;
    trackConnectorSignIn(store, connector.id, { action: "sign_out", name: connector.name, daemonRun: undefined, cancelling: false });
    request({ type: "sign_out_connector", extension: connector.id }).then(
      () => {
        trackConnectorSignIn(store, connector.id, undefined);
        showNotice(t("settings.extensions.connector.signIn.signedOutNotice", { name: isolate(connector.name) }));
      },
      (error: unknown) => {
        trackConnectorSignIn(store, connector.id, undefined);
        raiseError(error, { title: t("settings.extensions.connector.signIn.signOutFailedTitle") });
      },
    );
  };

  const cancel = (connector: ExtensionPackage) => {
    // A sign-in this window did not start (another window's, or one from before the window reloaded) has no run here, and
    // is cancelled all the same; a second press while a cancel is out is ignored.
    if (held(connector.id)?.cancelling) return;
    patch(connector.id, { cancelling: true });
    request({ type: "cancel_connector_sign_in", extension: connector.id }).catch((error: unknown) => {
      // The sign-in ended as the cancel went out; its end clears the run.
      if (error instanceof CodedError && error.code === "connector_sign_in_not_running") {
        trackConnectorSignIn(store, connector.id, undefined);
        return;
      }
      patch(connector.id, { cancelling: false });
      raiseError(error, { title: t("settings.extensions.connector.signIn.cancelFailedTitle") });
    });
  };

  return { runs, signIn, signOut, cancel };
}
