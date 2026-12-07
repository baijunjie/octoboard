import React from "react";

import { useT } from "../../i18n/react";
import type { PluginServer } from "../../protocol";
import { commandLine, knownDefinition } from "./connectorWords";
import { declaredEntries } from "./pluginServerDraft";

/** `text` with each `${NAME}` reference drawn marked, so a reader sees which parts the variables fill in. */
export function MarkedReferences({ text }: { text: string }): React.ReactElement {
  return (
    <>
      {text.split(/(\$\{[^}]*\})/u).map((part, index) => (index % 2 === 1
        ? <mark key={index} className="rounded-sm bg-[var(--tint-accent-bg)] px-0.5 text-[var(--tint-accent-fg)]">{part}</mark>
        : <React.Fragment key={index}>{part}</React.Fragment>))}
    </>
  );
}

/** Whether what the plugin declares of the server is more than one line: environment variables or headers with a value to
 * show (a secret's is never shown) beside the command or the URL. */
export function definitionHoldsMore(server: PluginServer): boolean {
  return Object.values(declaredEntries(server)).some((value) => value.kind !== "secret");
}

/** What the plugin declares of the server, read only: a local command's command line, or a remote server's URL and
 * transport, then its environment variables or headers, each `${NAME}` reference marked. The entries carry the words of
 * the editor's own tabs, Environment variables and Headers. */
export function DefinitionDetails({ server }: { server: PluginServer }): React.ReactElement | null {
  const t = useT();
  const definition = knownDefinition(server);
  if (!definition) return null;
  const declared = Object.entries(declaredEntries(server)).filter(([, value]) => value.kind !== "secret");
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-sm">
      {definition.type === "local" ? (
        <>
          <dt className="text-app-muted">{t("settings.extensions.connector.command")}</dt>
          <dd dir="ltr" className="font-mono [overflow-wrap:anywhere]"><MarkedReferences text={commandLine(definition.command, definition.args)} /></dd>
        </>
      ) : (
        <>
          <dt className="text-app-muted">{t("settings.extensions.connector.url")}</dt>
          <dd dir="ltr" className="font-mono [overflow-wrap:anywhere]"><MarkedReferences text={definition.url} /></dd>
          <dt className="text-app-muted">{t("settings.extensions.connector.transport")}</dt>
          <dd>{t(definition.transport === "sse" ? "settings.extensions.connector.transport.sse" : "settings.extensions.connector.transport.streamableHttp")}</dd>
        </>
      )}
      {declared.length > 0 && (
        <>
          <dt className="text-app-muted">{t(definition.type === "local" ? "settings.extensions.pluginServer.tab.env" : "settings.extensions.pluginServer.tab.headers")}</dt>
          <dd dir="ltr" className="flex flex-col font-mono [overflow-wrap:anywhere]">
            {declared.map(([name, value]) => <span key={name}>{name}: <MarkedReferences text={value.kind === "secret" ? "" : value.text} /></span>)}
          </dd>
        </>
      )}
    </dl>
  );
}
