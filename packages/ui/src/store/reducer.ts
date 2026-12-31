import type { ConnectionState } from "../daemon-client";
import { accountQuotaOf } from "../accounts/accountQuotaOf";
import { accountKey, loginIsActive } from "../accounts/accountRecords";
import { sameValue } from "../values/sameValue";
import { withShownWaits, type WithShownWait } from "./boxWaits";
import { type AccountLogin, type AccountQuota, type AccountSharing, type Agent, type AgentCliStatus, type BoxWait, type Workspace, type Event, type Page, type Project, type QuestionSet, type Session, type ScheduledTask, type Settings, type ShellTerminal } from "../protocol";
import { CODE } from "../errors/codes";
import { DEFAULT_SETTINGS } from "./defaultSettings";
import { unsentSettingsOf } from "./settingsOffered";
import type { CallbackForward, ConnectorSignInNote, ConnectorSignInRun, PageSubmission, State, TrustPrompt } from "./state";
import { sessionRequestOf, withRequest } from "./sessionRequests";
import { trackRankEntries } from "../sessions/order";
import { indexSessions } from "../sessions/sessionIndex";
import { agentStatus } from "../sessions/sessionStatus";
import { keptDismissals, standingNoticeSession } from "./standingNotices";

export type Action =
  | { kind: "connection"; state: ConnectionState }
  | { kind: "retry_pending"; pending: boolean }
  | { kind: "event"; event: Event; taskDeletionsAtCreation?: number }
  | { kind: "dismiss_trust_prompt"; session: string }
  | { kind: "track_account_login"; key: string; tracked: boolean }
  | { kind: "track_agent_cli_update"; agent: Agent; from: number | null | undefined }
  | { kind: "track_connector_sign_in"; extension: string; run: ConnectorSignInNote | undefined }
  | { kind: "track_connection_test"; key: string; test: "started" | "ended" }
  | { kind: "track_callback_forward"; key: string; forward: CallbackForward }
  | { kind: "drop_callback_forwards"; entries: readonly (readonly [string, CallbackForward])[] }
  | { kind: "reconcile_connector_sign_ins"; waitingRuns: ReadonlyMap<string, number>; epoch: number }
  | { kind: "page_seen"; session: string; page: string }
  | { kind: "track_pages_listing"; session: string; listing: boolean }
  | { kind: "dismiss_account_login"; login: AccountLogin }
  | { kind: "queue_account_switches"; ids: readonly string[]; queued: boolean }
  | { kind: "await_restart"; awaited: boolean }
  | { kind: "dismiss_standing_notice"; key: string }
  | { kind: "native_apps"; agents: readonly Agent[]; asked: readonly string[]; seen: readonly string[] };

/** The map of `records` by `idOf`, each one the record `previous` already holds for its id when that
 * is the same data. A snapshot (the first, or a lag recovery) names everything again, and what it
 * repeats unchanged must not look new to the components holding it. */
function keepSame<T>(previous: Map<string, T>, records: T[], idOf: (record: T) => string): Map<string, T> {
  return new Map(
    records.map((record) => {
      const id = idOf(record);
      const held = previous.get(id);
      return [id, held !== undefined && sameValue(held, record) ? held : record];
    }),
  );
}

/** A whole list may replace incremental changes only if it was requested after them. Before the first request
 * there is no list to invalidate. */
function invalidateTaskListing(state: State): State {
  if (state.scheduledTasksListing === "stale" || (!state.scheduledTasks && !state.scheduledTasksListing)) return state;
  return { ...state, scheduledTasksListing: "stale" };
}

/** A deletion can cross a creation even when this window has never held the task. */
function afterTaskDeletion(state: State): State {
  return { ...invalidateTaskListing(state), scheduledTaskDeletions: state.scheduledTaskDeletions + 1 };
}

/** The scheduled tasks without those `gone` matches, and the runs without theirs. */
function tasksWithout(state: State, gone: (task: ScheduledTask) => boolean): Pick<State, "scheduledTasks" | "scheduledTaskRuns" | "scheduledTaskRunListings"> {
  const scheduledTasks = withoutTasks(state.scheduledTasks, gone);
  return { scheduledTasks, ...runHistoryOfTasks(state, scheduledTasks) };
}

/** `tasks` without those `gone` matches (a deleted workspace's or project's, which the daemon's database takes with it
 * unannounced); `tasks` itself when none does, or while none has been listed. */
function withoutTasks(tasks: Map<string, ScheduledTask> | undefined, gone: (task: ScheduledTask) => boolean): Map<string, ScheduledTask> | undefined {
  if (!tasks || ![...tasks.values()].some(gone)) return tasks;
  return new Map([...tasks].filter(([, task]) => !gone(task)));
}

/** The most runs of a task the daemon keeps (`SCHEDULED_TASK_RUNS_KEPT`), past which an added run pushes out the oldest. */
const RUNS_KEPT = 50;

/** A task takes both its history and any outstanding read of it with it. */
function runHistoryOfTasks(state: State, tasks: State["scheduledTasks"]) {
  function kept<T>(byTask: Map<string, T>): Map<string, T> {
    if (!tasks || [...byTask.keys()].every((id) => tasks.has(id))) return byTask;
    return new Map([...byTask].filter(([id]) => tasks.has(id)));
  }
  return { scheduledTaskRuns: kept(state.scheduledTaskRuns), scheduledTaskRunListings: kept(state.scheduledTaskRunListings) };
}

/** The CLI updates this window asked for (`cliUpdatesStartedHere`) that a snapshot leaves open: one the status shows
 * running, and one it shows ended as an update other than the one the status held when the request went out (`from`), so
 * that its failure still reaches the alert. One with no update in the status, or whose update is still that earlier one,
 * is dropped: the request never reached the daemon, or its answer was lost with the connection. `asked` itself when none
 * is dropped. */
function keepCliUpdatesStillOpen(asked: Map<Agent, number | null>, statuses: AgentCliStatus[]): Map<Agent, number | null> {
  const open = [...asked].filter(([agent, from]) => {
    const update = statuses.find((status) => status.agent === agent)?.update;
    return update !== undefined && update !== null && (update.state === "running" || update.started_at !== from);
  });
  return open.length === asked.size ? asked : new Map(open);
}

/** The sign-ins to connectors' servers a snapshot leaves: the sign-ins, whose start may still be answered (a snapshot also
 * follows a lag recovery on the same connection) and whose end is told by its run. A sign-out had its request lost with
 * the connection. `held` itself when none is dropped. */
function keepSignIns(held: ReadonlyMap<string, ConnectorSignInRun>): ReadonlyMap<string, ConnectorSignInRun> {
  const kept = [...held].filter(([, run]) => run.action === "sign_in");
  return kept.length === held.size ? held : new Map(kept);
}

/** `quotas` with each entry replaced by the one `previous` already holds for its account when that
 * is the same data: the list arrives whole after every reading, and a component showing one
 * account must not render again for another account's reading. */
function keepSameQuotas(previous: AccountQuota[], quotas: AccountQuota[]): AccountQuota[] {
  return quotas.map((quota) => {
    const held = accountQuotaOf(previous, quota.agent, quota.account);
    return held !== undefined && sameValue(held, quota) ? held : quota;
  });
}

/** The settings a daemon sent with each field it did not send taken from `DEFAULT_SETTINGS`: a daemon of the same
 * generation that predates a setting sends none of it, and the store holds exactly what it is given (see "Versions and
 * compatibility" in docs/standards/protocol-and-contracts.md). */
function withDefaults(settings: Settings): Settings {
  return { ...DEFAULT_SETTINGS, ...settings };
}

/** The fields `settings` leaves out (`unsentSettingsOf`), or `previous` itself where they are the same ones. */
function keepSameUnsent(previous: State["unsentSettings"], settings: Settings): State["unsentSettings"] {
  const unsent = unsentSettingsOf(settings);
  return sameValue(previous, unsent) ? previous : unsent;
}

/** `next` with each field the value `previous` already holds when it is the same data, or `previous` itself when every
 * field is: the settings arrive whole on every change of any one of them, and a component reading one field (the
 * accounts every session row reads) must not render again for a change of another. */
function keepSameFields<T extends object>(previous: T, next: T): T {
  const keys = Object.keys(next) as (keyof T)[];
  const kept = Object.fromEntries(keys.map((key) => [key, sameValue(previous[key], next[key]) ? previous[key] : next[key]])) as T;
  const unchanged = keys.length === Object.keys(previous).length && keys.every((key) => kept[key] === previous[key]);
  return unchanged ? previous : kept;
}

/** Whether `sharing` says anything beyond naming the account; one that does not means the account is free. */
function hasSharingState(sharing: AccountSharing): boolean {
  return sharing.in_use !== undefined || sharing.progress !== undefined || sharing.idle_sessions !== undefined || sharing.failure !== undefined;
}

/** `held` with `id` in it or not, as `member` says; `held` itself when that changes nothing. */
function withMember(held: ReadonlySet<string>, id: string, member: boolean): ReadonlySet<string> {
  if (held.has(id) === member) return held;
  const next = new Set(held);
  if (member) next.add(id);
  else next.delete(id);
  return next;
}

/** The shell terminals of the projects still in `projects` and the workspaces still in `workspaces`. The
 * daemon ends a removed project's or workspace's terminals and says so with a `shell_terminal_deleted`
 * for each, but a client that kept them until then would offer, for a moment, a terminal of one that
 * is gone. */
function withoutRemovedOwnerTerminals(terminals: Map<string, ShellTerminal>, projects: Map<string, Project>, workspaces: Map<string, Workspace>): Map<string, ShellTerminal> {
  const held = (terminal: ShellTerminal) => (terminal.project_id === null ? terminal.workspace_id === undefined || workspaces.has(terminal.workspace_id) : projects.has(terminal.project_id));
  if (Array.from(terminals.values()).every(held)) return terminals;
  return new Map(Array.from(terminals).filter(([, terminal]) => held(terminal)));
}

/** `page` with the submission of `heard` when that is a later revision than its own, else `page` itself. The daemon raises
 * a page's revision with every mark and clearing, and its announcements of one page (a `page_list` computed at some
 * moment, each `page_submission`) can arrive in any order, so only the revision tells which is the later. */
function withLaterSubmission(page: Page, heard: PageSubmission | undefined): Page {
  if (!heard || heard.submission_revision <= page.submission_revision) return page;
  return { ...page, submission: heard.submission, submission_revision: heard.submission_revision };
}

/** Content edits and submission changes have independent revisions. A list can predate either broadcast. */
function mergePage(incoming: Page, held: Page | undefined, early: PageSubmission | undefined): Page {
  const latest = held && (held.content_revision ?? 0) > (incoming.content_revision ?? 0)
    ? withLaterSubmission(held, incoming)
    : withLaterSubmission(incoming, held);
  return withLaterSubmission(latest, early);
}

function remainingUnseen(state: State, session: string, keep: (id: string) => boolean): State["unseenPages"] {
  const unseen = state.unseenPages.get(session);
  if (!unseen) return state.unseenPages;
  const left = Array.from(unseen).filter(keep);
  if (left.length === unseen.size) return state.unseenPages;
  const next = new Map(state.unseenPages);
  if (left.length) next.set(session, new Set(left));
  else next.delete(session);
  return next;
}

/** `early` without the entries for the pages in `ids`; `early` itself when it has none of them. */
function withoutEarlySubmissions(early: ReadonlyMap<string, PageSubmission> | undefined, ids: Iterable<string>): ReadonlyMap<string, PageSubmission> | undefined {
  if (!early) return early;
  const left = new Map(early);
  for (const id of ids) left.delete(id);
  return left.size === early.size ? early : left;
}

/** `state.earlySubmissions` with the entry of `session` set to `early`, dropped when that is empty. */
function withEarlySubmissionsOf(state: State, session: string, early: ReadonlyMap<string, PageSubmission> | undefined): Map<string, ReadonlyMap<string, PageSubmission>> {
  if (early === state.earlySubmissions.get(session)) return state.earlySubmissions;
  const earlySubmissions = new Map(state.earlySubmissions);
  if (early && early.size > 0) earlySubmissions.set(session, early);
  else earlySubmissions.delete(session);
  return earlySubmissions;
}

/** `state` without the sessions in `ids` and what is held for them: their pages, their question sets, the pages they had
 * deleted, and any confirmation, request or account switch of theirs, none of which anyone can act
 * on once the session is gone. The daemon announces a session's deletion through one event for the
 * session itself, and through only the workspace's or the project's when that takes its sessions
 * with it, so each of those cascades goes through here. */
function withoutSessions(state: State, ids: ReadonlySet<string>): State {
  const kept = ([id]: [string, unknown]) => !ids.has(id);
  return {
    ...state,
    sessions: new Map(Array.from(state.sessions).filter(kept)),
    pages: new Map(Array.from(state.pages).filter(kept)),
    questionSets: new Map(Array.from(state.questionSets).filter(kept)),
    unseenPages: new Map(Array.from(state.unseenPages).filter(kept)),
    pageArrivals: new Map(Array.from(state.pageArrivals).filter(kept)),
    deletedPages: new Map(Array.from(state.deletedPages).filter(kept)),
    earlySubmissions: new Map(Array.from(state.earlySubmissions).filter(kept)),
    listedPages: new Set(Array.from(state.listedPages).filter((id) => !ids.has(id))),
    pagesListing: new Set(Array.from(state.pagesListing).filter((id) => !ids.has(id))),
    trustPrompts: state.trustPrompts.filter((p) => !ids.has(p.session)),
    sessionRequests: state.sessionRequests.filter((r) => !ids.has(r.session)),
    dismissedStandingNotices: new Set(Array.from(state.dismissedStandingNotices).filter((key) => !ids.has(standingNoticeSession(key)))),
    messageQueues: state.messageQueues && new Map(Array.from(state.messageQueues).filter(kept)),
    heldMessages: state.heldMessages && new Map(Array.from(state.heldMessages).filter(kept)),
  };
}

/** `sets` without the set of a session whose record does not carry that set's id as its pending question set: one it
 * carries another id or none of, or one no longer held. The same map where nothing goes. */
function withoutStaleQuestionSets(sets: Map<string, QuestionSet>, sessions: ReadonlyMap<string, Session>): Map<string, QuestionSet> {
  const kept = [...sets].filter(([id, set]) => sessions.get(id)?.pending_question_set?.id === set.id);
  return kept.length === sets.size ? sets : new Map(kept);
}

/** The messages a snapshot names for each session (`message_queues`, `held_messages`), each list kept as `previous` holds it where it is the same; null for a
 * daemon that sends none. A session whose list is empty has no entry. */
function snapshotLists<M extends { id: string; wait?: BoxWait }>(
  previous: ReadonlyMap<string, ReadonlyArray<WithShownWait<M>>> | null,
  queues: Array<{ session: string; messages: M[] }> | undefined,
): ReadonlyMap<string, ReadonlyArray<WithShownWait<M>>> | null {
  if (queues === undefined) return null;
  const next = new Map(queues.filter((queue) => queue.messages.length > 0).map((queue) => {
    const held = previous?.get(queue.session);
    const messages = withShownWaits(queue.messages, held, Date.now());
    return [queue.session, held !== undefined && sameValue(held, messages) ? held : messages] as const;
  }));
  return previous !== null && next.size === previous.size && [...next].every(([id, messages]) => previous.get(id) === messages) ? previous : next;
}

/** `lists` with `messages`, a session's whole list, just told; the same map where nothing changed. */
function withList<M extends { id: string; wait?: BoxWait }>(
  lists: ReadonlyMap<string, ReadonlyArray<WithShownWait<M>>> | null,
  session: string,
  told: M[],
): ReadonlyMap<string, ReadonlyArray<WithShownWait<M>>> {
  const held = lists?.get(session);
  const messages = withShownWaits(told, held, Date.now());
  if (lists && (messages.length === 0 ? held === undefined : held !== undefined && sameValue(held, messages))) return lists;
  const next = new Map(lists);
  if (messages.length === 0) next.delete(session);
  else next.set(session, messages);
  return next;
}

/** `state` after `action`, with the rank entries of its sessions brought up to date as of the moment the action is
 * applied (`State.rankEntries`). */
export function reducer(state: State, action: Action): State {
  const next = reduce(state, action);
  if (next.sessions === state.sessions && next.queuedAccountSwitches === state.queuedAccountSwitches) return next;
  const rankEntries = trackRankEntries(next.rankEntries, next.sessions.values(), indexSessions(next.sessions).delegatingIds, next.queuedAccountSwitches, Date.now());
  return rankEntries === next.rankEntries ? next : { ...next, rankEntries };
}

function reduce(state: State, action: Action): State {
  switch (action.kind) {
    case "connection":
      // A dropped connection forgets the daemon its hello described: the next one may meet another daemon, which
      // greets it again, or sends no hello at all.
      return { ...state, connectionState: action.state, daemon: action.state === "reconnecting" || action.state === "closed" ? null : state.daemon };
    case "retry_pending":
      return { ...state, retryPending: action.pending };
    case "dismiss_trust_prompt":
      return { ...state, trustPrompts: state.trustPrompts.filter((p) => p.session !== action.session) };
    case "dismiss_standing_notice": {
      const dismissedStandingNotices = withMember(state.dismissedStandingNotices, action.key, true);
      return dismissedStandingNotices === state.dismissedStandingNotices ? state : { ...state, dismissedStandingNotices };
    }
    case "track_account_login": {
      const held = state.loginsStartedHere.includes(action.key);
      if (held === action.tracked) return state;
      return { ...state, loginsStartedHere: action.tracked ? [...state.loginsStartedHere, action.key] : state.loginsStartedHere.filter((key) => key !== action.key) };
    }
    case "page_seen": {
      const unseenPages = remainingUnseen(state, action.session, (id) => id !== action.page);
      return unseenPages === state.unseenPages ? state : { ...state, unseenPages };
    }
    case "track_pages_listing": {
      const pagesListing = withMember(state.pagesListing, action.session, action.listing);
      return pagesListing === state.pagesListing ? state : { ...state, pagesListing };
    }
    case "track_agent_cli_update": {
      if (state.cliUpdatesStartedHere.get(action.agent) === action.from) return state;
      const cliUpdatesStartedHere = new Map(state.cliUpdatesStartedHere);
      if (action.from === undefined) cliUpdatesStartedHere.delete(action.agent);
      else cliUpdatesStartedHere.set(action.agent, action.from);
      return { ...state, cliUpdatesStartedHere };
    }
    case "track_connector_sign_in": {
      const held = state.connectorSignIns.get(action.extension);
      const run = action.run && { ...action.run, epoch: held?.epoch ?? state.snapshotEpoch };
      if (held === run || (held !== undefined && run !== undefined && sameValue(held, run))) return state;
      const connectorSignIns = new Map(state.connectorSignIns);
      if (run === undefined) connectorSignIns.delete(action.extension);
      else connectorSignIns.set(action.extension, run);
      return { ...state, connectorSignIns };
    }
    case "drop_callback_forwards": {
      const gone = action.entries.filter(([key, forward]) => state.callbackForwards.get(key) === forward);
      if (gone.length === 0) return state;
      const callbackForwards = new Map(state.callbackForwards);
      for (const [key] of gone) callbackForwards.delete(key);
      return { ...state, callbackForwards };
    }
    case "track_callback_forward": {
      const held = state.callbackForwards.get(action.key);
      if (held === action.forward) return state;
      const callbackForwards = new Map(state.callbackForwards);
      callbackForwards.set(action.key, action.forward);
      return { ...state, callbackForwards };
    }
    case "track_connection_test": {
      const runningConnectionTests = new Set(state.runningConnectionTests);
      if (action.test === "started") runningConnectionTests.add(action.key);
      else runningConnectionTests.delete(action.key);
      return { ...state, runningConnectionTests };
    }
    case "reconcile_connector_sign_ins": {
      // A run recorded since the listing was asked for is newer than it, and stays. One whose start was answered goes when
      // the listing names another run (or none); one not yet answered stays, as the pending request settles it.
      const gone = [...state.connectorSignIns].filter(([id, run]) => run.action === "sign_in" && run.epoch < action.epoch && run.daemonRun !== undefined && action.waitingRuns.get(id) !== run.daemonRun);
      if (gone.length === 0) return state;
      const connectorSignIns = new Map(state.connectorSignIns);
      for (const [id] of gone) connectorSignIns.delete(id);
      return { ...state, connectorSignIns };
    }
    case "dismiss_account_login":
      return state.accountLogins.includes(action.login) ? { ...state, accountLogins: state.accountLogins.filter((held) => held !== action.login) } : state;
    case "queue_account_switches": {
      // Held apart from `sessions`, which stay as the daemon sent them; what a session shows applies it
      // (`holdsAccountSwitch`).
      const queuedAccountSwitches = action.ids.reduce((held, id) => withMember(held, id, action.queued), state.queuedAccountSwitches);
      return queuedAccountSwitches === state.queuedAccountSwitches ? state : { ...state, queuedAccountSwitches };
    }
    case "native_apps": {
      const seen = new Set(action.seen);
      const unseen = new Set(state.nativeAppsUnseen);
      for (const id of action.asked) {
        if (seen.has(id)) unseen.delete(id);
        else unseen.add(id);
      }
      const apps = sameValue(state.nativeApps, action.agents) ? state.nativeApps : action.agents;
      const held = unseen.size === state.nativeAppsUnseen.size && [...unseen].every((id) => state.nativeAppsUnseen.has(id)) ? state.nativeAppsUnseen : unseen;
      return apps === state.nativeApps && held === state.nativeAppsUnseen ? state : { ...state, nativeApps: apps, nativeAppsUnseen: held };
    }
    case "await_restart":
      return state.restartAwaited === action.awaited ? state : { ...state, restartAwaited: action.awaited };
    case "event": {
      const event = action.event;
      switch (event.type) {
        case "hello":
          return { ...state, daemon: { version: event.daemon_version, generation: event.generation }, daemonUpdateStale: true, restartAwaited: false };
        case "snapshot": {
          const sessions = keepSame(state.sessions, event.sessions, (s) => s.id);
          const messageQueues = snapshotLists(state.messageQueues, event.message_queues);
          return {
            ...state,
            hosts: new Map(event.hosts.map((h) => [h.id, h])),
            workspaces: keepSame(state.workspaces, event.workspaces, (c) => c.id),
            projects: keepSame(state.projects, event.projects, (p) => p.id),
            sessions,
            // A snapshot means either first connect or a lag recovery, and carries no pages either
            // way (see `page_list` in apps/daemon/PROTOCOL.md). Cleared rather than kept, because a hub session
            // that was deleted while this client was behind would otherwise go on holding its
            // pages forever — nothing else ever removes an entry for a session the snapshot no
            // longer lists.
            pages: new Map(),
            questionSets: withoutStaleQuestionSets(state.questionSets, sessions),
            unseenPages: new Map(event.sessions.flatMap(({ id }) => {
              const unseen = state.unseenPages.get(id);
              return unseen ? [[id, unseen] as const] : [];
            })),
            deletedPages: new Map(),
            earlySubmissions: new Map(),
            pagesListing: new Set(),
            listedPages: new Set(),
            snapshotEpoch: state.snapshotEpoch + 1,
            directNoticeSkip: undefined,
            scheduledTasksListing: undefined,
            scheduledTaskRunListings: new Map(),
            trustPrompts: [],
            trustedDirectories: event.trusted_directories,
            sessionRequests: [],
            gitStatuses: keepSame(state.gitStatuses, event.git_statuses, (s) => s.project),
            settings: keepSameFields(state.settings, withDefaults(event.settings)),
            unsentSettings: keepSameUnsent(state.unsentSettings, event.settings),
            providers: sameValue(state.providers, event.providers) ? state.providers : event.providers,
            agentAvailability: new Map(event.agent_availability.map((a) => [a.agent, a])),
            agentCliStatuses: keepSame(state.agentCliStatuses, event.agent_cli_statuses, (s) => s.agent),
            cliUpdatesStartedHere: keepCliUpdatesStillOpen(state.cliUpdatesStartedHere, event.agent_cli_statuses),
            connectorSignIns: keepSignIns(state.connectorSignIns),
            accountQuotas: keepSameQuotas(state.accountQuotas, event.account_quotas),
            accountLogins: event.account_logins,
            loginsStartedHere: state.loginsStartedHere.filter((key) => event.account_logins.some((login) => accountKey(login.agent, login.account) === key)),
            accountSharing: keepSame(state.accountSharing, event.account_sharing.filter(hasSharingState), (sharing) => sharing.account),
            homeDir: event.home_dir,
            host: sameValue(state.host, event.host) ? state.host : event.host,
            attachmentLimits: sameValue(state.attachmentLimits, event.attachments ?? null) ? state.attachmentLimits : (event.attachments ?? null),
            messageQueues,
            dismissedStandingNotices: keptDismissals(state.dismissedStandingNotices, messageQueues),
            heldMessages: snapshotLists(state.heldMessages, event.held_messages),
            keepAwakeHeld: event.keep_awake_held,
            daemonUpdate: sameValue(state.daemonUpdate, event.daemon_update) ? state.daemonUpdate : event.daemon_update,
            daemonUpdateStale: false,
            remoteAccess: sameValue(state.remoteAccess, event.remote_access) ? state.remoteAccess : event.remote_access,
            shellTerminals: keepSame(state.shellTerminals, event.shell_terminals, (t) => t.id),
          };
        }
        case "trusted_directories_updated":
          // The prompts queued are left alone: whether a project's directory really lies under a
          // trusted one is the daemon's call, and it tells this client through the session, whose
          // trust wait ends (`session_upserted`).
          return { ...state, trustedDirectories: event.trusted_directories };
        case "workspace_upserted": {
          if (sameValue(state.workspaces.get(event.workspace.id), event.workspace)) return state;
          const workspaces = new Map(state.workspaces);
          workspaces.set(event.workspace.id, event.workspace);
          return { ...state, workspaces };
        }
        case "workspace_deleted": {
          const workspaces = new Map(state.workspaces);
          workspaces.delete(event.workspace);
          // The daemon's database takes the workspace's projects and sessions with it, and says so
          // only through this one event — a client that kept them would go on offering a terminal
          // and a Resume for a session that no longer exists anywhere.
          const projects = new Map(
            Array.from(state.projects).filter(([, p]) => p.workspace_id !== event.workspace),
          );
          const removed = new Set(
            Array.from(state.sessions.values()).filter((s) => s.workspace_id === event.workspace).map((s) => s.id),
          );
          // Same cascade one level further down: a git status for a project the workspace took
          // with it has nothing left to be about.
          const gitStatuses = new Map(
            Array.from(state.gitStatuses).filter(([projectId]) => projects.has(projectId)),
          );
          return {
            ...withoutSessions(afterTaskDeletion(state), removed),
            workspaces,
            projects,
            gitStatuses,
            shellTerminals: withoutRemovedOwnerTerminals(state.shellTerminals, projects, workspaces),
            ...tasksWithout(state, (task) => task.workspace_id === event.workspace),
          };
        }
        case "session_opened": {
          // A title or status broadcast can arrive before this launch-time reply. Keep the
          // authoritative record if one already exists; otherwise seed the newly opened session.
          if (state.sessions.has(event.session.id)) return state;
          const sessions = new Map(state.sessions);
          sessions.set(event.session.id, event.session);
          return { ...state, sessions };
        }
        case "project_upserted": {
          if (sameValue(state.projects.get(event.project.id), event.project)) return state;
          const projects = new Map(state.projects);
          projects.set(event.project.id, event.project);
          // A project that now has the permission has nothing left to ask: the daemon presses its
          // waiting confirmations itself, whichever agent shows them.
          const trustPrompts = event.project.trust_consent
            ? state.trustPrompts.filter((p) => p.project !== event.project.id)
            : state.trustPrompts;
          if (state.projects.get(event.project.id)?.path !== event.project.path) {
            const gitStatuses = new Map(state.gitStatuses);
            gitStatuses.delete(event.project.id);
            return { ...state, projects, trustPrompts, gitStatuses };
          }
          return { ...state, projects, trustPrompts };
        }
        case "project_deleted": {
          const projects = new Map(state.projects);
          projects.delete(event.project);
          // Same cascade as a deleted workspace, one level down.
          const removed = new Set(
            Array.from(state.sessions.values()).filter((s) => s.project_id === event.project).map((s) => s.id),
          );
          // The daemon sends no event for this; see `gitStatuses` above.
          const gitStatuses = new Map(state.gitStatuses);
          gitStatuses.delete(event.project);
          return {
            ...withoutSessions(afterTaskDeletion(state), removed),
            projects,
            gitStatuses,
            shellTerminals: withoutRemovedOwnerTerminals(state.shellTerminals, projects, state.workspaces),
            ...tasksWithout(state, (task) => task.project_id === event.project),
          };
        }
        case "scheduled_tasks_listed": {
          if (state.scheduledTasksListing === "stale") {
            return { ...state, scheduledTasksListing: undefined, scheduledTasksRefresh: state.scheduledTasksRefresh + 1 };
          }
          const scheduledTasks = keepSame(state.scheduledTasks ?? new Map(), event.tasks, (task) => task.id);
          return { ...state, scheduledTasksListing: undefined, scheduledTasks, scheduledTasksZone: event.time_zone, ...runHistoryOfTasks(state, scheduledTasks) };
        }
        case "scheduled_task_saved":
        case "scheduled_task_upserted": {
          // Only a creation can seed a missing task. A deletion crossing it leaves even that to the broadcast.
          const held = state.scheduledTasks?.get(event.task.id);
          if (event.type === "scheduled_task_saved" && (held || (action.taskDeletionsAtCreation ?? 0) !== state.scheduledTaskDeletions)) return state;
          const next = invalidateTaskListing(state);
          if (!state.scheduledTasks || sameValue(held, event.task)) return next;
          const scheduledTasks = new Map(state.scheduledTasks);
          scheduledTasks.set(event.task.id, event.task);
          return { ...next, scheduledTasks };
        }
        case "scheduled_task_deleted": {
          const next = afterTaskDeletion(state);
          if (!state.scheduledTasks?.has(event.task)) return next;
          const scheduledTasks = new Map(state.scheduledTasks);
          scheduledTasks.delete(event.task);
          return { ...next, scheduledTasks, ...runHistoryOfTasks(state, scheduledTasks) };
        }
        case "scheduled_task_runs_listed": {
          // The whole list, which replaces what is held; not for a task this window knows to be gone.
          if (state.scheduledTasks && !state.scheduledTasks.has(event.task)) return state;
          const listing = state.scheduledTaskRunListings.get(event.task);
          if (listing?.stale) {
            const scheduledTaskRunListings = new Map(state.scheduledTaskRunListings);
            scheduledTaskRunListings.set(event.task, { stale: false, refresh: listing.refresh + 1 });
            return { ...state, scheduledTaskRunListings };
          }
          if (sameValue(state.scheduledTaskRuns.get(event.task), event.runs)) return state;
          const scheduledTaskRuns = new Map(state.scheduledTaskRuns);
          scheduledTaskRuns.set(event.task, event.runs);
          return { ...state, scheduledTaskRuns };
        }
        case "scheduled_task_run_added": {
          // Even the first read may have missed this run. Keep an unread history undefined until the daemon
          // supplies its complete, ordered list.
          const task = event.run.task_id;
          const held = state.scheduledTaskRuns.get(task);
          if (held?.some((run) => run.id === event.run.id)) return state;
          const listing = state.scheduledTaskRunListings.get(task);
          let next = state;
          if ((listing || held) && !listing?.stale) {
            const scheduledTaskRunListings = new Map(state.scheduledTaskRunListings);
            scheduledTaskRunListings.set(task, { request: listing?.request, refresh: listing?.refresh ?? 0, stale: true });
            next = { ...state, scheduledTaskRunListings };
          }
          if (!held) return next;
          const scheduledTaskRuns = new Map(state.scheduledTaskRuns);
          scheduledTaskRuns.set(task, [event.run, ...held].slice(0, RUNS_KEPT));
          return { ...next, scheduledTaskRuns };
        }
        case "session_upserted": {
          // A session's status broadcasts repeat what the store holds as often as they change it.
          if (sameValue(state.sessions.get(event.session.id), event.session)) return state;
          const sessions = new Map(state.sessions);
          sessions.set(event.session.id, event.session);
          // The daemon shows a session at its trust confirmation as `waiting_user`, and publishes
          // that before it broadcasts the prompt, so a status that is anything else, which a session
          // that no longer runs has too, means the confirmation is no longer waiting for an answer
          // here (answered, covered by a permission or a trusted directory, or gone). The agent's own
          // status is read: the hand that questions alone raise is no confirmation. A prompt not
          // yet queued is untouched, and one that is is dropped only by its own session's upsert.
          const trustPrompts = agentStatus(event.session) === "waiting_user"
            ? state.trustPrompts
            : state.trustPrompts.filter((p) => p.session !== event.session.id);
          // A held set the record no longer names is replaced, answered or withdrawn.
          return { ...state, sessions, trustPrompts, questionSets: withoutStaleQuestionSets(state.questionSets, sessions) };
        }
        case "session_deleted":
          return withoutSessions(state, new Set([event.session]));
        case "question_set": {
          // The reply to a `get_question_set` request, and requests and broadcasts are not ordered against each other,
          // so a set that a `session_upserted` has already replaced is no longer the record's and is not kept. A
          // reply with no set says the session has none.
          const { question_set: set } = event;
          if (set === null) {
            if (!state.questionSets.has(event.session)) return state;
            const questionSets = new Map(state.questionSets);
            questionSets.delete(event.session);
            return { ...state, questionSets };
          }
          if (state.sessions.get(event.session)?.pending_question_set?.id !== set.id || state.questionSets.get(event.session)?.id === set.id) return state;
          return { ...state, questionSets: new Map(state.questionSets).set(event.session, set) };
        }
        case "session_message_queue": {
          // A broadcast from a daemon that serves the queue, so a store that took none from the snapshot (one that
          // predates the queue would send no such event) starts holding them here.
          const messageQueues = withList(state.messageQueues, event.session, event.messages);
          return messageQueues === state.messageQueues ? state : { ...state, messageQueues, dismissedStandingNotices: keptDismissals(state.dismissedStandingNotices, messageQueues) };
        }
        case "session_held_messages": {
          const heldMessages = withList(state.heldMessages, event.session, event.messages);
          return heldMessages === state.heldMessages ? state : { ...state, heldMessages };
        }
        case "trust_prompt": {
          if (state.trustPrompts.some((p) => p.session === event.session)) return state;
          // The daemon sends only a confirmation nobody has the permission for, judging a trusted
          // directory by where the project really is on disk, which this client cannot see.
          if (state.projects.get(event.project)?.trust_consent) return state;
          const prompt: TrustPrompt = {
            session: event.session,
            agent: event.agent,
            project: event.project,
            path: event.path,
            trustDir: event.trust_dir,
          };
          return { ...state, trustPrompts: [...state.trustPrompts, prompt] };
        }
        case "session_notice": {
          // Octoboard could not press the session's confirmation: it is left for the person to answer
          // in the terminal, which the notice says, so a prompt still queued for it would ask about
          // something no go-ahead can do any more.
          if (event.code !== CODE.trust_answer_failed) return state;
          const trustPrompts = state.trustPrompts.filter((p) => p.session !== event.session);
          return trustPrompts.length === state.trustPrompts.length ? state : { ...state, trustPrompts };
        }
        case "session_request": {
          if (state.sessionRequests.some((r) => r.requestId === event.request_id)) return state;
          const request = sessionRequestOf(event);
          if (!request) return state;
          return { ...state, sessionRequests: withRequest(state.sessionRequests, request) };
        }
        case "session_request_closed": {
          const sessionRequests = state.sessionRequests.filter((r) => r.requestId !== event.request_id);
          return sessionRequests.length === state.sessionRequests.length ? state : { ...state, sessionRequests };
        }
        case "page_list": {
          // The reply to a `list_pages` request, but requests and broadcasts are not ordered
          // against each other (see "Client to daemon" and "Daemon to client" in
          // `apps/daemon/PROTOCOL.md`), so a `page_created` for a page `show_page` inserted after this
          // reply was computed can have already landed here. Replacing wholesale would drop that
          // page; instead keep the reply's order first, then append whatever locally held page
          // the reply is missing.
          // A `page_created` is always the newest page, so appending after keeps the merged order
          // correct. Pages can also be deleted, and a reply computed before a deletion can be
          // applied after its `pages_deleted`: the deleted ids are remembered and filtered out.
          // A listed page's submission may be older than the one held, or than a `page_submission`
          // heard before the page was held: of the three, the latest revision is kept.
          const existing = state.pages.get(event.session_id) ?? [];
          const deleted = state.deletedPages.get(event.session_id);
          const early = state.earlySubmissions.get(event.session_id);
          const held = new Map(existing.map((p) => [p.id, p]));
          const listed = (deleted ? event.pages.filter((p) => !deleted.has(p.id)) : event.pages).map((p) =>
            mergePage(p, held.get(p.id), early?.get(p.id)),
          );
          const seen = new Set(listed.map((p) => p.id));
          const pages = new Map(state.pages);
          pages.set(event.session_id, [...listed, ...existing.filter((p) => !seen.has(p.id))]);
          const earlySubmissions = withEarlySubmissionsOf(state, event.session_id, withoutEarlySubmissions(early, seen));
          const unseenPages = remainingUnseen(state, event.session_id, (id) => seen.has(id) || held.has(id));
          return {
            ...state, pages, unseenPages, earlySubmissions,
            pagesListing: withMember(state.pagesListing, event.session_id, false),
            listedPages: withMember(state.listedPages, event.session_id, true),
          };
        }
        case "page_created":
        case "page_updated": {
          const { session_id: session, id } = event.page;
          if (state.deletedPages.get(session)?.has(id)) return state;
          const existing = state.pages.get(session) ?? [];
          const held = existing.find((page) => page.id === id);
          if (held && (held.content_revision ?? 0) >= (event.page.content_revision ?? 0)) return state;
          const early = state.earlySubmissions.get(session);
          const page = mergePage(event.page, held, early?.get(id));
          const pages = new Map(state.pages);
          // An edit can arrive before the first listing or even before the original push.
          // Match the store's (created_at, id) order without moving a page we already hold.
          if (held) pages.set(session, existing.map((p) => p.id === id ? page : p));
          else {
            const at = existing.findIndex((p) => p.created_at > page.created_at || (p.created_at === page.created_at && p.id > id));
            pages.set(session, at < 0 ? [...existing, page] : [...existing.slice(0, at), page, ...existing.slice(at)]);
          }
          const earlySubmissions = withEarlySubmissionsOf(state, session, withoutEarlySubmissions(early, [id]));
          const unseenPages = new Map(state.unseenPages);
          unseenPages.set(session, new Set(unseenPages.get(session)).add(id));
          const { created, updated } = state.pageArrivals.get(session) ?? { created: 0, updated: 0 };
          const pageArrivals = new Map(state.pageArrivals).set(session, event.type === "page_created"
            ? { created: created + 1, updated }
            : { created, updated: updated + 1 });
          return { ...state, pages, unseenPages, pageArrivals, earlySubmissions };
        }
        case "page_submission": {
          // Applied only when it is a later revision than the page's: a late announcement of an earlier change
          // (a clearing heard after the next mark) must not undo the later one.
          const heard: PageSubmission = { submission: event.submission, submission_revision: event.submission_revision };
          const existing = state.pages.get(event.session_id);
          const index = existing?.findIndex((p) => p.id === event.page) ?? -1;
          if (!existing || index === -1) {
            // A page this window does not hold yet (its list is still in flight, or computed before the page was
            // stored): remembered until the page arrives, as the list may carry an earlier submission than this.
            // Only for a session this window lists or holds the pages of: for any other the entry would never be
            // taken, and a window hears the submissions of every session.
            if (!existing && !state.pagesListing.has(event.session_id)) return state;
            const early = state.earlySubmissions.get(event.session_id);
            const remembered = early?.get(event.page);
            if (remembered && remembered.submission_revision >= heard.submission_revision) return state;
            return { ...state, earlySubmissions: withEarlySubmissionsOf(state, event.session_id, new Map(early).set(event.page, heard)) };
          }
          const page = withLaterSubmission(existing[index], heard);
          if (page === existing[index]) return state;
          const pages = new Map(state.pages);
          pages.set(event.session_id, existing.map((p, i) => (i === index ? page : p)));
          return { ...state, pages };
        }
        case "pages_deleted": {
          // Kept as an empty list rather than dropped when none is left: the session's pages are
          // still known, and there are none.
          // The ids are remembered even with no list yet, as the reply in flight may hold them.
          const gone = new Set([...(state.deletedPages.get(event.session_id) ?? []), ...event.pages]);
          const deletedPages = new Map(state.deletedPages);
          deletedPages.set(event.session_id, gone);
          const earlySubmissions = withEarlySubmissionsOf(state, event.session_id, withoutEarlySubmissions(state.earlySubmissions.get(event.session_id), event.pages));
          const existing = state.pages.get(event.session_id);
          const unseenPages = remainingUnseen(state, event.session_id, (id) => !gone.has(id));
          if (!existing) return { ...state, deletedPages, unseenPages, earlySubmissions };
          const pages = new Map(state.pages);
          pages.set(event.session_id, existing.filter((page) => !gone.has(page.id)));
          return { ...state, pages, deletedPages, unseenPages, earlySubmissions };
        }
        case "project_git_status": {
          if (sameValue(state.gitStatuses.get(event.status.project), event.status)) return state;
          const gitStatuses = new Map(state.gitStatuses);
          gitStatuses.set(event.status.project, event.status);
          return { ...state, gitStatuses };
        }
        case "shell_terminal_upserted": {
          const terminal = event.shell_terminal;
          if (sameValue(state.shellTerminals.get(terminal.id), terminal)) return state;
          const shellTerminals = new Map(state.shellTerminals);
          shellTerminals.set(terminal.id, terminal);
          return { ...state, shellTerminals };
        }
        case "shell_terminal_deleted": {
          if (!state.shellTerminals.has(event.shell_terminal)) return state;
          const shellTerminals = new Map(state.shellTerminals);
          shellTerminals.delete(event.shell_terminal);
          return { ...state, shellTerminals };
        }
        case "settings_updated": {
          const settings = keepSameFields(state.settings, withDefaults(event.settings));
          const unsentSettings = keepSameUnsent(state.unsentSettings, event.settings);
          return settings === state.settings && unsentSettings === state.unsentSettings ? state : { ...state, settings, unsentSettings };
        }
        case "keep_awake_held_updated":
          return state.keepAwakeHeld === event.keep_awake_held ? state : { ...state, keepAwakeHeld: event.keep_awake_held };
        case "daemon_update_status_updated":
          return sameValue(state.daemonUpdate, event.status) && !state.daemonUpdateStale ? state : { ...state, daemonUpdate: event.status, daemonUpdateStale: false };
        case "direct_access_changed":
          return { ...state, directEpoch: state.directEpoch + 1 };
        case "direct_device_paired":
          if (state.directNoticeSkip === event.device.device) return { ...state, directEpoch: state.directEpoch + 1, directNoticeSkip: undefined };
          return { ...state, directEpoch: state.directEpoch + 1, directNotices: [...state.directNotices.slice(-31), event.device] };
        case "remote_access_updated":
          return sameValue(state.remoteAccess, event.remote_access) ? state : { ...state, remoteAccess: event.remote_access };
        case "agent_availability_updated":
          return { ...state, agentAvailability: new Map(event.agent_availability.map((a) => [a.agent, a])) };
        case "agent_cli_status_updated": {
          if (sameValue(state.agentCliStatuses.get(event.status.agent), event.status)) return state;
          const agentCliStatuses = new Map(state.agentCliStatuses);
          agentCliStatuses.set(event.status.agent, event.status);
          return { ...state, agentCliStatuses };
        }
        case "account_quotas_updated":
          return { ...state, accountQuotas: keepSameQuotas(state.accountQuotas, event.account_quotas) };
        case "account_sharing": {
          const { type: _type, ...sharing } = event;
          const accountSharing = new Map(state.accountSharing);
          if (hasSharingState(sharing)) accountSharing.set(sharing.account, sharing);
          else accountSharing.delete(sharing.account);
          return { ...state, accountSharing };
        }
        case "account_login_updated": {
          const { login } = event;
          const others = state.accountLogins.filter((held) => held.agent !== login.agent || held.account !== login.account);
          const key = accountKey(login.agent, login.account);
          const running = loginIsActive(login);
          return {
            ...state,
            accountLogins: [...others, login],
            loginsStartedHere: running ? state.loginsStartedHere : state.loginsStartedHere.filter((held) => held !== key),
          };
        }
        default:
          return state;
      }
    }
    default:
      return state;
  }
}
