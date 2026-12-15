// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";

import { LanguageProvider } from "../i18n/react";
import type { PlatformAdapter, UpdaterCapability } from "../platform";
import { PlatformProvider } from "../platform/react";
import type { DaemonUpdateStatus } from "../protocol";
import { DaemonProvider } from "../store";
import { BROWSER_HOST } from "../test/hosts";
import { fakeTimers } from "../test/clock";
import { testDaemon } from "../test/testDaemon";
import { CHECK_INTERVAL_MS, FIRST_CHECK_DELAY_MS, type UpdateStore } from "./updateStore";
import { answerDaemonUpdateRequest } from "./daemonUpdateTestSupport";
import { UpdatesProvider, useRemoteDaemonUpdates, useRemoteDaemonUpdateStore, useRemoteDaemonUpdatesSection, useUpdates, useUpdateSelector, useUpdateStore } from "./UpdatesProvider";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => localStorage.clear());

const IDLE: DaemonUpdateStatus = { phase: "idle", available: null, progress: null, installed: null, last_check: null, install: null, manual: null, updated_from: null, installs_version: true };

/** The version the desktop application's shell reports, distinct from the daemon's so a state says whose store it is. */
const SHELL_VERSION = "7.7.7";
const DAEMON_VERSION = __OCTOBOARD_VERSION__;

function updaterOf(check: UpdaterCapability["check"] = async () => undefined): UpdaterCapability {
  return { currentVersion: async () => SHELL_VERSION, check, install: async () => {} };
}

/** Mounts the provider the way `AppRoot` nests it: inside the daemon's provider (when `daemonUpdate` is given, the daemon is
 * there with that status; `undefined` mounts none), under a platform with or without an updater. */
function mount({ updater, daemonUpdate, firstCheckDelayMs }: { updater?: UpdaterCapability; daemonUpdate?: DaemonUpdateStatus | null; firstCheckDelayMs?: number | null }) {
  const request = vi.fn(answerDaemonUpdateRequest);
  const daemon = daemonUpdate === undefined ? undefined : testDaemon({ state: { daemon: { version: DAEMON_VERSION, generation: 1 }, daemonUpdate }, request });
  let store: UpdateStore | undefined;
  const Capture = () => {
    store = useUpdateStore();
    return null;
  };
  const platform: PlatformAdapter = updater ? { kind: "tauri", host: BROWSER_HOST, updater } : { kind: "browser", host: BROWSER_HOST };
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  onTestFinished(() => {
    act(() => root.unmount());
    container.remove();
  });
  const providers = (
    <UpdatesProvider firstCheckDelayMs={firstCheckDelayMs}>
      <Capture />
    </UpdatesProvider>
  );
  act(() =>
    root.render(
      <PlatformProvider value={platform}>
        <LanguageProvider>{daemon ? <DaemonProvider value={daemon}>{providers}</DaemonProvider> : providers}</LanguageProvider>
      </PlatformProvider>,
    ),
  );
  return { store: () => store, daemon, request };
}

it("provides the desktop store where the platform has an updater, whatever the daemon says of its own update", async () => {
  const check = vi.fn(async () => undefined);
  const { store, request } = mount({ updater: updaterOf(check), daemonUpdate: IDLE, firstCheckDelayMs: null });
  await act(async () => void (await store()!.check("manual")));
  expect(check).toHaveBeenCalledOnce();
  expect(request).not.toHaveBeenCalled();
  // The version is the shell's, not the connected daemon's.
  expect(store()!.getState().currentVersion).toBe(SHELL_VERSION);
});

it("provides the desktop store for the desktop application connected to a daemon that updates nothing", () => {
  const { store } = mount({ updater: updaterOf(), daemonUpdate: null, firstCheckDelayMs: null });
  expect(store()).toBeDefined();
});

it("provides the daemon's store where there is no updater and the daemon updates itself, and its checks are requests", async () => {
  const { store, request } = mount({ daemonUpdate: IDLE, firstCheckDelayMs: null });
  expect(store()).toBeDefined();
  expect(store()!.getState().currentVersion).toBe(DAEMON_VERSION);
  await act(async () => void (await store()!.check("manual")));
  expect(request).toHaveBeenCalledExactlyOnceWith({ type: "check_daemon_update" });
});

it("provides nothing without an updater where the daemon does not update itself, or where there is no daemon", () => {
  expect(mount({ daemonUpdate: null }).store()).toBeUndefined();
  expect(mount({}).store()).toBeUndefined();
});

it("starts offering the daemon's update when the first status of an update arrives, and stops when it goes", () => {
  const { store, daemon } = mount({ daemonUpdate: null });
  expect(store()).toBeUndefined();
  act(() => daemon!.store.setState({ daemonUpdate: IDLE }));
  expect(store()).toBeDefined();
  act(() => daemon!.store.setState({ daemonUpdate: null }));
  expect(store()).toBeUndefined();
});

it("makes no automatic request of its own for the daemon's update: the daemon looks by itself", async () => {
  fakeTimers();
  const { request } = mount({ daemonUpdate: IDLE });
  await act(async () => vi.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS + 2 * CHECK_INTERVAL_MS));
  expect(request).not.toHaveBeenCalled();
});

/** Makes this window the application's window of a daemon elsewhere, as the desktop shell opens it. */
function inRemoteWindow() {
  vi.stubGlobal("__TAURI_INTERNALS__", {});
  window.history.replaceState({}, "", "/?remote=server&daemon=me%40server");
  onTestFinished(() => {
    window.history.replaceState({}, "", "/");
    vi.unstubAllGlobals();
  });
}

it.each([
  ["the platform has an updater and the daemon updates itself", { updater: updaterOf(), daemonUpdate: IDLE }],
  ["the platform has an updater and the daemon updates nothing", { updater: updaterOf(), daemonUpdate: null }],
  ["the platform has an updater and there is no daemon", { updater: updaterOf() }],
  ["the daemon updates itself and the platform has no updater", { daemonUpdate: IDLE }],
] as const)("provides no store in the window of a daemon elsewhere, and makes no check or request: %s", async (_name, setup) => {
  inRemoteWindow();
  fakeTimers();
  const check = vi.fn(async () => undefined);
  const updater = "updater" in setup ? updaterOf(check) : undefined;
  const { store, request } = mount({ ...setup, updater, firstCheckDelayMs: 0 });
  expect(store()).toBeUndefined();
  await act(async () => vi.advanceTimersByTimeAsync(FIRST_CHECK_DELAY_MS + 2 * CHECK_INTERVAL_MS));
  expect(check).not.toHaveBeenCalled();
  expect(request).not.toHaveBeenCalled();
  expect(store()).toBeUndefined();
});

it("keeps providing no store in the window of a daemon elsewhere when the daemon's status of an update arrives later", () => {
  inRemoteWindow();
  const { store, daemon } = mount({ daemonUpdate: null });
  act(() => daemon!.store.setState({ daemonUpdate: IDLE }));
  expect(store()).toBeUndefined();
});

it("provides the stores as before in a browser tab whose address happens to carry ?remote=, since only the application's window can be a remote window", () => {
  window.history.replaceState({}, "", "/?remote=server");
  onTestFinished(() => window.history.replaceState({}, "", "/"));
  expect(mount({ daemonUpdate: IDLE, firstCheckDelayMs: null }).store()).toBeDefined();
});

it("keeps the daemon's own settings of its updates in a remote window only where that daemon updates itself", () => {
  let remote: boolean | undefined;
  const Probe = () => {
    remote = useRemoteDaemonUpdatesSection();
    return null;
  };
  const probe = (daemonUpdate: DaemonUpdateStatus | null) => {
    const daemon = testDaemon({ state: { daemon: { version: DAEMON_VERSION, generation: 1 }, daemonUpdate } });
    const container = document.body.appendChild(document.createElement("div"));
    const root = createRoot(container);
    onTestFinished(() => {
      act(() => root.unmount());
      container.remove();
    });
    act(() => root.render(<DaemonProvider value={daemon}><Probe /></DaemonProvider>));
    return remote;
  };
  expect(probe(IDLE)).toBe(false);
  inRemoteWindow();
  expect(probe(IDLE)).toBe(true);
  expect(probe(null)).toBe(false);
});

/** What a window reads of the updates: what the notice, the strip and the rail's mark read, and what the window's Settings
 * and its exit flow read in a window of a daemon elsewhere. */
function probe({ updater, daemonUpdate }: { updater?: UpdaterCapability; daemonUpdate?: DaemonUpdateStatus | null }) {
  const seen: { updates?: ReturnType<typeof useUpdates>; selected?: boolean; remote?: ReturnType<typeof useRemoteDaemonUpdates>; remoteStore?: ReturnType<typeof useRemoteDaemonUpdateStore> } = {};
  const Probe = () => {
    seen.updates = useUpdates();
    seen.selected = useUpdateSelector(() => true);
    seen.remote = useRemoteDaemonUpdates();
    seen.remoteStore = useRemoteDaemonUpdateStore();
    return null;
  };
  const request = vi.fn(answerDaemonUpdateRequest);
  const daemon = daemonUpdate === undefined ? undefined : testDaemon({ state: { daemon: { version: DAEMON_VERSION, generation: 1 }, daemonUpdate }, request });
  const platform: PlatformAdapter = updater ? { kind: "tauri", host: BROWSER_HOST, updater } : { kind: "browser", host: BROWSER_HOST };
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  onTestFinished(() => {
    act(() => root.unmount());
    container.remove();
  });
  const providers = <UpdatesProvider firstCheckDelayMs={null}><Probe /></UpdatesProvider>;
  act(() => root.render(<PlatformProvider value={platform}><LanguageProvider>{daemon ? <DaemonProvider value={daemon}>{providers}</DaemonProvider> : providers}</LanguageProvider></PlatformProvider>));
  return { seen, daemon, request };
}

it("gives a window of a daemon elsewhere that updates itself the daemon's store for its Settings alone, none for the notice, the strip or the rail's mark", () => {
  inRemoteWindow();
  const { seen, request } = probe({ daemonUpdate: IDLE });
  expect(seen.updates).toBeUndefined();
  expect(seen.selected).toBeUndefined();
  expect(seen.remoteStore).toBeDefined();
  expect(seen.remote!.store).toBe(seen.remoteStore);
  // The state is the daemon's own, in the shape of every store's.
  expect(seen.remote!.state.currentVersion).toBe(DAEMON_VERSION);
  expect(request).not.toHaveBeenCalled();
});

it("gives that store whether or not the application has an updater of its own, which the window must not use", () => {
  inRemoteWindow();
  const { seen } = probe({ updater: updaterOf(), daemonUpdate: IDLE });
  expect(seen.updates).toBeUndefined();
  expect(seen.remoteStore).toBeDefined();
  expect(seen.remote!.state.currentVersion).toBe(DAEMON_VERSION);
});

it("gives the remote store only while the daemon updates itself, and takes it away when its status goes", () => {
  inRemoteWindow();
  expect(probe({ daemonUpdate: null }).seen.remoteStore).toBeUndefined();
  expect(probe({}).seen.remoteStore).toBeUndefined();
  const { seen, daemon } = probe({ daemonUpdate: IDLE });
  expect(seen.remoteStore).toBeDefined();
  act(() => daemon!.store.setState({ daemonUpdate: null }));
  expect(seen.remoteStore).toBeUndefined();
  expect(seen.remote).toBeUndefined();
});

it("gives no remote store anywhere but in a window of a daemon elsewhere, where the stores are provided as before", () => {
  const local = probe({ daemonUpdate: IDLE });
  expect(local.seen.updates).toBeDefined();
  expect(local.seen.remoteStore).toBeUndefined();
  expect(local.seen.remote).toBeUndefined();
  const desktop = probe({ updater: updaterOf(), daemonUpdate: IDLE });
  expect(desktop.seen.updates).toBeDefined();
  expect(desktop.seen.remoteStore).toBeUndefined();
});
