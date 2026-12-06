import React, { useRef, useState } from "react";

import { raiseError } from "../../components/alerts/raiseError";
import { InlineReference } from "../../i18n/InlineReference";
import { isolate } from "../../i18n/isolate";
import { Message, useT } from "../../i18n/react";
import type { Agent, ConnectorServer, LocalMcpServer } from "../../protocol";
import { useDaemon } from "../../store";
import { ConnectorEditorDialog } from "../extensions/ConnectorEditorDialog";

/** What `useServerCopy` gives the account's MCP dialog. */
export interface ServerCopy {
  /** The name of the server whose definition is being read, while it is. */
  reading: string | undefined;
  /** Reads the server's definition from the account's configuration, then opens the connector editor filled in with it. */
  copy: (server: LocalMcpServer) => void;
  /** The connector editor, while a copy is being made. */
  dialog: React.ReactElement | null;
}

/**
 * Copying a local MCP server of an account into the library as a connector (offered on a server whose `copyable` is
 * true): its definition is read from the account's configuration (`read_account_mcp_server`), one at a time, and the
 * connector editor opens over the dialog filled in with it, saying where it came from, so the user can mark a value as a
 * secret or rename it before Create. A failure to read is the error alert; once created, a notice names the connector,
 * which is on the Connectors tab of Skills, plugins and connectors.
 */
export function useServerCopy(agent: Agent, account: string | null): ServerCopy {
  const t = useT();
  const { request, showNotice } = useDaemon();
  const [reading, setReading] = useState<string>();
  // Set at the press, so a second press before the first re-renders is ignored too.
  const busy = useRef(false);
  const [copying, setCopying] = useState<{ name: string; server: ConnectorServer }>();
  const copy = (server: LocalMcpServer) => {
    if (busy.current) return;
    busy.current = true;
    setReading(server.name);
    request({ type: "read_account_mcp_server", agent, account, server: server.name })
      .then(
        (reply) => setCopying({ name: server.name, server: reply.definition }),
        (error: unknown) => raiseError(error, { title: t("settings.accounts.mcp.copy.failedTitle") }),
      )
      .finally(() => {
        busy.current = false;
        setReading(undefined);
      });
  };
  const dialog = copying ? (
    <ConnectorEditorDialog
      subject={{
        kind: "new",
        name: copying.name,
        server: copying.server,
        intro: <Message id="settings.accounts.mcp.copy.intro" params={{ server: <InlineReference monospace>{copying.name}</InlineReference> }} />,
      }}
      onSaved={(created) => {
        setCopying(undefined);
        if (created) showNotice(t("settings.accounts.mcp.copy.done", { name: isolate(created.name) }));
      }}
      onClose={() => setCopying(undefined)}
    />
  ) : null;
  return { reading, copy, dialog };
}
