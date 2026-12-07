import React from "react";

import { StatusAnnouncer } from "../../components/announce/StatusAnnouncer";
import { DiagnosticBlock } from "../../components/alerts/DiagnosticBlock";
import { raiseError } from "../../components/alerts/raiseError";
import { DotStatusBadge } from "../../components/status/DotStatusBadge";
import { MarkLineBox } from "../../components/status/MarkLineBox";
import { FadeOverflow } from "../../components/text/FadeOverflow";
import { UpdatedAge } from "../../components/text/UpdatedAge";
import { useT } from "../../i18n/react";
import { Button, Spinner, Tooltip } from "../../primitives";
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
 * holds the running ones, so a test started from a row's details shows running in the editor of the same server and the
 * other way round. What a test found comes with the library's listing, which the daemon broadcasts when it ends. */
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
 * The latest connection test of a server on one line: a badge with the result (connected with the tools it listed, needs a
 * sign-in or credentials, unreachable, failed, or not tried because a launch would leave the server out), the short
 * account of why in the app's words where there is one, the server's or the system's own words under it as a diagnostic, and
 * when the test ended. While a test runs the line says so, announced. Nothing where no test has run.
 */
export function ConnectionLine({ connection, running }: { connection: ConnectionCheck | undefined; running: boolean }): React.ReactElement | null {
  const t = useT();
  if (running) {
    const testing = t("settings.extensions.connection.testing");
    return (
      <span className="flex items-start gap-2">
        <MarkLineBox size="text-xs"><Spinner size="sm" /></MarkLineBox>
        <span aria-hidden="true">{testing}</span>
        <StatusAnnouncer text={testing} element="span" />
      </span>
    );
  }
  if (!connection) return null;
  const result = connectionResult(connection);
  const note = connectionNote(t, connection);
  const detail = connectionDetail(connection);
  const label = result === "connected" && connection.tools !== undefined ? t("settings.extensions.connection.connectedTools", { count: connection.tools }) : resultWords(t, result);
  return (
    <div className="flex flex-col gap-1">
      <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
        <DotStatusBadge color={RESULT_COLOR[result]}>{label}</DotStatusBadge>
        {note && (
          <>
            <span aria-hidden="true">·</span>
            <span className="min-w-0 wrap-break-word">{note}</span>
          </>
        )}
        <span aria-hidden="true">·</span>
        <UpdatedAge at={connection.at} copy={{ now: "settings.extensions.connection.testedNow", age: "settings.extensions.connection.testedAge" }} />
      </span>
      {detail && <DiagnosticBlock dir="auto" wrap>{detail}</DiagnosticBlock>}
    </div>
  );
}

/**
 * The latest connection test of a server in an editor's footer, as the state alone: a plain badge that does not wrap or
 * grow past its words, with an indicator tooltip (`Tooltip` of the mark kind) for the tools it listed, the short
 * account of why (the server's or the system's own words in muted text under it) and when the test ended. It is no tab stop and has no hover of its own; the mouse resting on it shows
 * the tooltip, a tap opens it as a popover, and the tooltip is the badge's description for assistive technology. While a
 * test runs the badge says so, announced. Nothing for a server not tested since the daemon started.
 */
function ConnectionBadge({ connection, running }: { connection: ConnectionCheck | undefined; running: boolean }): React.ReactElement | null {
  const t = useT();
  if (running) {
    const testing = t("settings.extensions.connection.testing");
    return (
      <span className="flex min-w-0 items-center gap-2 whitespace-nowrap">
        <MarkLineBox size="text-xs"><Spinner size="sm" /></MarkLineBox>
        <span aria-hidden="true" className="flex min-w-0">
          <FadeOverflow as="span" className="min-w-0">{testing}</FadeOverflow>
        </span>
        <StatusAnnouncer text={testing} element="span" />
      </span>
    );
  }
  if (!connection) return null;
  const result = connectionResult(connection);
  const words = resultWords(t, result);
  const note = connectionNote(t, connection);
  const detail = connectionDetail(connection);
  return (
    <Tooltip
      trigger="mark"
      label={words}
      content={
        <span className="flex flex-col gap-0.5">
          {result === "connected" && connection.tools !== undefined && <span>{t("settings.extensions.connection.connectedTools", { count: connection.tools })}</span>}
          {note && <span className="wrap-break-word">{note}</span>}
          {detail && <span dir="auto" className="wrap-break-word text-app-muted">{detail}</span>}
          <UpdatedAge at={connection.at} copy={{ now: "settings.extensions.connection.testedNow", age: "settings.extensions.connection.testedAge" }} />
        </span>
      }
      className="inline-flex min-w-0 max-w-full whitespace-nowrap"
    >
      <DotStatusBadge color={RESULT_COLOR[result]} fades>
        <FadeOverflow as="span" className="min-w-0">{words}</FadeOverflow>
      </DotStatusBadge>
    </Tooltip>
  );
}

/** The start of an editor's footer for a saved server: Test connection, pending while one runs (its tooltip says that it tests
 * the server as last saved), and the state of the latest result after it, on one row, its details in the badge's tooltip. */
export function ConnectionFooter({ extension, server, connection }: { extension: string; server?: string; connection: ConnectionCheck | undefined }): React.ReactElement {
  const t = useT();
  const tests = useConnectionTests();
  const running = tests.running(extension, server);
  return (
    <div className="flex min-w-0 items-center gap-3 text-sm">
      <Button size="sm" variant="secondary" className="shrink-0" pending={running} tooltip={t("settings.extensions.connection.savedNote")} onPress={() => tests.test(extension, server)}>{t("settings.extensions.connection.test")}</Button>
      <ConnectionBadge connection={connection} running={running} />
    </div>
  );
}
