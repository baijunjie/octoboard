import { CLIENT_SETTING_SCOPE, createPersistedPreference } from "../preferences/persistedPreference";
import { PREFERENCE_KEYS } from "../preferences/preferenceKeys";
import type { Binding } from "../shortcuts/binding";

/** Whether the message composer shows below the selected session's terminal: the user's choice in Settings, off by
 * default and kept by this client for itself in its `localStorage` (each window its own, under its daemon:
 * `CLIENT_SETTING_SCOPE`), never by the daemon: the phone may use the composer while the Mac uses the terminal. */
export const sessionComposerEnabled = createPersistedPreference<boolean>(
  PREFERENCE_KEYS.sessionComposer,
  (raw) => raw === "true",
  (value) => (value ? "true" : null),
  CLIENT_SETTING_SCOPE,
);

/** The keys that can send a message from the composer: `enter` (Enter sends, Shift Enter starts a new line) and
 * `primary_enter` (⌘ Enter on a Mac, Ctrl Enter elsewhere, which sends while Enter starts a new line). The two names are
 * the ones a configuration document carries (`composer_send_key`). */
export const COMPOSER_SEND_KEYS = ["enter", "primary_enter"] as const;
export type ComposerSendKey = (typeof COMPOSER_SEND_KEYS)[number];

/** What each send key means: the key that sends and the one that starts a new line. The one source the key's names, its
 * key caps and the composer's key handling are read from. (⌘ Enter or Ctrl Enter sends under either setting; `sendsMessage`
 * adds that.) Its readers take only Enter with an optional primary modifier or Shift, and match `event.key === "Enter"`
 * rather than `matches()`, which would leave out NumpadEnter. */
export const SEND_KEY_BINDINGS: Record<ComposerSendKey, { send: Binding; newLine: Binding }> = {
  enter: { send: { code: "Enter" }, newLine: { code: "Enter", shift: true } },
  primary_enter: { send: { code: "Enter", primary: true }, newLine: { code: "Enter" } },
};

export function isComposerSendKey(value: unknown): value is ComposerSendKey {
  return COMPOSER_SEND_KEYS.includes(value as ComposerSendKey);
}

/** The key that sends from the message composer: the user's choice in Settings, Enter by default and kept by this client
 * for itself as `sessionComposerEnabled` is. */
export const composerSendKey = createPersistedPreference<ComposerSendKey>(
  PREFERENCE_KEYS.composerSendKey,
  (raw) => (isComposerSendKey(raw) ? raw : "enter"),
  (value) => (value === "enter" ? null : value),
  CLIENT_SETTING_SCOPE,
);
