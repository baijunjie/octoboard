import { useEffect } from "react";

import { raiseError } from "../../components/alerts/raiseError";
import { useLatest } from "../../components/hooks/useLatest";
import { ActionableError } from "../../errors/actionableError";
import { InlineReference } from "../../i18n/InlineReference";
import { isolate } from "../../i18n/isolate";
import { Message, useT } from "../../i18n/react";
import { trackConnectorSignIn, useDaemon } from "../../store";
import { signInKey } from "./useConnectorSignIns";

/**
 * Words the end of a sign-in to a connector's server or a plugin's MCP server that this window asked for (`connectorSignIns`), once: a success is
 * a notice, a failure or a timeout (and an unknown outcome, read as a failure) the error alert, a cancel says nothing.
 * `connector_sign_in_ended` is broadcast to every window and names the run that ended, so a run this window did not
 * record, or an earlier run of the connector, is left alone. Mounted for as long as the window lives, as
 * `LoginPageOpener` is, not as long as the Connectors tab is open: the user may leave Settings while the browser signs
 * them in, and the outcome must still come.
 */
export function ConnectorSignInAlerts(): null {
  const wording = useLatest({ t: useT() });
  const { store, onExtensionChange, showNotice } = useDaemon();
  useEffect(
    () =>
      onExtensionChange((event) => {
        if (event.type !== "connector_sign_in_ended") return;
        const key = signInKey(event.extension, event.server);
        const run = store.getState().connectorSignIns.get(key);
        if (run?.action !== "sign_in") return;
        // The end of another run of the connector (the one a new sign-in replaced, another window's) is not this one's,
        // and neither is any end before the daemon has answered with this run's name.
        if (event.run !== run.daemonRun) return;
        trackConnectorSignIn(store, key, undefined);
        if (event.outcome === "cancelled" || (run.abandoned && event.outcome !== "succeeded")) return;
        const { t } = wording.current;
        const name = run.name;
        if (event.outcome === "succeeded") {
          showNotice(t("settings.extensions.connector.signIn.succeeded", { name: isolate(name) }));
          return;
        }
        const timedOut = event.outcome === "timed_out";
        const summary = timedOut ? "settings.extensions.connector.signIn.timedOut" : "settings.extensions.connector.signIn.failed";
        raiseError(new ActionableError(t(summary, { name: isolate(name) }), timedOut ? "mcpSignInTimedOut" : "mcpSignIn", { detail: event.error }), {
          title: t(event.server === undefined ? "settings.extensions.connector.signIn.failedTitle" : "settings.extensions.pluginServer.signIn.failedTitle"),
          content: <Message id={summary} params={{ name: <InlineReference dir="auto" wrap>{name}</InlineReference> }} />,
        });
      }),
    [store],
  );
  return null;
}
