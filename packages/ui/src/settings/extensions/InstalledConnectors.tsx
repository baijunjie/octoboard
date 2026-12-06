import { FileJson, Pencil, Plug, Plus, SearchX, SquarePen, Trash2 } from "lucide-react";
import React from "react";

import { StatusAnnouncer } from "../../components/announce/StatusAnnouncer";
import { DiagnosticBlock } from "../../components/alerts/DiagnosticBlock";
import { PaneFailure } from "../../components/alerts/PaneFailure";
import { ActionMenu } from "../../components/menus/ActionMenu";
import { useListMotion } from "../../components/motion/useListMotion";
import { EmptyPanel } from "../../components/panel/EmptyPanel";
import { LoadingState } from "../../components/panel/LoadingState";
import { StatusBadge } from "../../components/status/StatusBadge";
import { StatusMark } from "../../components/status/StatusMark";
import { errorPresentation } from "../../errors/errorPresentation";
import { isolate } from "../../i18n/isolate";
import { InlineReference } from "../../i18n/InlineReference";
import { Message, useT } from "../../i18n/react";
import { Button } from "../../primitives";
import type { ExtensionPackage } from "../../protocol";
import { connectorTarget, hasUnsetSecret, isKnownServer } from "./connectorWords";
import { ConnectorSignInActions, ConnectorSignInBadge, ConnectorSignInLine } from "./ConnectorSignIn";
import { ListGroup } from "./ListGroup";
import { DisabledBadge, ExtensionRow, PackageDetails, PackageSwitch, textMatches } from "./packageRow";
import { signInStateOf, signsInWithOAuth, useConnectorSignIns } from "./useConnectorSignIns";
import type { ExtensionLibrary } from "./useExtensionLibrary";

/** What a connector's row and the empty list open, handed down by the section that holds the dialogs. */
export interface ConnectorActions {
  onEdit: (connector: ExtensionPackage) => void;
  onRules: (connector: ExtensionPackage) => void;
  onDelete: (connector: ExtensionPackage) => void;
  onNew: () => void;
  onImportJson: () => void;
}

/**
 * The connectors of the library, one group under the Connectors heading with its count, those that match `query` by
 * name, description or target. A row is a package row's frame: the name with a badge for its transport (a local command
 * or a remote server) and Disabled while it is off, then its target (the command with its arguments, or the URL) and
 * description in one line, each clipped, and under them its rules; its switch turns it on or off, and its menu holds
 * Edit, Rules and Delete. A connector with a secret that is not set, which no session is given, has a warning mark after
 * its badges saying so. Pressing the row opens Edit. A connector whose kind of server this build does not know shows
 * neither a kind nor a target and has no Edit; pressing its row opens its rules. A connector whose server signs in with OAuth also shows where its
 * sign-in stands (a badge, and a line saying since when it is signed in, why it expired, or that it waits for the browser)
 * with Sign in, Sign in again or Sign out beside its switch, and Cancel while a sign-in waits (the outcome of a sign-in is
 * worded for the window's life by `ConnectorSignInAlerts`). With no connector the list offers New connector and Import MCP JSON;
 * a search matching nothing says so, silently on screen and announced. A listing still loading, or that failed before
 * anything was held, is the state of the whole list.
 */
export function InstalledConnectors({ query, library, actions }: { query: string; library: ExtensionLibrary; actions: ConnectorActions }): React.ReactElement {
  const t = useT();
  const listRef = useListMotion<HTMLDivElement>();
  const { packages, rules } = library;
  const signIns = useConnectorSignIns();
  if (packages.status === "loading") return <div className="py-4"><LoadingState label={t("settings.extensions.packages.loading")} /></div>;
  if (packages.status === "failed") {
    return (
      <div className="py-4">
        <PaneFailure title={t("settings.extensions.packages.loadFailed")} message={errorPresentation(packages.failure)} announce pending={packages.retrying} onRetry={packages.retry} />
      </div>
    );
  }
  const connectors = packages.items.filter((pkg) => pkg.kind === "connector" && textMatches(query, pkg.name, pkg.description, pkg.connector && connectorTarget(pkg.connector)));
  if (connectors.length === 0) {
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
      <ListGroup motionKey="group:connectors" title={t("settings.extensions.tab.connectors")} count={connectors.length}>
        {connectors.map((connector) => {
          const name = isolate(connector.name);
          const server = connector.connector;
          // A kind of server this build does not know is listed neutrally: no kind, no target, and no Edit.
          const known = server !== undefined && isKnownServer(server);
          const oauth = signsInWithOAuth(connector);
          // One mark for what keeps the connector from sessions that the record shows: an expired sign-in and a secret not
          // set, in the more severe tone with both in its popover.
          const unset = known && hasUnsetSecret(server);
          const expired = oauth && signInStateOf(connector) === "expired";
          return (
            <ExtensionRow
              key={connector.id}
              rowKey={connector.id}
              label={t(known ? "settings.extensions.connector.editLabel" : "settings.extensions.rules.openLabel", { name })}
              name={connector.name}
              badges={
                <>
                  {known && <StatusBadge>{t(server.type === "local" ? "settings.extensions.connector.badge.local" : "settings.extensions.connector.badge.remote")}</StatusBadge>}
                  {oauth && <ConnectorSignInBadge connector={connector} markless={unset && expired} />}
                  {!connector.enabled && <DisabledBadge />}
                  {unset && (
                    <StatusMark
                      inline
                      tone={expired ? "danger" : "warning"}
                      label={t(expired ? "settings.extensions.connector.attention" : "settings.extensions.connector.secretNotSet")}
                      actions={(close) => (
                        <Button size="sm" variant="secondary" focusOnPress={false} onPress={() => { close(); actions.onEdit(connector); }}>{t("settings.extensions.connector.edit")}</Button>
                      )}
                    >
                      {expired && (
                        <>
                          <p>{t("settings.extensions.connector.signIn.expiredNoWhy")}</p>
                          {connector.connector_sign_in?.error && <DiagnosticBlock>{connector.connector_sign_in.error}</DiagnosticBlock>}
                          <p>{t("settings.extensions.connector.secretNotSet")}</p>
                        </>
                      )}
                    </StatusMark>
                  )}
                </>
              }
              source={known ? connectorTarget(server) : ""}
              sourceDir="ltr"
              description={connector.description}
              details={
                <>
                  {oauth && <ConnectorSignInLine connector={connector} signIns={signIns} />}
                  <PackageDetails pkg={connector} rules={rules.get(connector.id)} />
                </>
              }
              menu={
                <ActionMenu
                  label={t("settings.extensions.actions", { name })}
                  items={[
                    ...(known ? [{ label: t("settings.extensions.connector.edit"), icon: SquarePen, onClick: () => actions.onEdit(connector) }] : []),
                    { label: t("settings.extensions.rules.button"), icon: Pencil, onClick: () => actions.onRules(connector) },
                    "separator",
                    { label: t("common.delete"), icon: Trash2, destructive: true, onClick: () => actions.onDelete(connector) },
                  ]}
                />
              }
              onOpen={() => (known ? actions.onEdit(connector) : actions.onRules(connector))}
            >
              {oauth && <ConnectorSignInActions connector={connector} signIns={signIns} />}
              <PackageSwitch pkg={connector} />
            </ExtensionRow>
          );
        })}
      </ListGroup>
    </div>
  );
}
