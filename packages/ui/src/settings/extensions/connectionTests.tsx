import React, { useEffect, useRef, useState } from "react";

import { StatusAnnouncer } from "../../components/announce/StatusAnnouncer";
import { DiagnosticBlock } from "../../components/alerts/DiagnosticBlock";
import { raiseError } from "../../components/alerts/raiseError";
import { DotStatusBadge } from "../../components/status/DotStatusBadge";
import { StatusBadge } from "../../components/status/StatusBadge";
import { UpdatedAge } from "../../components/text/UpdatedAge";
import { useT } from "../../i18n/react";
import type { ConnectionCheck, ConnectionLeftOut, ExtensionPackage } from "../../protocol";
import { type Daemon, trackConnectionTest, useDaemon, useDaemonStore } from "../../store";
import { knownValues } from "../../values/knownValue";
import { connectionResult, failureWords, RESULT_COLOR, resultWords } from "./connectionResult";
import { serverTurnedOff } from "./packageRow";
import { signInKey } from "./useConnectorSignIns";
import type { KeptListing } from "./useExtensionLibrary";

const KNOWN_LEFT_OUT: Record<ConnectionLeftOut, "noServer" | "variableNotSet" | "secretNotSet" | "definitionUnreadable" | "givenUnreadable"> = {
  no_server: "noServer",
  variable_not_set: "variableNotSet",
  secret_not_set: "secretNotSet",
  definition_unreadable: "definitionUnreadable",
  given_unreadable: "givenUnreadable",
};
const isKnownLeftOut = knownValues<ConnectionLeftOut>({ no_server: true, variable_not_set: true, secret_not_set: true, definition_unreadable: true, given_unreadable: true });

/** The short account of why a test ended as it did, in the app's words: the reason a launch would leave the server out for (a
 * code this build does not know, a newer daemon's, is named as it is), else what a test that did not connect found. Nothing
 * where the result's own words say all there is. */
function connectionNote(t: ReturnType<typeof useT>, connection: ConnectionCheck): string | undefined {
  const { reason } = connection;
  if (reason === undefined) return failureWords(t, connection);
  return isKnownLeftOut(reason) ? t(`settings.extensions.connection.reason.${KNOWN_LEFT_OUT[reason]}`) : t("settings.extensions.connection.reason.unknown", { code: reason });
}

/** The server's own words or the system's text about why, which the daemon passes on as they came: a detail beside the
 * account in the app's words, never in place of it. */
function connectionDetail(connection: ConnectionCheck): string | undefined {
  return connection.reason === undefined && connection.message ? connection.message : undefined;
}

/** What the connection tests of this window know: which are running (by `signInKey` of the server), and the action. The store
 * holds the running ones, so a test outlives the popover that started it closing and its row remounting (a tab switch, a
 * filter). What a test found comes with the library's listing, which the daemon broadcasts when it ends. */
export interface ConnectionTests {
  running: (extension: string, server?: string) => boolean;
  test: (extension: string, server?: string) => void;
}

/** Starts the test of one server unless one of it already runs in this window; `refused` hears a refusal. The store is read
 * at the call, never a render's copy, so a second call before the first re-renders is ignored too. */
function startTest({ request, store }: Pick<Daemon, "request" | "store">, extension: string, server: string | undefined, refused: (error: unknown) => void): void {
  const key = signInKey(extension, server);
  if (store.getState().runningConnectionTests.has(key)) return;
  trackConnectionTest(store, key, "started");
  request({ type: "test_connector", extension, ...(server !== undefined && { server }) }).then(
    () => trackConnectionTest(store, key, "ended"),
    (error: unknown) => {
      trackConnectionTest(store, key, "ended");
      refused(error);
    },
  );
}

/** Runs the connection tests of connectors' and plugin servers' MCP servers, one per server at a time; a refusal is the
 * error alert. */
export function useConnectionTests(): ConnectionTests {
  const t = useT();
  const daemon = useDaemon();
  const running = useDaemonStore((s) => s.runningConnectionTests);
  return {
    running: (extension, server) => running.has(signInKey(extension, server)),
    test: (extension, server) => startTest(daemon, extension, server, (error) => raiseError(error, { title: t("settings.extensions.connection.testFailedTitle") })),
  };
}

/** The servers to test again: each connector that is on and each MCP server of a plugin that is on, the server itself not
 * turned off, whose latest test did not connect or that has none. As the package's id and, for a plugin's, the server's
 * name. */
export function unconnectedServers(packages: readonly ExtensionPackage[]): { extension: string; server?: string }[] {
  const notConnected = (connection: ConnectionCheck | undefined) => connection === undefined || connectionResult(connection) !== "connected";
  return packages
    .filter((pkg) => pkg.enabled)
    .flatMap((pkg) => {
      if (pkg.kind === "connector") return notConnected(pkg.connection) ? [{ extension: pkg.id }] : [];
      if (pkg.kind !== "plugin") return [];
      return (pkg.plugin_servers ?? [])
        .filter((server) => !serverTurnedOff(pkg, server.name) && notConnected(server.connection))
        .map((server) => ({ extension: pkg.id, server: server.name }));
    });
}

/** Tests again, once the first listing is in, every server `unconnectedServers` names: a result that did not connect is
 * kept until a test replaces it, so the section opening is where a server that came back gets its chance. Once for each
 * mount of the section; the daemon joins a test of a server already running and queues past its limit. These tests were
 * not asked for, so a refusal raises no alert: the server keeps its latest result, and Test connection still reports one. */
export function useRetestUnconnected(packages: KeptListing<ExtensionPackage>): void {
  const daemon = useDaemon();
  const done = useRef(false);
  useEffect(() => {
    if (done.current || packages.status !== "ready") return;
    done.current = true;
    for (const { extension, server } of unconnectedServers(packages.items)) startTest(daemon, extension, server, () => undefined);
  }, [daemon, packages.status, packages.items]);
}

/**
 * The connection section of a server's details: its heading, with when the latest test ended on the same line at its end in
 * smaller type, then the result on one line: a badge with the result alone (connected, needs a sign-in or credentials,
 * unreachable, failed, or not tried because a launch would leave the server out), the number of tools it listed as a badge
 * of its own as the row shows it; the short account of why in the app's words, where there is one, on a line of its own
 * under it, and the server's or the system's own words under that as a diagnostic. While a test runs the line says so, with
 * no spinner (the pending Test connection button shows the only one) and no time; where no test has run, it says so. A test
 * that starts while the section is shown is announced; one already running when it mounts (the details opened during a
 * test, such as one the Extensions section started on opening) is plain text instead, since the details take focus as they
 * open and VoiceOver would drop a status written then, and a screen reader reads the line in its place.
 */
export function ConnectionSection({ connection, running }: { connection: ConnectionCheck | undefined; running: boolean }): React.ReactElement {
  const t = useT();
  const [runningAtMount, setRunningAtMount] = useState(running);
  if (runningAtMount && !running) setRunningAtMount(false);
  return (
    <section className="flex flex-col gap-1">
      <div className="flex items-baseline justify-between gap-3">
        <h4 className="text-xs font-medium text-app-muted">{t("settings.extensions.serverStatus.section.connection")}</h4>
        {connection && !running && (
          <span className="text-xs text-app-muted">
            <UpdatedAge at={connection.at} copy={{ now: "settings.extensions.connection.testedNow", age: "settings.extensions.connection.testedAge" }} />
          </span>
        )}
      </div>
      {running ? <Testing announced={!runningAtMount} /> : connection ? <ConnectionLine connection={connection} /> : <p>{t("settings.extensions.serverStatus.notTestedYet")}</p>}
    </section>
  );
}

function Testing({ announced }: { announced: boolean }): React.ReactElement {
  const testing = useT()("settings.extensions.connection.testing");
  if (!announced) return <span>{testing}</span>;
  return (
    <span>
      <span aria-hidden="true">{testing}</span>
      <StatusAnnouncer text={testing} element="span" />
    </span>
  );
}

function ConnectionLine({ connection }: { connection: ConnectionCheck }): React.ReactElement {
  const t = useT();
  const result = connectionResult(connection);
  const note = connectionNote(t, connection);
  const detail = connectionDetail(connection);
  const tools = result === "connected" && connection.tools !== undefined ? t("settings.accounts.mcp.toolCount", { count: connection.tools }) : undefined;
  return (
    <div className="flex flex-col gap-1">
      <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
        <DotStatusBadge color={RESULT_COLOR[result]}>{resultWords(t, result)}</DotStatusBadge>
        {tools && <StatusBadge>{tools}</StatusBadge>}
      </span>
      {note && <p className="min-w-0 wrap-break-word">{note}</p>}
      {detail && <DiagnosticBlock dir="auto" wrap>{detail}</DiagnosticBlock>}
    </div>
  );
}
