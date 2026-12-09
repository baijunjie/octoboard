import React from "react";

import { StatusAnnouncer } from "../../components/announce/StatusAnnouncer";
import { DiagnosticBlock } from "../../components/alerts/DiagnosticBlock";
import { raiseError } from "../../components/alerts/raiseError";
import { DotStatusBadge } from "../../components/status/DotStatusBadge";
import { StatusBadge } from "../../components/status/StatusBadge";
import { UpdatedAge } from "../../components/text/UpdatedAge";
import { useT } from "../../i18n/react";
import type { ConnectionCheck, ConnectionLeftOut } from "../../protocol";
import { trackConnectionTest, useDaemon, useDaemonStore } from "../../store";
import { knownValues } from "../../values/knownValue";
import { connectionResult, failureWords, RESULT_COLOR, resultWords } from "./connectionResult";
import { signInKey } from "./useConnectorSignIns";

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

/** Runs the connection tests of connectors' and plugin servers' MCP servers, one per server at a time; a refusal is the
 * error alert. */
export function useConnectionTests(): ConnectionTests {
  const t = useT();
  const { request, store } = useDaemon();
  const running = useDaemonStore((s) => s.runningConnectionTests);
  return {
    running: (extension, server) => running.has(signInKey(extension, server)),
    test: (extension, server) => {
      const key = signInKey(extension, server);
      // The store is read at the press, never the render's copy, so a second press before the first re-renders is ignored too.
      if (store.getState().runningConnectionTests.has(key)) return;
      trackConnectionTest(store, key, "started");
      request({ type: "test_connector", extension, ...(server !== undefined && { server }) }).then(
        () => trackConnectionTest(store, key, "ended"),
        (error: unknown) => {
          trackConnectionTest(store, key, "ended");
          raiseError(error, { title: t("settings.extensions.connection.testFailedTitle") });
        },
      );
    },
  };
}

/**
 * The connection section of a server's details: its heading, with when the latest test ended on the same line at its end in
 * smaller type, then the result on one line: a badge with the result alone (connected, needs a sign-in or credentials,
 * unreachable, failed, or not tried because a launch would leave the server out), the number of tools it listed as a badge
 * of its own as the row shows it; the short account of why in the app's words, where there is one, on a line of its own
 * under it, and the server's or the system's own words under that as a diagnostic. While a test runs the line says so, announced, with
 * no spinner (the pending Test connection button shows the only one) and no time; where no test has run, it says so.
 */
export function ConnectionSection({ connection, running }: { connection: ConnectionCheck | undefined; running: boolean }): React.ReactElement {
  const t = useT();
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
      {running ? <Testing /> : connection ? <ConnectionLine connection={connection} /> : <p>{t("settings.extensions.serverStatus.notTestedYet")}</p>}
    </section>
  );
}

function Testing(): React.ReactElement {
  const testing = useT()("settings.extensions.connection.testing");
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
