import { raiseError } from "../../components/alerts/raiseError";
import { reportExternalLinkFailure } from "../../components/text/ExternalLink";
import { ActionableError } from "../../errors/actionableError";
import { CodedError } from "../../errors/codedError";
import { isolate } from "../../i18n/isolate";
import { useT } from "../../i18n/react";
import { useOptionalPlatform } from "../../platform/react";
import { openAuthorizationPage, openSignInPage } from "../../remoteDaemons/callbackForwards";
import type { ReplyOf } from "../../requests";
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
  signIn: (target: SignInTarget, approved?: ReplyOf<"sign_in_connector">) => void;
  signOut: (target: SignInTarget) => void;
  cancel: (target: SignInTarget, expectedRun?: number) => void;
  openPage: (target: SignInTarget, daemonRun: number) => Promise<void>;
  confirmPage: (target: SignInTarget, daemonRun: number) => Promise<void>;
  failPage: (target: SignInTarget, daemonRun: number, cause: unknown) => void;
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
  if (run?.abandoned && (signIn?.waiting_run === undefined || signIn.waiting_run === run.daemonRun)) return false;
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

  const subject = (target: SignInTarget) => ({
    extension: target.extension,
    ...(target.server !== undefined && { server: target.server }),
  });
  const failedTitle = (target: SignInTarget) => t(target.server === undefined
    ? "settings.extensions.connector.signIn.failedTitle"
    : "settings.extensions.pluginServer.signIn.failedTitle");
  const cancelRun = (target: SignInTarget, run: number) => {
    // The matching end or a refreshed listing removes the abandoned run. A stale cleanup cannot cancel a retry.
    void request({ type: "cancel_connector_sign_in", ...subject(target), run }).catch(() => undefined);
  };
  const failPreparation = (target: SignInTarget, preparation: symbol, error: unknown) => {
    const run = held(target.key);
    if (run?.preparation !== preparation) return;
    if (run.daemonRun === undefined) {
      trackConnectorSignIn(store, target.key, undefined);
    } else {
      patch(target.key, { abandoned: true, browserPage: undefined, preparation: undefined });
      cancelRun(target, run.daemonRun);
    }
    raiseError(error, { title: failedTitle(target) });
  };

  const confirm = async (target: SignInTarget, preparation: symbol, run: number) => {
    try {
      await request({ type: "confirm_connector_sign_in_open", ...subject(target), run });
      if (held(target.key)?.preparation === preparation) patch(target.key, { preparation: undefined, browserPage: undefined });
    } catch (error: unknown) {
      if (error instanceof CodedError && error.code === "connector_sign_in_not_running") {
        // The callback or timeout may have removed the listener already. Its ended event still owns the outcome.
        return;
      }
      failPreparation(target, preparation, error);
    }
  };
  const isPreparing = (key: string, preparation: symbol | undefined) => {
    const run = held(key);
    return preparation !== undefined && run?.preparation === preparation && !run.cancelling;
  };
  const open = (target: SignInTarget, url: string, run: ConnectorSignInRun) =>
    openAuthorizationPage(platform, store, { kind: "connector_sign_in", key: target.key }, url, run.callback,
      () => isPreparing(target.key, run.preparation));
  const pageFailure = (cause: unknown) => new ActionableError(t("settings.signInPage.openFailed"), "none", { cause });

  const signIn = (target: SignInTarget, approved?: ReplyOf<"sign_in_connector">) => {
    const { key } = target;
    const existing = held(key);
    if (!approved && existing && !existing.abandoned) return;
    const preparation = Symbol();
    const preparationTimer = window.setTimeout(() => {
      failPreparation(target, preparation, new ActionableError(t("settings.signInPage.preparationTimedOut"), "none"));
    }, 30_000);
    trackConnectorSignIn(store, key, { action: "sign_in", name: target.name, daemonRun: undefined, cancelling: false, preparation });
    const started = approved ? Promise.resolve(approved) : request({ type: "sign_in_connector", ...subject(target), confirm_browser_open: true });
    started.then(
      (reply) => {
        window.clearTimeout(preparationTimer);
        if (held(key)?.preparation !== preparation) {
          if (reply.confirm_browser_open) cancelRun(target, reply.run);
          return;
        }
        const url = reply.authorization_url;
        patch(key, { daemonRun: reply.run, requestedBySession: approved ? subject(target) : undefined, ...(reply.callback && { callback: reply.callback }) });
        if (!reply.confirm_browser_open) {
          patch(key, { preparation: undefined });
          // An older daemon has already started waiting for the browser.
          void openSignInPage(platform, store, { kind: "connector_sign_in", key }, url, reply.callback)
            .catch((cause: unknown) => reportExternalLinkFailure(t, url, cause));
        } else if (platform?.kind === "browser") {
          patch(key, { browserPage: url });
        } else {
          const run = held(key);
          if (!run) return;
          void open(target, url, run)
            .then(() => isPreparing(key, preparation) ? confirm(target, preparation, reply.run) : undefined)
            .catch((cause: unknown) => {
              if (isPreparing(key, preparation)) failPreparation(target, preparation, pageFailure(cause));
            });
        }
      },
      (error: unknown) => {
        window.clearTimeout(preparationTimer);
        failPreparation(target, preparation, error);
      },
    );
  };
  const openPage = async (target: SignInTarget, daemonRun: number) => {
    const run = held(target.key);
    if (run?.daemonRun === daemonRun && run.browserPage) {
      await open(target, run.browserPage, run);
      if (held(target.key)?.daemonRun === daemonRun) patch(target.key, { browserPageOpened: true });
    }
  };
  const confirmPage = async (target: SignInTarget, daemonRun: number) => {
    const run = held(target.key);
    if (run?.daemonRun === daemonRun && run.preparation && !run.cancelling) await confirm(target, run.preparation, daemonRun);
  };
  const failPage = (target: SignInTarget, daemonRun: number, cause: unknown) => {
    const run = held(target.key);
    if (run?.daemonRun === daemonRun && run.preparation && !run.cancelling) failPreparation(target, run.preparation, pageFailure(cause));
  };

  const signOut = (target: SignInTarget) => {
    const { key } = target;
    if (held(key) && !held(key)?.abandoned) return;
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

  const cancel = (target: SignInTarget, expectedRun?: number) => {
    const { key } = target;
    // A sign-in this window did not start (another window's, or one from before the window reloaded) has no run here, and
    // is cancelled all the same; a second press while a cancel is out is ignored.
    const run = held(key);
    if (run?.cancelling || (expectedRun !== undefined && run?.daemonRun !== expectedRun)) return;
    if (run?.preparation && run.daemonRun === undefined) {
      trackConnectorSignIn(store, key, undefined);
      return;
    }
    patch(key, { cancelling: true });
    const cancelling = held(key);
    const daemonRun = run?.daemonRun ?? target.signIn?.waiting_run;
    request({ type: "cancel_connector_sign_in", ...subject(target), ...(daemonRun !== undefined && { run: daemonRun }) }).catch((error: unknown) => {
      if (held(key) !== cancelling) return;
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

  return { runs, signIn, signOut, cancel, openPage, confirmPage, failPage, submitCallback };
}
