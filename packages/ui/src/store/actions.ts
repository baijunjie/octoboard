import type { StoreApi } from "zustand";

import type { AccountLogin, Agent, Event, ShellTerminal } from "../protocol";
import { reducer } from "./reducer";
import { accountKey } from "../accounts/accountRecords";
import type { CallbackForward, ConnectorSignInNote, State } from "./state";

/** Notes that this window is starting the login of an account, so that it opens the authorization page when it
 * comes (`tracked`), or that it is not any more: the page has been opened, or the request was refused. */
export function trackAccountLogin(store: StoreApi<State>, agent: Agent, account: string | null, tracked: boolean): void {
  store.setState((state) => reducer(state, { kind: "track_account_login", key: accountKey(agent, account), tracked }));
}

/** A list can replace changes made before it was requested. Both the page (including stand-in daemons) and
 * a request made directly on the connection start from this point. */
export function beginScheduledTasksListing(store: StoreApi<State>): void {
  if (store.getState().scheduledTasksListing !== "pending") store.setState({ scheduledTasksListing: "pending" });
}

/** Starts a fresh read for just this task. The connection attaches a token to distinguish overlapping reads. */
export function beginScheduledTaskRunsListing(store: StoreApi<State>, task: string, request?: number): void {
  const state = store.getState();
  if (state.scheduledTasks && !state.scheduledTasks.has(task)) return;
  const held = state.scheduledTaskRunListings.get(task);
  if (request === undefined && held && !held.stale) return;
  const scheduledTaskRunListings = new Map(state.scheduledTaskRunListings);
  scheduledTaskRunListings.set(task, { request, stale: false, refresh: held?.refresh ?? 0 });
  store.setState({ scheduledTaskRunListings });
}

/** Notes that this window asked for `session`'s pages (`listing`) and has no `page_list` for them yet, or that it no
 * longer waits for one: the request failed. A `page_submission` heard for a page of a session in neither case, nor
 * holding pages, is dropped rather than remembered. */
export function trackPagesListing(store: StoreApi<State>, session: string, listing: boolean): void {
  store.setState((state) => reducer(state, { kind: "track_pages_listing", session, listing }));
}

/** Notes that `session`'s page `page` has been on screen in its Report panel, which takes it off the session's unseen
 * count in this window. */
export function markPageSeen(store: StoreApi<State>, session: string, page: string): void {
  store.setState((state) => reducer(state, { kind: "page_seen", session, page }));
}

/** Notes that this window asked for an update of `agent`'s CLI, `from` being the `started_at` of the update its status
 * held then (null for none), or that it has not any more (`from` undefined): the update ended, or the request was
 * refused. */
export function trackAgentCliUpdate(store: StoreApi<State>, agent: Agent, from: number | null | undefined): void {
  store.setState((state) => reducer(state, { kind: "track_agent_cli_update", agent, from }));
}

/** Notes the sign-in or sign-out of a connector's server this window asked for (`run`), or that there is none any more
 * (`run` undefined): it ended, was cancelled, or the request was refused. */
export function trackConnectorSignIn(store: StoreApi<State>, extension: string, run: ConnectorSignInNote | undefined): void {
  store.setState((state) => reducer(state, { kind: "track_connector_sign_in", extension, run }));
}

/** Drops the callback forwards `entries` (key and entry) in one update, each only where the store still holds that
 * very entry: a sign-in that ended, or a forward the shell no longer holds. */
export function dropCallbackForwards(store: StoreApi<State>, entries: readonly (readonly [string, CallbackForward])[]): void {
  if (entries.length === 0) return;
  store.setState((state) => reducer(state, { kind: "drop_callback_forwards", entries }));
}

/** Notes where the forward of the loopback callback of the sign-in `key` (`callbackSignInKey`) stands. */
export function trackCallbackForward(store: StoreApi<State>, key: string, forward: CallbackForward): void {
  store.setState((state) => reducer(state, { kind: "track_callback_forward", key, forward }));
}

/** Notes that this window started the connection test of the server `key` (`signInKey`), or that it ended, answered or
 * refused. */
export function trackConnectionTest(store: StoreApi<State>, key: string, test: "started" | "ended"): void {
  store.setState((state) => reducer(state, { kind: "track_connection_test", key, test }));
}

/** Drops the sign-ins this window held from before the snapshot numbered `epoch` that a library listing read since says
 * no longer wait (`waitingRuns`, the `connector_sign_in.waiting_run` of each connector that has one, by connector id):
 * their end was lost with the connection. A run recorded in `epoch` or later is newer than the listing and stays. */
export function reconcileConnectorSignIns(store: StoreApi<State>, waitingRuns: ReadonlyMap<string, number>, epoch: number): void {
  store.setState((state) => reducer(state, { kind: "reconcile_connector_sign_ins", waitingRuns, epoch }));
}

/** Adds `ids` to the sessions account-switch batches have not finished with, or takes them out
 * (`queued` false): only these ids change, so batches that overlap in time never undo each other.
 * Such a session shows as switching its account alongside the ones the daemon says are
 * (`holdsAccountSwitch`). */
export function setAccountSwitchesQueued(store: StoreApi<State>, ids: readonly string[], queued: boolean): void {
  store.setState((state) => reducer(state, { kind: "queue_account_switches", ids, queued }));
}

/** Drops an ended login from the state, once the user has seen its outcome or it has cleared itself. Does nothing
 * when the login is not the one held, since the account's next login is a new object. */
export function dismissAccountLogin(store: StoreApi<State>, login: AccountLogin): void {
  store.setState((state) => reducer(state, { kind: "dismiss_account_login", login }));
}

/** Records which agents' desktop applications the daemon's host has installed, and, for the sessions `asked` about,
 * which of them (`seen`) the applications can see, as `probe_native_apps` answered. */
export function setNativeApps(store: StoreApi<State>, agents: readonly Agent[], asked: readonly string[], seen: readonly string[]): void {
  store.setState((state) => reducer(state, { kind: "native_apps", agents, asked, seen }));
}

/** Marks that this window asked the daemon to restart, or that the daemon refused it; the next `hello` ends it. */
export function setRestartAwaited(store: StoreApi<State>, awaited: boolean): void {
  store.setState((state) => reducer(state, { kind: "await_restart", awaited }));
}

/** Hides a standing notice of a session (`standingNoticeKey`) in this window, until a notice of another key replaces
 * it: the daemon keeps it, and other windows still show it. */
export function dismissStandingNotice(store: StoreApi<State>, key: string): void {
  store.setState((state) => reducer(state, { kind: "dismiss_standing_notice", key }));
}

/** Applies a daemon `event` to the store, as the daemon connection does for each one it receives. */
export function applyDaemonEvent(store: StoreApi<State>, event: Event): void {
  store.setState((state) => reducer(state, { kind: "event", event }));
}

/** Holds `terminal` as a `shell_terminal_upserted` for it would, unless the store already holds that
 * id. A request's reply and the broadcast of the same change arrive in no fixed order, so a caller
 * that acts on the reply seeds the record first; a record already held came from a broadcast, which
 * is at least as new as the reply, so it stands, and the broadcast of the same creation arriving
 * later changes nothing. */
export function seedShellTerminal(store: StoreApi<State>, terminal: ShellTerminal): void {
  if (store.getState().shellTerminals.has(terminal.id)) return;
  applyDaemonEvent(store, { type: "shell_terminal_upserted", shell_terminal: terminal });
}
