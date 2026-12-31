import { DEFAULT_SETTINGS } from "../store/defaultSettings";
import { FOLLOWING_GIT_WORKFLOW, GIT_WORKFLOW_ITEM_KEYS } from "../git/gitWorkflow";
import type { PlainMessageKey, Translate } from "../i18n/catalog";
import { PROTOCOL_GENERATION, type Account, type AccountQuota, type Component, type AccountSharing, type Agent, type AgentCliStatus, type AgentCliUpdate, type AttachmentLimits, type Workspace, type DaemonUpdateStatus, type DocumentAgentSettings, type FileContent, type Launch, type GitStatus, type HeldMessage, type Host, type HostInfo, type InspectedAgentSettings, type Page, type PageContent, type PerAgent, type ProcessTree, type Project, type ProviderInfo, type QueuedMessage, type QuestionSet, type Received, type RemoteAccess, type Session, type SessionBranchItem, type SessionBranchState, type SessionContext, type SessionStatus, type Settings, type ShellTerminal, type StandingNotice, type VisibleWhen } from "../protocol";
import { type MessageParams } from "../errors/codedError";
import type { SessionRequest, State, TrustPrompt } from "../store";
import { withShownWaits } from "../store/boxWaits";
import type { NotificationFixture } from "./fixture";
import { FIXTURE_AGENTS, FIXTURE_PROVIDERS, availabilityOf } from "./fixtureProviders";

const NOW = Date.now();

/** An instant `minutes` before the page loaded, in the milliseconds the protocol uses. */
export function minutesAgo(minutes: number): number {
  return NOW - minutes * 60_000;
}

/** An instant `minutes` after the page loaded: a reset time or deadline that is still ahead. */
export function minutesFromNow(minutes: number): number {
  return NOW + minutes * 60_000;
}

/** A text file's content as the daemon reads it. */
export const text = (body: string): FileContent => ({ size: new TextEncoder().encode(body).length, kind: "text", media_type: null, text: body, data: null });

const LOCAL_HOST: Host = { id: "local", name: "This Mac", kind: "local", ssh_config: null };

const NO_LAUNCH: Launch = { model: null, effort: null, compatibility: {} };

/** One group per agent with the settings an extra names laid over the ones it has. */
function layered<T extends object>(base: PerAgent<T>, over: Partial<PerAgent<Partial<T>>> = {}): PerAgent<T> {
  return Object.fromEntries(FIXTURE_AGENTS.map((agent) => [agent, { ...base[agent], ...over[agent] }])) as PerAgent<T>;
}

/** Every path at version 1: what a record built here holds for a checked write to be based on. */
const versionsOf = (paths: string[]): Record<string, number> => Object.fromEntries(paths.map((path) => [path, 1]));
const forEachAgent = (paths: (agent: Agent) => string[]): string[] => FIXTURE_AGENTS.flatMap(paths);

/** The `versions` of a workspace, a project, an account and the settings a builder here gives: one for every path the
 * daemon versions. */
export const WORKSPACE_VERSIONS = versionsOf([
  "name", "default_agent", "project_session_agent", "icon", "hub_session_prompt",
  ...FIXTURE_PROVIDERS.flatMap(({ id, settings }) => settings.filter((setting) => setting.compatibility_with !== null).flatMap((setting) => [`launch.${id}.compatibility.${setting.id}`, `project_session_launch.${id}.compatibility.${setting.id}`])),
  ...forEachAgent((agent) => [`accounts.${agent}`, `launch.${agent}.model`, `launch.${agent}.effort`, `project_session_launch.${agent}.model`, `project_session_launch.${agent}.effort`]),
]);
export const PROJECT_VERSIONS = versionsOf([
  "name", "path", "default_agent", "pinned", "tags", "description",
  ...forEachAgent((agent) => [`accounts.${agent}`, `launch.${agent}.model`, `launch.${agent}.effort`]),
  ...GIT_WORKFLOW_ITEM_KEYS.map((item) => `git_workflow.${item}`),
  ...FIXTURE_PROVIDERS.flatMap(({ id, settings }) => settings.filter((setting) => setting.compatibility_with !== null).map((setting) => `launch.${id}.compatibility.${setting.id}`)),
]);
export const ACCOUNT_VERSIONS = versionsOf(["name", "config_dir", "disabled", "share_default_config"]);
export const SETTINGS_VERSIONS = versionsOf([
  "auto_close_idle_shell_terminals", "auto_pull_repositories", "auto_delete_unresumable_archives", "auto_approve_session_requests",
  "auto_approve_resume_requests", "auto_approve_branch_claims", "auto_approve_extension_changes", "auto_approve_account_switches", "auto_approve_handoffs", "auto_approve_scheduled_task_changes", "ask_questions_as_choices",
  "keep_sessions_in_own_project",
  "memory_enabled",
  "interface_language", "keep_awake", "keep_awake_when", "auto_select_account", "auto_switch_on_usage_limit",
  "auto_start_quota_windows", "default_clone_dir", "resume_sessions_on_start", "daemon_update_check", "daemon_update_channel",
  "notify_session_waiting", "notify_scheduled_task_failed", "notify_scheduled_task_condition_not_met", "notify_scheduled_task_started",
  ...GIT_WORKFLOW_ITEM_KEYS.map((item) => `git_workflow.${item}`),
  ...forEachAgent((agent) => [`agent_tags.${agent}`]),
  ...FIXTURE_PROVIDERS.flatMap(({ id, settings }) => settings.map((setting) => `provider_settings.${id}.${setting.id}`)),
]);

/** What a test or scenario may set on a workspace: the per-agent settings may name only the agents (and launch fields) they set. */
export type WorkspaceExtra = Partial<Omit<Workspace, "accounts" | "launch" | "project_session_launch">> & {
  accounts?: Partial<PerAgent<string | null>>;
  launch?: Partial<PerAgent<Partial<Launch>>>;
  project_session_launch?: Partial<PerAgent<Partial<Launch>>>;
};

/** What a test or scenario may set on a project, likewise. */
export type ProjectExtra = Partial<Omit<Project, "accounts" | "launch">> & {
  accounts?: Partial<Project["accounts"]>;
  launch?: Partial<PerAgent<Partial<Launch>>>;
};

/** `base` with what `extra` sets laid over it: a per-agent group changes only the agents (and launch fields) it names. */
export function workspaceWith(base: Workspace, extra: WorkspaceExtra): Workspace {
  const { accounts, launch, project_session_launch, ...rest } = extra;
  return {
    ...base,
    ...rest,
    accounts: { ...base.accounts, ...accounts } as Workspace["accounts"],
    launch: layered(base.launch, launch),
    project_session_launch: layered(base.project_session_launch, project_session_launch),
  };
}

/** `base` with what `extra` sets laid over it, as `workspaceWith` does for a workspace. */
export function projectWith(base: Project, extra: ProjectExtra): Project {
  const { accounts, launch, ...rest } = extra;
  return {
    ...base,
    ...rest,
    accounts: { ...base.accounts, ...accounts } as Project["accounts"],
    launch: layered(base.launch, launch),
  };
}

/** An account of `agent` in `config_dir` that is not shared with the default configuration and not turned off; `extra`
 * sets what a scenario shows otherwise. */
export function accountOf(id: string, agent: Agent, name: string, config_dir: string, extra: Partial<Account> = {}): Account {
  return { id, agent, name, config_dir, share_default_config: false, share_default_config_incomplete: false, disabled: false, versions: ACCOUNT_VERSIONS, ...extra };
}

/** One agent's CLI as the daemon last checked it: installed through the CLI's own installer at 2.1.319, which is also the
 * latest version published, so up to date; `extra` sets what a scenario shows otherwise. */
export function agentCliStatusOf(agent: Agent, extra: Partial<AgentCliStatus> = {}): AgentCliStatus {
  return { agent, installed_version: "2.1.319", install_method: "native", latest_version: "2.1.319", latest_error: null, latest_detail: null, checked_at: minutesAgo(1), update: null, ...extra };
}

/** An update of an agent's CLI, running since a minute before the page loaded; `extra` ends it or says why it failed. */
export function agentCliUpdateOf(extra: Partial<AgentCliUpdate> = {}): AgentCliUpdate {
  return { state: "running", started_at: minutesAgo(1), finished_at: null, error: null, detail: null, ...extra };
}

/** The statuses a snapshot holds, keyed by agent as the store keeps them. */
export function agentCliStatusesOf(statuses: readonly AgentCliStatus[]): Map<Agent, AgentCliStatus> {
  return new Map<Agent, AgentCliStatus>(statuses.map((status) => [status.agent, status]));
}

/** `value` for every agent the fixture daemon serves, so a provider added to the registry has its entry in every
 * per-agent group a builder lays out. */
export function sameForEveryAgent<T>(value: T): PerAgent<T> {
  return Object.fromEntries(FIXTURE_AGENTS.map((agent) => [agent, value])) as PerAgent<T>;
}

export function workspaceOf(id: string, name: string, extra: WorkspaceExtra = {}): Workspace {
  return workspaceWith({
    id,
    name,
    workdir: `/Users/dev/octoboard/${id}`,
    default_agent: "claude",
    project_session_agent: null,
    accounts: sameForEveryAgent(null),
    launch: sameForEveryAgent(NO_LAUNCH),
    project_session_launch: sameForEveryAgent(NO_LAUNCH),
    icon: null,
    hub_session_prompt: null,
    created_at: minutesAgo(60 * 24 * 30),
    versions: WORKSPACE_VERSIONS,
  }, extra);
}

export function projectOf(id: string, workspaceId: string, name: string, extra: ProjectExtra = {}): Project {
  return projectWith({
    id,
    workspace_id: workspaceId,
    host_id: LOCAL_HOST.id,
    name,
    path: `/Users/dev/code/${name.toLowerCase().replaceAll(" ", "-")}`,
    default_agent: null,
    source: "local",
    remote_url: null,
    trust_consent: false,
    pinned: false,
    tags: [],
    description: null,
    accounts: sameForEveryAgent<Project["accounts"][Agent]>({ kind: "inherit" }),
    launch: sameForEveryAgent(NO_LAUNCH),
    git_workflow: FOLLOWING_GIT_WORKFLOW,
    versions: PROJECT_VERSIONS,
  }, extra);
}

/** A context size with its window and the share of it the daemon reports. */
export function contextOf(percent: number, window = 200_000): SessionContext {
  return { tokens: Math.round((window * percent) / 100), window, used_percent: percent };
}

/** How many sessions `sessionOf` has built. Sessions built with the same start would enter their status at the same
 * instant and fall to the order's id tie-break, so each is a millisecond after the one built before it, and they keep
 * the order they are built in. */
let sessionsBuilt = 0;

/** `session` taking `status` as the daemon stores it: stamped as having entered it now (`Session.status_changed_at`) when
 * it is a different one, and left as it was when the write brings the status it already has. `changes` are the other
 * fields the write sets. */
export function withStatus(session: Session, status: Session["status"], changes: Partial<Session> = {}): Session {
  return { ...session, ...changes, status, ...(status !== session.status && { status_changed_at: Date.now() }) };
}

export function sessionOf(
  id: string,
  workspaceId: string,
  projectId: string | undefined,
  title: string,
  // Open like the wire's, so a scenario can show a status a newer daemon sends that this client does not know.
  status: Received<SessionStatus>,
  extra: Partial<Session> = {},
): Session {
  const started_at = extra.started_at ?? minutesAgo(90);
  return {
    id,
    agent: "claude" satisfies Agent,
    agent_session_id: null,
    workspace_id: workspaceId,
    project_id: projectId ?? null,
    host_id: LOCAL_HOST.id,
    kind: projectId ? "project" : "hub",
    origin: projectId ? "user" : "session",
    title,
    status,
    has_conversation: true,
    compatibility: {},
    pinned: false,
    locked: false,
    send_mode: "now",
    started_at,
    // As the daemon records a new session: it entered its status when it started.
    status_changed_at: started_at + sessionsBuilt++,
    bound_to: null,
    colour: null,
    ordinal: null,
    account_id: null,
    config_dir: null,
    ended_at: status === "archived" ? minutesAgo(30) : null,
    ...extra,
    // A session with a parent it reports to is a worker; one without is a coordinator.
    role: extra.role ?? (extra.bound_to ? "worker" : "coordinator"),
  };
}

/** The home directory a workspace-level shell terminal starts in, in the fixture. */
export const WORKSPACE_SHELL_CWD = "/home/user";

/** A shell terminal of `project`, running and idle in the project's own directory, titled `title`
 * as the shell last set it. `created_at` follows `order`, so terminals are listed in the tab strip
 * in the order of `order`. */
export function shellTerminalOf(id: string, project: Project, title: string, order: number, extra: Partial<ShellTerminal> = {}): ShellTerminal {
  return {
    id,
    project_id: project.id,
    worktree: null,
    cwd: project.path,
    title,
    renamed: false,
    state: "running",
    busy: false,
    created_at: minutesAgo(60 - order),
    ...extra,
  };
}

/** A workspace-level shell terminal of `workspace`, the user-level terminal that starts in the daemon user's home
 * directory: it belongs to the workspace, not to a project, so it has `workspace_id` and no `project_id`. */
export function workspaceShellTerminalOf(id: string, workspace: Workspace, title: string, order: number, extra: Partial<ShellTerminal> = {}): ShellTerminal {
  return {
    id,
    project_id: null,
    workspace_id: workspace.id,
    worktree: null,
    cwd: WORKSPACE_SHELL_CWD,
    title,
    renamed: false,
    state: "running",
    busy: false,
    created_at: minutesAgo(60 - order),
    ...extra,
  };
}

/** A branch bound to `session` of `project` that git refuses to delete as it stands. */
export function branchItemOf(project: Project, session: Session, branch: string, state: SessionBranchState = "unmerged"): SessionBranchItem {
  return { kind: "branch", repository: `${project.path}/.git`, branch, path: null, project: project.id, session: session.id, state, uncommitted: false, detail: null };
}

/** A linked worktree of `project`'s repository at `path`, with `branch` checked out (`null` for a
 * detached `HEAD`), bound to `session` (`null` for one bound to none). `uncommitted` is whether it
 * has modified or untracked files, which a locked one can have as well. */
export function worktreeItemOf(
  project: Project,
  session: Session | null,
  branch: string | null,
  path: string,
  state: SessionBranchState = "uncommitted_changes",
  uncommitted: boolean = state === "uncommitted_changes",
): SessionBranchItem {
  return { kind: "worktree", repository: `${project.path}/.git`, branch, path, project: project.id, session: session?.id ?? null, state, uncommitted, detail: null };
}

/** A linked worktree of `project`'s repository at `path` that the removal of the project with its folder holds back:
 * whether it is or holds another project's folder could not be told, so it stays (`failed`, with that `cause`). */
export function unknownFolderWorktreeOf(project: Project, session: Session | null, branch: string | null, path: string): SessionBranchItem {
  return {
    ...worktreeItemOf(project, session, branch, path, "failed", false),
    detail: "whether it is or holds another project's folder could not be told",
    cause: "project_folder_unknown",
  };
}

/** A process tree the daemon follows for the launch of `session`: one process started `minutes` ago in `cwd`, with
 * no ports; `extra` sets what the view needs (its count, memory, ports, or a working directory that is unknown or
 * deleted). */
export function processTreeOf(
  id: string,
  session: Session,
  command: string,
  minutes: number,
  extra: Partial<Omit<ProcessTree, "id" | "session_id" | "command" | "started_at">> = {},
): ProcessTree & { session_id: string } {
  return { id, session_id: session.id, kept: false, keepable: true, command, cwd: "/Users/dev/code/website", cwd_missing: false, started_at: minutesAgo(minutes), process_count: 1, memory_bytes: 48_000_000, ports: [], ...extra };
}

/** A project process left behind in a removed directory of a project, which belongs to no session. */
export function leftoverOf(
  id: string,
  command: string,
  minutes: number,
  extra: Partial<Omit<ProcessTree, "id" | "session_id" | "command" | "started_at">> = {},
): Omit<ProcessTree, "session_id"> {
  return { id, kept: false, keepable: true, command, cwd: "/Users/dev/code/website/.worktrees/old-nav", cwd_missing: true, started_at: minutesAgo(minutes), process_count: 1, memory_bytes: 48_000_000, ports: [], ...extra };
}

/** A project process the user kept past the end of its session (or a failed account switch left): it belongs to no
 * session, and its directory is still there. */
export function keptOf(
  id: string,
  command: string,
  minutes: number,
  extra: Partial<Omit<ProcessTree, "id" | "session_id" | "command" | "started_at">> = {},
): Omit<ProcessTree, "session_id"> {
  return leftoverOf(id, command, minutes, { kept: true, cwd: "/Users/dev/code/website", cwd_missing: false, ...extra });
}

/** A page's content that is one Markdown block, for a test or a scenario that needs a page and not its components. */
export function markdownContent(text: string, title?: string): PageContent {
  return { ...(title === undefined ? {} : { title }), body: [{ type: "markdown", text }] };
}

/** A page pushed `minutes` ago, not yet submitted unless a `submission` is given, which the daemon would have marked
 * once, so it is revision 1 (a page never marked is 0). */
export function pageOf(id: string, sessionId: string, content: PageContent, minutes: number, submission: Page["submission"] = null): Page {
  return { id, session_id: sessionId, content, submission, submission_revision: submission === null ? 0 : 1, created_at: minutesAgo(minutes) };
}

/** One question of a set as its author writes it. */
export interface QuestionSpec {
  name: string;
  label: string;
  description?: string;
  multiple?: boolean;
  /** The preset options; the generated Other follows them. */
  options: { value: string; label?: string; description?: string; recommended?: boolean }[];
  /** The decision's condition, which its note shares. */
  visible_when?: VisibleWhen;
}

/** A question of several fields, as `ask_questions` takes one: a title and a description over its fields, which are
 * input fields of a page or decisions (`type: "choice"`, a `QuestionSpec`). */
export interface FieldsQuestionSpec {
  title: string;
  description?: string;
  /** The question's condition, its section's. */
  visible_when?: VisibleWhen;
  fields: Array<Extract<Component, { name: string }> | ({ type: "choice" } & QuestionSpec)>;
}

/** The three fields a decision expands into: a required choice field named for it whose last option is the generated
 * Other, its optional note and its required written answer, shown while Other is chosen. */
function decisionFields({ name, label, description, multiple, options, visible_when }: QuestionSpec): Component[] {
  const choices = [...options, { value: "__other__", other: true }];
  const condition = visible_when && { visible_when };
  return [
    multiple
      ? { type: "checkboxes", name, label, description, required: true, options: choices, ...condition }
      : { type: "radio", name, label, description, required: true, options: choices, ...condition },
    { type: "textarea", name: `${name}_note`, label: "Add a note (optional)", ...condition },
    { type: "textarea", name: `${name}_answer`, label: label, required: true, visible_when: { field: name, equals: "__other__" } },
  ];
}

/** The page the daemon expands questions into (`QuestionSet.content`): a question that is one decision as its three
 * fields at the top of the page, a question of several fields as a section headed by its title, its description a
 * leading Markdown and its decisions expanded alike, then the `submit` the client replaces with a Submit of its own. */
export function questionSetContent(questions: Array<QuestionSpec | FieldsQuestionSpec>): PageContent {
  return {
    body: [
      ...questions.flatMap((question): Component[] => {
        if (!("title" in question)) return decisionFields(question);
        const children: Component[] = [
          ...(question.description === undefined ? [] : [{ type: "markdown" as const, text: question.description }]),
          ...question.fields.flatMap((field): Component[] => (field.type === "choice" ? decisionFields(field) : [field as Component])),
        ];
        return [{ type: "section", heading: question.title, children, ...(question.visible_when && { visible_when: question.visible_when }) }];
      }),
      { type: "submit" },
    ],
  };
}

/** A session's unanswered question set `minutes` ago, with `content` as the daemon stores it, a page of the questions (a
 * test or a scenario that needs a set and not its questions leaves it empty). */
export function questionSetOf(id: string, sessionId: string, content: PageContent = { body: [] }, extra: Partial<QuestionSet> = {}): QuestionSet {
  return { id, session_id: sessionId, content, created_at: minutesAgo(1), ...extra };
}

export function gitStatusOf(projectId: string, extra: Partial<GitStatus> = {}): GitStatus {
  return {
    project: projectId,
    repository: true,
    branch: "main",
    detached: false,
    upstream: "origin/main",
    ahead: 0,
    behind: 0,
    activity: "idle",
    error: null,
    ...extra,
  };
}

/** The sharing states the daemon reports (`snapshot.account_sharing`), by account; an account left out is free. */
export function accountSharingOf(states: AccountSharing[]): Map<string, AccountSharing> {
  return new Map(states.map((sharing) => [sharing.account, sharing]));
}

/** The release version the fixtures' daemon says it is in its hello: the build's own, as the page a daemon serves is of
 * the daemon's build, so that no Reload bar asks for another version unless a scenario's daemon greets with one. */
export const FIXTURE_DAEMON_VERSION: string = __OCTOBOARD_VERSION__;

/** The `install.started_at` the fixture daemon names in its reply to `update_daemon`: the status a scenario sends to end that
 * install echoes it, as the real daemon's does, and the window then takes it as that install's end. */
export const FIXTURE_DAEMON_INSTALL_STARTED_AT = NOW;

/** The status of a daemon that updates itself, idle with nothing checked, found or installed, over which `parts` lay what a
 * scenario differs in. */
export function daemonUpdateOf(parts: Partial<DaemonUpdateStatus> = {}): DaemonUpdateStatus {
  return { phase: "idle", available: null, progress: null, installed: null, last_check: null, install: null, manual: null, updated_from: null, installs_version: true, ...parts };
}

/** Remote access and browser access switched off, over which `parts` lay what a scenario differs in. */
export function remoteAccessOf(parts: Partial<RemoteAccess> = {}): RemoteAccess {
  return { allowed: false, remote_setting: true, state: "off", browser_allowed: false, browser_state: "off", browser_port: null, address: null, forward_command: null, server_addresses: [], connection: null, failure: null, browser_failure: null, ...parts };
}

/** A connected window's state after its first snapshot, over which a scenario lays what it differs
 * in. Only what is given is set; the rest is the empty state. The daemon greeted it with a hello of the window's own
 * generation unless `daemon` says otherwise. */
export function snapshotState(parts: {
  workspaces?: Workspace[];
  projects?: Project[];
  sessions?: Session[];
  pages?: Record<string, Page[]>;
  shellTerminals?: ShellTerminal[];
  trustPrompts?: TrustPrompt[];
  trustedDirectories?: string[];
  sessionRequests?: SessionRequest[];
  connectionState?: State["connectionState"];
  gitStatuses?: GitStatus[];
  settings?: Settings;
  accountQuotas?: AccountQuota[];
  accountSharing?: AccountSharing[];
  daemon?: State["daemon"];
  /** The daemon's own update (`snapshot.daemon_update`), for a daemon that updates itself: what the window follows where the
   * platform has no updater. Left out, the daemon does not update itself and the window has nothing to update. */
  daemonUpdate?: DaemonUpdateStatus;
  /** Where remote access stands (`snapshot.remote_access`), for the application's own daemon on a host with owner
   * sockets. Left out, the daemon offers none and the window has no Access section. */
  remoteAccess?: RemoteAccess;
  /** The daemon host's own facts and home directory, for a scenario on a machine that is not the Unix one the rest assumes. */
  host?: HostInfo;
  homeDir?: string;
  /** What the snapshot says of the files the daemon takes as attachments: left out, the daemon takes them up to the
   * real daemon's limits; `null` is a daemon that predates them. */
  attachmentLimits?: AttachmentLimits | null;
  /** Each session's composer queue (`snapshot.message_queues`): left out, the daemon keeps queues and none holds
   * anything; `null` is a daemon that predates the queue. */
  messageQueues?: Record<string, QueuedMessage[]> | null;
  /** Each session's messages on no queue that wait on its input box (`snapshot.held_messages`): left out, there is
   * none; `null` is a daemon that predates them. */
  heldMessages?: Record<string, HeldMessage[]> | null;
}): Partial<State> {
  return {
    connectionState: parts.connectionState ?? "open",
    daemon: parts.daemon === undefined ? { version: FIXTURE_DAEMON_VERSION, generation: PROTOCOL_GENERATION } : parts.daemon,
    daemonUpdate: parts.daemonUpdate ?? null,
    remoteAccess: parts.remoteAccess ?? null,
    hosts: new Map([[LOCAL_HOST.id, LOCAL_HOST]]),
    workspaces: new Map((parts.workspaces ?? []).map((c) => [c.id, c])),
    projects: new Map((parts.projects ?? []).map((p) => [p.id, p])),
    sessions: new Map((parts.sessions ?? []).map((s) => [s.id, s])),
    pages: new Map(Object.entries(parts.pages ?? {})),
    shellTerminals: new Map((parts.shellTerminals ?? []).map((terminal) => [terminal.id, terminal])),
    snapshotEpoch: 1,
    trustPrompts: parts.trustPrompts ?? [],
    trustedDirectories: parts.trustedDirectories ?? [],
    sessionRequests: parts.sessionRequests ?? [],
    gitStatuses: new Map((parts.gitStatuses ?? []).map((g) => [g.project, g])),
    providers: FIXTURE_PROVIDERS,
    agentAvailability: availabilityOf(FIXTURE_PROVIDERS),
    // The daemon's settings always carry the version of every field, so a scenario's own settings are completed with them.
    settings: { ...(parts.settings ?? { ...DEFAULT_SETTINGS, default_clone_dir: "/Users/dev/Projects" }), versions: { ...SETTINGS_VERSIONS, ...parts.settings?.versions } },
    accountQuotas: parts.accountQuotas ?? [],
    accountSharing: accountSharingOf(parts.accountSharing ?? []),
    homeDir: parts.homeDir ?? "/Users/dev",
    attachmentLimits: parts.attachmentLimits === undefined ? { max_bytes: 100 * 1024 * 1024, max_part_bytes: 1024 * 1024 } : parts.attachmentLimits,
    messageQueues: parts.messageQueues === null ? null : new Map(Object.entries(parts.messageQueues ?? {}).filter(([, messages]) => messages.length > 0).map(([session, messages]) => [session, withShownWaits(messages, undefined, Date.now())])),
    heldMessages: parts.heldMessages === null ? null : new Map(Object.entries(parts.heldMessages ?? {}).map(([session, messages]) => [session, withShownWaits(messages, undefined, Date.now())])),
    ...(parts.host && { host: parts.host }),
  };
}

/** What a snapshot says of a Mac that can be held awake (Prevent sleep): the daemon host's facts and its home
 * directory, for `snapshotState`, so a scenario shows the Prevent sleep setting whichever client views the daemon. */
export const MACOS_MACHINE = {
  host: { os: "macos", path_style: "unix", file_links: true, trash: "trash", settings: "system_settings", keep_awake: true, application: true, export_projects: true },
  homeDir: "/Users/dev",
} as const satisfies { host: HostInfo; homeDir: string };

/** What a snapshot says of a Windows machine: the daemon host's facts and its home directory, for `snapshotState`, so a
 * scenario about a Windows host shows its paths as the daemon spells them (`C:\Users\dev`, never shortened to `~`). */
export const WINDOWS_MACHINE = {
  host: { os: "windows", path_style: "windows", file_links: true, trash: "recycle_bin", settings: "settings", keep_awake: true, application: true, export_projects: true },
  homeDir: "C:\\Users\\dev",
} as const satisfies { host: HostInfo; homeDir: string };

/** `state` as the daemon reports it when the account switches of the sessions `ids` are under way
 * (`Session.switching_account`), whatever those sessions were doing. */
export function switchingAccount(state: Partial<State>, ids: string[]): Partial<State> {
  const sessions = new Map(state.sessions);
  for (const id of ids) {
    const session = sessions.get(id);
    if (!session) throw new Error(`switchingAccount: no session ${id} in the state`);
    sessions.set(id, { ...session, switching_account: true });
  }
  return { ...state, sessions };
}

/** A small, ordinary workspace to build a scenario on: one workspace, two projects, a hub session
 * and a few sessions. */
export const SAMPLE = (() => {
  const workspace_ = workspaceOf("c-main", "Main");
  const web = projectOf("p-web", workspace_.id, "Website");
  const api = projectOf("p-api", workspace_.id, "Search API");
  const hubSession = sessionOf("s-workspace", workspace_.id, undefined, "Hub", "idle", { colour: "teal" });
  const sessions = [
    hubSession,
    sessionOf("s-web-1", workspace_.id, web.id, "Fix the summary layout", "working"),
    sessionOf("s-web-2", workspace_.id, web.id, "Update the dependencies", "idle"),
    sessionOf("s-api-1", workspace_.id, api.id, "Add idempotency keys", "waiting_user"),
  ];
  return { workspace: workspace_, web, api, hubSession, sessions };
})();

/** A notice the daemon sends about a session (`session_notice`), shown as the app shows the real one: a failure, or a
 * notice carrying raw text, is an error alert and any other a toast. `message` is the daemon's English fallback for a
 * code the catalog lacks. */
export const sessionNoticeNotification = (session: string, code: string, params: MessageParams = {}, message = ""): NotificationFixture =>
  ({ kind: "broadcast", event: { type: "session_notice", session, code, params, message } });

/** A standing notice the daemon sends about a session (`session_notice` with `standing`): kept on the session's record, as
 * the daemon keeps it, and shown as the session's terminal banner, not as a toast. */
export const standingNoticeNotification = (session: string, code: string, params: MessageParams = {}, message = ""): NotificationFixture =>
  ({ kind: "broadcast", event: { type: "session_notice", session, code, params, message, standing: true } });

/** A standing notice as a session's record holds it (`Session.standing_notices`), for a scenario's starting state. */
export const standingNoticeOf = (code: string, params: MessageParams = {}, message = "", at = 1_767_225_600_000, skipped?: StandingNotice["skipped"]): StandingNotice =>
  ({ code, params, message, at, ...(skipped && { skipped }) });


/** An error the daemon sends that answers no request and names no session, shown as the app shows the real one. */
export const broadcastErrorNotification = (code: string, params: MessageParams = {}, message = ""): NotificationFixture =>
  ({ kind: "broadcast", event: { type: "error", id: null, code, params, message } });

/** The title the action that raises an error gives its alert (`NotificationFixture.title`), for a scenario that raises
 * the error itself rather than through the action: the message at `key`, worded in the viewing language, so a title the
 * app renames or drops breaks the scenario at type checking. */
export const failureTitle = (key: PlainMessageKey) => (t: Translate) => t(key);

/** The value in effect of every setting of every provider, as the daemon puts them in `Settings.provider_settings`: the
 * user's explicit choice (`choices`, the same shape) when there is one, otherwise what the setting follows without one.
 * Without one, a choice setting is its default, or `null` where it has none, and a switch is its default. The gallery's daemon keeps a
 * scenario's `settings.provider_settings` as the explicit choices and reports this. By default the providers are the
 * registered ones; a scenario that serves another beside them passes the providers it serves. */
export function effectiveProviderSettings(choices: Settings["provider_settings"], providers: readonly ProviderInfo[] = FIXTURE_PROVIDERS): Settings["provider_settings"] {
  return Object.fromEntries(
    providers.map(({ id, settings }) => [
      id,
      Object.fromEntries(
        settings.map(({ id: setting, kind }): [string, boolean | string | null] => {
          const chosen = choices[id]?.[setting] ?? null;
          if (kind.type !== "switch") return [setting, chosen ?? kind.default ?? null];
          if (chosen !== null) return [setting, chosen];
          return [setting, kind.default === "on"];
        }),
      ),
    ]),
  );
}

/** What a configuration export carries of the user's explicit choices (`choices`, as `effectiveProviderSettings` takes
 * them): only the settings their descriptors export, only those the user chose for. A provider with none has no entry.
 * `providers` are the ones the machine serves, the registered ones by default. */
export function exportedProviderSettings(choices: Settings["provider_settings"], providers: readonly ProviderInfo[] = FIXTURE_PROVIDERS): DocumentAgentSettings["provider_settings"] {
  const exported: DocumentAgentSettings["provider_settings"] = {};
  for (const { id, settings } of providers) {
    const chosen = settings.flatMap(({ id: setting, exported: carried }) => {
      const value = choices[id]?.[setting];
      return carried && value !== undefined && value !== null ? [[setting, value] as const] : [];
    });
    if (chosen.length > 0) exported[id] = Object.fromEntries(chosen);
  }
  return exported;
}

/** The values in effect (`effectiveProviderSettings`) of the exported settings, as an import's review reports them for
 * this machine in `InspectedAgentSettings.current_provider_settings`. A provider that exports none has no entry. `providers`
 * are the ones the machine serves, the registered ones by default. */
export function currentExportedProviderSettings(effective: Settings["provider_settings"], providers: readonly ProviderInfo[] = FIXTURE_PROVIDERS): InspectedAgentSettings["current_provider_settings"] {
  const current: InspectedAgentSettings["current_provider_settings"] = {};
  for (const { id, settings } of providers) {
    const carried = settings.filter(({ exported }) => exported).map(({ id: setting }) => [setting, effective[id]?.[setting] ?? null] as const);
    if (carried.length > 0) current[id] = Object.fromEntries(carried);
  }
  return current;
}

/** A message on no queue that waits on the session's input box: another session's, the first one waiting for the text the
 * box holds, unless `fields` say otherwise. */
export function heldMessage({ id, ...fields }: Partial<HeldMessage> & Pick<HeldMessage, "id" | "text">): HeldMessage {
  return { id, source: { kind: "octoboard" }, wait: { reason: "text", place: 0, within_ms: 30_000 }, ...fields };
}

/** A message waiting in a session's composer queue: a plain one waiting to be sent once the agent is idle, unless
 * `fields` say otherwise. `text` is short for segments of that text alone. */
export function queuedMessage({ text, ...fields }: Partial<QueuedMessage> & Pick<QueuedMessage, "id"> & { text?: string }): QueuedMessage {
  const segments: QueuedMessage["segments"] = text === undefined || text === "" ? [] : [{ kind: "text", text }];
  return { segments, command: false, mode: "when_idle", state: "waiting", created_at: 1_700_000_000_000, ...fields };
}
