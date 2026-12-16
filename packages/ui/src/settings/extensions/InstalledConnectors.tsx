import { FileJson, Pencil, Plug, Plus, SearchX, Settings2, Trash2 } from "lucide-react";
import React from "react";

import { StatusAnnouncer } from "../../components/announce/StatusAnnouncer";
import { PaneFailure } from "../../components/alerts/PaneFailure";
import { ActionMenu } from "../../components/menus/ActionMenu";
import { useListMotion } from "../../components/motion/useListMotion";
import { EmptyPanel } from "../../components/panel/EmptyPanel";
import { LoadingState } from "../../components/panel/LoadingState";
import { StatusBadge } from "../../components/status/StatusBadge";
import { errorPresentation } from "../../errors/errorPresentation";
import { isolate } from "../../i18n/isolate";
import { InlineReference } from "../../i18n/InlineReference";
import { Message, useT } from "../../i18n/react";
import type { ExtensionPackage, PluginServer } from "../../protocol";
import { connectorTarget, hasUnsetSecret, isKnownServer, knownDefinition } from "./connectorWords";
import { ConnectorSignInActions } from "./ConnectorSignIn";
import { ListGroup } from "./ListGroup";
import { ExtensionRow, PackageDetails, PackageSwitch, textMatches } from "./packageRow";
import { PluginServerRow, type PluginServerActions } from "./PluginServerRow";
import { useConnectionTests } from "./connectionTests";
import { ServerStatusBadge } from "./ServerStatusBadge";
import { connectorSignInTarget, signsInWithOAuth, useConnectorSignIns } from "./useConnectorSignIns";
import type { ExtensionLibrary } from "./useExtensionLibrary";

/** What a connector's row, a plugin server's row and the empty list open, handed down by the section that holds the dialogs. */
export interface ConnectorActions extends PluginServerActions {
  onEdit: (connector: ExtensionPackage) => void;
  onRules: (connector: ExtensionPackage) => void;
  onDelete: (connector: ExtensionPackage) => void;
  onNew: () => void;
  onImportJson: () => void;
}

/**
 * The MCP servers the library gives to sessions, in two groups under a heading with its count (an empty group is left out):
 * the connectors, those that match `query` by name, description or target, and the MCP servers the installed plugins
 * declare, From plugins (`PluginServerRow`), by name, target or plugin name. A connector's row is a package row's frame: the
 * name with a badge for its transport (a local command or a remote server) and ONE status badge (`ServerStatusBadge`:
 * the most pressing of turned off, a secret or variables not set, a sign-in missing or expired, a connection test that
 * failed, an agent's own server in its place, connected; a connected server's tool count in a badge after it), then its
 * target (the command with its arguments, or the URL) and description in one line, each clipped, and under them its
 * rules. The status opens a popover with every fact (the sign-in, the latest connection test, the overriding agents)
 * and its actions (Test connection, Configure). Its switch turns it on or off, Sign in, Sign in again, Sign out (and Cancel
 * while a sign-in waits; the outcome of a sign-in is worded for the window's life by `ConnectorSignInAlerts`) stand
 * beside it for a server that signs in with OAuth, and its menu holds Configure, Rules and Delete. Pressing the row opens
 * Configure. A connector whose kind of server this build does not know shows neither a kind nor a target and has no Configure;
 * pressing its row opens its rules. With neither a connector nor a plugin's server the list offers New connector and
 * Import MCP JSON; a search matching nothing says so, silently on screen and announced. A listing still loading, or
 * that failed before anything was held, is the state of the whole list.
 */
export function InstalledConnectors({ query, library, actions }: { query: string; library: ExtensionLibrary; actions: ConnectorActions }): React.ReactElement {
  const t = useT();
  const listRef = useListMotion<HTMLDivElement>();
  const { packages, rules } = library;
  const signIns = useConnectorSignIns();
  const tests = useConnectionTests();
  if (packages.status === "loading") return <div className="py-4"><LoadingState label={t("settings.extensions.packages.loading")} /></div>;
  if (packages.status === "failed") {
    return (
      <div className="py-4">
        <PaneFailure title={t("settings.extensions.packages.loadFailed")} message={errorPresentation(packages.failure)} announce pending={packages.retrying} onRetry={packages.retry} />
      </div>
    );
  }
  const connectors = packages.items.filter((pkg) => pkg.kind === "connector" && textMatches(query, pkg.name, pkg.description, pkg.connector && connectorTarget(pkg.connector)));
  const pluginServers = pluginServersOf(packages.items).filter(({ plugin, server }) => textMatches(query, server.name, plugin.name, knownTarget(server)));
  if (connectors.length === 0 && pluginServers.length === 0) {
    const noMatch = query.trim() !== "" ? t("settings.extensions.search.none") : undefined;
    return (
      <div className="py-4">
        <StatusAnnouncer text={noMatch} />
        {noMatch !== undefined
          ? <EmptyPanel compact silent icon={SearchX} message={noMatch} />
          : (
            <EmptyPanel
              icon={Plug}
              message={t("settings.extensions.connectors.empty")}
              description={<Message id="settings.extensions.connectors.emptyDescription" params={{ section: <InlineReference dir="auto" wrap>{t("settings.accounts.mcp.title")}</InlineReference> }} />}
              action={{ label: t("settings.extensions.connector.newTitle"), icon: Plus, onPress: actions.onNew }}
              secondaryAction={{ label: t("settings.extensions.mcpJson.title"), icon: FileJson, onPress: actions.onImportJson }}
            />
          )}
      </div>
    );
  }
  return (
    <div ref={listRef} className="relative">
      {connectors.length > 0 && (
        <ListGroup motionKey="group:connectors" title={t("settings.extensions.tab.connectors")} count={connectors.length}>
          {connectors.map((connector) => {
            const name = isolate(connector.name);
            const server = connector.connector;
            // A kind of server this build does not know is listed neutrally: no kind, no target, and no Configure.
            const known = server !== undefined && isKnownServer(server);
            const oauth = signsInWithOAuth(connector);
            const unset = known && hasUnsetSecret(server);
            const signInTarget = connectorSignInTarget(connector);
            return (
              <ExtensionRow
                key={connector.id}
                rowKey={connector.id}
                label={t(known ? "settings.extensions.pluginServer.configureLabel" : "settings.extensions.rules.openLabel", { name })}
                name={connector.name}
                badges={
                  <>
                    {known && <StatusBadge>{t(server.type === "local" ? "settings.extensions.connector.badge.local" : "settings.extensions.connector.badge.remote")}</StatusBadge>}
                    <ServerStatusBadge
                      details={{
                        name: connector.name,
                        pluginServer: false,
                        facts: { off: !connector.enabled, secretNotSet: unset, missingVariables: connector.connector_missing_variables ?? [], overridden: (connector.overridden_by?.length ?? 0) > 0 },
                        signIn: oauth ? signInTarget : undefined,
                        signIns,
                        extension: connector.id,
                        tests,
                        connection: connector.connection,
                        overriddenBy: connector.overridden_by,
                        configure: known ? { label: t("settings.extensions.pluginServer.configure"), onPress: () => actions.onEdit(connector) } : undefined,
                      }}
                    />
                  </>
                }
                source={known ? connectorTarget(server) : ""}
                sourceDir="ltr"
                description={connector.description}
                details={<PackageDetails pkg={connector} rules={rules.get(connector.id)} />}
                menu={
                  <ActionMenu
                    label={t("settings.extensions.actions", { name })}
                    items={[
                      ...(known ? [{ label: t("settings.extensions.pluginServer.configure"), icon: Settings2, onClick: () => actions.onEdit(connector) }] : []),
                      { label: t("settings.extensions.rules.button"), icon: Pencil, onClick: () => actions.onRules(connector) },
                      "separator",
                      { label: t("common.delete"), icon: Trash2, destructive: true, onClick: () => actions.onDelete(connector) },
                    ]}
                  />
                }
                onOpen={() => (known ? actions.onEdit(connector) : actions.onRules(connector))}
              >
                {oauth && <ConnectorSignInActions target={signInTarget} signIns={signIns} />}
                <PackageSwitch pkg={connector} />
              </ExtensionRow>
            );
          })}
        </ListGroup>
      )}
      {pluginServers.length > 0 && (
        <ListGroup motionKey="group:plugin-servers" title={t("settings.extensions.group.fromPlugins")} count={pluginServers.length}>
          {pluginServers.map(({ plugin, server }) => (
            <PluginServerRow key={`${plugin.id}:${server.name}`} plugin={plugin} server={server} signIns={signIns} tests={tests} actions={actions} />
          ))}
        </ListGroup>
      )}
    </div>
  );
}

/** The MCP servers the installed plugins declare, sorted by plugin and then by name. */
function pluginServersOf(packages: readonly ExtensionPackage[]): { plugin: ExtensionPackage; server: PluginServer }[] {
  return packages
    .filter((pkg) => pkg.kind === "plugin")
    .sort((a, b) => a.name.localeCompare(b.name))
    .flatMap((plugin) => [...(plugin.plugin_servers ?? [])].sort((a, b) => a.name.localeCompare(b.name)).map((server) => ({ plugin, server })));
}

/** The target of a plugin's server as a row shows it; nothing where its definition cannot be shown. */
function knownTarget(server: PluginServer): string {
  const definition = knownDefinition(server);
  return definition ? connectorTarget(definition) : "";
}
