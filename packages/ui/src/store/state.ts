import { createStore, type StoreApi } from "zustand";

import type { ConnectionState } from "../daemon-client";
import { DEFAULT_SETTINGS } from "./defaultSettings";
import { type AccountLogin, type AccountQuota, type AccountSharing, type Agent, type AgentAvailability, type AgentCliStatus, type AttachmentLimits, type Workspace, type DaemonUpdateStatus, type DirectDevice, type GitStatus, type Host, type HostInfo, type LoopbackCallback, type Page, type Project, type ProviderInfo, type QuestionSet, type RemoteAccess, type ScheduledTask, type ScheduledTaskRun, type Session, type Settings, type ShellTerminal } from "../protocol";
import type { ShownHeldMessage, ShownQueuedMessage } from "./boxWaits";
import { NO_RANK_ENTRIES, type RankEntries } from "../sessions/order";
import type { SessionRequest } from "./sessionRequests";

/** A page's submission at one of its revisions, as `Page` and `page_submission` carry it. */
export type PageSubmission = Pick<Page, "submission" | "submission_revision">;

/** A session waiting at its agent's folder-trust confirmation for the user's say-so. */
export interface TrustPrompt {
  session: string;
  /** The agent that is asking. */
  agent: Agent;
  project: string;
  path: string;
  /** The directory the trust dialog's folder-wide checkbox would trust, or null when none is
   * offered. */
  trustDir: string | null;
}

/** A sign-in to or sign-out of a connector's server that this window asked for and has not seen end. */
export interface ConnectorSignInRun {
  action: "sign_in" | "sign_out";
  /** The connector's name when the run began, for its outcome's wording, which names it by id alone. */
  name: string;
  /** The daemon's name for the sign-in (`run` of `connector_sign_in_started`), once it has answered the request: the sign-in
   * waits for the browser from then on, and `connector_sign_in_ended` names it again. Undefined for a sign-out and
   * before the answer. */
  daemonRun: number | undefined;
  /** The loopback address the sign-in's page sends the browser back to (`callback` of `connector_sign_in_started`), once
   * the daemon has answered with one: what a pasted callback address is checked against. */
  callback?: LoopbackCallback;
  /** Tracks the start request across a retry and while an authorization page is being opened. */
  preparation?: symbol;
  /** The URL to open manually in a browser that needs the user to confirm it is visible. */
  browserPage?: string;
  browserPageOpened?: boolean;
  /** A session approval has no Settings row on screen to host its browser dialog. */
  requestedBySession?: { extension: string; server?: string };
  /** The window reported a failure and requested cleanup; the library may still list this run. */
  abandoned?: boolean;
  /** A cancel of the sign-in is out. */
  cancelling: boolean;
  /** The `snapshotEpoch` the run was first recorded in, set by the store: a listing read after a later snapshot tells
   * whether a run recorded before it still waits (`reconcileConnectorSignIns`). */
  epoch: number;
}

/** What the window notes of a run; the store stamps its `epoch`. */
export type ConnectorSignInNote = Omit<ConnectorSignInRun, "epoch">;

/** A sign-in this window opened the page of: an account's login, or a sign-in to a connector's or a plugin's MCP server
 * (by `signInKey`). */
export type CallbackSignIn = { kind: "account_login"; agent: Agent; account: string | null } | { kind: "connector_sign_in"; key: string };

/** Why a sign-in's loopback callback is not forwarded: the same port number on this computer is in use (`port_taken`),
 * the SSH server does not allow forwarding, nothing listens at the remote port, the connection is down, or another
 * failure, whose text is `detail`. */
export type CallbackForwardUnavailable = "port_taken" | "forwarding_refused" | "nothing_listening" | "disconnected" | "failed";

/** Where the forward of a sign-in's loopback callback to the same port number on this computer stands, in a remote
 * window (`remoteDaemons/callbackForwards.ts`): asked for, held by `lease` until the sign-in ends, or unavailable. */
export type CallbackForward = { signIn: CallbackSignIn; port: number } & (
  | { status: "forwarding" }
  | { status: "forwarded"; lease: number }
  | { status: "unavailable"; reason: CallbackForwardUnavailable; detail?: string }
);

export interface State {
  connectionState: ConnectionState;
  /** Whether the attempt the connection banner's Retry started is under way. */
  retryPending: boolean;
  /** The daemon as its `hello` described it: its release version and the protocol generation it speaks. Null until a
   * hello arrives, and for a daemon too old to send one. */
  daemon: { version: string; generation: number } | null;
  /** `undefined` until the first `snapshot` arrives — the tree has nothing to render before that. */
  hosts?: Map<string, Host>;
  workspaces: Map<string, Workspace>;
  projects: Map<string, Project>;
  sessions: Map<string, Session>;
  /** Keyed by the id of the session that pushed them (a hub session, or a project session),
   * oldest first, as `page_list` delivers them. Absent for a session whose pages have not been
   * (re-)listed yet — distinct from an empty array, which means they have and there genuinely are
   * none. Pages are deliberately left out of `snapshot` (see `page_list` in apps/daemon/PROTOCOL.md), so this map starts
   * empty and is filled only by `list_pages` requests: the report panel's, and for a project
   * session the window's own, to know whether its Report panel has anything to show
   * (`report/useProjectReportSession.ts`). */
  pages: Map<string, Page[]>;
  /** Pages pushed or revised in this window that its session's Report panel has not shown on screen since
   * (`markPageSeen`, from `report/ReportPanel.tsx`). */
  unseenPages: Map<string, ReadonlySet<string>>;
  /** How many pages each session has pushed or had revised since this window opened, heard live as `page_created` and
   * `page_updated` events and never from a `page_list` or a `snapshot`, so a rise means the agent just pushed or edited a
   * page; only this window has it. A repeated or stale `page_updated`, whose revision the window already holds, is not
   * counted. Kept across a `snapshot`, and with the session. */
  pageArrivals: Map<string, { created: number; updated: number }>;
  /** The ids of the pages each session has had deleted, kept so that a `page_list` reply computed
   * before a deletion but applied after it does not bring them back. Cleared on a `snapshot`,
   * which clears `pages` too, and with the session. */
  deletedPages: Map<string, ReadonlySet<string>>;
  /** The latest `page_submission` heard for each page this window did not hold yet, by session and then page id,
   * kept until the page arrives (`page_list` or `page_created`), so that a list computed before the submission
   * changed cannot hide the change. Cleared on a `snapshot`, which clears `pages` too, and with the session. */
  earlySubmissions: Map<string, ReadonlyMap<string, PageSubmission>>;
  /** The sessions whose `list_pages` this window has asked for and has no `page_list` for yet, so that a
   * `page_submission` for a page of one is remembered (`earlySubmissions`) while one for a session this window never
   * lists is not. Cleared on a `snapshot`, which re-lists, and with the session. */
  pagesListing: ReadonlySet<string>;
  /** A push or edit alone only fills a partial history until the first listing after a snapshot. */
  listedPages: ReadonlySet<string>;
  /** The unanswered question sets this window has read (`get_question_set`), by the id of the session that asked.
   * A set's content never changes under its id, so a held one whose id is the one the session record carries
   * (`Session.pending_question_set`) is current and never fetched again. A set goes when its session's record
   * carries another id or none, with the session, and on a `snapshot` for a session that is gone or whose record carries
   * another id. */
  questionSets: Map<string, QuestionSet>;
  /** The daemon's scheduled tasks, keyed by id, oldest first as `scheduled_tasks_listed` names them and then as created;
   * `undefined` until this window has listed them. They are left out of `snapshot` (see `list_scheduled_tasks` in
   * apps/daemon/PROTOCOL.md), so a window lists them once connected and again after every snapshot
   * (`scheduledTasks/useScheduledTasksSync.ts`), and follows `scheduled_task_upserted` and `scheduled_task_deleted`
   * in between. A deleted workspace or project takes its tasks with it, which the daemon does not announce. */
  scheduledTasks?: Map<string, ScheduledTask>;
  /** A change during a listing makes its reply unsafe, even before the first list can hold the change. */
  scheduledTasksListing?: "pending" | "stale";
  /** A discarded listing asks the window to list again on the same snapshot. */
  scheduledTasksRefresh: number;
  /** A creation can seed its reply only if no deletion crossed the request, including an owner's cascade. */
  scheduledTaskDeletions: number;
  /** The IANA name of the time zone the daemon reads schedules in, as the last `scheduled_tasks_listed` named it;
   * `null` when the daemon's zone has none, `undefined` until the tasks have been listed. */
  scheduledTasksZone?: string | null;
  /** The kept runs of the scheduled tasks this window has listed the runs of (`list_scheduled_task_runs`), by task id,
   * most recent first. A task's runs are listed while the page shows it, and again after every snapshot
   * (`scheduledTasks/useScheduledTaskRuns.ts`); `scheduled_task_run_added` adds to a listed task's in between, and
   * a task leaves with its runs. */
  scheduledTaskRuns: Map<string, ScheduledTaskRun[]>;
  /** Only the latest request for each task may replace its runs. A run crossing it asks that task's view to
   * refresh once the reply arrives. Cleared with the task and at each snapshot. */
  scheduledTaskRunListings: Map<string, { request?: number; stale: boolean; refresh: number }>;
  /** Bumped on every `snapshot`. A snapshot arrives on the same socket for a lag recovery, not
   * just a fresh connection (see the `page_list` row under "Daemon to client" in
   * `apps/daemon/PROTOCOL.md`), so `connectionState` alone does not change — a consumer that needs to
   * re-list after either case depends on this counter instead. */
  snapshotEpoch: number;
  /** Oldest first; the first is the one the dialog shows. A prompt is dropped when it is answered or
   * declined, when its session stops running, and on a `snapshot`, which cannot say whether the
   * confirmation is still up — the daemon re-sends the prompts still waiting right after each
   * snapshot. */
  trustPrompts: TrustPrompt[];
  /** The directories whose projects Octoboard presses every agent's trust confirmation for, as the
   * last `snapshot` or `trusted_directories_updated` said. */
  trustedDirectories: string[];
  /** Oldest first by `requestedAt`, the order the dialog takes them in after the trust prompts.
   * Held by the daemon, not here: a request leaves only when the daemon says it stopped waiting
   * (answered from any client, timed out or withdrawn), and on a `snapshot`, after which the daemon
   * sends the ones still waiting again. */
  sessionRequests: SessionRequest[];
  /** Keyed by project id. Absent for a project the daemon has not reported on yet, or that is not
   * a git repository at all. Dropped when its project is deleted — the daemon sends no deletion
   * event for a `GitStatus`, so the client has to drop it itself. */
  gitStatuses: Map<string, GitStatus>;
  /** The app-wide settings the daemon stores, as the last `snapshot` or `settings_updated` said. */
  settings: Settings;
  /** The fields of the settings the daemon left out of the last `snapshot` or `settings_updated`, which `settings` holds
   * from `DEFAULT_SETTINGS` (a daemon of the same generation released before them); `[]` until the first snapshot. A
   * control that writes one is not offered (`offersSetting`). */
  unsentSettings: readonly (keyof Settings)[];
  /** The providers the daemon has registered, in its registry order, as the last `snapshot` said: `[]` until the first
   * one arrives. They do not change while the daemon runs, so no event updates them. */
  providers: ProviderInfo[];
  /** Every agent's availability, keyed by agent, as the last `snapshot` or
   * `agent_availability_updated` said. Holds every registered agent, in the registry's order, each `not_determined`
   * until the daemon's one-time determination for this run lands; empty until the first snapshot. */
  agentAvailability: Map<Agent, AgentAvailability>;
  /** The agents whose own desktop application is installed on the daemon's host, as the last `probe_native_apps` said
   * (`useNativeAppsSync`); empty until one is answered. Not part of the snapshot: an application can be installed or
   * removed while the daemon runs, so it is asked again as a menu opens. */
  nativeApps: readonly Agent[];
  /** The sessions whose conversation the applications cannot see (the default directory does not hold its latest
   * record), as the last `probe_native_apps` that asked about each said. A session never asked about, or found seen, is
   * not in it. */
  nativeAppsUnseen: ReadonlySet<string>;
  /** What the daemon last found out about each agent's installed CLI (version, install method, latest version, the
   * update that ran), keyed by agent, as the last `snapshot` or `agent_cli_status_updated` said. Runtime state of the
   * daemon, empty until a check (`check_agent_clis`) has ended for an agent: an agent with no entry is one not checked
   * yet. */
  agentCliStatuses: Map<Agent, AgentCliStatus>;
  /** The agents whose CLI update this window asked for and has not seen end, each with the `started_at` of the update
   * the agent's status held when the request went out (null for none): the update this window started is the first
   * whose `started_at` differs from it. The window that asked raises the error alert for a failure, and its button is
   * pending until the status holds a newer update. An entry goes when that update has ended or the request was
   * refused; a snapshot keeps the agents whose update it shows running or ended as a later run than the one recorded.
   * Client state, which the daemon knows nothing of. */
  cliUpdatesStartedHere: Map<Agent, number | null>;
  /** The sign-ins to and sign-outs of connectors' servers this window asked for and has not seen end, by connector id.
   * The window that asked words their outcome (`ConnectorSignInAlerts`), and the connector's row is pending while one
   * is held; a sign-in another window started is not held here. A snapshot keeps the sign-ins, a start not yet answered
   * included, as the connection may be the same one; an end the connection lost leaves one that the next library
   * listing drops, as it names the run that waits (`reconcileConnectorSignIns`). It drops the sign-outs, whose requests
   * were lost with the connection. Client state, which the daemon knows nothing of. */
  connectorSignIns: ReadonlyMap<string, ConnectorSignInRun>;
  /** The forwards of the loopback callbacks of the sign-ins whose pages this remote window opened, by
   * `callbackSignInKey`, from the page's opening until the sign-in ends (see `remoteDaemons/callbackForwards.ts`). Held
   * in no other window: only a remote window forwards. A snapshot keeps them; each goes when its sign-in is seen to
   * have ended. Client state, which the daemon knows nothing of. */
  callbackForwards: ReadonlyMap<string, CallbackForward>;
  /** The connection tests of connectors' and plugin servers' MCP servers this window asked for that have not answered, by
   * `signInKey` of the server. Held here, not by one popover or row, so that a running test outlives the row's popover
   * closing and the row remounting (a tab switch, a filter). What a test found is not held: the daemon broadcasts
   * the library's listing when it ends. Client state, which the daemon knows nothing of. */
  runningConnectionTests: ReadonlySet<string>;
  /** The plan quota of every account of every available agent, as the last `snapshot` or
   * `account_quotas_updated` said. Runtime state of the daemon, so it starts empty and is never
   * kept anywhere else; an account with no entry is one the daemon has not reported on (see
   * `accountQuotaOf`). */
  accountQuotas: AccountQuota[];
  /** The login of each account that has one running or just ended, as the last `snapshot` (running ones only) or
   * `account_login_updated` said; an ended login stays until the account's next login, a snapshot, or the user
   * dismissing it (see `dismissAccountLogin`). */
  accountLogins: AccountLogin[];
  /** The logins this window started whose authorization page it has not opened yet, as `accountKey`s: the
   * page is opened by the window that asked for the login, not by every window watching it. An entry goes when the
   * page has been opened or the login ends. Client state, which the daemon knows nothing of. */
  loginsStartedHere: string[];
  /** The sharing state of each account that has something to show — sessions in use, a change running or a failure —
   * keyed by account id, as the last `snapshot` or `account_sharing` said. An account with no entry is free. */
  accountSharing: Map<string, AccountSharing>;
  /** The daemon host's home directory as the last `snapshot` said, for showing paths under it as
   * `~/...` (see `display` in `format/hostPath`). Null until the first snapshot, and when the daemon cannot
   * determine one. */
  homeDir: string | null;
  /** The daemon host's own facts as the last `snapshot` said (see `HostInfo`): its operating system, how it writes a
   * path and whether it can make file links. Null until the first snapshot. */
  host: HostInfo | null;
  /** The limits of a file attached to a session as the last `snapshot` said, or null where it carried none: a daemon
   * that predates attachments, which a client then attaches no file to. Null until the first snapshot. */
  attachmentLimits: AttachmentLimits | null;
  /** Each session's composer queue, the user's messages waiting to be sent into it, in queue order, as the last
   * `snapshot` (`message_queues`) or `session_message_queue` said; a session with nothing queued has no entry. Null
   * where the daemon predates the queue (its snapshot carries no `message_queues`), which a client then offers no queue
   * for, and until the first snapshot. */
  messageQueues: ReadonlyMap<string, readonly ShownQueuedMessage[]> | null;
  /** Each session's messages on no composer queue that wait on its input box (another session's, the app's), in the
   * order they are written in, as the last `snapshot` (`held_messages`) or `session_held_messages` said; a session with
   * none has no entry. Null where the daemon predates them, whose `message_waits_on_input` notice the window then shows
   * (`shownStandingNotices`), and until the first snapshot. */
  heldMessages: ReadonlyMap<string, readonly ShownHeldMessage[]> | null;
  /** Whether the daemon is holding its host awake (Prevent sleep) as the last `snapshot` or `keep_awake_held_updated`
   * said. False until the first snapshot. */
  keepAwakeHeld: boolean;
  /** The daemon's own update as the last `snapshot` or `daemon_update_status_updated` said; null where the daemon does
   * not update itself (also before the first snapshot), so there is no daemon update to show. Runtime state of the
   * daemon, never stored. */
  daemonUpdate: DaemonUpdateStatus | null;
  /** The daemon's greeting (`hello`) arrived and no status of its update has since: `daemonUpdate` is then the previous
   * connection's, which may be another daemon's, and nothing may be read from it as the daemon's own. A `snapshot` or a
   * status event ends it. */
  daemonUpdateStale: boolean;
  /** Where remote access to the daemon stands as the last `snapshot` or `remote_access_updated` said; null where the
   * daemon offers none (anything but the desktop application's own daemon on a host with owner sockets, and before
   * the first snapshot), so there is nothing to show. Runtime state of the daemon, never stored here. */
  remoteAccess: RemoteAccess | null;
  /** Connectivity changes may repeat the same management revision. Only public broadcasts live here. */
  directEpoch: number;
  directNotices: DirectDevice[];
  directNoticeHeld?: boolean;
  directNoticeSkip?: string;
  /** Every shell terminal the daemon holds, running or exited, keyed by id, in the order the
   * daemon lists them (oldest first) and then as created. Live state of the daemon: a `snapshot`
   * names them all again, and one goes only on `shell_terminal_deleted` or with its project. */
  shellTerminals: Map<string, ShellTerminal>;
  /** The sessions an account-switch batch of this window has not finished with, queued or running
   * (see `setAccountSwitchesQueued`). Client state, which the daemon knows nothing of: `sessions` hold
   * the daemon's records as sent, and what a session shows or allows adds this set to their
   * `Session.switching_account` (`holdsAccountSwitch`). */
  queuedAccountSwitches: ReadonlySet<string>;
  /** When each session of `sessions` last changed rank in this window (`trackRankEntries`), kept up to date by the
   * reducer whenever the sessions or `queuedAccountSwitches` change. Client state, which the daemon knows nothing of:
   * what orders sessions that share a status. */
  rankEntries: RankEntries;
  /** This window asked the daemon to restart (`restart_daemon`, see `setRestartAwaited`) and no daemon has greeted it
   * since: the next `hello` ends it. Client state, which the daemon knows nothing of. */
  restartAwaited: boolean;
  /** The standing notices (`Session.standing_notices`) the user dismissed in this window, by `standingNoticeKey`. Client
   * state, which the daemon knows nothing of and nothing persists: another window still shows them, and a notice raised
   * again (a later launch, a new reading) has another key and shows again. A key goes with its session. */
  dismissedStandingNotices: ReadonlySet<string>;
}

const initialState: State = {
  connectionState: "connecting",
  retryPending: false,
  daemon: null,
  workspaces: new Map(),
  projects: new Map(),
  sessions: new Map(),
  pages: new Map(),
  questionSets: new Map(),
  unseenPages: new Map(),
  pageArrivals: new Map(),
  deletedPages: new Map(),
  earlySubmissions: new Map(),
  pagesListing: new Set(),
  listedPages: new Set(),
  scheduledTasksRefresh: 0,
  scheduledTaskDeletions: 0,
  scheduledTaskRuns: new Map(),
  scheduledTaskRunListings: new Map(),
  snapshotEpoch: 0,
  trustPrompts: [],
  trustedDirectories: [],
  sessionRequests: [],
  gitStatuses: new Map(),
  settings: DEFAULT_SETTINGS,
  unsentSettings: [],
  providers: [],
  agentAvailability: new Map(),
  nativeApps: [],
  nativeAppsUnseen: new Set(),
  agentCliStatuses: new Map(),
  cliUpdatesStartedHere: new Map(),
  connectorSignIns: new Map(),
  callbackForwards: new Map(),
  runningConnectionTests: new Set(),
  accountQuotas: [],
  accountLogins: [],
  loginsStartedHere: [],
  accountSharing: new Map(),
  homeDir: null,
  host: null,
  attachmentLimits: null,
  messageQueues: null,
  heldMessages: null,
  keepAwakeHeld: false,
  daemonUpdate: null,
  daemonUpdateStale: false,
  remoteAccess: null,
  directEpoch: 0,
  directNotices: [],
  shellTerminals: new Map(),
  queuedAccountSwitches: new Set(),
  rankEntries: NO_RANK_ENTRIES,
  restartAwaited: false,
  dismissedStandingNotices: new Set(),
};

/** A store holding the empty state with `initial` laid over it. */
export function createStateStore(initial: Partial<State> = {}): StoreApi<State> {
  return createStore<State>(() => ({ ...initialState, ...initial }));
}
