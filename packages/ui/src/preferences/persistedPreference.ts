import { readMigratedPreference } from "./workspaceMigration";
import { useSyncExternalStore } from "react";

export interface PersistedPreference<T> {
  /** Makes `value` current for every subscriber; with `persist: false` it is kept in memory only,
   * until `persist()` writes it (a value changing many times in a row, such as a drag). */
  set(value: T, options?: { persist?: boolean }): void;
  /** Writes the current value to storage. */
  persist(): void;
  /** The current value, for code outside React. */
  get(): T;
  /** Calls `listener` after every change of the value; returns the function that unsubscribes. */
  subscribe(listener: () => void): () => void;
  /** The current value, shared module-wide, and re-rendering the caller whenever it changes. */
  useValue(): T;
  /**
   * Has this preference take up the value another window of the application stores under its key, as an application
   * preference, and a daemon-scoped one with `follow`, does from the start. For a daemon-scoped one without it, in a
   * window that has no daemon of its own and so shows the local daemon's value. Idempotent.
   */
  followStorage?(): void;
}

/**
 * Whose a preference is, when the application shows several daemons, each in a window of its own:
 *
 * - `application`: the application's, shared by every window. A change one window makes is taken up
 *   by the others as it is stored (the `storage` event, which the browser sends every other page of
 *   the same origin).
 * - `daemon`: what a window remembers of its daemon (the selected workspace, the file browsers' state),
 *   kept under that daemon's identity (`daemonScopedKey`), so the window of another daemon neither
 *   changes nor removes it. `inherit` reads the application's value under the bare key when the
 *   daemon has none of its own yet, for a layout a new daemon's window starts from; under a daemon's key a value
 *   whose serialization is "nothing" (its default) is then stored as `OWN_DEFAULT` instead of removed, so a window
 *   that chose the default keeps it rather than falling back to the bare key again. `inherit: "once"` also stores the
 *   value it starts from under the daemon's key as it is read, so a later change under the bare key no longer reaches
 *   it. `follow` has it take up a change another window stores under the same key, as an application preference
 *   does: between the windows that keep the bare key (the local daemon's, the tray flyout, a browser's tabs), since no
 *   two windows show the same remote daemon.
 */
export type PreferenceScope =
  | { scope?: "application" }
  | { scope: "daemon"; inherit?: boolean | "once"; follow?: boolean };

/** What a daemon-scoped preference that inherits stores, under a daemon's key, for a value whose serialization is
 * nothing: the window's own choice of the default, read as `null` by `parse`. `index.html`'s theme bootstrap reads it
 * as no light or dark choice, which is "system", without falling back. */
export const OWN_DEFAULT = "octoboard.default";

/**
 * The scope of a setting the client keeps for itself rather than the daemon (the appearance, the sort, the keyboard
 * shortcuts and the like): each window keeps its own, under its daemon, so a remote daemon's window neither changes
 * nor follows the local one's; a remote daemon's window starts from the local one's the first time it reads the
 * setting.
 */
export const CLIENT_SETTING_SCOPE: PreferenceScope = { scope: "daemon", inherit: "once", follow: true };

/** The scope of a window's layout (the panes, their sizes, a split): each window's, so kept per daemon, and a daemon's
 * window starts from the application's while it has none of its own. */
export const LAYOUT_SCOPE: PreferenceScope = { scope: "daemon", inherit: true };

let windowDaemonIdentity: string | undefined;

/**
 * Sets the identity this window's daemon-scoped preferences are kept under (`daemonIdentity` of the platform layer,
 * which the entry hands in, `src/preferenceIdentity.ts`): `undefined`, the default, for the local daemon's window.
 * Called before any preference is created, since each reads its stored value as it is created.
 */
export function setPreferenceDaemonIdentity(identity: string | undefined): void {
  windowDaemonIdentity = identity;
}

/**
 * The `localStorage` key a preference of `scope` kept under `key` is stored at in this window: the key
 * itself for the application's, and for the local daemon's (whose window has no identity, so what it
 * kept before there were several daemons still applies); `key@identity` for another daemon's.
 */
export function storageKeyFor(key: string, scope: PreferenceScope["scope"], identity: string | undefined = windowDaemonIdentity): string {
  return scope === "daemon" && identity !== undefined ? `${key}@${identity}` : key;
}

function readStorage(key: string): string | null {
  try {
    return readMigratedPreference(key);
  } catch {
    return null;
  }
}

/**
 * A user preference kept in `localStorage` under `key` (one of `PREFERENCE_KEYS` in `preferenceKeys.ts`)
 * and shared by every caller in the page; `options` says whose it is (`PreferenceScope`, the application's
 * by default).
 * `parse` turns the stored text (`null` when there is none, or storage is unavailable) into the
 * value, falling back to the default itself; `serialize` returns the text to store, or `null` to
 * remove the entry. Every storage access is guarded: without storage a choice lasts for the page
 * load only.
 */
export function createPersistedPreference<T>(
  key: string,
  parse: (raw: string | null) => T,
  serialize: (value: T) => string | null,
  options: PreferenceScope = {},
): PersistedPreference<T> {
  const storageKey = storageKeyFor(key, options.scope);
  // Under a daemon's own key, with a fallback to the bare key.
  const inherits = options.scope === "daemon" && !!options.inherit && storageKey !== key;
  const read = (raw: string | null) => parse(inherits && raw === OWN_DEFAULT ? null : raw);
  let stored = readStorage(storageKey);
  const inherited = stored === null && inherits;
  if (inherited) stored = readStorage(key);
  let value = read(stored);
  const listeners = new Set<() => void>();

  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  const getValue = () => value;

  const persist = () => {
    try {
      const raw = serialize(value) ?? (inherits ? OWN_DEFAULT : null);
      if (raw === null) localStorage.removeItem(storageKey);
      else localStorage.setItem(storageKey, raw);
    } catch {
      // Storage unavailable: the choice then lasts for this page load only.
    }
  };

  let following = false;
  const followStorage = () => {
    if (following || typeof window === "undefined") return;
    following = true;
    window.addEventListener("storage", (event) => {
      if (event.key !== storageKey) return;
      try {
        if (event.storageArea !== localStorage) return;
      } catch {
        return;
      }
      value = read(event.newValue);
      for (const listener of listeners) listener();
    });
  };
  if (options.scope !== "daemon" || options.follow) followStorage();
  if (inherited && options.scope === "daemon" && options.inherit === "once") persist();

  return {
    set(next, { persist: write = true } = {}) {
      value = next;
      if (write) persist();
      for (const listener of listeners) listener();
    },
    persist,
    get: getValue,
    subscribe,
    useValue: () => useSyncExternalStore(subscribe, getValue),
    followStorage,
  };
}
