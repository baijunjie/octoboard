import { useSyncExternalStore } from "react";
import { useShallow } from "zustand/react/shallow";

import { raiseError } from "../../components/alerts/raiseError";
import { gitModeWorktree } from "../../project-browser/gitModeWorktree";
import { t } from "../../i18n/language";
import { hostPathRecovery } from "../../errors/errorRecovery";
import { createPersistedPreference } from "../../preferences/persistedPreference";
import { PREFERENCE_KEYS } from "../../preferences/preferenceKeys";
import type { ShellTerminal } from "../../protocol";
import { seedShellTerminal, useDaemonStore, type Daemon, type State } from "../../store";
import { shellTerminalStartSize } from "./shellTerminalGrid";
import { inShellScope, shellScopeKey, type ShellTerminalScope } from "./shellTerminalScope";

/** The shell terminals of `scope`, oldest first: the order their tabs are in. */
export function shellTerminalsOf(state: Pick<State, "shellTerminals">, scope: ShellTerminalScope): ShellTerminal[] {
  return Array.from(state.shellTerminals.values())
    .filter((terminal) => inShellScope(terminal, scope))
    .sort((a, b) => a.created_at - b.created_at);
}

/** `shellTerminalsOf` for a component, which renders again only when one of them changes. */
export function useShellTerminals(scope: ShellTerminalScope): ShellTerminal[] {
  return useDaemonStore(useShallow((state) => shellTerminalsOf(state, scope)));
}

/** How many scopes' active tabs are kept; the ones set longest ago go first. */
const MAX_REMEMBERED = 64;

function parseActive(raw: string | null): Record<string, string> {
  if (raw === null) return {};
  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
    return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
  } catch {
    return {};
  }
}

/** The tab each scope's Terminal panel shows, by terminal id, under the scope's key
 * (`shellScopeKey`): a per-client choice, as the open panels are, so another window keeps its own. */
export const activePreference = createPersistedPreference<Record<string, string>>(
  PREFERENCE_KEYS.activeShellTerminals,
  parseActive,
  (value) => JSON.stringify(value),
  { scope: "daemon" },
);

/** Makes `terminal` the tab `scope`'s Terminal panel shows. */
export function setActiveShellTerminal(scope: ShellTerminalScope, terminal: string): void {
  const scopeKey = shellScopeKey(scope);
  const current = activePreference.get();
  if (current[scopeKey] === terminal) return;
  const kept = Object.entries(current).filter(([key]) => key !== scopeKey).slice(-(MAX_REMEMBERED - 1));
  activePreference.set({ ...Object.fromEntries(kept), [scopeKey]: terminal });
}

/** The tab `scope`'s Terminal panel shows among `terminals`: the one last chosen while it is
 * still there; once it is gone, the one `replacements` names for it (the tab next to one closed
 * from the panel), followed on while that is gone too; otherwise the newest. None while the
 * scope has no terminal. */
export function useActiveShellTerminal(scope: ShellTerminalScope, terminals: readonly ShellTerminal[], replacements: ReadonlyMap<string, string> = new Map()): string | undefined {
  const present = (id: string | undefined) => id !== undefined && terminals.some((terminal) => terminal.id === id);
  let candidate: string | undefined = activePreference.useValue()[shellScopeKey(scope)];
  const seen = new Set<string>();
  while (candidate !== undefined && !present(candidate) && !seen.has(candidate)) {
    seen.add(candidate);
    candidate = replacements.get(candidate);
  }
  return present(candidate) ? candidate : terminals.at(-1)?.id;
}

/** How many starts are in flight per scope (by `shellScopeKey`), so one start finishing does not end
 * the pending state of another. */
const starting = new Map<string, number>();
/** The starts still pending per scope, oldest first, one of which an `ifNone` start joins instead
 * of starting a second shell. A start leaves once it settles, whatever order they settle in. */
const inFlight = new Map<string, Set<Promise<string | undefined>>>();
const startingListeners = new Set<() => void>();
// A new set on each change, as `useSyncExternalStore` compares snapshots by identity.
let startingSnapshot: ReadonlySet<string> = new Set();

function setStarting(key: string, on: boolean): void {
  const count = (starting.get(key) ?? 0) + (on ? 1 : -1);
  if (count > 0) starting.set(key, count);
  else starting.delete(key);
  startingSnapshot = new Set(starting.keys());
  startingListeners.forEach((listener) => listener());
}

function subscribeStarting(listener: () => void): () => void {
  startingListeners.add(listener);
  return () => startingListeners.delete(listener);
}

/** Whether a shell terminal is being started for `scope`: the panel shows that instead of its
 * empty state, which would offer a second start. */
export function useShellTerminalStarting(scope: ShellTerminalScope): boolean {
  return useSyncExternalStore(subscribeStarting, () => startingSnapshot).has(shellScopeKey(scope));
}

/** Where a shell starts, when it is not in the worktree the project's Git mode shows: the
 * project's own directory, or a worktree's, and a folder below it, as a wire path. */
export interface ShellTerminalPlace {
  worktree?: string;
  path?: string;
}

/** How long a request to focus a started terminal stays good, for a panel that never shows it. */
const FOCUS_REQUEST_MS = 5000;

/** The terminal a start from outside the panel asked to have focused, until the panel shows it. */
let focusRequested: { terminal: string; at: number } | undefined;

/** Whether `terminal` is the one a start asked to focus once shown; asking takes the request,
 * which a terminal that is shown takes whether or not it is acted on. */
export function takeShellTerminalFocus(terminal: string): boolean {
  const request = focusRequested;
  if (request?.terminal !== terminal) return false;
  focusRequested = undefined;
  return Date.now() - request.at < FOCUS_REQUEST_MS;
}

/**
 * Starts a shell terminal for `scope` and makes it the scope's tab once the daemon has it. A
 * project's starts in `place`, or in the worktree its Git mode shows (`gitModeWorktree`) when none
 * is given, the project's own directory when it shows none; a workspace's starts in the home
 * directory, and takes no `place`. `focus` asks the panel to focus the terminal once it
 * shows it, for a start made from outside the panel (`takeShellTerminalFocus`). `ifNone` starts one
 * only while the scope has none and none is being started, as opening the Terminal panel does;
 * while one is being started it resolves with the result of the earliest start still pending
 * instead of starting another. A refusal is reported as an error. Resolves with the new terminal's
 * id, or nothing when none was started.
 */
export function startShellTerminal(
  daemon: Pick<Daemon, "request" | "store">,
  scope: ShellTerminalScope,
  { ifNone = false, place, focus = false }: { ifNone?: boolean; place?: ShellTerminalPlace; focus?: boolean } = {},
): Promise<string | undefined> {
  const key = shellScopeKey(scope);
  if (ifNone) {
    const earliest = inFlight.get(key)?.values().next().value;
    if (earliest) return earliest;
    if (shellTerminalsOf(daemon.store.getState(), scope).length > 0) return Promise.resolve(undefined);
  }
  const pending = inFlight.get(key) ?? new Set();
  inFlight.set(key, pending);
  const started: Promise<string | undefined> = createShellTerminal(daemon, scope, place, focus).finally(() => {
    pending.delete(started);
    if (pending.size === 0 && inFlight.get(key) === pending) inFlight.delete(key);
  });
  pending.add(started);
  return started;
}

/** The request fields of a place, leaving out what it does not name. */
function placeFields({ worktree, path }: ShellTerminalPlace): ShellTerminalPlace {
  return { ...(worktree !== undefined && { worktree }), ...(path !== undefined && { path }) };
}

async function createShellTerminal(daemon: Pick<Daemon, "request" | "store">, scope: ShellTerminalScope, place: ShellTerminalPlace | undefined, focus: boolean): Promise<string | undefined> {
  const key = shellScopeKey(scope);
  setStarting(key, true);
  try {
    const where = scope.kind === "workspace" ? { workspace: scope.workspace } : { project: scope.project, ...placeFields(place ?? { worktree: gitModeWorktree(scope.project) }) };
    // The shell starts at the grid its view will be shown at, so its first prompt is drawn for that width.
    const size = await shellTerminalStartSize(key);
    const reply = await daemon.request({ type: "create_shell_terminal", ...where, ...size });
    if (focus) focusRequested = { terminal: reply.shell_terminal.id, at: Date.now() };
    // The broadcast of the record can come after this reply; seeded here (a record the broadcast
    // already brought stands), the pending state never ends on a store without it.
    seedShellTerminal(daemon.store, reply.shell_terminal);
    setActiveShellTerminal(scope, reply.shell_terminal.id);
    return reply.shell_terminal.id;
  } catch (err) {
    raiseError(err, { title: t("shellTerminal.newFailedTitle"), recovery: place?.path ? hostPathRecovery(err) : undefined });
    return undefined;
  } finally {
    setStarting(key, false);
  }
}

/** Closes only the terminals this scope held at the explicit panel close. The daemon checks
 * whether each is idle now; the client's periodically refreshed busy flag may already be stale. */
export async function closeIdleShellTerminals(daemon: Pick<Daemon, "request" | "store">, scope: ShellTerminalScope): Promise<void> {
  const state = daemon.store.getState();
  if (!state.settings.auto_close_idle_shell_terminals) return;
  await Promise.all(shellTerminalsOf(state, scope).map(async (terminal) => {
    try {
      await daemon.request({ type: "close_shell_terminal", shell_terminal: terminal.id, only_if_idle: true });
    } catch (err) {
      raiseError(err, { title: t("shellTerminal.closeFailedTitle") });
    }
  }));
}
