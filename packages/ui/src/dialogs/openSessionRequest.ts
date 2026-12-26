import type { LaunchOverrides } from "../agents/agentLaunchSettings";
import { choiceGroups, type AccountChoice } from "../accounts/choiceEntries";
import { settledInitialChoice } from "../accounts/openingChoice";
import { defaultSessionAgent, isAgentAdded, isAgentUnavailable } from "../agents/agents";
import { providerLabel } from "../agents/providers";
import type { Translate } from "../i18n/catalog";
import { isolate } from "../i18n/isolate";
import type { AccountQuota, AccountSharing, Agent, AgentAvailability, Workspace, Project, ClientRequestBody, ProviderInfo, Settings } from "../protocol";
import type { NewSessionBinding, NewSessionRequest } from "./dialogRequest";

export type OpenSessionRequest = Extract<ClientRequestBody, { type: "open_session" }>;

/** The `open_session` request for what the session dialog settled: `choice` is its agent and
 * account, `ownerId` the hub session the session reports to, `overrides` the model and effort
 * the user changed (absent, they follow the parent). */
export function openSessionRequest(t: Translate, { workspace: parentWorkspace, project, ownerId, resumeId, choice, title, overrides, appearance }: {
  workspace: Workspace;
  project?: Project;
  ownerId?: string;
  resumeId?: string;
  choice: AccountChoice;
  title?: string;
  overrides?: LaunchOverrides;
  /** The window's resolved appearance, sent as `terminal_appearance`. */
  appearance: "light" | "dark";
}): OpenSessionRequest {
  const defaultTitle = t("session.defaultName", { name: project?.name ?? parentWorkspace.name });
  return {
    type: "open_session",
    workspace_id: parentWorkspace.id,
    ...(project ? { project_id: project.id, bound_to: ownerId } : {}),
    ...(resumeId !== undefined ? { resume_agent_session_id: resumeId } : {}),
    agent: choice.agent,
    account: choice.account,
    title: title?.trim() || defaultTitle,
    default_title: defaultTitle,
    terminal_appearance: appearance,
    ...overrides,
  };
}

/** What a session-creating control reads from the store to settle the choice a session opens on. */
export interface QuickCreateState {
  settings: Pick<Settings, "accounts" | "added_agents" | "auto_select_account" | "disabled_default_accounts" | "account_order">;
  agentAvailability: Map<Agent, AgentAvailability>;
  providers: readonly ProviderInfo[];
  accountQuotas: AccountQuota[];
  accountSharing?: Map<string, AccountSharing>;
}

/** The agent and account the session dialog opens on (`settledInitialChoice`) for a session in `parentWorkspace`
 * and `project`, with the window that still keeps the account from running a session. When
 * `auto_select_account` is on, weekly quota ranks the agent's accounts. */
function settledQuickChoice(parentWorkspace: Workspace, project: Project | undefined, state: QuickCreateState, now: number) {
  const { accounts, added_agents, auto_select_account } = state.settings;
  const groups = choiceGroups(accounts, state.agentAvailability, added_agents, state.providers, () => "", { quotas: state.accountQuotas, now }, state.accountSharing, state.settings.disabled_default_accounts, state.settings.account_order);
  return settledInitialChoice(
    parentWorkspace,
    project,
    accounts,
    state.agentAvailability,
    added_agents,
    state.providers,
    groups,
    auto_select_account ? { now } : undefined,
  );
}

/** Why creating with defaults has nothing to run on: the default agent's CLI is not installed, or it is not added,
 * or none of its accounts can open a session. */
export type QuickCreateRefusal =
  | { code: "agent_not_installed" | "agent_not_added"; agent: Agent }
  | { code: "quick_create_unavailable" };

/** What `refusal` says in short, under the "+" that cannot create and as its menu item's note. */
export function quickCreateRefusalNote(t: Translate, providers: readonly ProviderInfo[], refusal: QuickCreateRefusal): string {
  if (refusal.code === "quick_create_unavailable") return t("sidebar.project.openSessionQuickUnavailable");
  const key = refusal.code === "agent_not_installed" ? "sidebar.project.openSessionQuickNotInstalled" : "sidebar.project.openSessionQuickNotAdded";
  return t(key, { agent: isolate(providerLabel(t, providers, refusal.agent)) });
}

/** The choice a session with defaults opens on, or why there is none. It stays on the default agent, unlike the dialog,
 * which preselects another where the user can see it. An agent not known to be missing is not "not installed". A used-up
 * account does not refuse: a session may be opened on one all the same. */
function quickChoice(parentWorkspace: Workspace, project: Project | undefined, state: QuickCreateState, now: number): { choice: AccountChoice } | { refusal: QuickCreateRefusal } {
  const agent = defaultSessionAgent(parentWorkspace, project);
  if (isAgentUnavailable(state.agentAvailability, agent)) return { refusal: { code: "agent_not_installed", agent } };
  if (!isAgentAdded(state.settings.added_agents, agent)) return { refusal: { code: "agent_not_added", agent } };
  const { choice, changingSharing, signedOut, disabled } = settledQuickChoice(parentWorkspace, project, state, now);
  return changingSharing || signedOut || disabled ? { refusal: { code: "quick_create_unavailable" } } : { choice };
}

/** Why creating with defaults for `target` has nothing to run on (`quickChoice`), if so. The dialog still opens, as the
 * user can pick another agent there. */
export function quickCreateRefusal(target: NewSessionRequest, state: QuickCreateState, now: number): QuickCreateRefusal | undefined {
  const settled = quickChoice(target.workspace, target.kind === "new-session" ? target.project : undefined, state, now);
  return "refusal" in settled ? settled.refusal : undefined;
}

/** The request the untouched session dialog would send, including its localized name and any fixed owner.
 * With nothing to run on (`quickChoice`), no request is sent. */
export function defaultOpenSessionRequest(
  t: Translate,
  parentWorkspace: Workspace,
  project: Project | undefined,
  binding: NewSessionBinding,
  state: QuickCreateState,
  now: number,
  appearance: "light" | "dark",
): { request: OpenSessionRequest } | { refusal: QuickCreateRefusal } {
  const settled = quickChoice(parentWorkspace, project, state, now);
  if ("refusal" in settled) return settled;
  const { choice } = settled;
  return {
    request: openSessionRequest(t, {
      workspace: parentWorkspace,
      project,
      ownerId: binding.kind === "bound" ? binding.to.id : undefined,
      choice,
      appearance,
    }),
  };
}
