// What the fixture daemon answers exporting and importing configuration with. An export is built
// from the scenario's own state, as the daemon builds one from what it stores, so the document a
// scenario saves is the one its workspaces and projects would export. An inspection and an import
// result are what the scenario says: they depend on the filesystem and on the clones the real
// daemon makes, which the gallery has none of, so a scenario that needs one gives it (and one that
// does not give it is refused rather than answered with a made-up one). What a result says of the
// request it answers is held to the request, so a scenario whose steps choose otherwise than its
// result assumes is refused rather than shown as if the choice had gone the way the result says.
import type {
  Account,
  AccountName,
  Agent,
  ConfigurationDocument,
  DocumentAccounts,
  DocumentWorkspace,
  DocumentProject,
  ProjectAccountRef,
  DocumentSettings,
  Event,
  ImportItem,
  PerAgent,
  Project,
  ProjectAccount,
  ClientRequestBody,
  Settings,
  SettingsSection,
} from "../protocol";
import type { ImportProgressEvent, State } from "../store";
import type { Inspection } from "../configuration/importPlan";
import { SETTINGS_SECTIONS } from "../configuration/settingsSections";
import { refuseUnfillable } from "./banner";
import type { FixtureError } from "./sampleFiles";
import type { ConfigurationFixture, ImportProgressFixture } from "./fixture";
import { exportedProviderSettings } from "./builders";

/** The last segment of `path`, or an empty string where it has none (the filesystem root). */
const directoryName = (path: string): string => path.split("/").filter(Boolean).at(-1) ?? "";

/** Whether a remote can be cloned from on another machine: a URL of a network scheme, or the
 * `host:path` form, and not a local path or a `file://` URL. */
const isClonableRemote = (url: string): boolean =>
  /^(https?|ssh|git|git\+ssh|ssh\+git):\/\/\S/i.test(url) || /^[^\s/:]+:(?![:/]{1,2})\S/.test(url);

type ExportRequest = Extract<ClientRequestBody, { type: "export_configuration" }>;
type ImportRequest = Extract<ClientRequestBody, { type: "import_configuration" }>;
type ImportResult = Omit<Extract<Event, { type: "configuration_imported" }>, "type">;

/** The regions an export holds, settled as the daemon settles them: `workspaces` absent is `one` when a workspace is named
 * and `all` otherwise, the settings sections are every one exactly when every workspace is unless said, and the accounts
 * only when asked. */
function exportedRegions(request: ExportRequest): { workspaces: NonNullable<ExportRequest["workspaces"]>; settings: readonly SettingsSection[]; accounts: boolean } {
  const workspaces = request.workspaces ?? (request.workspace !== undefined ? "one" : "all");
  return { workspaces, settings: request.settings_sections ?? (workspaces === "all" ? SETTINGS_SECTIONS : []), accounts: request.include_accounts ?? false };
}

/** Why the daemon refuses an export request, before it reads anything: nothing selected, `one` with no workspace named, a
 * workspace it does not have, or (for the one workspace) a `projects` id that is none of that workspace's projects, which is
 * `unknown_project` naming the first such id. `undefined` for one it answers. */
export function exportRefusal(state: State, request: ExportRequest): FixtureError | undefined {
  const { workspaces, settings, accounts } = exportedRegions(request);
  if (workspaces === "none" && settings.length === 0 && !accounts) return { code: "export_empty", params: {}, message: "nothing is selected to export" };
  if (workspaces !== "one") return undefined;
  if (request.workspace === undefined) return { code: "field_required", params: { field: "workspace" }, message: "workspace is required" };
  if (!state.workspaces.has(request.workspace)) return { code: "unknown_workspace", params: { workspace: request.workspace }, message: `unknown workspace ${request.workspace}` };
  const unknown = request.projects?.find((id) => state.projects.get(id)?.workspace_id !== request.workspace);
  if (unknown !== undefined) return { code: "unknown_project", params: { project: unknown }, message: `unknown project ${unknown}` };
  return undefined;
}

/** An account's directory as a document writes it: `~/<relative>` under the host's home directory (`~` for the directory
 * itself), so no user name leaks; elsewhere the full path. The export's paths choice does not touch it: an account cannot
 * exist without its directory. */
function documentDirectory(directory: string, home: string | null): string {
  if (home !== null && directory === home) return "~";
  if (home !== null && directory.startsWith(`${home}/`)) return `~/${directory.slice(home.length + 1)}`;
  return directory;
}

/** The accounts region: the added agents and, for each added agent and each other agent with an account of its own, a
 * named default account or a turned-off one, the default account's name, disabled flag and place in the display order
 * (the accounts before it) and the accounts the user owns in that order (the saved order, then those added since); then
 * the settings of the Agent accounts section with the user's explicit provider setting `choices` of those that are
 * exported. Never an id, a credential, the default account's directory or whether an account shares the default
 * configuration. */
function exportedAccounts(state: State, choices: Settings["provider_settings"]): DocumentAccounts {
  const { settings } = state;
  const agents: DocumentAccounts["agents"] = [];
  for (const agent of ["claude", "codex", "grok"] as const) {
    const owned = settings.accounts.filter((account) => account.agent === agent);
    const name = settings.default_account_names?.[agent];
    const defaultDisabled = settings.disabled_default_accounts.includes(agent);
    // An added agent is listed with nothing else to carry too, so an import can turn on a default account this machine
    // disabled; a list not yet decided (`null`) counts every agent as added.
    const added = settings.added_agents === null || settings.added_agents.includes(agent);
    if (!added && owned.length === 0 && !name && !defaultDisabled) continue;
    const byId = new Map<string | null, Account | null>([[null, null], ...owned.map((account): [string, Account] => [account.id, account])]);
    const display: (Account | null)[] = [];
    for (const id of [...(settings.account_order?.[agent] ?? []), null, ...owned.map((account) => account.id)]) {
      if (!byId.has(id)) continue;
      display.push(byId.get(id)!);
      byId.delete(id);
    }
    agents.push({
      agent,
      default_account: { name: name ?? null, position: display.indexOf(null), disabled: defaultDisabled },
      accounts: display.flatMap((account) =>
        account
          ? [{ name: account.name, directory: documentDirectory(account.config_dir, state.homeDir), disabled: account.disabled }]
          : [],
      ),
    });
  }
  return {
    ...(settings.added_agents !== null && { added_agents: settings.added_agents }),
    agents,
    agent_settings: {
      auto_select_account: settings.auto_select_account,
      auto_switch_on_usage_limit: settings.auto_switch_on_usage_limit,
      auto_start_quota_windows: settings.auto_start_quota_windows,
      agent_tags: { ...settings.agent_tags },
      provider_settings: exportedProviderSettings(choices, state.providers),
    },
  };
}

/** One per-agent group with `map` applied to each agent's value. */
function mappedAgents<T, U>(group: PerAgent<T>, map: (value: T, agent: Agent) => U): PerAgent<U> {
  return Object.fromEntries((["claude", "codex", "grok"] as const).map((agent) => [agent, map(group[agent], agent)])) as PerAgent<U>;
}

/** The settings region of an export: the keys the daemon holds of the Settings `sections` chosen. */
function exportedSettings(state: State, sections: readonly SettingsSection[]): DocumentSettings {
  const { settings } = state;
  const has = (section: SettingsSection) => sections.includes(section);
  return {
    ...(has("general") && {
      ...(settings.interface_language !== null && { interface_language: settings.interface_language }),
      resume_sessions_on_start: settings.resume_sessions_on_start,
      keep_awake: settings.keep_awake,
      keep_awake_when: settings.keep_awake_when,
      auto_close_idle_shell_terminals: settings.auto_close_idle_shell_terminals,
    }),
    ...(has("git") && {
      default_clone_dir: documentDirectory(settings.default_clone_dir, state.homeDir),
      auto_pull_repositories: settings.auto_pull_repositories,
      git_workflow: settings.git_workflow,
    }),
    ...(has("agent_behavior") && {
      auto_approve_session_requests: settings.auto_approve_session_requests,
      auto_approve_resume_requests: settings.auto_approve_resume_requests,
      auto_approve_branch_claims: settings.auto_approve_branch_claims,
      auto_approve_extension_changes: settings.auto_approve_extension_changes,
      auto_approve_account_switches: settings.auto_approve_account_switches,
      auto_approve_handoffs: settings.auto_approve_handoffs,
      auto_approve_scheduled_task_changes: settings.auto_approve_scheduled_task_changes,
      ask_questions_as_choices: settings.ask_questions_as_choices,
      keep_sessions_in_own_project: settings.keep_sessions_in_own_project,
    }),
    ...(has("cleanup") && { auto_delete_unresumable_archives: settings.auto_delete_unresumable_archives }),
  };
}

/** The document `export_configuration` answers: the regions the request chooses (see `exportedRegions`): the workspace
 * named or every workspace or none, the settings of the sections chosen, the accounts; workspaces by creation time and a workspace's
 * projects by name, with no id and no workspace working directory in it, and an account carried by its name alone.
 * Of the one workspace a request names, `projects` (when present) keeps only the projects with the ids it lists, none
 * for an empty list; the other regions ignore it. Without `include_paths` a project's path is only its last segment and a project's remote is kept only where it can
 * be cloned from; an account directory is written whatever it says. Without the accounts region no account is named:
 * every workspace's reference is `null` and a project's reference to an account is `inherit`. A document with the
 * accounts carries the user's explicit provider setting `choices` of the settings that are exported (not the values
 * in effect, which `state.settings` holds), `{}` when the user chose for none. The settings region holds the keys the
 * daemon holds of the sections chosen: for General the language it holds when a window has reported one, for Git the
 * default clone directory, written like an account directory; the client adds the keys only it holds. */
export function exportedDocument(
  state: State,
  request: Omit<ExportRequest, "type"> = {},
  choices: Settings["provider_settings"] = {},
): ConfigurationDocument {
  const regions = exportedRegions({ type: "export_configuration", ...request });
  const includePaths = request.include_paths ?? true;
  // Without the accounts region the document names no account: a workspace's reference is the default account and a
  // project's `account` reference is `inherit` (its `default` is kept, since it names none).
  const accountName = (agent: Agent, id: string | null | undefined): AccountName | null => {
    if (!regions.accounts) return null;
    const account = state.settings.accounts.find((candidate) => candidate.id === id && candidate.agent === agent);
    return account ? { name: account.name } : null;
  };
  const projectAccount = (agent: Agent, reference: ProjectAccount): ProjectAccountRef => {
    if (reference.kind !== "account") return reference;
    const account = accountName(agent, reference.id);
    return account ? { kind: "account", ...account } : { kind: "inherit" };
  };
  const documentProject = (project: Project): DocumentProject => ({
    name: project.name,
    path: includePaths ? project.path : directoryName(project.path),
    source: project.source,
    remote_url: includePaths || (project.remote_url && isClonableRemote(project.remote_url)) ? project.remote_url : null,
    default_agent: project.default_agent,
    pinned: project.pinned,
    tags: project.tags,
    description: project.description,
    accounts: mappedAgents(project.accounts, (account, agent) => projectAccount(agent, account)),
    launch: project.launch,
    git_workflow: project.git_workflow,
  });
  const workspaces = Array.from(state.workspaces.values())
    .filter((workspace) => regions.workspaces === "all" || (regions.workspaces === "one" && workspace.id === request.workspace))
    .sort((a, b) => a.created_at - b.created_at || (a.id < b.id ? -1 : 1))
    .map(
      (workspace): DocumentWorkspace => ({
        name: workspace.name,
        icon: workspace.icon,
        default_agent: workspace.default_agent,
        project_session_agent: workspace.project_session_agent ?? null,
        accounts: mappedAgents(workspace.accounts, (id, agent) => accountName(agent, id)),
        launch: workspace.launch,
        project_session_launch: workspace.project_session_launch,
        hub_session_prompt: workspace.hub_session_prompt,
        // The fixture export leaves memory out: no scenario reads the memory of an exported document.
        memories: [],
        projects: Array.from(state.projects.values())
          .filter((project) => project.workspace_id === workspace.id && (regions.workspaces !== "one" || !request.projects || request.projects.includes(project.id)))
          .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.id < b.id ? -1 : 1))
          .map(documentProject),
      }),
    );
  return {
    format: "octoboard-configuration",
    version: 6,
    exported_by: null,
    settings: regions.settings.length > 0 ? exportedSettings(state, regions.settings) : null,
    ...(regions.accounts && { accounts: exportedAccounts(state, choices) }),
    workspaces,
  };
}

/** What an import's result says that its request did not ask for, or the other way about: a project left out that was
 * given a resolution, one placed or tried that was given none, workspaces reported though none were to be created, a
 * created one placed another way than the one asked for, an account left out that was not given the resolution to
 * leave it out (or the other way about), accounts or connectors reported without being asked for or asked for and not reported,
 * settings reported without any section being asked for or asked for and not reported, and a default clone directory
 * reported written without the Git section or against the request keeping this machine's own. A workspace that could not
 * be created is not looked into, since its projects are all not tried whatever was asked. `undefined` where the two
 * agree. */
export function importDisagreement(request: ImportRequest, result: ImportResult): string | undefined {
  // Without `apply_workspaces` the daemon creates no workspace or project and reads no resolution.
  if (request.apply_workspaces === false && result.workspaces.length > 0) return "the result reports workspaces, but the request asked for none to be created";
  const asked = new Map((request.apply_workspaces === false ? [] : (request.resolutions ?? [])).map((r) => [`${r.workspace}:${r.project}`, r.choice.kind]));
  for (const [c, workspace] of result.workspaces.entries()) {
    // A workspace that could not be created has all its projects not tried, whatever was asked of
    // them.
    if (workspace.status === "failed") continue;
    for (const [p, project] of workspace.projects.entries()) {
      const choice = asked.get(`${c}:${p}`);
      if (project.status === "left_out") {
        if (choice !== undefined) return `${project.name} is reported left out, but the request resolves it as ${choice}`;
      } else if (choice === undefined) {
        return `${project.name} is reported ${project.status}, but the request resolves nothing for it`;
      } else if (project.status === "created" && project.via !== choice) {
        return `${project.name} is reported placed as ${project.via}, but the request resolves it as ${choice}`;
      }
    }
  }
  const reportsAccounts = result.accounts != null;
  if (reportsAccounts !== (request.apply_accounts === true)) {
    return reportsAccounts
      ? "the result reports accounts, but the request did not ask for them"
      : "the request asked for the accounts, but the result reports none";
  }
  const leftOut = new Set((request.account_resolutions ?? []).filter((r) => r.leave_out === true).map((r) => `${r.agent}:${r.account}`));
  for (const agent of result.accounts?.agents ?? []) {
    for (const [a, account] of agent.accounts.entries()) {
      const left = leftOut.has(`${agent.agent}:${a}`);
      if (account.status === "left_out" && !left) return `${account.name} is reported left out, but the request does not leave it out`;
      if (account.status !== "left_out" && left) return `${account.name} is reported ${account.status}, but the request leaves it out`;
    }
  }
  const reportsConnectors = result.connectors != null;
  if (reportsConnectors !== (request.apply_connectors === true)) {
    return reportsConnectors
      ? "the result reports connectors, but the request did not ask for them"
      : "the request asked for the connectors, but the result reports none";
  }
  const reportsSettings = result.settings_applied != null || result.settings_error != null;
  const asksSettings = (request.apply_settings ?? []).length > 0;
  if (reportsSettings !== asksSettings) {
    return reportsSettings
      ? "the result reports settings, but the request did not ask for any section"
      : "the request asked for settings sections, but the result reports none";
  }
  // The directory is written with the Git section, and only where the request does not keep this machine's own.
  const keepsOwnDir = !(request.apply_settings ?? []).includes("git") || request.apply_clone_dir === false;
  if (keepsOwnDir && result.clone_dir_applied != null) {
    return "the result reports the default clone directory written, but the request did not ask for it to be applied";
  }
  if (request.apply_clone_dir === false && result.settings_applied?.default_clone_dir != null) {
    return "the result reports the default clone directory among the settings applied, but the request keeps this machine's own";
  }
  const appliedDir = result.settings_applied?.default_clone_dir;
  if (appliedDir != null && appliedDir !== result.clone_dir_applied) {
    return "the result reports the default clone directory among the settings applied, but not as the one written";
  }
  return undefined;
}

/** Whether the document's accounts have something for `agent`, as the daemon settles it: an agent entry, a place among
 * the agents to add, or provider settings or tags of its own. */
function carriesAgent(accounts: NonNullable<Inspection["accounts"]>, agent: Agent): boolean {
  return (
    accounts.agents_to_add.includes(agent) ||
    accounts.agents.some((entry) => entry.agent === agent) ||
    (accounts.agent_settings !== null && (agent in accounts.agent_settings.provider_settings || agent in accounts.agent_settings.agent_tags))
  );
}

/** Why the daemon refuses an import that lists an agent the document carries nothing for (`import_agent_missing`, which
 * names the agent by its product name), before it does anything; `undefined` for one it answers. */
export function importAgentRefusal(state: State, request: ImportRequest, inspection: Omit<Inspection, "type">): FixtureError | undefined {
  if (request.apply_accounts !== true || !request.apply_agents || !inspection.accounts) return undefined;
  const accounts = inspection.accounts;
  const missing = request.apply_agents.find((agent) => !carriesAgent(accounts, agent));
  if (missing === undefined) return undefined;
  const label = state.providers.find((provider) => provider.id === missing)?.label ?? missing;
  return { code: "import_agent_missing", params: { agent: label }, message: `the document carries nothing for the ${label} agent to apply` };
}

/** The result as the daemon reports it when the accounts' part is limited to `agents`: the accounts, the agents added
 * and the provider settings and tags applied hold only those agents, and the three switches stay whole. */
function resultOfAgents(result: ImportResult, agents: readonly Agent[]): ImportResult {
  const accounts = result.accounts;
  if (!accounts) return result;
  const applied = accounts.agent_settings_applied;
  const only = <T>(group: Partial<Record<Agent, T>>): Partial<Record<Agent, T>> => Object.fromEntries(Object.entries(group).filter(([agent]) => agents.includes(agent as Agent)));
  return {
    ...result,
    accounts: {
      ...accounts,
      agents_added: accounts.agents_added.filter((agent) => agents.includes(agent)),
      agents: accounts.agents.filter(({ agent }) => agents.includes(agent)),
      agent_settings_applied: applied && { ...applied, agent_tags: only(applied.agent_tags), provider_settings: only(applied.provider_settings) },
    },
  };
}

/** The items an `import_configuration` request makes the daemon handle, in the order it announces and handles them:
 * the document's default clone directory (when the Git section is asked for, the document has a usable one and the
 * request does not keep this machine's own), the accounts (when asked for) of the agents `apply_agents` lists (every
 * agent when absent) other than those left out, an account that exists already included whatever was chosen for it,
 * since it is used as it is and the choice is never read,
 * the Agent accounts settings (when the accounts are asked for and the document carries them), then each workspace
 * with the projects that have a resolution (unless the request asks for no workspaces), then every connector of the
 * document (when they are asked for), then the settings (when any section is asked for). */
export function handledImportItems(request: ImportRequest, inspection: Omit<Inspection, "type">): ImportItem[] {
  const items: ImportItem[] = [];
  if ((request.apply_settings ?? []).includes("git") && request.apply_clone_dir !== false && inspection.settings?.default_clone_dir) items.push({ kind: "clone_dir" });
  if (request.apply_accounts === true) {
    const leftOut = new Set((request.account_resolutions ?? []).filter((r) => r.leave_out === true).map((r) => `${r.agent}:${r.account}`));
    for (const { agent, accounts } of inspection.accounts?.agents ?? []) {
      if (request.apply_agents && !request.apply_agents.includes(agent)) continue;
      accounts.forEach((entry, account) => {
        if (entry.status === "existing" || !leftOut.has(`${agent}:${account}`)) items.push({ kind: "account", agent, account });
      });
    }
    if (inspection.accounts?.agent_settings) items.push({ kind: "agent_settings" });
  }
  if (request.apply_workspaces !== false) {
    const resolved = new Set((request.resolutions ?? []).map((r) => `${r.workspace}:${r.project}`));
    inspection.workspaces.forEach((workspace, c) => {
      items.push({ kind: "workspace", workspace: c });
      workspace.projects.forEach((_, p) => {
        if (resolved.has(`${c}:${p}`)) items.push({ kind: "project", workspace: c, project: p });
      });
    });
  }
  if (request.apply_connectors === true) inspection.connectors?.forEach((_, connector) => items.push({ kind: "connector", connector }));
  if ((request.apply_settings ?? []).length > 0) items.push({ kind: "settings" });
  return items;
}

const sameItem = (a: ImportItem, b: ImportItem): boolean => JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());
const describeItem = (item: ImportItem): string => Object.values(item).join(" ");

/** What a progress list says that the daemon's work cannot have produced, or `undefined` where it can. The daemon handles
 * the items in the order `handled` has them, one at a time, so once an item still waits every later one waits too; a
 * workspace is `done` as soon as it is created, its projects following for themselves, or `failed` with every project it
 * announced `not_attempted`, so a project that has left `waiting` (and is not `not_attempted`) has a `done` workspace;
 * only a project that is cloned is `cloning`; and an item that is not handled has no report. */
export function importProgressDisagreement(handled: ImportItem[], progress: ImportProgressFixture[]): string | undefined {
  const reports = new Map<number, ImportProgressFixture>();
  for (const report of progress) {
    const at = handled.findIndex((item) => sameItem(item, report.item));
    if (at < 0) return `${describeItem(report.item)} is reported, but the import does not handle it`;
    if (reports.has(at)) return `${describeItem(report.item)} is reported twice`;
    reports.set(at, report);
  }
  const stateOf = (at: number) => reports.get(at)?.state ?? "waiting";
  let waiting = false;
  for (const [at, item] of handled.entries()) {
    const state = stateOf(at);
    if (waiting && state !== "waiting") return `${describeItem(item)} is ${state} after an item that still waits`;
    if (state === "waiting") waiting = true;
    if ((state === "cloning" || state === "not_attempted") && item.kind !== "project") return `${describeItem(item)} cannot be ${state}`;
    if (item.kind !== "project") continue;
    const workspaceAt = handled.findIndex((other) => other.kind === "workspace" && other.workspace === item.workspace);
    const workspaceState = stateOf(workspaceAt);
    if ((state === "not_attempted") !== (workspaceState === "failed") && state !== "waiting") return `${describeItem(item)} is ${state} but its workspace is ${workspaceState}`;
    if (workspaceState === "failed" && state === "waiting") return `${describeItem(item)} still waits though its workspace failed`;
    if (state !== "waiting" && state !== "not_attempted" && workspaceState !== "done") return `${describeItem(item)} is ${state} but its workspace is ${workspaceState}`;
  }
  return undefined;
}

/** The settings only a client holds, which the daemon does not apply but hands back in what it applied, each with the
 * section it belongs to. */
const PASSED_THROUGH = {
  keyboard_shortcuts: "keyboard_shortcuts",
  appearance: "appearance",
  accent_color: "appearance",
  markdown_style: "appearance",
  terminal_font_size: "appearance",
  terminal_scroll_speed: "appearance",
  session_order: "general",
  run_in_background: "general",
  show_menu_bar_icon: "general",
  session_composer: "general",
  composer_send_key: "general",
} as const satisfies Partial<Record<keyof DocumentSettings, SettingsSection>>;

/** The result with the document's client-held settings (see `PASSED_THROUGH`) of the sections asked for echoed in
 * `settings_applied`, as the daemon does when it applied the settings: it does not apply them itself, so it hands them
 * back as they came, for the client to apply. A document without them, or a result that reports no settings applied
 * (none asked for, or a `settings_error`), echoes nothing. */
export function withClientValuesEcho(
  request: ImportRequest,
  result: ImportResult,
): ImportResult {
  const carried = (request.document as { settings?: Record<string, unknown> | null } | null)?.settings;
  if (!result.settings_applied || !carried) return result;
  const asked = request.apply_settings ?? [];
  const echoed = (Object.keys(PASSED_THROUGH) as (keyof typeof PASSED_THROUGH)[]).flatMap((field) =>
    asked.includes(PASSED_THROUGH[field]) && carried[field] !== undefined && carried[field] !== null ? [[field, carried[field]] as const] : [],
  );
  if (echoed.length === 0) return result;
  return { ...result, settings_applied: { ...result.settings_applied, ...(Object.fromEntries(echoed) as Pick<DocumentSettings, keyof typeof PASSED_THROUGH>) } };
}

/** The reply to a configuration request, or `undefined` for a request that is not one. `fail`
 * throws a daemon error as the fixture daemon words it. */
export function createConfigurationReplies(
  fixture: ConfigurationFixture | undefined,
  getState: () => State,
  fail: (error: FixtureError) => never,
  providerSettingChoices: () => Settings["provider_settings"],
  reportProgress: (event: ImportProgressEvent) => void,
  holdLanguage: (tag: string) => void,
): (body: ClientRequestBody) => Event | Promise<Event> | undefined {
  let inspectedOnce = false;
  return (body) => {
    switch (body.type) {
      case "export_configuration": {
        const refusal = exportRefusal(getState(), body);
        if (refusal) return fail(refusal);
        return { type: "configuration_exported", id: null, document: exportedDocument(getState(), body, providerSettingChoices()) };
      }
      case "inspect_configuration": {
        if (inspectedOnce && fixture?.reinspection) return fail(fixture.reinspection);
        const inspection = fixture?.inspection;
        if (inspection === undefined) return refuseUnfillable("the scenario gives no inspection to answer inspect_configuration with");
        if ("code" in inspection) return fail(inspection);
        inspectedOnce = true;
        return { type: "configuration_inspected", ...inspection };
      }
      case "import_configuration": {
        const imported = fixture?.imported;
        if (imported === undefined) return refuseUnfillable("the scenario gives no result to answer import_configuration with");
        const inspected = fixture?.inspection;
        if (inspected !== undefined && !("code" in inspected)) {
          const refusal = importAgentRefusal(getState(), body, inspected);
          if (refusal) return fail(refusal);
        }
        if (fixture?.progress) {
          const inspection = fixture.inspection;
          if (inspection === undefined || "code" in inspection) return refuseUnfillable("the scenario gives progress for an import but no inspection to say what it handles");
          if (!body.import_id) return refuseUnfillable("the scenario gives progress for an import, but the request carries no import_id to name it by");
          const handled = handledImportItems(body, inspection);
          const disagreement = importProgressDisagreement(handled, fixture.progress);
          if (disagreement !== undefined) return refuseUnfillable(`the scenario's import progress does not follow from its steps: ${disagreement}`);
          // Every item is announced waiting first; then each reports where it stands, in the order they are handled.
          for (const item of handled) reportProgress({ type: "configuration_import_progress", import_id: body.import_id, item, state: "waiting" });
          for (const item of handled) {
            const report = fixture.progress.find((candidate) => sameItem(candidate.item, item));
            if (report) reportProgress({ type: "configuration_import_progress", import_id: body.import_id, ...report });
          }
        }
        if (imported === "pending") return new Promise<Event>(() => {});
        if ("code" in imported) return fail(imported);
        // Only the agents `apply_agents` lists are applied, so the result the scenario gives holds only those.
        const result = body.apply_accounts === true && body.apply_agents ? resultOfAgents(imported, body.apply_agents) : imported;
        const disagreement = importDisagreement(body, result);
        if (disagreement !== undefined) return refuseUnfillable(`the scenario's import result does not follow from its steps: ${disagreement}`);
        // The daemon applies the language the result says it applied, which every window then follows.
        const language = result.settings_applied?.interface_language;
        if (language) holdLanguage(language);
        return { type: "configuration_imported", ...withClientValuesEcho(body, result) };
      }
      default:
        return undefined;
    }
  };
}
