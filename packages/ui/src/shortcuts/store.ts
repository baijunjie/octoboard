import { renamedShortcuts } from "../preferences/workspaceMigration";
import { useState } from "react";

import { readHost } from "../platform/host";
import { CLIENT_SETTING_SCOPE, createPersistedPreference } from "../preferences/persistedPreference";
import { PREFERENCE_KEYS } from "../preferences/preferenceKeys";
import { bindingsEqual, matches, parseBinding, sameKeys, type Binding, type ModifierHost } from "./binding";
import { defaultBinding, isCommandId, REBINDABLE_COMMANDS, type CommandId } from "./commands";
import { validateBinding, type ShortcutProblem } from "./validate";

/** The bindings that differ from the defaults, by command id; a command left out has its default. */
export type Overrides = Partial<Record<CommandId, Binding>>;

/** Every rebindable command's binding, the defaults with `overrides` on top. */
export function effectiveBindings(overrides: Overrides): Record<CommandId, Binding> {
  return Object.fromEntries(REBINDABLE_COMMANDS.map((command) => [command.id, overrides[command.id] ?? command.binding])) as Record<CommandId, Binding>;
}

/** Command ids an older client wrote, each with the command its binding now belongs to. `focusMode` toggled focus
 * mode on one key, which entering and leaving now have one each: its key goes on entering, the way into focus mode
 * from anywhere, while leaving keeps its default and the focus view's exit button. */
const RENAMED_IDS: Readonly<Record<string, CommandId>> = { ...renamedShortcuts, focusMode: "enterFocusMode" };

/** `record` with each entry under an id in `RENAMED_IDS` moved to the command it names, unless the record already
 * has an entry for that command, which then wins and the old one is dropped. */
function withRenamedIds(record: Record<string, unknown>): Record<string, unknown> {
  const entries = Object.entries(record).flatMap(([id, binding]): [string, unknown][] => {
    const current = Object.hasOwn(RENAMED_IDS, id) ? RENAMED_IDS[id] : undefined;
    if (current === undefined) return [[id, binding]];
    return Object.hasOwn(record, current) ? [] : [[current, binding]];
  });
  return Object.fromEntries(entries);
}

/**
 * The overrides a stored or imported value holds, with what cannot stand dropped: an id that names
 * no command, a binding that is not one, one equal to the default, and one that fails
 * `validateBinding` against the bindings the whole set leaves, so a swap or a chain of moves stands
 * whatever order it is written in. Two entries that claim one combination leave the earlier one in
 * the value's own order. `skipped` counts the entries dropped for any reason but being the default
 * already; an entry under an old id (`RENAMED_IDS`) dropped because its successor has an entry of its own is not
 * counted either, its command keeping the entry the value gives it.
 *
 * The value may come from another platform, in a configuration document: each entry is judged as
 * the keys it is on `host` (`onHost`), its `primary` and `other` the modifiers `host` has under those
 * names. An entry those keys cannot be here, or that would take
 * another command's keys here, is dropped and its command keeps this host's default; an entry kept
 * is kept as it is written, never rewritten into another combination, so it means the same again
 * when carried back.
 */
export function sanitizeOverrides(value: unknown, host: ModifierHost): { overrides: Overrides; skipped: number } {
  const overrides: Overrides = {};
  let skipped = 0;
  if (typeof value !== "object" || value === null || Array.isArray(value)) return { overrides, skipped };
  const record = withRenamedIds(value as Record<string, unknown>);
  const candidates: [CommandId, Binding][] = [];
  for (const id of Object.keys(record)) {
    const binding = parseBinding(record[id]);
    if (!isCommandId(id) || !binding) skipped++;
    else if (!sameKeys(binding, defaultBinding(id), host)) candidates.push([id, binding]);
  }
  // Dropping an entry gives its command its default back, which can clash with another entry, so
  // the set is judged again after each drop until none is left to drop.
  for (;;) {
    const effective = effectiveBindings(Object.fromEntries(candidates));
    const drop = candidates.findIndex(([id, binding], index) => {
      const problem = validateBinding(id, binding, effective, host);
      if (!problem) return false;
      if (problem.reason !== "conflict" || !isCommandId(problem.with)) return true;
      const holder = candidates.findIndex(([other]) => other === problem.with);
      return holder === -1 || holder < index;
    });
    if (drop === -1) break;
    candidates.splice(drop, 1);
    skipped++;
  }
  return { overrides: Object.fromEntries(candidates), skipped };
}

/** The user's shortcut overrides, kept in this window's `localStorage`, under its daemon (`CLIENT_SETTING_SCOPE`). They
 * are read when the module loads, before any adapter exists, so they are judged against `readHost()`. */
export const shortcutOverrides = createPersistedPreference<Overrides>(
  PREFERENCE_KEYS.keyboardShortcuts,
  (raw) => {
    if (raw === null) return {};
    try {
      return sanitizeOverrides(JSON.parse(raw), readHost()).overrides;
    } catch {
      return {};
    }
  },
  (value) => (Object.keys(value).length === 0 ? null : JSON.stringify(value)),
  CLIENT_SETTING_SCOPE,
);

export function bindingFor(id: CommandId): Binding {
  return shortcutOverrides.get()[id] ?? defaultBinding(id);
}

/** The command's binding, re-rendering the caller when it changes. */
export function useBinding(id: CommandId): Binding {
  return shortcutOverrides.useValue()[id] ?? defaultBinding(id);
}

/** The command's binding like `useBinding`, but the same object for as long as the keys are the same, for a caller that must not react to a binding set again to what it was. */
export function useStableBinding(id: CommandId): Binding {
  const binding = useBinding(id);
  const [stable, setStable] = useState(binding);
  if (!bindingsEqual(stable, binding)) setStable(binding);
  return stable;
}

/** Every command's binding, re-rendering the caller when any changes. */
export function useBindings(): Record<CommandId, Binding> {
  return effectiveBindings(shortcutOverrides.useValue());
}

/** Whether `event` is the command's key combination as it is bound now. */
export function matchesCommand(id: CommandId, event: KeyboardEvent, host: ModifierHost): boolean {
  return matches(bindingFor(id), event, host);
}

function removeOverride(id: CommandId): void {
  const { [id]: _override, ...rest } = shortcutOverrides.get();
  shortcutOverrides.set(rest);
}

/** Puts the command's default binding back and returns `undefined`, or returns why it cannot be (another command has taken that combination) and changes nothing. */
export function restoreBinding(id: CommandId, host: ModifierHost): ShortcutProblem | undefined {
  const problem = validateBinding(id, defaultBinding(id), effectiveBindings(shortcutOverrides.get()), host);
  if (problem) return problem;
  removeOverride(id);
  return undefined;
}

export function restoreAllBindings(): void {
  shortcutOverrides.set({});
}

/** Binds `id` to `binding` and returns `undefined`, or returns why it cannot be and changes nothing. */
export function setBinding(id: CommandId, binding: Binding, host: ModifierHost): ShortcutProblem | undefined {
  const problem = validateBinding(id, binding, effectiveBindings(shortcutOverrides.get()), host);
  if (problem) return problem;
  if (sameKeys(binding, defaultBinding(id), host)) removeOverride(id);
  else shortcutOverrides.set({ ...shortcutOverrides.get(), [id]: binding });
  return undefined;
}

/** Replaces every override with those the imported `value` holds; says how many stood, how many entries could not, and which overrides were set. */
export function replaceOverrides(value: unknown, host: ModifierHost): { applied: number; skipped: number; overrides: Overrides } {
  const { overrides, skipped } = sanitizeOverrides(value, host);
  shortcutOverrides.set(overrides);
  return { applied: Object.keys(overrides).length, skipped, overrides };
}
