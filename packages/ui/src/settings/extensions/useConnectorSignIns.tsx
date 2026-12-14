import { raiseError } from "../../components/alerts/raiseError";
import { reportExternalLinkFailure } from "../../components/text/ExternalLink";
import { CodedError } from "../../errors/codedError";
import { isolate } from "../../i18n/isolate";
import { useT } from "../../i18n/react";
import { useOptionalPlatform } from "../../platform/react";
import { openSignInPage } from "../../remoteDaemons/callbackForwards";
import type { ConnectorSignIn, ConnectorSignInState, ExtensionPackage, PluginServer } from "../../protocol";
import { trackConnectorSignIn, useDaemon, useDaemonStore, type ConnectorSignInRun } from "../../store";
import { knownValues } from "../../values/knownValue";

/** The server a sign-in is to: a connector's, or one of a plugin's MCP servers, with the sign-in the library lists for it. */
export interface SignInTarget {
  /** What the window's runs are kept under: the extension's id, with the server's name for a plugin's server. */
  key: string;
  extension: string;
  /** The plugin's MCP server; absent for a connector. */
  server?: string;
  /** The name the sign-in's outcome is worded with: the connector's, or the plugin server's. */
  name: string;
  signIn: ConnectorSignIn | undefined;
}

/** What the connectors' and plugin servers' rows know of their sign-ins: the runs under way by target key (this window's,
 * from the store), and the actions. */
export interface ConnectorSignIns {
  runs: ReadonlyMap<string, ConnectorSignInRun>;
  signIn: (target: SignInTarget) => void;
  signOut: (target: SignInTarget) => void;
  cancel: (target: SignInTarget) => void;
  /** Hands the daemon the address the browser of the target's waiting sign-in was sent back to, pasted on another
   * computer; resolves once it was delivered and rejects with the daemon's refusal, which the caller presents. */
  submitCallback: (target: SignInTarget, address: string) => Promise<void>;
}

/** The key a sign-in is kept under in the store: the extension's id, with the plugin server's name where it is one. */
export function signInKey(extension: string, server?: string): string {
  return server === undefined ? extension : `${extension}\u0000${server}`;
}

/** The sign-in target of the connector `connector`. */
export function connectorSignInTarget(connector: ExtensionPackage): SignInTarget {
  return { key: connector.id, extension: connector.id, name: connector.name, signIn: connector.connector_sign_in };
}

/** The sign-in target of the MCP server `server` of the plugin `plugin`. */
export function pluginServerSignInTarget(plugin: ExtensionPackage, server: PluginServer): SignInTarget {
  return { key: signInKey(plugin.id, server.name), extension: plugin.id, server: server.name, name: server.name, signIn: server.sign_in };
}

const isKnownState = knownValues<ConnectorSignInState>({ signed_out: true, signed_in: true, expired: true });

/** Whether a browser sign-in to a server waits now: as the daemon's listing says (`waiting_run` of its `signIn`), or as
 * this window knows from its own run (which is ahead of the listing between the answer to the request and the
 * broadcast). */
export function signInWaits(signIn: ConnectorSignIn | undefined, run: ConnectorSignInRun | undefined): boolean {
  return signIn?.waiting_run !== undefined || (run?.action === "sign_in" && run.daemonRun !== undefined);
}

/** Whether `connector`'s server signs in with OAuth. */
export function signsInWithOAuth(connector: ExtensionPackage): boolean {
  return connector.connector?.type === "remote" && connector.connector.oauth !== undefined;
}

/** Where a sign-in stands, an unknown state (or none) read as signed out. */
export function signInStateOf(signIn: ConnectorSignIn | undefined): ConnectorSignInState {
  const state = signIn?.state;
  return state !== undefined && isKnownState(state) ? state : "signed_out";
}

/**
 * Starts and cancels the sign-ins to and sign-outs of the connectors' servers and the plugins' MCP servers, one per target. A sign-in asks the daemon
 * to start it and opens the server's sign-in page it answers with in the user's browser; this window's runs are kept in
 * the store (`connectorSignIns`, by `signInKey`) from the press until `connector_sign_in_ended`, which `ConnectorSignInAlerts` words for
 * the window's life, so Settings closing mid-sign-in loses neither the run nor its outcome. A refusal of any of the
 * requests is raised as an error alert, except a cancel that comes after the sign-in ended, which is answered by its own
 * end. The state itself comes with the library's listing (`connector_sign_in`, a plugin server's `sign_in`).
 */
export function useConnectorSignIns(): ConnectorSignIns {
  const t = useT();
  const { request, store, showNotice } = useDaemon();
  const platform = useOptionalPlatform();
  const runs = useDaemonStore((s) => s.connectorSignIns);
  // The store is read at the press, never the render's copy, so a second press before the first re-renders is ignored too.
  const held = (id: string) => store.getState().connectorSignIns.get(id);
  const patch = (id: string, changed: Partial<ConnectorSignInRun>) => {
    const run = held(id);
    if (run) trackConnectorSignIn(store, id, { ...run, ...changed });
  };

  const signIn = (target: SignInTarget) => {
    const { key } = target;
    if (held(key)) return;
    trackConnectorSignIn(store, key, { action: "sign_in", name: target.name, daemonRun: undefined, cancelling: false });
    request({ type: "sign_in_connector", extension: target.extension, ...(target.server !== undefined && { server: target.server }) }).then(
      (reply) => {
        // An end that came before this reply was ignored, as it could not be told from an earlier run's end; in
        // practice the reply comes first, as the browser round trip takes far longer than the reply.
        patch(key, { daemonRun: reply.run, ...(reply.callback && { callback: reply.callback }) });
        const url = reply.authorization_url;
        // In a remote window the sign-in's callback port is forwarded to this computer before the page opens.
        void openSignInPage(platform, store, { kind: "connector_sign_in", key }, url, reply.callback).catch((cause: unknown) => reportExternalLinkFailure(t, url, cause));
      },
      (error: unknown) => {
        trackConnectorSignIn(store, key, undefined);
        raiseError(error, { title: t(target.server === undefined ? "settings.extensions.connector.signIn.failedTitle" : "settings.extensions.pluginServer.signIn.failedTitle") });
      },
    );
  };

  const signOut = (target: SignInTarget) => {
    const { key } = target;
    if (held(key)) return;
    trackConnectorSignIn(store, key, { action: "sign_out", name: target.name, daemonRun: undefined, cancelling: false });
    request({ type: "sign_out_connector", extension: target.extension, ...(target.server !== undefined && { server: target.server }) }).then(
      () => {
        trackConnectorSignIn(store, key, undefined);
        showNotice(t("settings.extensions.connector.signIn.signedOutNotice", { name: isolate(target.name) }));
      },
      (error: unknown) => {
        trackConnectorSignIn(store, key, undefined);
        raiseError(error, { title: t(target.server === undefined ? "settings.extensions.connector.signIn.signOutFailedTitle" : "settings.extensions.pluginServer.signIn.signOutFailedTitle") });
      },
    );
  };

  const cancel = (target: SignInTarget) => {
    const { key } = target;
    // A sign-in this window did not start (another window's, or one from before the window reloaded) has no run here, and
    // is cancelled all the same; a second press while a cancel is out is ignored.
    if (held(key)?.cancelling) return;
    patch(key, { cancelling: true });
    request({ type: "cancel_connector_sign_in", extension: target.extension, ...(target.server !== undefined && { server: target.server }) }).catch((error: unknown) => {
      // The sign-in ended as the cancel went out; its end clears the run.
      if (error instanceof CodedError && error.code === "connector_sign_in_not_running") {
        trackConnectorSignIn(store, key, undefined);
        return;
      }
      patch(key, { cancelling: false });
      raiseError(error, { title: t("settings.extensions.connector.signIn.cancelFailedTitle") });
    });
  };

  const submitCallback = async (target: SignInTarget, address: string) => {
    await request({ type: "submit_connector_sign_in_callback", extension: target.extension, ...(target.server !== undefined && { server: target.server }), address });
  };

  return { runs, signIn, signOut, cancel, submitCallback };
}
