import React, { useState } from "react";

import { providerLabel } from "../agents/providers";
import { ErrorAlert } from "../components/alerts/ErrorAlert";
import { AFTER_FOCUS_MOVE_DELAY_MS } from "../components/announce/StatusAnnouncer";
import type { PlainMessageKey } from "../i18n/catalog";
import { InlineReference } from "../i18n/InlineReference";
import { Message, useT } from "../i18n/react";
import type { ReplyOf } from "../requests";
import type { Agent, DirectoryChoiceKind, ImportedAccounts, ImportFailure, InspectedConnector } from "../protocol";
import type { Overrides } from "../shortcuts/store";
import { AgentCardSections, AgentSettingsCard, useAgentSettingLines } from "./AgentSettingsCard";
import type { ClientSettingValue } from "./clientSettings";
import { useFailureNode } from "../components/alerts/failureNode";
import { accountsOutcomeOf, cardAgents, connectorsOutcomeOf, outcomeOf } from "./importPlan";
import { FlatCard } from "../components/card/FlatCard";
import { CompositeLine, EmptyLine, NamedValue, SettingLine } from "./importParts";
import { ToneLine } from "../components/text/ToneLine";
import { shortcutValues, type SettingValue } from "./importValues";
import { RegionTabs, type Region, type RegionPanel } from "./RegionTabs";
import { Outcome, ResultCard, ResultRow } from "./ResultCards";
import { SettingsGroupCard, SettingsGroups } from "./SettingsGroups";
import { useProviders } from "../store";
import { knownValues } from "../values/knownValue";

export type Imported = ReplyOf<"import_configuration">;

const VIA_LABEL: Record<DirectoryChoiceKind, PlainMessageKey> = {
  exported_path: "configuration.import.result.via.exportedPath",
  default_clone_dir: "configuration.import.result.via.defaultCloneDir",
  clone: "configuration.import.result.via.clone",
  directory: "configuration.import.result.via.directory",
};

/** Whether `via` is a way of placing a project this build knows; a project created another way has no detail. */
const isVia = knownValues<DirectoryChoiceKind>({ exported_path: true, default_clone_dir: true, clone: true, directory: true });

/** Whether `failure` is a settings write refused because a setting changed while the import ran, which its own words
 * tell apart from the generic conflict's: the workspaces, projects and accounts were created, so "nothing was saved"
 * would be untrue here. */
const isConflict = (failure: ImportFailure): boolean => failure.code === "write_conflict";

/** One region's totals on a line: each item reads on its own, the dot between them is only for the eye, and the line
 * wraps when it runs out of room. */
function RegionTotals({ label, items }: { label: string; items: string[] }): React.ReactElement | null {
  if (items.length === 0) return null;
  return (
    <ul aria-label={label} className="flex flex-wrap gap-x-2 text-sm">
      {items.map((item, index) => (
        <li key={item}>
          {item}
          {index < items.length - 1 && <span aria-hidden="true" className="ms-2">·</span>}
        </li>
      ))}
    </ul>
  );
}

/** A directory on a line of its own in a settings card's line, as plain monospace text in the line's muted style. */
function DirectoryValue({ children }: { children: string }): React.ReactElement {
  return <div className="align-match-parent font-mono [overflow-wrap:anywhere]" dir="ltr">{children}</div>;
}

/** One agent's result card: that it was added to the agent list, its default account's changes, the provider settings
 * and tags applied to it and its accounts, each with what came of it, as `AgentCardSections` lays them out; nothing
 * where there is none of them. `listed` is the agent's entry of the accounts reported, absent for an agent only the
 * settings applied or its being added name. */
function AgentResult({
  agent,
  listed,
  settings,
  added,
}: {
  agent: Agent;
  listed: ImportedAccounts["agents"][number] | undefined;
  settings: ImportedAccounts["agent_settings_applied"];
  /** Whether the import added the agent to the agent list. */
  added: boolean;
}): React.ReactElement | null {
  const t = useT();
  const providers = useProviders();
  const lines = useAgentSettingLines(agent, settings);
  const defaults: React.ReactNode[] = [];
  if (added) {
    defaults.push(
      <p key="added" className="text-sm">
        <Message id="configuration.import.result.accounts.agentWasAdded" />
      </p>,
    );
  }
  if (listed?.default_name_applied) {
    defaults.push(
      <p key="named" className="text-sm">
        <Message id="configuration.import.result.accounts.defaultAccountNamed" />
      </p>,
    );
  }
  if (listed && listed.default_disabled_applied !== null) {
    defaults.push(
      <p key="switched" className="text-sm">
        <Message
          id={listed.default_disabled_applied ? "configuration.import.result.accounts.defaultAccountDisabled" : "configuration.import.result.accounts.defaultAccountEnabled"}
        />
      </p>,
    );
  }
  const rows = (listed?.accounts ?? []).map((account, i) => (
    <ResultRow key={i} name={account.name} status={<Outcome status={account.status} />} failure={account.status === "failed" ? account.error : undefined} />
  ));
  if (defaults.length === 0 && lines.length === 0 && rows.length === 0) return null;
  return (
    <ResultCard name={providerLabel(t, providers, agent)}>
      <AgentCardSections defaults={defaults} lines={lines} accounts={rows} />
    </ResultCard>
  );
}

/**
 * What an import came to, as the daemon reported it: the regions the document carried as tabs (a single one stands
 * without a tab bar; see `RegionTabs`), each with a warning glyph on its tab when it holds a failure or a warning, and
 * the first such tab forward. Workspaces and projects: a line of their totals, then a card for every workspace, as in the
 * review: its name and always its own outcome (created, or failed and why), a row for each of its projects (what came
 * of it: created and how it was placed, left out, failed, not tried; the reason of a failure written under the row),
 * and a warning mark after the name of every workspace or project whose account references fell back to a default
 * account. Settings: an alert when they could not be applied, beside it a card of the default clone directory when that
 * had been written already, else cards of what was applied, grouped and titled as in the review (see `SettingsGroups`),
 * where the git workflow and keyboard shortcuts also list the values they were set to. Accounts: a line of their
 * totals, then an alert when the agent account settings could not be applied, the card of the switches that were
 * applied, a card for every agent that has anything (that it was added to the agent list, the default account named and
 * disabled or enabled, the provider settings and tag applied, listing the values they were set to, and a row for each
 * of its accounts: created, already existing, left out, or failed; the reason written under the row), and, when
 * accounts were created, a note that they are not logged in. Connectors, when they were imported: a line of their
 * totals, a card with a row for each connector (created, already existing and kept as it was, or failed; the reason
 * written under the row), and a note that secrets are not set where a created connector has any (`plannedConnectors`),
 * and one that a sign-in is to be done where one signs in with OAuth. The totals lines give the counts and the cards the items,
 * so neither repeats the other. `shortcuts` says what came of the document's keyboard shortcuts, when they were applied
 * here: how many, how many were skipped, and the overrides that were set. `clientSettings` are the settings only this
 * client holds that were applied here, and the language the daemon applied, worded for the cards, and `sorting` the
 * items of the session order that were applied.
 */
export function ImportResult({
  result,
  shortcuts,
  clientSettings = [],
  sorting,
  plannedConnectors = [],
}: {
  result: Imported;
  shortcuts?: { applied: number; skipped: number; overrides: Overrides };
  clientSettings?: ClientSettingValue[];
  sorting?: SettingValue[];
  /** The connectors the review listed, which say whether a created one has secrets to set or a sign-in to do: the result
   * itself carries only each connector's name, what came of it and its id. */
  plannedConnectors?: readonly InspectedConnector[];
}): React.ReactElement {
  const t = useT();
  const settingsDialog = <InlineReference dir="auto" wrap><Message id="settings.title" /></InlineReference>;
  const providers = useProviders();
  const failureNode = useFailureNode();
  const outcome = outcomeOf(result.workspaces);
  const accounts = result.accounts;
  const accountsOutcome = accounts ? accountsOutcomeOf(accounts) : undefined;
  const applied = result.settings_applied;
  const connectors = result.connectors;
  const connectorsOutcome = connectors ? connectorsOutcomeOf(connectors) : undefined;
  const createdPlans = (connectors ?? []).filter((connector) => connector.status === "created").flatMap((connector) => plannedConnectors.filter((planned) => planned.name === connector.name));
  const [tab, setTab] = useState<Region>();
  const workspacesFailures = outcome.workspacesFailed + outcome.projectsFailed;
  const regions: Omit<RegionPanel, "content">[] = [];
  if (result.workspaces.length > 0) {
    regions.push({
      id: "workspaces",
      label: t("configuration.import.tab.workspaces"),
      attention: workspacesFailures + outcome.projectsNotAttempted > 0,
    });
  }
  if (applied || result.settings_error || result.clone_dir_applied) {
    regions.push({ id: "settings", label: t("settings.title"), attention: !!result.settings_error });
  }
  if (accounts) {
    regions.push({
      id: "accounts",
      label: t("settings.section.accounts"),
      attention: (accountsOutcome?.failed ?? 0) > 0 || !!accounts.agent_settings_error,
    });
  }
  if (connectors) {
    regions.push({
      id: "connectors",
      label: t("configuration.import.tab.connectors"),
      attention: (connectorsOutcome?.failed ?? 0) > 0,
    });
  }
  const requested = tab ?? regions.find((region) => region.attention)?.id;
  const selected = regions.find((region) => region.id === requested)?.id ?? regions[0]?.id;
  // A hidden panel contributes to the dialog's height, but its failure is announced only when it is shown.
  const announceAccountFailure = selected === "accounts";
  const announceSettingsFailure = selected === "settings";
  // One item per thing that happened, so a count and what it counts stay together; a thing that did not happen has
  // none, and "nothing failed" is said once instead of by a zero. Each region's totals depend on that region's own
  // failures alone: the settings are told of on their own, and a failure there is not one of the workspaces or accounts.
  const workspacesTotals = [
    outcome.workspacesCreated > 0 && t("configuration.import.result.workspacesCreated", { count: outcome.workspacesCreated }),
    outcome.projectsCreated > 0 && t("configuration.import.result.projectsCreated", { count: outcome.projectsCreated }),
    outcome.projectsLeftOut > 0 && t("configuration.import.result.projectsLeftOut", { count: outcome.projectsLeftOut }),
    workspacesFailures > 0 && t("configuration.import.result.failedCount", { count: workspacesFailures }),
    outcome.projectsNotAttempted > 0 && t("configuration.import.result.notAttempted", { count: outcome.projectsNotAttempted }),
    workspacesFailures === 0 && outcome.projectsNotAttempted === 0 && t("configuration.import.result.noFailures"),
  ].filter((item) => typeof item === "string");
  const accountsTotals = accountsOutcome
    ? [
      accountsOutcome.created > 0 && t("configuration.import.result.accountsCreated", { count: accountsOutcome.created }),
      accountsOutcome.existing > 0 && t("configuration.import.result.accountsExisting", { count: accountsOutcome.existing }),
      accountsOutcome.leftOut > 0 && t("configuration.import.result.accountsLeftOut", { count: accountsOutcome.leftOut }),
      accountsOutcome.failed > 0 && t("configuration.import.result.failedCount", { count: accountsOutcome.failed }),
      accountsOutcome.failed === 0 && !accounts?.agent_settings_error && t("configuration.import.result.noFailures"),
    ].filter((item) => typeof item === "string")
    : [];

  const connectorsTotals = connectorsOutcome
    ? [
      connectorsOutcome.created > 0 && t("configuration.import.result.connectorsCreated", { count: connectorsOutcome.created }),
      connectorsOutcome.existing > 0 && t("configuration.import.result.connectorsExisting", { count: connectorsOutcome.existing }),
      connectorsOutcome.failed > 0 && t("configuration.import.result.failedCount", { count: connectorsOutcome.failed }),
      connectorsOutcome.failed === 0 && t("configuration.import.result.noFailures"),
    ].filter((item) => typeof item === "string")
    : [];

  const workspacesContent = (
    <>
      <RegionTotals label={t("configuration.import.result.totals.workspaces")} items={workspacesTotals} />
      {result.workspaces.map((workspace, index) => (
        <ResultCard key={index} name={workspace.name} fallbacks={workspace.account_fallbacks} status={<Outcome status={workspace.status} />} failure={workspace.error}>
          {workspace.projects.length === 0 ? (
            <EmptyLine>{t("configuration.import.workspace.noProjects")}</EmptyLine>
          ) : (
            <FlatCard.Rows>
              {workspace.projects.map((project, p) => (
                <ResultRow
                  key={p}
                  name={project.name}
                  fallbacks={project.account_fallbacks}
                  status={<Outcome status={project.status} />}
                  detail={
                    project.status === "created" && isVia(project.via)
                      ? t(VIA_LABEL[project.via])
                      : project.status === "not_attempted"
                        ? t("configuration.import.result.detail.workspaceFailed")
                        : undefined
                  }
                  failure={project.status === "failed" ? project.error : undefined}
                />
              ))}
            </FlatCard.Rows>
          )}
        </ResultCard>
      ))}
    </>
  );
  const accountsContent = accounts && (
    <>
      <RegionTotals label={t("configuration.import.result.totals.accounts")} items={accountsTotals} />
      {accounts.agent_settings_error && (
        <ErrorAlert
          announce={announceAccountFailure}
          announceKey={announceAccountFailure ? 1 : 0}
          delayEachAttempt
          announceDelayMs={AFTER_FOCUS_MOVE_DELAY_MS}
          title={t("configuration.import.result.agentSettings.failedTitle")}
          remedy={isConflict(accounts.agent_settings_error) ? <Message id="configuration.import.result.agentSettings.conflict.remedy" params={{ settingsDialog }} /> : failureNode(accounts.agent_settings_error, "remedy")}
          details={failureNode(accounts.agent_settings_error, "details")}>
          {isConflict(accounts.agent_settings_error)
            ? <Message id="configuration.import.result.agentSettings.conflict" />
            : <Message id="configuration.import.result.agentSettings.failed" params={{ reason: failureNode(accounts.agent_settings_error, "summary") }} />}
        </ErrorAlert>
      )}
      <AgentSettingsCard
        settings={accounts.agent_settings_applied}
        heading={t("configuration.import.agentSettings.heading")}
      />
      {cardAgents(providers, accounts.agent_settings_applied, accounts.agents.map(({ agent }) => agent), accounts.agents_added).map((agent) => (
        <AgentResult key={agent} agent={agent} listed={accounts.agents.find((applied) => applied.agent === agent)} settings={accounts.agent_settings_applied} added={accounts.agents_added.includes(agent)} />
      ))}
      {accountsOutcome && accountsOutcome.created > 0 && (
        <ToneLine>{t("configuration.import.result.accounts.loginNote")}</ToneLine>
      )}
    </>
  );
  const connectorsContent = connectors && (
    <>
      <RegionTotals label={t("configuration.import.result.totals.connectors")} items={connectorsTotals} />
      {connectors.length > 0 && (
        <FlatCard>
          <FlatCard.Rows>
            {connectors.map((connector, index) => (
              <ResultRow key={index} name={connector.name} status={<Outcome status={connector.status} />} failure={connector.status === "failed" ? connector.error : undefined} />
            ))}
          </FlatCard.Rows>
        </FlatCard>
      )}
      {createdPlans.some((planned) => planned.secrets_to_set > 0) && <ToneLine>{t("configuration.import.result.connectors.secretsNote")}</ToneLine>}
      {createdPlans.some((planned) => planned.signs_in) && <ToneLine>{t("configuration.import.result.connectors.signInNote")}</ToneLine>}
    </>
  );
  const settingsContent = (
    <>
      {result.settings_error && (
        <ErrorAlert
          announce={announceSettingsFailure}
          announceKey={announceSettingsFailure ? 1 : 0}
          delayEachAttempt
          announceDelayMs={AFTER_FOCUS_MOVE_DELAY_MS}
          title={t("configuration.import.result.settings.failedTitle")}
          remedy={isConflict(result.settings_error) ? <Message id="configuration.import.result.settings.conflict.remedy" params={{ settingsDialog }} /> : failureNode(result.settings_error, "remedy")}
          details={failureNode(result.settings_error, "details")}>
          {isConflict(result.settings_error)
            ? <Message id="configuration.import.result.settings.conflict" />
            : <Message id="configuration.import.result.settings.failed" params={{ reason: failureNode(result.settings_error, "summary") }} />}
        </ErrorAlert>
      )}
      {/* The directory is written before the rest, so it stays when the rest could not be applied. */}
      {!applied && result.clone_dir_applied && (
        <SettingsGroupCard
          title={t("settings.section.git")}
          lines={[
            <SettingLine key="clone-dir" label={t("settings.cloneDir.label")} badge={t("configuration.import.result.badge.matches")}>
              <div>{t("configuration.import.result.cloneDir.beforeFailure")}</div>
              <DirectoryValue>{result.clone_dir_applied}</DirectoryValue>
            </SettingLine>,
          ]}
        />
      )}
      {applied && (
        <SettingsGroups
          settings={applied}
          clientSettings={clientSettings}
          clientLine={({ label, value, lang }) => <SettingLine label={t(label)} badge={<NamedValue text={value} lang={lang} />} />}
          sorting={sorting && <CompositeLine label={t("settings.sort.group")} values={sorting} comparing={false} />}
          cloneDir={
            applied.default_clone_dir != null ? (
              <SettingLine label={t("settings.cloneDir.label")} badge={t("configuration.import.result.badge.matches")}>
                <DirectoryValue>{applied.default_clone_dir}</DirectoryValue>
              </SettingLine>
            ) : undefined
          }
          shortcuts={
            shortcuts && (
              <SettingLine
                label={t("configuration.import.settings.shortcutsLine")}
                values={shortcutValues(t, shortcuts.overrides)}
                badge={shortcuts.applied === 0 ? t("configuration.import.result.badge.defaults") : t("configuration.import.result.badge.shortcuts", { count: shortcuts.applied })}
              >
                {shortcuts.skipped > 0 && t("configuration.import.result.shortcutsSkipped", { count: shortcuts.skipped })}
              </SettingLine>
            )
          }
        />
      )}
    </>
  );
  const content = { workspaces: workspacesContent, settings: settingsContent, accounts: accountsContent, connectors: connectorsContent };
  return (
    <RegionTabs
      label={t("configuration.import.tabs.result")}
      regions={regions.map((region) => ({ ...region, content: content[region.id] }))}
      selected={selected}
      onSelect={setTab}
      resultLayout
    />
  );
}
