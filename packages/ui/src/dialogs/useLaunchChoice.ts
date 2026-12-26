import { useState } from "react";

import type { CompatibilityChanges } from "../agents/launchCompatibility";
import type { LaunchOverrides } from "../agents/agentLaunchSettings";
import { agentOpeningChoice, currentChoice } from "../accounts/openingChoice";
import { choiceChangingSharing, choiceDisabled, choiceGroups, choiceSignedOut, choiceKey, findEntry, type AccountChoice, type ChoiceGroup } from "../accounts/choiceEntries";
import { agentsInListingOrder, defaultAccountName, defaultSessionAgent, inheritedSessionLaunch, launchWithOverrides, pickableAgents, servedAgents } from "../agents/agents";
import { providerLabel, providerModelDisplay } from "../agents/providers";
import { agentIconPickerOptions } from "../components/icons/AgentIcon";
import { isolate } from "../i18n/isolate";
import { useT } from "../i18n/react";
import type { Agent, Workspace, Project } from "../protocol";
import { accountConfigDir } from "../accounts/accountDir";
import { useDaemonStore, useProviders } from "../store";
import { useNow } from "../format/useNow";
import { accountOption } from "./accountOptions";
import { accountRefusalMessage } from "./accountRefusalMessage";

/** Every agent's group of accounts as the pickers offer them, with the used-up quota, the running sharing change, the
 * not-logged-in state and the disabled state of each account marked. */
export function useChoiceGroups(): ChoiceGroup[] {
  const t = useT();
  const agentAvailability = useDaemonStore((s) => s.agentAvailability);
  const addedAgents = useDaemonStore((s) => s.settings.added_agents);
  const accounts = useDaemonStore((s) => s.settings.accounts);
  const defaultNames = useDaemonStore((s) => s.settings.default_account_names);
  const quotas = useDaemonStore((s) => s.accountQuotas);
  const sharing = useDaemonStore((s) => s.accountSharing);
  const disabledDefaults = useDaemonStore((s) => s.settings.disabled_default_accounts);
  const accountOrder = useDaemonStore((s) => s.settings.account_order);
  const providers = useProviders();
  const now = useNow();
  return choiceGroups(accounts, agentAvailability, addedAgents, providers, (agent) => defaultAccountName(t, defaultNames, agent), { quotas, now }, sharing, disabledDefaults, accountOrder);
}

/** Where a launch choice's pickers start: an agent and account, and the model, effort and compatibility switches, each
 * absent to follow the parent. With the account absent too, the one a new session would open on is shown, and none
 * counts as picked (`accountPicked`). */
export type LaunchPreset = { choice: { agent: Agent; account?: string | null } } & LaunchOverrides;

function presetAccounts(preset: LaunchPreset | undefined): Partial<Record<Agent, string | null>> {
  return preset && preset.choice.account !== undefined ? { [preset.choice.agent]: preset.choice.account } : {};
}

function presetLaunchSettings(preset: LaunchPreset | undefined): Partial<Record<Agent, LaunchOverrides>> {
  if (!preset || (preset.model === undefined && preset.effort === undefined && preset.compatibility === undefined)) return {};
  return { [preset.choice.agent]: { ...(preset.model !== undefined && { model: preset.model }), ...(preset.effort !== undefined && { effort: preset.effort }), ...(preset.compatibility !== undefined && { compatibility: preset.compatibility }) } };
}

/**
 * What a dialog that starts a session of some agent asks for: the agent and its account, which
 * open on what a new session of the project (or, without one, the workspace) would use and which the
 * user can change, and the model and reasoning effort, which follow the project or workspace until
 * changed. `exclude` leaves one agent out of the choice altogether (a handoff never goes to the
 * session's own agent). `forced` is an agent and account the dialog settles itself, which then stand
 * in place of the pickers' (ignored while that pair may not be picked). `overrides` holds only what the
 * user changed, for the request.
 *
 * Agents whose accounts are all turned off and accounts that are turned off are not listed. An account whose
 * sharing change runs or that is not logged in is listed disabled with why; one whose quota is used up is listed
 * with its limit and can be chosen. With `allowSignedOut` (a session the user opens, which the
 * daemon opens on such an account and tells of the reading) one that is not logged in is listed with why and may be
 * chosen: `signInWarning` then says what choosing it means, for a `ChoiceWarning` under the field, in place of a
 * refusal. The initial choice still moves off it, as the daemon's automatic choices do. The choice opens on another account of the agent when
 * the one it would inherit is unavailable, a used-up one included, and `unavailable`, when even the account the
 * choice ends on cannot be used (every account of the agent is, or it is the agent's only one), says why, for the
 * dialog to refuse its submit with.
 *
 * With automatic account selection on, the account a new session (a handoff's included) opens on is
 * the one whose quota is to be spent first (mostly the soonest weekly reset) rather than the one the project or
 * workspace resolves to. With no usable account of that agent, the initial choice
 * stays on the agent, on its account that becomes usable soonest.
 * A forced choice that can still be picked wins over that. Switching to an agent whose remembered
 * account is no longer an entry falls back the same way.
 *
 * `preset` is where the pickers start: an agent and account, and the model and effort, each absent
 * to follow the parent. `overrides` then holds what the user changed, starting from the preset's
 * values. `presetGone` is whether the preset's agent can no longer be picked, or its account is no
 * longer among that agent's accounts, and nothing has been picked since: the dialog then shows the
 * pickers empty rather than a fallback the user never chose.
 */
export function useLaunchChoice(parentWorkspace: Workspace, project: Project | undefined, exclude?: Agent, forced?: AccountChoice, preset?: LaunchPreset, projectSession?: boolean, { allowSignedOut = false }: { allowSignedOut?: boolean } = {}) {
  const t = useT();
  const isProjectSession = projectSession ?? (project !== undefined);
  const agentAvailability = useDaemonStore((s) => s.agentAvailability);
  const addedAgents = useDaemonStore((s) => s.settings.added_agents);
  const accounts = useDaemonStore((s) => s.settings.accounts);
  const providers = useProviders();
  const autoSelect = useDaemonStore((s) => s.settings.auto_select_account) ?? false;
  const now = useNow();
  const [pickedAgent, setPickedAgentValue] = useState<Agent | undefined>(preset?.choice.agent);
  const [touched, setTouched] = useState(false);
  const [pickedAccounts, setPickedAccounts] = useState<Partial<Record<Agent, string | null>>>(() => presetAccounts(preset));
  const [launchSettings, setLaunchSettings] = useState<Partial<Record<Agent, LaunchOverrides>>>(() => presetLaunchSettings(preset));

  const allGroups = useChoiceGroups().filter((group) => group.agent !== exclude);
  const groups = allGroups.map((group) => ({
    ...group,
    selectable: group.selectable && group.entries.some((entry) => !entry.disabled),
  }));
  const presetGroup = preset && groups.find((group) => group.agent === preset.choice.agent);
  const presetGone = preset !== undefined && !touched
    && (!presetGroup?.selectable || (preset.choice.account !== undefined && !presetGroup.entries.some((entry) => entry.account === preset.choice.account)));
  const setPickedAgent = (agent: Agent) => {
    setTouched(true);
    setPickedAgentValue(agent);
  };
  const pickedAccount = pickedAgent ? pickedAccounts[pickedAgent] : undefined;
  const pickedEntry = groups.find((group) => group.agent === pickedAgent)?.entries.find((entry) => entry.account === pickedAccount);
  const picked = pickedAgent
    ? pickedEntry
      ? { agent: pickedAgent, account: pickedEntry.account }
      : agentOpeningChoice(parentWorkspace, project, pickedAgent, accounts, groups, autoSelect ? { now } : undefined)
    : undefined;

  const selectable = pickableAgents(agentAvailability, addedAgents, providers).filter((agent) => groups.some((group) => group.agent === agent && group.selectable));
  const wanted = defaultSessionAgent(parentWorkspace, project, isProjectSession);
  // Keep a value for the refusal when no agent can be chosen, without returning the excluded agent.
  const initialAgent = selectable.includes(wanted) ? wanted : selectable[0]
    ?? agentsInListingOrder(addedAgents, servedAgents(providers)).find((agent) => agent !== exclude)!;
  const initial = agentOpeningChoice(parentWorkspace, project, initialAgent, accounts, groups, autoSelect ? { now } : undefined);
  const forcedEntry = forced && findEntry(allGroups, choiceKey(forced));
  const choice = forced && forcedEntry?.selectable ? forced : currentChoice(picked, initial, groups);
  // A fixed conversation can still name a turned-off account; keep its value so the refusal names it.
  const accountEntries = (groups.find((group) => group.agent === choice.agent)?.entries ?? []).filter((entry) => !entry.disabled || entry.key === choiceKey(choice));
  const overrides = launchSettings[choice.agent];
  const inherited = inheritedSessionLaunch(parentWorkspace, project, choice.agent, providerModelDisplay(providers, choice.agent), isProjectSession);
  const { model, effort } = launchWithOverrides(inherited, overrides);
  const blocked = selectable.length === 0;
  const chosenEntry = findEntry(groups, choiceKey(choice));
  const changingSharing = choiceChangingSharing(choice, groups);
  const signedOut = choiceSignedOut(choice, groups);
  const disabled = choiceDisabled(choice, groups);

  /** Picks `agent` with `account`, or with `undefined` with no account of its own picked. */
  const pickAccount = (agent: Agent, account: string | null | undefined) => {
    setPickedAgent(agent);
    setPickedAccounts((current) => ({ ...current, [agent]: account }));
  };
  const changeLaunchSetting = (field: "model" | "effort") => (value: string | null) =>
    setLaunchSettings((current) => ({ ...current, [choice.agent]: { ...current[choice.agent], [field]: value } }));

  return {
    choice,
    /** Drops every pick and change, the pickers starting again from `next` (absent, from what the parent resolves to),
     * for a form whose Revert goes back to what it holds saved. */
    reset: (next?: LaunchPreset) => {
      setPickedAgentValue(next?.choice.agent);
      setTouched(false);
      setPickedAccounts(presetAccounts(next));
      setLaunchSettings(presetLaunchSettings(next));
    },
    /** No agent that may be picked. */
    blocked,
    /** The preset's agent or account can no longer be picked, and the user has not picked since. */
    presetGone,
    /** The account field error for a disabled or signed-out account, or a sharing change in progress. */
    unavailable: disabled && chosenEntry
      ? accountRefusalMessage("accountChoice.disabled.description", chosenEntry.name)
      : signedOut && chosenEntry && !allowSignedOut
        ? accountRefusalMessage("accountChoice.signedOut.description", chosenEntry.name, { providers, agent: choice.agent, dir: accountConfigDir(accounts, agentAvailability, providers, choice.agent, choice.account) })
        : changingSharing && chosenEntry
          ? t("accountChoice.sharingChange.description", { name: isolate(chosenEntry.name) })
          : undefined,
    /** With `allowSignedOut`, the name of the chosen account when it was last read as not logged in and nothing else
     * keeps it from running a session: the session opens all the same, and the field warns of it. */
    signInWarning: allowSignedOut && signedOut && !disabled && !changingSharing && chosenEntry ? chosenEntry.name : undefined,
    overrides,
    agentOptions: agentIconPickerOptions(t, agentAvailability, addedAgents, providers, choice.agent).filter((option) => option.value !== exclude && groups.some((group) => group.agent === option.value && group.entries.some((entry) => !entry.disabled))),
    setPickedAgent,
    pickAccount,
    /** Whether the chosen agent's account was picked, or is the preset's, and is still one of the agent's, rather than
     * the one a new session would open on. */
    accountPicked: (groups.find((group) => group.agent === choice.agent)?.entries ?? []).some((entry) => entry.account === pickedAccounts[choice.agent]),
    /** The account half of the joined agent and account field, shown even for one account: every agent
     * has its default account. */
    account: {
      label: t("dialog.agentSettings.account", { agent: isolate(providerLabel(t, providers, choice.agent)) }),
      options: accountEntries.map((entry) => accountOption(t, providers, entry, now, blocked, allowSignedOut)),
      value: choiceKey(choice),
      onChange: (key: string) => {
        const entry = findEntry(groups, key);
        if (entry) pickAccount(entry.agent, entry.account);
      },
    },
    /** The props `LaunchSettingsFields` takes from the choice. */
    launch: {
      agent: choice.agent,
      account: choice.account,
      model,
      effort,
      compatibility: {
        value: overrides?.compatibility ?? {},
        onChange: (compatibility: CompatibilityChanges) => setLaunchSettings((current) => ({ ...current, [choice.agent]: { ...current[choice.agent], compatibility } })),
        inherit: inherited.compatibility,
        followLabel: isProjectSession ? "dialog.agentSettings.sameAsProject" as const : "dialog.agentSettings.sameAsWorkspace" as const,
      },
      onModelChange: changeLaunchSetting("model"),
      onEffortChange: changeLaunchSetting("effort"),
    },
  };
}
