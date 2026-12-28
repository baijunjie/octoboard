// Imports nothing that reads a stored preference as it loads: `frame.tsx` imports this before `prepareStorage` has run.
import type { RemoteDaemonEntry, RemoteDaemonKeyGiveUp, RemoteDaemonsCapability, RemoteDaemonStatus, RemoteDeviceKeyRemoval } from "../platform";
import type { RemoteDaemonsFixture } from "./scenario";

const NEVER = new Promise<never>(() => {});

/** The shell's answer when an entry was removed while its page was open (`REMOVED` in `saved.rs`). */
const REMOVED = "This remote device has been removed.";

const NOT_INSTALLED: RemoteDeviceKeyRemoval = { line: { result: "not_installed" }, privateKeyLeft: null };
const REMOVED_KEY: RemoteDeviceKeyRemoval = { line: { result: "removed" }, privateKeyLeft: null };

/** An optional text as the shell saves it: trimmed, and none where it is blank. */
const trimmed = (value: string | null): string | null => value?.trim() || null;

/** Where the key installed for `entry` last signed in, as the shell keeps it (`Entry::key_place`). */
const keyPlaceOf = ({ deviceKey, host, port, user, fingerprint }: RemoteDaemonEntry) => deviceKey.place ?? { host, port, user, fingerprint, signedIn: false };

/** Why the key installed for `previous` cannot serve it saved as `next`, as the shell decides it (`key_fate`), short of
 * the SSH config, which a scenario has none of. */
function giveUpReason(previous: RemoteDaemonEntry, next: RemoteDaemonEntry): RemoteDaemonKeyGiveUp["reason"] | undefined {
  if (next.auth !== "device") return "sign_in";
  const moved = next.host !== previous.host || next.port !== previous.port || next.user !== previous.user;
  // With nothing pinned there is nothing to tell the server by at another address.
  const samePin = previous.fingerprint === null ? !moved : next.fingerprint === previous.fingerprint;
  if (!moved && samePin) return undefined;
  const place = keyPlaceOf(previous);
  if (next.user !== place.user) return "account";
  const served = place.fingerprint === null || next.fingerprint === null || place.fingerprint === next.fingerprint;
  return samePin && served ? undefined : "host_key";
}

/** The shell's list of remote daemons as a scenario describes it (`RemoteDaemonsFixture`), which the rail's button and
 * the Remote devices page then drive exactly as they drive the desktop app's. Saving and removing change the list kept
 * here and tell the listener, as the shell does (`entries.rs`, `saved.rs`): a save trims the name, host and user (a
 * blank name becomes the host) and the optional texts, and rejects an entry that has been removed; a new entry signs in
 * with a password even where the form asked for this computer's key. A connection ends as the scenario's `outcomes`
 * say, and an update (`action` "update" or "update_and_restart") as its `updates` say, and otherwise never, so the entry
 * that was pressed stays pending. The daemons a launch left behind (`leftBehind`) are those of the scenario that are
 * still saved. One held for the browser is reported as such until it is disconnected, as is one a window holds. This
 * computer's key an entry has installed stays with it at another address of the same user and server, and is taken back
 * by removing the entry, turning the key off, or a save the key cannot serve, which changes nothing until it is sent
 * again as agreed to (`giveUpReason`). The entry then signs in as it did before the key and keeps no line, but keeps
 * the owner's no, and the removal is what the scenario's `keyRemovals` says for it, otherwise the line removed. A
 * connection asked again with the answer to the question about the key (`deviceKey`) never ends either. The shell's
 * windows are not drawn here: opening one does nothing. */
export function fixtureRemoteDaemons({ entries, pairing, status = [], outcomes = {}, updates = {}, updateProgress = {}, leftBehind = [], keyRemovals = {} }: RemoteDaemonsFixture): RemoteDaemonsCapability {
  let list: RemoteDaemonEntry[] = entries.map((entry) => ({ ...entry, deviceKey: { ...entry.deviceKey } }));
  const states: RemoteDaemonStatus[] = status.map((one) => ({ ...one }));
  const listeners = new Set<() => void>();
  let created = 0;
  const changed = () => listeners.forEach((listener) => listener());
  const takeBack = (entry: RemoteDaemonEntry): RemoteDeviceKeyRemoval => (entry.auth === "device" ? (keyRemovals[entry.id] ?? REMOVED_KEY) : NOT_INSTALLED);
  /** The entry as it is once it has no key installed: where it used the key it signs in as it did before it, and it
   * keeps nothing of the key but the owner's no. */
  const withoutKey = (entry: RemoteDaemonEntry): RemoteDaemonEntry => ({
    ...entry,
    auth: entry.auth === "device" ? (entry.deviceKey.previousAuth ?? "password") : entry.auth,
    deviceKey: { declined: entry.deviceKey.declined, file: null, mark: null },
  });
  return {
    direct: async (request) => {
      switch (request.kind) {
        case "inspect": return { kind: "target", name: "Studio Mac", origin: pairing === "official" ? "wss://direct.octoboard.dev" : "wss://connect.example.org", expiresAt: Date.now() + 120000 };
        case "start":
          if (pairing === "failed") return Promise.reject("rejected");
          if (pairing === "sending") return NEVER;
          return { kind: "waiting", code: "582914" };
        case "wait": return NEVER;
        case "rename":
          list = list.map((item) => item.id === request.id ? { ...item, name: request.name } : item);
          changed();
          return { kind: "changed" };
        case "remove":
          list = list.map((item) => item.id === request.id ? { ...item, direct: false } : item);
          changed();
          return { kind: "changed" };
        case "retry": return { kind: "changed" };
        case "cancel": return { kind: "cancelled" };
      }
    },
    list: async () => list.map((entry) => ({ ...entry })),
    status: async () => states.filter(({ id }) => list.some((entry) => entry.id === id)).map((one) => ({ ...one })),
    onChanged: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    save: async (input, confirmed) => {
      const previous = input.id === null ? undefined : list.find((entry) => entry.id === input.id);
      if (input.id !== null && !previous) throw new Error(REMOVED);
      const host = input.host.trim();
      const entry: RemoteDaemonEntry = {
        ...input,
        direct: previous?.direct,
        id: previous?.id ?? `remote-new-${++created}`,
        name: input.name.trim() || host,
        host,
        user: input.user.trim(),
        keyPath: input.auth === "key" ? trimmed(input.keyPath) : null,
        fingerprint: trimmed(input.fingerprint),
        octoboarddPath: trimmed(input.octoboarddPath),
        deviceKey: previous?.deviceKey ?? { declined: false, file: null, mark: null },
      };
      const installed = previous?.auth === "device" ? previous : undefined;
      const reason = installed && giveUpReason(installed, entry);
      if (installed && reason && confirmed !== installed.id) {
        const { host, user } = keyPlaceOf(installed);
        return { keyGiveUp: { reason, host, user, confirmation: installed.id } };
      }
      // Only an entry that already has the key keeps it, where it last signed in; the form cannot ask for one.
      const saved = installed && !reason ? { ...entry, deviceKey: { ...entry.deviceKey, place: keyPlaceOf(installed) } } : withoutKey(entry);
      const keyRemoval = installed && reason ? takeBack(installed) : NOT_INSTALLED;
      list = previous === undefined ? [...list, saved] : list.map((one) => (one.id === saved.id ? saved : one));
      changed();
      return { entry: saved, keyRemoval };
    },
    remove: async (id) => {
      const entry = list.find((one) => one.id === id);
      const keyRemoval = entry ? takeBack(entry) : NOT_INSTALLED;
      list = list.filter((one) => one.id !== id);
      changed();
      return keyRemoval;
    },
    setDeviceKey: async (id, enabled) => {
      const entry = list.find((one) => one.id === id);
      if (!entry) throw new Error(REMOVED);
      const keyRemoval = enabled ? NOT_INSTALLED : takeBack(entry);
      const turned = enabled ? entry : withoutKey(entry);
      list = list.map((one) => (one.id === id ? { ...turned, deviceKey: { ...turned.deviceKey, declined: !enabled } } : one));
      changed();
      return keyRemoval;
    },
    connect: async ({ id, browser, action, deviceKey, switchToSsh }, onProgress) => {
      if (switchToSsh && list.some((one) => one.id === id && one.host && one.direct)) {
        states.push({ id, state: "connected", via: "window" });
        changed();
        return { outcome: "opened" };
      }
      if (browser || states.some((one) => one.id === id && one.via === "browser")) {
        if (!states.some((one) => one.id === id)) states.push({ id, state: "connected", via: "browser" });
        changed();
        return { outcome: "opened_in_browser" };
      }
      const updating = action === "update" || action === "update_and_restart";
      const outcome = updating ? updates[id] : outcomes[id];
      if (updating && outcome === undefined) {
        const progress = updateProgress[id];
        if (progress) onProgress?.(progress);
      }
      return outcome === undefined || (outcome.outcome === "device_key_offered" && deviceKey !== undefined) ? NEVER : outcome;
    },
    disconnect: async (id) => {
      const at = states.findIndex((one) => one.id === id);
      if (at >= 0) states.splice(at, 1);
      changed();
    },
    onHandedOver: () => () => {},
    leftBehind: async () => leftBehind.filter(({ id }) => list.some((entry) => entry.id === id)).map((one) => ({ ...one })),
    onLaunchNotice: () => () => {},
    onPageRequested: () => () => {},
    showMainWindow: async () => {},
    showUpdates: async () => {},
  };
}
