import { PREFERENCE_KEYS as keys } from "./preferenceKeys";

const legacyKeys: ReadonlyMap<string, string> = new Map([
  [keys.sidebarWorkspace, "octoboard.sidebarConsole"],
  [keys.projectFocusIncludeHubSessions, "octoboard.projectFocusIncludeConsoleSessions"],
]);

export const renamedShortcuts = {
  nextConsoleSession: "nextHubSession",
  previousConsoleSession: "previousHubSession",
} as const;

function currentValue(key: string, raw: string): string {
  if (key === keys.sidebarFocus) return raw.replace(/^consoleSession:/, "hubSession:");
  if (key !== keys.keyboardShortcuts && key !== keys.panelStacks && key !== keys.activeShellTerminals) return raw;
  const record: unknown = JSON.parse(raw);
  if (!record || typeof record !== "object" || Array.isArray(record)) return raw;
  const entries = Object.entries(record);
  let changed = false;
  const migrated = entries.flatMap(([name, value]) => {
    const current = key === keys.activeShellTerminals ? name.replace(/^console:/, "workspace:")
      : key === keys.panelStacks ? (name === "console" ? "workspace" : name)
        : Object.entries(renamedShortcuts).find(([old]) => old === name)?.[1] ?? name;
    if (name === current) return [[name, value]];
    changed = true;
    return Object.hasOwn(record, current) ? [] : [[current, value]];
  });
  return changed ? JSON.stringify(Object.fromEntries(migrated)) : raw;
}

/** Migrate only the scope being read. A failed write must leave the only stored copy intact. */
export function readMigratedPreference(storageKey: string): string | null {
  const key = storageKey.split("@", 1)[0]!;
  const old = legacyKeys.get(key);
  const previous = old && old + storageKey.slice(key.length);
  let value = localStorage.getItem(storageKey);
  try {
    const legacy = previous ? localStorage.getItem(previous) : null;
    const raw = value ?? legacy;
    if (raw === null) return null;
    const migrated = currentValue(key, raw);
    const write = value !== migrated;
    value = migrated;
    if (write) localStorage.setItem(storageKey, migrated);
    if (previous && legacy !== null) localStorage.removeItem(previous);
  } catch {
    // Invalid JSON stays with the preference parser. Read-only storage still supplies its value.
  }
  return value;
}
