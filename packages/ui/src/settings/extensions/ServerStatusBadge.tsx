import React from "react";

import { StatusAnnouncer } from "../../components/announce/StatusAnnouncer";
import { DiagnosticBlock } from "../../components/alerts/DiagnosticBlock";
import { StatusBadge } from "../../components/status/StatusBadge";
import { StatusPill } from "../../components/status/StatusPill";
import { isolate } from "../../i18n/isolate";
import { type Translate } from "../../i18n/catalog";
import { useT } from "../../i18n/react";
import { Button } from "../../primitives";
import type { ConnectionCheck, ServerOverriddenBy } from "../../protocol";
import { ConnectorSignInLine, signInExpiryWords } from "./ConnectorSignIn";
import { MissingVariables } from "./ServerAttention";
import { ConnectionLine, type ConnectionTests } from "./connectionTests";
import { resultWords } from "./connectionResult";
import { OverriddenNote } from "./OverriddenNote";
import { type MainStatus, mainStatus, type ServerFacts } from "./mainStatus";
import { type ConnectorSignIns, signInStateOf, signInWaits, type SignInTarget } from "./useConnectorSignIns";

/** The words of a status, as the badge shows it. */
function statusWords(t: Translate, status: MainStatus): string {
  switch (status.kind) {
    case "disabled": return t("settings.extensions.disabled.badge");
    case "secretNotSet": return t("settings.extensions.serverStatus.secretNotSet");
    case "variablesNotSet": return t("settings.extensions.serverStatus.variablesNotSet");
    case "valuesNotSet": return t("settings.extensions.serverStatus.valuesNotSet");
    case "signingIn": return t("settings.extensions.serverStatus.signingIn");
    case "expired": return t("settings.extensions.connector.signIn.expired");
    case "signedOut": return t("settings.extensions.connector.signIn.signedOut");
    case "signedIn": return t("settings.extensions.connector.signIn.signedIn");
    case "authRequired": return resultWords(t, "auth_required");
    case "unreachable": return resultWords(t, "unreachable");
    case "failed": return resultWords(t, "failed");
    case "leftOut": return resultWords(t, "left_out");
    case "overridden": return t("settings.extensions.overridden.badge");
    case "connected": return resultWords(t, "connected");
    case "notTested": return t("settings.extensions.serverStatus.notTested");
  }
}

/** What a server's details popover is about and holds; the row's own facts, in the form the popover words. */
export interface ServerDetails {
  /** The server's name as the row shows it. */
  name: string;
  /** The server is a plugin's, which words its off state and its missing values in the plugin server's terms. */
  pluginServer: boolean;
  facts: Omit<ServerFacts, "signIn" | "signingIn" | "connection">;
  /** The sign-in of a server Octoboard signs in to; absent for any other. */
  signIn: SignInTarget | undefined;
  signIns: ConnectorSignIns;
  extension: string;
  /** The plugin's server name; absent for a connector. */
  server?: string;
  tests: ConnectionTests;
  /** The latest connection test, as the library lists it. */
  connection: ConnectionCheck | undefined;
  overriddenBy: readonly ServerOverriddenBy[] | undefined;
  /** Configure (a plugin server's) or Edit (a connector's); absent where the server cannot be shown. */
  configure?: { label: string; onPress: () => void };
}

/**
 * The one status of a connector's or plugin server's row, a pill with a disclosure chevron that opens the details in a
 * popover (`PopoverHint`: a resting mouse opens it, and a tap, assistive technology or the keyboard open it with focus
 * inside). The status is the most pressing fact (`mainStatus`); the popover holds them all: a server turned off, a secret
 * or variables not set, the sign-in (its state, since when, why it expired; the row has its own Sign in and Sign out), the
 * latest connection test with Test connection, the agents that use their own server of its name instead, and Configure
 * or Edit. The button is named by the status and the server, and says that it opens details. A connected server's number
 * of tools follows the pill as a badge of its own, left out at none, as a plugin's counts are.
 */
export function ServerStatusBadge({ details }: { details: ServerDetails }): React.ReactElement {
  const t = useT();
  const { facts, signIn, tests, extension, server } = details;
  const signInState = signIn ? signInStateOf(signIn.signIn) : undefined;
  const signingIn = signIn !== undefined && signInWaits(signIn.signIn, details.signIns.runs.get(signIn.key));
  const connection = details.connection;
  const running = tests.running(extension, server);
  const status = mainStatus({ ...facts, signIn: signInState, signingIn, connection });
  const words = statusWords(t, status);
  const name = isolate(details.name);
  const missing = facts.missingVariables;
  return (
    <>
      {/* The wait for the browser is announced as it begins, though its line is in the popover. */}
      {signingIn && <StatusAnnouncer text={t("settings.extensions.connector.signIn.waiting")} element="span" />}
      <StatusPill
        label={t("settings.extensions.serverStatus.label", { status: words, name })}
        popoverLabel={t("settings.extensions.serverStatus.dialog", { name })}
        color={status.color}
        words={words}
        actions={(_, openDialog) => (
          <>
            <Button size="sm" variant="secondary" focusOnPress={false} pending={running} onPress={() => tests.test(extension, server)}>{t("settings.extensions.connection.test")}</Button>
            {details.configure && (
              <Button size="sm" variant="secondary" focusOnPress={false} onPress={() => openDialog(details.configure!.onPress)}>{details.configure.label}</Button>
            )}
          </>
        )}
      >
        <div className="flex flex-col gap-3 text-sm">
          {facts.off && <p>{t(details.pluginServer ? "settings.extensions.serverStatus.disabled.pluginServer" : "settings.extensions.serverStatus.disabled.connector")}</p>}
          {facts.secretNotSet && <p>{t(details.pluginServer ? "settings.extensions.pluginServer.secretNotSet" : "settings.extensions.connector.secretNotSet")}</p>}
          {missing.length > 0 && <p><MissingVariables pluginServer={details.pluginServer} names={missing} /></p>}
          {signIn && (
            <section className="flex flex-col gap-1">
              <h4 className="text-xs font-medium text-app-muted">{t("settings.extensions.serverStatus.section.signIn")}</h4>
              <ConnectorSignInLine target={signIn} signIns={details.signIns} />
              {signInState === "expired" && (
                <>
                  <p>{signInExpiryWords(t, signIn.signIn, details.pluginServer)}</p>
                  {signIn.signIn?.error && <DiagnosticBlock>{signIn.signIn.error}</DiagnosticBlock>}
                </>
              )}
            </section>
          )}
          <section className="flex flex-col gap-1">
            <h4 className="text-xs font-medium text-app-muted">{t("settings.extensions.serverStatus.section.connection")}</h4>
            {connection || running ? <ConnectionLine connection={connection} running={running} /> : <p>{t("settings.extensions.serverStatus.notTestedYet")}</p>}
          </section>
          <OverriddenNote overriddenBy={details.overriddenBy} />
        </div>
      </StatusPill>
      {status.kind === "connected" && status.tools !== undefined && status.tools > 0 && (
        <StatusBadge>{t("settings.accounts.mcp.toolCount", { count: status.tools })}</StatusBadge>
      )}
    </>
  );
}
