import React, { useEffect, useLayoutEffect, useRef, useState } from "react";

import { ChangedElsewhere } from "../../components/dialog/ChangedElsewhere";
import { Dialog } from "../../components/dialog/Dialog";
import { useDialogAction, useSubmitValidation } from "../../components/dialog/dialogHooks";
import { useHandoffAfterRemoval } from "../../components/focus/HandoffOnUnmount";
import { CodedError } from "../../errors/codedError";
import { InlineReference } from "../../i18n/InlineReference";
import { isolate } from "../../i18n/isolate";
import { Message, useT } from "../../i18n/react";
import { TextDisclosure } from "../../components/disclosure/TextDisclosure";
import { TextTabStrip } from "../../components/tabs/TextTabStrip";
import { HelpTip } from "../../components/hint/HelpTip";
import { Tabs, TabPanel } from "../../primitives";
import type { ExtensionPackage, PluginServer } from "../../protocol";
import { useDaemon } from "../../store";
import { OAuthFields, ValuesHelpBody } from "./connectorFields";
import { knownDefinition } from "./connectorWords";
import { DefinitionDetails, definitionHoldsMore } from "./pluginServerDefinition";
import {
  declaredEntries,
  entryProblems,
  isLocalServer,
  oauthUnavailable,
  orderedEntries,
  placesOf,
  type PluginCard,
  pluginDraftOf,
  type PluginServerDraft,
  pluginServerFields,
  reconcile,
  urlNamesVariable,
} from "./pluginServerDraft";
import { PluginEntries, secretUnset, VariablesSection } from "./pluginServerRows";
import { urlVariablesMissing, UrlVariablesNote } from "./ServerAttention";
import { ConnectionFooter } from "./connectionTests";
import { OverriddenAlert } from "./OverriddenNote";

/**
 * Configures one MCP server of a plugin. Titled Configure with the server's name, with the plugin and the kind of server
 * (Local command, Remote server) under it. What the plugin declares of it (a local command's command line, or a remote
 * server's URL and transport, with its environment variables or headers, each `${NAME}` reference marked) is read only:
 * shown as it is while it is one line, else in a disclosure that starts closed. Under that, in an underline tab strip:
 * the Variables the plugin names (a tab only where it names any), each one row (its name with tags for where it is used,
 * the kind of value and the value inline, with a hint line only where one is useful); the server's Environment variables
 * or Headers, those the plugin declares as rows of the same kind (its own value kept, or replaced) and the user's own, with
 * Add; and, for a remote server, Sign-in, whether Octoboard signs in to it, with the optional client. Where only one of
 * these would show there is no strip: the part stands under its own heading, with its "?". A tab holding something that
 * needs attention (a variable or secret not set, an invalid entry once Save was pressed, a sign-in waiting for a variable)
 * shows a warning mark in its label; the dialog opens on the first such tab, else the first, and a Save the validation
 * refuses selects the tab of the first error and focuses its field. The panels stay mounted, one over another, so the
 * dialog keeps its height between tabs. A secret a row keeps reads as set, with Replace and Clear, as in the connector
 * editor. The footer starts with Test connection and the state of the latest result. Agents that run a server of their own
 * of this name instead are told in a warning Alert at the top.
 *
 * Until the first edit the draft follows the library; an edit keeps the server's `revision` it began from, so a change made
 * elsewhere meanwhile is told, never replaced unseen (a refusal of the daemon, `plugin_server_changed`, says the same).
 * A plugin update meanwhile changes what the dialog shows of the plugin's definition and keeps the edits; one that leaves
 * the definition unreadable leaves the dialog with no kind and no panels, and nothing to save. A blank or ill-formed name
 * of one of the user's own entries says so under itself at submit; a refusal is the error alert over the dialog, which
 * keeps what was typed. A save closes the dialog (`onSaved`). The dialog opens in its first text field, else on Save.
 */
export function PluginServerEditorDialog({ plugin, server, onSaved, onClose }: { plugin: ExtensionPackage; server: PluginServer; onSaved: () => void; onClose: () => void }): React.ReactElement {
  const t = useT();
  const { request } = useDaemon();
  const [edits, setEdits] = useState<{ draft: PluginServerDraft; revision: number }>();
  const [refused, setRefused] = useState(false);
  const draft = edits ? reconcile(edits.draft, server) : pluginDraftOf(server);
  const change = (changed: Partial<PluginServerDraft>) => setEdits((held) => ({ draft: { ...(held?.draft ?? draft), ...changed }, revision: held ? held.revision : server.revision }));
  const { busy, run } = useDialogAction(undefined, t("settings.extensions.pluginServer.saveFailedTitle"));
  const { shown, attempt } = useSubmitValidation();
  const [selectedTab, setSelectedTab] = useState<string>();
  // Counts the refused saves, each of which has focus go to the first field the validation marks once its tab shows.
  const [refusals, setRefusals] = useState(0);
  // The server's values changed elsewhere since the edits began, as the library says or the daemon refused the save for.
  // While the save is out the revision's move is this save's own broadcast, which may come before its reply.
  const changed = refused || (!busy && edits !== undefined && server.revision !== edits.revision);
  // Reload removes the button focus was on: focus goes to the first control of the form.
  const content = useRef<HTMLDivElement>(null);
  const handoffFrom = useHandoffAfterRemoval(() => content.current?.querySelector("button, input"));
  const reload = () => {
    setEdits(undefined);
    setRefused(false);
  };

  const local = isLocalServer(server);
  const entries = orderedEntries(draft, server);
  const problems = entryProblems(entries, server);
  const entryErrors = problems.map((problem) => {
    if (problem === "nameInvalid") return t(local ? "settings.extensions.connector.entry.variableInvalid" : "settings.extensions.connector.entry.headerInvalid");
    return problem && t(`settings.extensions.connector.entry.${problem}`);
  });
  const definition = knownDefinition(server);
  const plugins = declaredEntries(server);
  const namesUrlVariable = urlNamesVariable(server);

  const submit = () => {
    if (changed) return;
    if (!attempt(...entryErrors)) {
      setSelectedTab(TAB_ENTRIES);
      setRefusals((count) => count + 1);
      return;
    }
    const base = edits ? edits.revision : server.revision;
    void run(async () => {
      const saved = await request({ type: "update_plugin_server", extension: plugin.id, server: server.name, ...pluginServerFields(draft, server), base_revision: base }).then(
        () => true,
        (error: unknown) => {
          // The edits stay when the server changed meanwhile; the dialog says so and offers to reload them.
          if (!(error instanceof CodedError) || error.code !== "plugin_server_changed") throw error;
          return false;
        },
      );
      if (saved) onSaved();
      else setRefused(true);
    });
  };

  const setVariable = (name: string, card: PluginCard) => change({ variables: draft.variables.map((held) => (held.entry.name === name ? card : held)) });
  const setEntry = (key: string, card: PluginCard) => change({ entries: draft.entries.map((held) => (held.entry.key === key ? card : held)) });
  const missing = server.missing_variables ?? [];
  // The URL's variables that stay without a value as the draft has them: left to the environment, which does not set them.
  const urlWaiting = urlVariablesMissing(server).filter((name) => draft.variables.find((card) => card.entry.name === name)?.inherit !== false);
  const unavailable = oauthUnavailable(server);
  const attention: Record<string, boolean> = {
    [TAB_VARIABLES]: draft.variables.some((card) => placesOf(server, card.entry.name).length > 0 && ((card.inherit && missing.includes(card.entry.name)) || secretUnset(card))),
    [TAB_ENTRIES]: entryErrors.some((error) => shown(error) !== undefined) || entries.some(secretUnset),
    [TAB_SIGN_IN]: draft.oauth && unavailable === undefined && urlWaiting.length > 0,
  };
  const tabs = [
    ...(draft.variables.length > 0 ? [{ id: TAB_VARIABLES, label: t("settings.extensions.pluginServer.tab.variables") }] : []),
    { id: TAB_ENTRIES, label: t(local ? "settings.extensions.pluginServer.tab.env" : "settings.extensions.pluginServer.tab.headers") },
    ...(local ? [] : [{ id: TAB_SIGN_IN, label: t("settings.extensions.pluginServer.tab.signIn") }]),
  ].map((tab) => ({ ...tab, attention: attention[tab.id]! }));
  // The tab the dialog opened on stays until another is chosen, however the attention changes under edits.
  const [openedOn] = useState(() => tabs.find((tab) => attention[tab.id])?.id ?? tabs[0]!.id);
  const activeTab = tabs.some((tab) => tab.id === selectedTab) ? selectedTab! : openedOn;
  useEffect(() => {
    if (refusals > 0) content.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [refusals]);
  // The dialog opens in its first text field, on the tab it opened on, else on Save: a hand-focused control, so a mount
  // layout effect. A field that appears later never takes focus.
  useLayoutEffect(() => {
    const body = content.current;
    if (!body) return;
    const panel = body.querySelector('[role="tabpanel"]:not([inert])') ?? body;
    const field = panel.querySelector<HTMLElement>('input:not([type="hidden"]):not([type="checkbox"]):not([disabled]), textarea:not([disabled])');
    (field ?? body.closest('[role="dialog"]')?.querySelector<HTMLElement>('button[type="submit"]'))?.focus({ preventScroll: true });
  }, []);

  const variablesHelp = (
    <HelpTip label={t("settings.extensions.pluginServer.variablesHelpLabel")}>
      <ValuesHelpBody
        kind="variable"
        kinds={["plain", "secret"]}
        before={<p><Message id="settings.extensions.pluginServer.variablesNote" params={{ fromEnvironment: <InlineReference>{t("settings.extensions.pluginServer.kind.environment")}</InlineReference> }} /></p>}
      />
    </HelpTip>
  );
  const entriesHelp = (
    <HelpTip label={t(local ? "settings.extensions.pluginServer.envHelpLabel" : "settings.extensions.pluginServer.headersHelpLabel")}>
      <ValuesHelpBody kind={local ? "variable" : "header"} before={entries.some((card) => !card.added) ? <p>{t("settings.extensions.pluginServer.entriesNote")}</p> : undefined} />
    </HelpTip>
  );
  const entriesPanel = (
    <PluginEntries
      local={local}
      cards={entries}
      plugins={plugins}
      errors={entryErrors.map(shown)}
      onChange={setEntry}
      onRemove={(key) => change({ entries: draft.entries.filter((held) => held.entry.key !== key) })}
      onAdd={(card) => change({ entries: [...draft.entries, card] })}
    />
  );

  return (
    <Dialog
      title={t("settings.extensions.pluginServer.title", { server: isolate(server.name) })}
      subtitle={
        <p className="text-sm text-app-muted">
          {definition ? (
            <Message
              id="settings.extensions.pluginServer.subtitle"
              params={{ plugin: <InlineReference dir="auto" wrap>{plugin.name}</InlineReference>, kind: t(local ? "settings.extensions.connector.type.local" : "settings.extensions.connector.type.remote") }}
            />
          ) : t("settings.extensions.skill.pluginBadge", { plugin: isolate(plugin.name) })}
        </p>
      }
      onClose={onClose}
      submitLabel={t("common.save")}
      busy={busy}
      submitDisabled={changed || !definition}
      onSubmit={submit}
      footerStartWide
      footerStart={definition ? <ConnectionFooter extension={plugin.id} server={server.name} connection={server.connection} /> : undefined}
      size="lg"
    >
      <div ref={content} className="flex flex-col gap-4">
        <OverriddenAlert overriddenBy={server.overridden_by} />
        <ChangedElsewhere changed={changed} text={t("settings.extensions.pluginServer.changed")} reloadLabel={t("settings.extensions.connector.reload")} onReload={reload} handoffFrom={handoffFrom} />
        {definition && (
          // A definition of one line (a command, or a URL, and nothing declared besides) shows as it is; one with
          // environment variables or headers folds, closed to begin with.
          definitionHoldsMore(server)
            ? <TextDisclosure label={t("settings.extensions.pluginServer.definition")}><DefinitionDetails server={server} /></TextDisclosure>
            : <DefinitionDetails server={server} />
        )}
        {!definition ? null : tabs.length === 1 ? (
          // One part only (a local server whose plugin names no variables): no strip of a single tab, but the part under a
          // heading that carries its "?".
          <div className="flex flex-col gap-4">
            <div className="flex items-center gap-1">
              <h3 className="text-sm font-semibold text-foreground">{tabs[0]!.label}</h3>
              {entriesHelp}
            </div>
            {entriesPanel}
          </div>
        ) : (
          <Tabs variant="underline" selectedKey={activeTab} onSelectionChange={setSelectedTab} className="grid grid-cols-[minmax(0,1fr)] gap-4">
            <TextTabStrip
              underline="hairline"
              trailing={activeTab === TAB_VARIABLES ? variablesHelp : activeTab === TAB_ENTRIES ? entriesHelp : undefined}
              label={t("settings.extensions.pluginServer.tabs")}
              tabs={tabs}
            />
            {draft.variables.length > 0 && (
              <TabPanel id={TAB_VARIABLES} keepMounted className={PANEL_CLASS}>
                <VariablesSection server={server} cards={draft.variables} missing={missing} onChange={setVariable} onRemove={(name) => change({ variables: draft.variables.filter((held) => held.entry.name !== name) })} />
              </TabPanel>
            )}
            <TabPanel id={TAB_ENTRIES} keepMounted className={PANEL_CLASS}>{entriesPanel}</TabPanel>
            {!local && (
              <TabPanel id={TAB_SIGN_IN} keepMounted className={PANEL_CLASS}>
                <OAuthFields
                  draft={draft}
                  unavailable={unavailable === "sse" ? t("settings.extensions.connector.oauth.sseUnavailable") : unavailable === "insecure" ? t("settings.extensions.pluginServer.oauth.insecureUnavailable") : undefined}
                  onDescription="settings.extensions.pluginServer.oauth.description.on"
                  help={unavailable === undefined && namesUrlVariable ? <p>{t("settings.extensions.pluginServer.oauth.addressNote")}</p> : undefined}
                  notice={
                    unavailable === undefined && namesUrlVariable && urlWaiting.length > 0 ? (
                      <p className="text-(--tint-warning-fg)"><UrlVariablesNote names={urlWaiting} /></p>
                    ) : undefined
                  }
                  onChange={change}
                />
              </TabPanel>
            )}
          </Tabs>
        )}
      </div>
    </Dialog>
  );
}

const TAB_VARIABLES = "variables";
const TAB_ENTRIES = "entries";
const TAB_SIGN_IN = "sign-in";
/** The panels sit in one grid cell and an unselected one (inert) stays laid out, invisible, so the tallest sets the dialog's height. */
const PANEL_CLASS = "col-start-1 row-start-2 mt-0 p-0 block! [&[inert]]:invisible";
