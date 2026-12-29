import React from "react";

import { providerLabel } from "../agents/providers";
import { Message, useT } from "../i18n/react";
import type { Translate } from "../i18n/catalog";
import type { ConnectorServer, ConnectorValue, Workspace, ExtensionRule, PluginServerAsked, ProviderInfo } from "../protocol";
import { commandLine, isKnownServer } from "../settings/extensions/connectorWords";
import { kindWords, ruleWords } from "../settings/extensions/extensionWords";
import { usePackageRules } from "../settings/extensions/usePackageRules";
import { useDaemonStore, useProviders, type ExtensionRequest } from "../store";
import { recordReference, requesterOf } from "./sessionRequestReferences";

/** The rules of a package as a list, one rule a line as the Skills and plugins section words it (`ruleWords`), or, with
 * none, that the package reaches no session. */
function RuleList({ rules, workspaces, providers, t }: { rules: readonly ExtensionRule[]; workspaces: ReadonlyMap<string, Workspace>; providers: readonly ProviderInfo[]; t: Translate }): React.ReactElement {
  if (rules.length === 0) return <>{t("settings.extensions.rules.reachesNone")}</>;
  return <ul className="flex flex-col gap-0.5">{rules.map((rule, index) => <li key={index} dir="auto">{ruleWords(t, rule, workspaces, providers)}</li>)}</ul>;
}

/** The current rules of the package a rules request replaces, read from the library as they stand now: the rules, else
 * that they are being read, or that they could not be. */
function CurrentRules({ extension, workspaces, providers }: { extension: string; workspaces: ReadonlyMap<string, Workspace>; providers: readonly ProviderInfo[] }): React.ReactElement {
  const t = useT();
  const held = usePackageRules(extension);
  if (held.status === "loading") return <span className="text-app-muted">{t("dialog.sessionRequest.extension.rulesLoading")}</span>;
  if (held.status === "failed") return <span className="text-app-muted">{t("dialog.sessionRequest.extension.rulesFailed")}</span>;
  return <RuleList rules={held.rules} workspaces={workspaces} providers={providers} t={t} />;
}

/** A path or source as the call gave it, which reads left to right in monospace and wraps anywhere. */
function Source({ children }: { children: string }): React.ReactElement {
  return <span dir="ltr" className="font-mono">{children}</span>;
}

/** One value of a connector's server: plain text as written, an environment reference said to be one, a secret only as
 * set or not set (a request never carries a secret's value). */
function ServerValue({ value, t }: { value: ConnectorValue; t: Translate }): React.ReactElement {
  if (value.kind === "secret") return <>{t(value.set ? "dialog.sessionRequest.extension.value.secretSet" : "dialog.sessionRequest.extension.value.secretNotSet")}</>;
  if (value.kind === "env") return <Message id="dialog.sessionRequest.extension.value.env" params={{ value: <Source>{value.text}</Source> }} />;
  return <Source>{value.text}</Source>;
}

/** A connector server's environment variables or headers, one a line as name and value. */
function ServerEntries({ entries, t }: { entries: Record<string, ConnectorValue>; t: Translate }): React.ReactElement {
  return (
    <ul className="flex flex-col gap-0.5">
      {Object.entries(entries).map(([name, value]) => (
        <li key={name}><Message id="dialog.sessionRequest.extension.entry" params={{ name: <Source>{name}</Source>, value: <ServerValue value={value} t={t} /> }} /></li>
      ))}
    </ul>
  );
}

/** The rows that show a connector's server: a local one's command line, working directory and environment variables, or
 * a remote one's URL, transport, headers and sign-in with OAuth (with `replaces`, the server of a change, which replaces
 * the connector's whole server, also saying that the sign-in is off where the new server has none). */
function serverRows(server: ConnectorServer, t: Translate, replaces = false): { label: string; value: React.ReactNode }[] {
  const rows: { label: string; value: React.ReactNode }[] = [];
  // A newer daemon's kind of server is not described.
  if (!isKnownServer(server)) return rows;
  const entries = server.type === "local" ? server.env : server.headers;
  if (server.type === "local") {
    rows.push({ label: t("dialog.sessionRequest.extension.command"), value: <Source>{commandLine(server.command, server.args ?? [])}</Source> });
    if (server.cwd) rows.push({ label: t("dialog.sessionRequest.extension.workingDirectory"), value: <Source>{server.cwd}</Source> });
  } else {
    rows.push({ label: t("dialog.sessionRequest.extension.url"), value: <Source>{server.url}</Source> });
    rows.push({ label: t("dialog.sessionRequest.extension.transport"), value: t(server.transport === "sse" ? "dialog.sessionRequest.extension.transport.sse" : "dialog.sessionRequest.extension.transport.streamableHttp") });
  }
  if (entries && Object.keys(entries).length > 0) {
    rows.push({ label: t(server.type === "local" ? "dialog.sessionRequest.extension.environment" : "dialog.sessionRequest.extension.headers"), value: <ServerEntries entries={entries} t={t} /> });
  }
  if (server.type === "remote" && server.oauth) {
    const { client_id: clientId, client_secret: clientSecret } = server.oauth;
    rows.push({ label: t("settings.extensions.connector.oauth.title"), value: t("dialog.sessionRequest.extension.oauth.on") });
    rows.push({ label: t("settings.extensions.connector.oauth.clientId"), value: clientId ? <Source>{clientId}</Source> : t("settings.extensions.connector.oauth.clientIdPlaceholder") });
    if (clientSecret) rows.push({ label: t("settings.extensions.connector.oauth.clientSecret"), value: <ServerValue value={clientSecret} t={t} /> });
  } else if (server.type === "remote" && replaces) {
    // A change replaces the whole server, so a server with no sign-in turns one off.
    rows.push({ label: t("settings.extensions.connector.oauth.title"), value: t("dialog.sessionRequest.extension.oauth.off") });
  }
  return rows;
}

/** The rows that show what a request gives a plugin's MCP server (`asked`): the values of its variables, and of its
 * environment variables or headers, each map whole as the call gives it, so an empty one takes every value back; and its
 * sign-in with OAuth, on with the client, or off. A part the call leaves out is not a row. */
function pluginServerRows(asked: PluginServerAsked, t: Translate): { label: string; value: React.ReactNode }[] {
  const rows: { label: string; value: React.ReactNode }[] = [];
  const maps: [string, Record<string, ConnectorValue> | undefined][] = [
    [t("settings.extensions.pluginServer.variables"), asked.variables],
    [t("dialog.sessionRequest.extension.environment"), asked.env],
    [t("dialog.sessionRequest.extension.headers"), asked.headers],
  ];
  for (const [label, values] of maps) {
    if (values === undefined) continue;
    rows.push({ label, value: Object.keys(values).length > 0 ? <ServerEntries entries={values} t={t} /> : t("dialog.sessionRequest.extension.valuesTakenBack") });
  }
  if (asked.oauth) {
    const { client_id: clientId, client_secret: clientSecret } = asked.oauth;
    rows.push({ label: t("settings.extensions.connector.oauth.title"), value: t("dialog.sessionRequest.extension.oauth.on") });
    rows.push({ label: t("settings.extensions.connector.oauth.clientId"), value: clientId ? <Source>{clientId}</Source> : t("settings.extensions.connector.oauth.clientIdPlaceholder") });
    if (clientSecret) rows.push({ label: t("settings.extensions.connector.oauth.clientSecret"), value: <ServerValue value={clientSecret} t={t} /> });
  } else if (asked.oauth_off) {
    rows.push({ label: t("settings.extensions.connector.oauth.title"), value: t("dialog.sessionRequest.extension.oauth.off") });
  }
  return rows;
}

/** What a request to change the extension library says: a sentence naming the requesting session (as the `start`
 * dialog names it) and what it asks — to add a marketplace, remove one, install one of its plugins, import a package,
 * or update, turn automatic updates or the package itself (or one skill of a plugin) on or off, delete or give new rules to a package, or create or change a
 * connector or configure a plugin's MCP server — then, where there is more,
 * a line on what follows (a removed marketplace's packages stay without updates; turning automatic updates on or off),
 * and a key and value list: a marketplace's source and format, an import's folder or archive, a package's kind and
 * marketplace, the rules an install or an import gives the package (those the call gave, else the daemon's default, which it always tells), and for new rules
 * the package's current rules beside them, read from the library as they stand now; for a connector, its name, description
 * and server as the call gives them (a secret only as set or not set); for a plugin's server, the values and the sign-in the
 * call gives it. A change that reaches sessions ends
 * by saying it reaches only new and restarted ones. A package or marketplace the daemon names is shown by its name, else
 * its id; a source or path as the call gave it. Every value is plain text: references stand only in the sentence. */
export function ExtensionRequestMessage({ request }: { request: ExtensionRequest }): React.ReactElement {
  const t = useT();
  const requesting = useDaemonStore((s) => s.sessions.get(request.session));
  const workspaces = useDaemonStore((s) => s.workspaces);
  const projects = useDaemonStore((s) => s.projects);
  const providers = useProviders();
  const requester = requesterOf(t, request, requesting, workspaces, projects);
  const rules = (list: readonly ExtensionRule[]) => <RuleList rules={list} workspaces={workspaces} providers={providers} t={t} />;

  let question: React.ReactNode;
  let note: string | undefined;
  let reaches = false;
  const rows: { label: string; value: React.ReactNode }[] = [];
  switch (request.action) {
    case "add_extension_marketplace":
      question = <Message id="dialog.sessionRequest.question.addMarketplace" params={{ requester }} />;
      rows.push({ label: t("settings.extensions.marketplace.add.sourceLabel"), value: <Source>{request.source}</Source> });
      rows.push({ label: t("settings.extensions.marketplace.add.formatLabel"), value: request.format ? providerLabel(t, providers, request.format) : t("settings.extensions.marketplace.format.detect") });
      break;
    case "remove_extension_marketplace":
      question = <Message id="dialog.sessionRequest.question.removeMarketplace" params={{ requester, marketplace: recordReference(request.marketplaceName, request.marketplace) }} />;
      note = t("settings.extensions.marketplace.remove.message");
      if (request.source) rows.push({ label: t("settings.extensions.marketplace.add.sourceLabel"), value: <Source>{request.source}</Source> });
      break;
    case "install_marketplace_plugin":
      question = <Message id="dialog.sessionRequest.question.installPlugin" params={{ requester, plugin: recordReference(request.name ?? request.plugin, request.plugin), marketplace: recordReference(request.marketplaceName, request.marketplace) }} />;
      rows.push({ label: t("dialog.sessionRequest.extension.rules"), value: rules(request.rules) });
      reaches = true;
      break;
    case "import_extension":
      question = <Message id="dialog.sessionRequest.question.importExtension" params={{ requester }} />;
      rows.push({ label: t("settings.extensions.import.pathLabel"), value: <Source>{request.source}</Source> });
      rows.push({ label: t("dialog.sessionRequest.extension.rules"), value: rules(request.rules) });
      reaches = true;
      break;
    case "create_connector":
      question = <Message id="dialog.sessionRequest.question.createConnector" params={{ requester, name: recordReference(request.name, request.name) }} />;
      if (request.description) rows.push({ label: t("dialog.sessionRequest.extension.description"), value: <span dir="auto">{request.description}</span> });
      rows.push(...serverRows(request.server, t));
      rows.push({ label: t("dialog.sessionRequest.extension.rules"), value: rules(request.rules) });
      reaches = true;
      break;
    case "update_connector":
      question = <Message id="dialog.sessionRequest.question.updateConnector" params={{ requester, name: recordReference(request.name, request.extension) }} />;
      if (request.newName) rows.push({ label: t("dialog.sessionRequest.extension.newName"), value: <span dir="auto">{request.newName}</span> });
      if (request.description) rows.push({ label: t("dialog.sessionRequest.extension.description"), value: <span dir="auto">{request.description}</span> });
      else if (request.descriptionCleared) rows.push({ label: t("dialog.sessionRequest.extension.description"), value: t("dialog.sessionRequest.extension.descriptionCleared") });
      if (request.server) rows.push(...serverRows(request.server, t, true));
      reaches = true;
      break;
    case "sign_in_connector":
      question = <Message id="dialog.sessionRequest.question.signInConnector" params={{ requester, name: recordReference(request.server ?? request.name, request.extension) }} />;
      if (request.server) rows.push({ label: t("settings.extensions.kind.plugin"), value: <span dir="auto">{request.name ?? request.extension}</span> });
      break;
    case "update_plugin_server":
      question = <Message id="dialog.sessionRequest.question.updatePluginServer" params={{ requester, server: recordReference(request.server, request.server), plugin: recordReference(request.name, request.extension) }} />;
      rows.push(...pluginServerRows(request.asked, t));
      reaches = true;
      break;
    default: {
      const name = recordReference(request.name, request.extension);
      if (request.action === "install_extension_update") {
        question = <Message id="dialog.sessionRequest.question.updateExtension" params={{ requester, name }} />;
        reaches = true;
      } else if (request.action === "delete_extension") {
        question = <Message id={request.packageKind ? `dialog.sessionRequest.question.deleteExtension.${request.packageKind}` : "dialog.sessionRequest.question.deleteExtension"} params={{ requester, name }} />;
        reaches = true;
      } else if (request.action === "set_extension_auto_update") {
        question = <Message id={request.autoUpdate ? "dialog.sessionRequest.question.enableAutoUpdate" : "dialog.sessionRequest.question.disableAutoUpdate"} params={{ requester, name }} />;
        note = t(request.autoUpdate ? "settings.extensions.autoUpdate.description.on" : "dialog.sessionRequest.extension.autoUpdateOffNote");
      } else if (request.action === "set_extension_enabled") {
        const state = request.enabled ? "enableExtension" : "disableExtension";
        question = request.skill !== undefined
          ? <Message id={`dialog.sessionRequest.question.${state}.pluginSkill`} params={{ requester, name: recordReference(request.skill, request.skill), plugin: name }} />
          : request.server !== undefined
            ? <Message id={`dialog.sessionRequest.question.${state}.pluginServer`} params={{ requester, name: recordReference(request.server, request.server), plugin: name }} />
            : <Message id={request.packageKind ? `dialog.sessionRequest.question.${state}.${request.packageKind}` : `dialog.sessionRequest.question.${state}`} params={{ requester, name }} />;
        reaches = true;
      } else {
        question = <Message id={request.packageKind ? `dialog.sessionRequest.question.extensionRules.${request.packageKind}` : "dialog.sessionRequest.question.extensionRules"} params={{ requester, name }} />;
        reaches = true;
      }
      if (request.packageKind) rows.push({ label: t("dialog.sessionRequest.extension.kind"), value: kindWords(t, request.packageKind) });
      if (request.marketplaceName) rows.push({ label: t("dialog.sessionRequest.extension.marketplace"), value: <span dir="auto">{request.marketplaceName}</span> });
      if (request.action === "set_extension_rules") {
        rows.push({ label: t("dialog.sessionRequest.extension.currentRules"), value: <CurrentRules extension={request.extension} workspaces={workspaces} providers={providers} /> });
        rows.push({ label: t("dialog.sessionRequest.extension.newRules"), value: rules(request.rules) });
      }
    }
  }

  return (
    <div className="flex flex-col gap-3 [overflow-wrap:anywhere]">
      <p>{question}</p>
      {note && <p>{note}</p>}
      {rows.length > 0 && (
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1">
          {rows.map(({ label, value }) => (
            <React.Fragment key={label}>
              <dt className="text-app-muted">{label}</dt>
              <dd className="min-w-0">{value}</dd>
            </React.Fragment>
          ))}
        </dl>
      )}
      {reaches && <p className="text-app-muted">{t("settings.extensions.rules.reachNote")}</p>}
    </div>
  );
}
