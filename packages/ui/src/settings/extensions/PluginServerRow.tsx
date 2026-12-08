import { Pencil, SquarePen } from "lucide-react";
import React from "react";

import { ActionMenu } from "../../components/menus/ActionMenu";
import { StatusBadge } from "../../components/status/StatusBadge";
import { isolate } from "../../i18n/isolate";
import { useT } from "../../i18n/react";
import type { ExtensionPackage, PluginServer } from "../../protocol";
import { connectorTarget, knownDefinition, pluginServerHasUnsetSecret } from "./connectorWords";
import { ConnectorSignInActions } from "./ConnectorSignIn";
import { ExtensionRow, PluginServerSwitch, serverTurnedOff } from "./packageRow";
import { urlVariablesMissing, UrlVariablesNote } from "./ServerAttention";
import type { ConnectionTests } from "./connectionTests";
import { ServerStatusBadge } from "./ServerStatusBadge";
import { type ConnectorSignIns, pluginServerSignInTarget } from "./useConnectorSignIns";

/** What a plugin server's row opens, handed down by the section that holds the dialogs. */
export interface PluginServerActions {
  onConfigure: (plugin: ExtensionPackage, server: PluginServer) => void;
  /** The Rules dialog of the plugin. */
  onRules: (plugin: ExtensionPackage) => void;
}

/**
 * One MCP server of an installed plugin, on the Connectors tab: its name with a badge naming its plugin, a Local or Remote
 * badge and ONE status badge (`ServerStatusBadge`, as on a connector's row: turned off, with the server's or its
 * plugin's switch, a secret or variables not set, a sign-in missing or expired, a failed connection test, an agent's
 * own server in its place, connected; a connected server's tool count in a badge after it), which opens the details and
 * Test connection and Configure; its target on one line. It has no description and no rules line, those being its
 * plugin's. Its switch turns that server alone on or off; its menu holds Configure and the plugin's rules; Sign in (or
 * Sign in again, Sign out, Cancel) is a connector's, unavailable while a variable its URL names has no value. Pressing
 * the row opens Configure. A server whose definition this build cannot show has neither a kind nor a target and no
 * Configure; pressing its row opens its plugin's rules.
 */
export function PluginServerRow({ plugin, server, signIns, tests, actions }: { plugin: ExtensionPackage; server: PluginServer; signIns: ConnectorSignIns; tests: ConnectionTests; actions: PluginServerActions }): React.ReactElement {
  const t = useT();
  const name = isolate(server.name);
  const definition = knownDefinition(server);
  const known = definition !== undefined;
  const oauth = server.oauth !== undefined;
  const target = pluginServerSignInTarget(plugin, server);
  const urlMissing = urlVariablesMissing(server);
  return (
    <ExtensionRow
      rowKey={`${plugin.id}:${server.name}`}
      label={t(known ? "settings.extensions.pluginServer.configureLabel" : "settings.extensions.rules.openLabel", { name: known ? name : isolate(plugin.name) })}
      name={server.name}
      badges={
        <>
          <StatusBadge dir="auto">{t("settings.extensions.skill.pluginBadge", { plugin: isolate(plugin.name) })}</StatusBadge>
          {known && <StatusBadge>{t(definition.type === "local" ? "settings.extensions.connector.badge.local" : "settings.extensions.connector.badge.remote")}</StatusBadge>}
          <ServerStatusBadge
            details={{
              name: server.name,
              pluginServer: true,
              facts: { off: !plugin.enabled || serverTurnedOff(plugin, server.name), secretNotSet: pluginServerHasUnsetSecret(server), missingVariables: server.missing_variables ?? [], overridden: (server.overridden_by?.length ?? 0) > 0 },
              signIn: oauth ? target : undefined,
              signIns,
              extension: plugin.id,
              server: server.name,
              tests,
              connection: server.connection,
              overriddenBy: server.overridden_by,
              configure: known ? { label: t("settings.extensions.pluginServer.configure"), onPress: () => actions.onConfigure(plugin, server) } : undefined,
            }}
          />
        </>
      }
      source={known ? connectorTarget(definition) : ""}
      sourceDir="ltr"
      description={undefined}
      menu={
        <ActionMenu
          label={t("settings.extensions.actions", { name })}
          items={[
            ...(known ? [{ label: t("settings.extensions.pluginServer.configure"), icon: SquarePen, onClick: () => actions.onConfigure(plugin, server) }] : []),
            { label: t("settings.extensions.pluginServer.rules"), icon: Pencil, onClick: () => actions.onRules(plugin) },
          ]}
        />
      }
      onOpen={() => (known ? actions.onConfigure(plugin, server) : actions.onRules(plugin))}
    >
      {oauth && (
        <ConnectorSignInActions
          target={target}
          signIns={signIns}
          signInUnavailable={urlMissing.length > 0 ? <UrlVariablesNote names={urlMissing} /> : undefined}
        />
      )}
      <PluginServerSwitch pkg={plugin} server={server.name} />
    </ExtensionRow>
  );
}
