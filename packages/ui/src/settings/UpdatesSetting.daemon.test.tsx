// @vitest-environment jsdom
import { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";

import { CodedError } from "../errors/codedError";
import { errorAlerts } from "../components/alerts/errorAlerts";
import { agentCliStatusesOf, agentCliStatusOf, agentCliUpdateOf } from "../fixtures/builders";
import { FIRST_WRITE_DELAY_MS } from "../components/announce/StatusAnnouncer";
import { accessibleName } from "../components/dialog/dialogTestSupport";
import { releaseUrl } from "../components/text/releaseUrl";
import { LanguageProvider } from "../i18n/react";
import type { UpdaterCapability } from "../platform";
import { PlatformProvider } from "../platform/react";
import type { DaemonUpdateStatus } from "../protocol";
import { DaemonProvider, type State } from "../store";
import { DEFAULT_SETTINGS } from "../store/defaultSettings";
import { BROWSER_HOST, MAC_HOST } from "../test/hosts";
import { acknowledgeAllAlerts } from "../test/alertQueue";
import { fakeTimers } from "../test/clock";
import { testDaemon } from "../test/testDaemon";
import { UpdateNotice } from "../updates/UpdateNotice";
import { answerDaemonUpdateRequest } from "../updates/daemonUpdateTestSupport";
import { UpdatesProvider, useRemoteDaemonUpdateStore } from "../updates/UpdatesProvider";
import { reloadPage } from "../platform/reloadPage";
import { UpdatesSetting } from "./UpdatesSetting";

vi.mock("../platform/reloadPage", () => ({ reloadPage: vi.fn() }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The notice measures itself with one while it is shown, and jsdom has none of its own.
class FakeResizeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

beforeEach(() => {
  onTestFinished(() => void vi.unstubAllGlobals());
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
});
afterEach(() => {
  acknowledgeAllAlerts();
  localStorage.clear();
});

/** The command the daemon hands over for an upgrade by hand: its own, not one the application makes up. */
const MANUAL_COMMAND = "curl -fsSL https://example.test/install.sh | sh -s -- --bin-dir /opt/octoboard --beta";
const IDLE: DaemonUpdateStatus = { phase: "idle", available: null, progress: null, installed: null, last_check: null, install: null, manual: null, updated_from: null, installs_version: true };
const AVAILABLE = { version: "99.0.0", holder_floor: null, channel: "stable" } as const;

function mount(status: DaemonUpdateStatus | null, request = vi.fn(answerDaemonUpdateRequest), { agentCliStatuses, notice = true }: { agentCliStatuses?: State["agentCliStatuses"]; notice?: boolean } = {}) {
  const daemon = testDaemon({
    state: { daemon: { version: __OCTOBOARD_VERSION__, generation: 1 }, daemonUpdate: status, settings: { ...DEFAULT_SETTINGS, versions: { daemon_update_check: 1, daemon_update_channel: 1 } }, ...(agentCliStatuses && { agentCliStatuses }) },
    request,
  });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  onTestFinished(() => {
    act(() => root.unmount());
    container.remove();
  });
  act(() =>
    root.render(
      <PlatformProvider value={{ kind: "browser", host: BROWSER_HOST }}>
        <LanguageProvider>
          <DaemonProvider value={daemon}>
            <UpdatesProvider firstCheckDelayMs={null}>
              {notice && <UpdateNotice focusTerminal={() => {}} />}
              <UpdatesSetting />
            </UpdatesProvider>
          </DaemonProvider>
        </LanguageProvider>
      </PlatformProvider>,
    ),
  );
  return { container, daemon, request };
}

const textOf = (element: Element) => (element.textContent ?? "").replace(/[⁦-⁩]/g, "");
const button = (container: HTMLElement, name: string) => Array.from(container.querySelectorAll("button")).find((candidate) => candidate.textContent === name);

it("shows nothing where the daemon does not update itself", () => {
  const { container } = mount(null);
  expect(container.textContent).toBe("");
});

it("shows the section's rows from the daemon's status, and checks by asking the daemon", async () => {
  const { container, request } = mount(IDLE);
  expect(textOf(container)).toContain(`You are using version ${__OCTOBOARD_VERSION__}.`);
  expect(textOf(container)).toContain("Check for updates automatically");
  await act(async () => void button(container, "Check for updates")!.click());
  expect(request).toHaveBeenCalledExactlyOnceWith({ type: "check_daemon_update" });
});

it("offers the download of an update found, and asks the daemon for it", async () => {
  const { container, request } = mount({ ...IDLE, available: AVAILABLE });
  expect(textOf(container)).toContain("Version 99.0.0 is available.");
  await act(async () => void button(container, "Update")!.click());
  expect(request).toHaveBeenCalledExactlyOnceWith({ type: "update_daemon" });
});

it("rechecks an available update through the daemon and announces the newer offer", async () => {
  fakeTimers({ now: NOW });
  const previousCheck = { at: NOW - 60_000, outcome: "available", error: null, detail: null } as const;
  const offer = { ...IDLE, available: AVAILABLE, last_check: previousCheck };
  const request = vi.fn<typeof answerDaemonUpdateRequest>(async (body) => {
    if (body.type === "check_daemon_update") {
      return { type: "daemon_update_check", id: null, started: true, last_check_at: previousCheck.at };
    }
    return answerDaemonUpdateRequest(body);
  });
  const { container, daemon } = mount(offer, request, { notice: false });
  const spoken = () => textOf(container.querySelector("[data-settings-search-id='updates.version'] [role=status]")!);
  await act(async () => vi.advanceTimersByTime(FIRST_WRITE_DELAY_MS));
  expect(spoken()).toBe("");
  await act(async () => button(container, "Check for updates")!.click());
  expect(request).toHaveBeenCalledExactlyOnceWith({ type: "check_daemon_update" });
  expect(button(container, "Check for updates")!.getAttribute("aria-busy")).toBe("true");
  expect(button(container, "Update")!.getAttribute("aria-disabled")).toBe("true");
  expect(spoken()).toBe("");

  act(() => daemon.store.setState({
    daemonUpdate: { ...offer, available: { ...AVAILABLE, version: "0.3.0" }, last_check: { ...previousCheck, at: NOW } },
  }));
  expect(textOf(container)).toContain("Version 0.3.0 is available.");
  expect(spoken()).toContain("Version 0.3.0 is available.");
  expect(button(container, "Check for updates")!.hasAttribute("aria-busy")).toBe(false);
  expect(button(container, "Update")!.hasAttribute("aria-disabled")).toBe(false);
});

it("offers the restart of an installed update through the exit flow", async () => {
  const { container } = mount({ ...IDLE, phase: "installed", installed: { version: "99.0.0", holder_floor: "0.1.0" } });
  expect(textOf(container)).toContain("Version 99.0.0 is installed.");
  expect(button(container, "Restart now")).toBeDefined();
});

it("says the executable cannot be replaced, gives the install command to copy, and offers no download", () => {
  const { container } = mount({ ...IDLE, available: AVAILABLE, manual: { reason: "not_writable", path: "/opt/octoboard/octoboardd", command: MANUAL_COMMAND } });
  const text = textOf(container);
  expect(text).toContain("cannot replace /opt/octoboard/octoboardd");
  expect(text).toContain(MANUAL_COMMAND);
  expect(button(container, "Update")).toBeUndefined();
  expect(button(container, "Copy install command")).toBeDefined();
});

it("writes the automatic check and the channel as the daemon's settings", async () => {
  const { container, request } = mount(IDLE);
  await act(async () => void container.querySelector<HTMLInputElement>("input[type=checkbox]")!.click());
  expect(request).toHaveBeenCalledWith({ type: "update_settings", daemon_update_check: false, base_versions: { daemon_update_check: 1 } });
});

it("asks for a reload once the daemon runs another version than the page was loaded for", async () => {
  const { container, daemon } = mount(IDLE);
  expect(button(container, "Reload")).toBeUndefined();
  act(() => daemon.store.setState({ daemon: { version: "99.0.0", generation: 1 } }));
  expect(textOf(container)).toContain("now runs version 99.0.0");
  await act(async () => void button(container, "Reload")!.click());
  expect(reloadPage).toHaveBeenCalled();
});

const INSTALLED: DaemonUpdateStatus = { ...IDLE, phase: "installed", installed: { version: "99.0.0", holder_floor: "0.1.0" } };
const UPDATING_AGENT = agentCliStatusesOf([agentCliStatusOf("claude", { update: agentCliUpdateOf() })]);

/** Found by their accessible name, which stays "Restart now" while the reason sits inside the button for a screen reader. */
const restartButtons = (container: HTMLElement) => Array.from(container.querySelectorAll<HTMLButtonElement>("button[aria-label='Restart now']"));
const rowRestart = (container: HTMLElement) => restartButtons(container)[0]!;

it("says in the row that the restart waits for an agent's update, and leaves Restart now unavailable with the reason, and a press does nothing", async () => {
  const { container, request } = mount(INSTALLED, undefined, { agentCliStatuses: UPDATING_AGENT, notice: false });
  expect(textOf(container)).toContain("Version 99.0.0 is installed. Restart when the agent update finishes.");
  expect(textOf(container)).not.toContain("takes effect after");
  const restart = rowRestart(container);
  expect(restart.getAttribute("aria-label")).toBe("Restart now");
  expect(restart.getAttribute("aria-disabled")).toBe("true");
  expect(document.getElementById(restart.getAttribute("aria-describedby")!)!.textContent).toBe("An agent is being updated. Restart when the update finishes.");
  expect(errorAlerts.getSnapshot()).toHaveLength(0);
  await act(async () => void restart.click());
  expect(request.mock.calls.some(([body]) => body.type === "restart_daemon")).toBe(false);
  expect(errorAlerts.getSnapshot()).toHaveLength(0);
});

it("keeps the row's Restart now as it was while no agent's update runs", async () => {
  const { container } = mount(INSTALLED, undefined, { agentCliStatuses: agentCliStatusesOf([agentCliStatusOf("claude")]), notice: false });
  expect(textOf(container)).toContain("Version 99.0.0 is installed. It takes effect after");
  expect(textOf(container)).not.toContain("agent update");
  expect(rowRestart(container).hasAttribute("aria-disabled")).toBe(false);
  expect(rowRestart(container).hasAttribute("aria-describedby")).toBe(false);
  await act(async () => void rowRestart(container).click());
  expect(errorAlerts.getSnapshot()).toHaveLength(0);
});

it("follows the agent's update through its start and its end in the row", () => {
  const { container, daemon } = mount(INSTALLED, undefined, { notice: false });
  expect(rowRestart(container).hasAttribute("aria-disabled")).toBe(false);
  act(() => daemon.store.setState({ agentCliStatuses: UPDATING_AGENT }));
  expect(textOf(container)).toContain("Restart when the agent update finishes.");
  expect(rowRestart(container).getAttribute("aria-disabled")).toBe("true");
  act(() => daemon.store.setState({ agentCliStatuses: agentCliStatusesOf([agentCliStatusOf("claude", { update: agentCliUpdateOf({ state: "failed", finished_at: 2, error: "agent_update_failed", detail: "bad" }) })]) }));
  expect(textOf(container)).toContain("It takes effect after");
  expect(rowRestart(container).hasAttribute("aria-disabled")).toBe(false);
});

it("holds the strip's and the row's Restart now back together while an agent's update runs", () => {
  const { container } = mount(INSTALLED, undefined, { agentCliStatuses: UPDATING_AGENT });
  const restarts = restartButtons(container);
  expect(restarts).toHaveLength(2);
  for (const restart of restarts) expect(restart.getAttribute("aria-disabled")).toBe("true");
});

it("says in the row that an installed update of no known version waits for the agent's update too", () => {
  const { container, daemon } = mount({ ...IDLE, phase: "installed", installed: { version: null, holder_floor: null } }, undefined, { agentCliStatuses: UPDATING_AGENT, notice: false });
  expect(textOf(container)).toContain("An update is installed. Restart when the agent update finishes.");
  act(() => daemon.store.setState({ agentCliStatuses: agentCliStatusesOf([agentCliStatusOf("claude")]) }));
  expect(textOf(container)).toContain("An update is installed. It takes effect after");
});

it("keeps the focus on the row's Restart now, the same button, as the agent's update starts and ends", () => {
  const { container, daemon } = mount(INSTALLED, undefined, { notice: false });
  const restart = rowRestart(container);
  restart.focus();
  expect(document.activeElement).toBe(restart);
  act(() => daemon.store.setState({ agentCliStatuses: UPDATING_AGENT }));
  expect(rowRestart(container)).toBe(restart);
  expect(document.activeElement).toBe(restart);
  act(() => daemon.store.setState({ agentCliStatuses: agentCliStatusesOf([agentCliStatusOf("claude")]) }));
  expect(rowRestart(container)).toBe(restart);
  expect(document.activeElement).toBe(restart);
});

it("speaks the row's new sentence when an agent's update holds the restart back and when it lets go, and says nothing of the state it opened with", async () => {
  fakeTimers();
  const { container, daemon } = mount(INSTALLED, undefined, { notice: false });
  const spoken = () => textOf(container.querySelector("[role=status]")!);
  await act(async () => vi.advanceTimersByTime(FIRST_WRITE_DELAY_MS));
  expect(spoken()).toBe("");
  act(() => daemon.store.setState({ agentCliStatuses: UPDATING_AGENT }));
  expect(spoken()).toContain("Version 99.0.0 is installed. Restart when the agent update finishes.");
  act(() => daemon.store.setState({ agentCliStatuses: agentCliStatusesOf([agentCliStatusOf("claude")]) }));
  expect(spoken()).toContain("Version 99.0.0 is installed. It takes effect after");
});

it.each([
  ["idle", IDLE],
  ["available", { ...IDLE, available: AVAILABLE }],
] as const)("announces nothing when an agent's update starts and ends while the section shows an %s update", async (_name, status) => {
  fakeTimers();
  const { container, daemon } = mount(status, undefined, { notice: false });
  const spoken = () => textOf(container.querySelector("[role=status]")!);
  await act(async () => vi.advanceTimersByTime(FIRST_WRITE_DELAY_MS));
  expect(spoken()).toBe("");
  act(() => daemon.store.setState({ agentCliStatuses: UPDATING_AGENT }));
  expect(spoken()).toBe("");
  act(() => daemon.store.setState({ agentCliStatuses: agentCliStatusesOf([agentCliStatusOf("claude", { update: agentCliUpdateOf({ state: "succeeded", finished_at: 2 }) })]) }));
  expect(spoken()).toBe("");
});

/** Makes this window the application's window of a daemon elsewhere, as the desktop shell opens it. */
function inRemoteWindow() {
  vi.stubGlobal("__TAURI_INTERNALS__", {});
  window.history.replaceState({}, "", "/?remote=server&daemon=me%40server");
  onTestFinished(() => window.history.replaceState({}, "", "/"));
}

/** What the window's exit flow is to the remote daemon's store: the one that answers a restart asked of it. */
function RestartHandler({ onRestart }: { onRestart: (holderFloor: string | null, targetVersion: string | null) => Promise<void> }): null {
  const store = useRemoteDaemonUpdateStore();
  useEffect(() => store?.onRestartRequested(onRestart), [store, onRestart]);
  return null;
}

/** The section in the application's window, with an updater of its own (which a remote window must not use), over a
 * daemon that updates itself or not. */
function mountDesktop(status: DaemonUpdateStatus | null, settings: Partial<State["settings"]> = {}, { daemonVersion = __OCTOBOARD_VERSION__, stale = false, appVersion, agentCliStatuses, onRestart }: { daemonVersion?: string | null; stale?: boolean; appVersion?: string; agentCliStatuses?: State["agentCliStatuses"]; onRestart?: (holderFloor: string | null, targetVersion: string | null) => Promise<void> } = {}) {
  const request = vi.fn(answerDaemonUpdateRequest);
  const check = vi.fn(async () => undefined);
  const updater: UpdaterCapability = { currentVersion: async () => "7.7.7", check, install: async () => {} };
  const daemon = testDaemon({
    state: { daemon: daemonVersion === null ? null : { version: daemonVersion, generation: 1 }, daemonUpdate: status, ...(stale && { daemonUpdateStale: true }), ...(agentCliStatuses && { agentCliStatuses }), settings: { ...DEFAULT_SETTINGS, versions: { daemon_update_check: 1, daemon_update_channel: 2 }, ...settings } },
    request,
  });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  onTestFinished(() => {
    act(() => root.unmount());
    container.remove();
  });
  act(() =>
    root.render(
      <PlatformProvider value={{ kind: "tauri", host: MAC_HOST, updater, ...(appVersion && { appVersion: async () => appVersion }) }}>
        <LanguageProvider>
          <DaemonProvider value={daemon}>
            <UpdatesProvider firstCheckDelayMs={null}>
              {onRestart && <RestartHandler onRestart={onRestart} />}
              <UpdatesSetting />
            </UpdatesProvider>
          </DaemonProvider>
        </LanguageProvider>
      </PlatformProvider>,
    ),
  );
  return { container, request, check, daemon };
}

const rowLabels = (container: HTMLElement) => ["Version", "Check for updates automatically", "Update channel"].filter((label) => textOf(container).includes(label));
const channelButton = (container: HTMLElement) => container.querySelector<HTMLElement>("button[aria-label='Update channel'], [aria-label='Update channel'] button")!;

const releaseNotesLink = (container: HTMLElement) =>
  Array.from(container.querySelectorAll<HTMLAnchorElement>("a[data-external-link]")).find((candidate) => candidate.textContent === "What is new");

it("holds the daemon's version, then the automatic check and the update channel, in the window of a daemon elsewhere that updates itself, with no check, download or restart", () => {
  inRemoteWindow();
  const { container } = mountDesktop(IDLE, {}, { daemonVersion: "3.4.5" });
  expect(rowLabels(container)).toEqual(["Version", "Check for updates automatically", "Update channel"]);
  expect(container.querySelectorAll("input[type=checkbox]")).toHaveLength(1);
  const version = container.querySelector("[data-settings-search-id='updates.version']")!;
  expect(textOf(version)).toContain("The daemon is running version 3.4.5.");
  // First of the section's rows.
  expect(container.querySelector("[data-settings-search-id]")).toBe(version);
  // Nothing of the application's own version or update state.
  expect(textOf(container)).not.toContain("You are using version");
  for (const name of ["Check for updates", "Update", "Restart now", "Reload"]) expect(button(container, name)).toBeUndefined();
  expect(container.querySelector("[role=status]")?.textContent ?? "").toBe("");
});

it("links What is new to the release of the version the daemon runs, in the window of a daemon elsewhere", () => {
  inRemoteWindow();
  const { container } = mountDesktop(IDLE, {}, { daemonVersion: "3.4.5" });
  expect(releaseNotesLink(container)!.getAttribute("href")).toBe(releaseUrl("3.4.5"));
});

it("leaves the version row and its link out in the window of a daemon elsewhere while the daemon's version is not known", () => {
  inRemoteWindow();
  const { container } = mountDesktop(IDLE, {}, { daemonVersion: null });
  expect(rowLabels(container)).toEqual(["Check for updates automatically", "Update channel"]);
  expect(container.querySelector("[data-settings-search-id='updates.version']")).toBeNull();
  expect(releaseNotesLink(container)).toBeUndefined();
});

const remoteVersionRow = (container: HTMLElement) => container.querySelector<HTMLElement>("[data-settings-search-id='updates.version']")!;
const remoteGroup = (container: HTMLElement) => container.querySelector<HTMLElement>("[role=group]");
const FOUND = { ...IDLE, available: { ...AVAILABLE, version: "4.0.0" } };
const REMOTE_AVAILABLE = "Version 4.0.0 is available. The daemon is running version 3.4.5. To install the new version, run the update command on the daemon’s computer.";

it.each([
  ["idle", "idle"],
  ["checking", "checking"],
] as const)("tells how to install a newer version found by a daemon elsewhere that is %s, with the update command to copy, and links to the newer version's notes", (_name, phase) => {
  inRemoteWindow();
  const { container } = mountDesktop({ ...FOUND, phase }, {}, { daemonVersion: "3.4.5" });
  expect(textOf(remoteVersionRow(container))).toContain(REMOTE_AVAILABLE);
  const group = remoteGroup(container)!;
  expect(accessibleName(group)).toBe("Update command");
  expect(textOf(group)).toContain("octoboardd update");
  expect(group.querySelector("button[aria-label='Copy update command']")).not.toBeNull();
  expect(remoteVersionRow(container).contains(group)).toBe(true);
  expect(releaseNotesLink(container)!.getAttribute("href")).toBe(releaseUrl("4.0.0"));
  // Nothing is done from this window: the choice named is in the daemon's own page.
  for (const name of ["Update", "Restart now", "Check for updates"]) expect(button(container, name)).toBeUndefined();
});

it("gives the install command the status names, and says who has to run it, when a daemon elsewhere cannot replace its executable", () => {
  inRemoteWindow();
  const manual = { reason: "not_writable", path: "/opt/octoboard/octoboardd", command: MANUAL_COMMAND } as const;
  const { container } = mountDesktop({ ...FOUND, manual }, {}, { daemonVersion: "3.4.5" });
  const text = textOf(remoteVersionRow(container));
  expect(text).toContain("Version 4.0.0 is available. The daemon is running version 3.4.5.");
  expect(text).toContain("It cannot replace /opt/octoboard/octoboardd");
  expect(text).not.toContain("open the daemon in a browser");
  const group = remoteGroup(container)!;
  expect(accessibleName(group)).toBe("Install command");
  expect(textOf(group)).toContain(MANUAL_COMMAND);
  expect(textOf(group)).not.toContain("octoboardd update");
  expect(group.querySelector("button[aria-label='Copy install command']")).not.toBeNull();
  expect(releaseNotesLink(container)!.getAttribute("href")).toBe(releaseUrl("4.0.0"));
});

it.each([
  ["idle with nothing available", IDLE],
] as const)("says only the version the daemon runs, with no command, while a daemon elsewhere is %s", (_name, status) => {
  inRemoteWindow();
  const { container } = mountDesktop(status as unknown as DaemonUpdateStatus, {}, { daemonVersion: "3.4.5" });
  expect(textOf(remoteVersionRow(container))).toContain("The daemon is running version 3.4.5.");
  expect(textOf(remoteVersionRow(container))).not.toContain("is available");
  expect(remoteGroup(container)).toBeNull();
  expect(textOf(container)).not.toContain("octoboardd update");
  expect(releaseNotesLink(container)!.getAttribute("href")).toBe(releaseUrl("3.4.5"));
});

it("ignores a status held from the daemon before this one greeted, saying only the version the daemon runs", () => {
  inRemoteWindow();
  const { container } = mountDesktop(FOUND, {}, { daemonVersion: "3.4.5", stale: true });
  expect(textOf(remoteVersionRow(container))).toContain("The daemon is running version 3.4.5.");
  expect(textOf(remoteVersionRow(container))).not.toContain("is available");
  expect(remoteGroup(container)).toBeNull();
  expect(releaseNotesLink(container)!.getAttribute("href")).toBe(releaseUrl("3.4.5"));
});

it("follows the status as it changes in the window of a daemon elsewhere: the way to update appears when a newer version is found and goes when it is installing", () => {
  inRemoteWindow();
  const { container, daemon } = mountDesktop(IDLE, {}, { daemonVersion: "3.4.5" });
  expect(remoteGroup(container)).toBeNull();
  act(() => daemon.store.setState({ daemonUpdate: FOUND }));
  expect(remoteGroup(container)).not.toBeNull();
  act(() => daemon.store.setState({ daemonUpdate: { ...FOUND, phase: "downloading" } }));
  expect(remoteGroup(container)).toBeNull();
});

/** The button that brings the daemon to the application's version: its label names that version. */
const syncButton = (container: HTMLElement) => Array.from(container.querySelectorAll("button")).find((candidate) => /Update to \d/.test(textOf(candidate)));
const settled = () => act(async () => {});

/** The window of a daemon elsewhere at the daemon's `3.4.5` and the application's `appVersion`, once the application's
 * version has been asked of the shell. */
async function mountSync(status: DaemonUpdateStatus | null, appVersion: string, extra: Parameters<typeof mountDesktop>[2] = {}, settings: Partial<State["settings"]> = {}) {
  inRemoteWindow();
  const mounted = mountDesktop(status, settings, { daemonVersion: "3.4.5", appVersion, ...extra });
  await settled();
  return mounted;
}

it("says the command is the other way to install while Update to is offered beside it", async () => {
  const { container } = await mountSync({ ...IDLE, available: { ...AVAILABLE, version: "4.0.0" } }, "4.0.0");
  expect(syncButton(container)).toBeDefined();
  expect(textOf(remoteVersionRow(container))).toContain("You can also install it by running the update command on the daemon’s computer.");
  expect(remoteGroup(container)).not.toBeNull();
});

it("offers Update to the application's version, named, when the daemon runs an older one and nothing of its update is under way, and asks the daemon to install exactly that version", async () => {
  const { container, request } = await mountSync(IDLE, "4.0.0");
  const update = syncButton(container)!;
  expect(textOf(update)).toBe("Update to 4.0.0");
  expect(remoteVersionRow(container).contains(update)).toBe(true);
  expect(request).not.toHaveBeenCalled();
  await act(async () => void update.click());
  expect(request).toHaveBeenCalledExactlyOnceWith({ type: "update_daemon", version: "4.0.0" });
  // The row shows the download at once, before the daemon's own status says so.
  expect(textOf(remoteVersionRow(container))).toContain("The daemon is downloading version 4.0.0…");
  expect(progressBar(container)).not.toBeNull();
});

it.each([
  ["idle", "idle"],
  ["checking", "checking"],
] as const)("offers the update while the daemon's own status is %s", async (_name, phase) => {
  const { container } = await mountSync({ ...IDLE, phase }, "4.0.0");
  expect(syncButton(container)).toBeDefined();
});

it.each([
  ["the application runs the daemon's version", "3.4.5", {}, "stable"],
  ["the application is older than the daemon", "3.4.4", {}, "stable"],
  ["the application is older by its minor number", "3.3.9", {}, "stable"],
  ["the application is the daemon's version before its release, which a daemon of the beta channel must not go back to", "3.4.5-beta.1", {}, "beta"],
  ["the application is an older prerelease than the daemon's", "4.0.0-beta.1", { daemonVersion: "4.0.0-beta.2" }, "beta"],
  ["the daemon does not say it installs the version it is asked for", "4.0.0", { installs_version: false }, "stable"],
  ["the daemon has installed an update", "4.0.0", { phase: "installed", installed: { version: "3.9.0", holder_floor: null } }, "stable"],
  ["the application is a prerelease and the daemon follows the stable channel", "4.0.0-beta.1", {}, "stable"],
] as const)("offers no update where %s", async (_name, appVersion, change, channel) => {
  const { daemonVersion, ...status } = change as { daemonVersion?: string } & Partial<DaemonUpdateStatus>;
  const { container } = await mountSync({ ...IDLE, ...status }, appVersion, daemonVersion ? { daemonVersion } : {}, { daemon_update_channel: channel });
  expect(syncButton(container)).toBeUndefined();
});

it.each([
  ["a prerelease and the daemon follows the beta channel", "4.0.0-beta.1", "3.4.5", "beta"],
  ["a release and the daemon follows the stable channel", "4.0.0", "3.4.5", "stable"],
  ["a release and the daemon follows the beta channel", "4.0.0", "3.4.5", "beta"],
  ["the release of the prerelease the daemon runs", "4.0.0", "4.0.0-rc.1", "stable"],
  ["a later prerelease of the one the daemon runs", "4.0.0-beta.11", "4.0.0-beta.2", "beta"],
] as const)("offers the update where the application is %s", async (_name, appVersion, daemonVersion, channel) => {
  const { container } = await mountSync(IDLE, appVersion, { daemonVersion }, { daemon_update_channel: channel });
  expect(textOf(syncButton(container)!)).toBe(`Update to ${appVersion}`);
});

it("shows Update to, unavailable and pressing nothing, while the daemon is checking", async () => {
  const { container, request } = await mountSync({ ...IDLE, phase: "checking" }, "4.0.0");
  const update = syncButton(container)!;
  expect(update.getAttribute("aria-disabled")).toBe("true");
  await act(async () => void update.click());
  expect(request).not.toHaveBeenCalled();
});

it("says why Update to is unavailable while the daemon is checking", async () => {
  const { container } = await mountSync({ ...IDLE, phase: "checking" }, "4.0.0");
  const update = syncButton(container)!;
  expect(document.getElementById(update.getAttribute("aria-describedby")!)!.textContent).toBe("Checking for updates…");
});

it.each([
  ["the version on offer is the one Update to installs", "4.0.0", "You can also install it by running the update command on the daemon’s computer."],
  ["another version is on offer", "3.9.0", "To install the new version, run the update command on the daemon’s computer."],
])("words the command as the other way to install only where %s", async (_name, offered, sentence) => {
  const { container } = await mountSync({ ...IDLE, available: { ...AVAILABLE, version: offered } }, "4.0.0");
  expect(textOf(remoteVersionRow(container))).toContain(sentence);
});

it("shows Update to available while the daemon is idle", async () => {
  const { container } = await mountSync(IDLE, "4.0.0");
  expect(syncButton(container)!.hasAttribute("aria-disabled")).toBe(false);
});

it.each([
  ["with an update on offer that it cannot install itself", { available: { ...AVAILABLE, version: "3.9.0" }, manual: { reason: "not_writable", path: "/opt/octoboard/octoboardd", command: MANUAL_COMMAND } }],
  ["with nothing on offer", { manual: { reason: "not_writable", path: "/opt/octoboard/octoboardd", command: MANUAL_COMMAND } }],
] as const)("offers no Update to where the daemon says an update has to be installed by hand, %s", async (_name, change) => {
  const { container } = await mountSync({ ...IDLE, ...change }, "4.0.0");
  expect(syncButton(container)).toBeUndefined();
});

it("links What is new to the version being downloaded for this window, over the one on offer and the one running", async () => {
  const { container } = await mountSync({ ...IDLE, available: { ...AVAILABLE, version: "3.9.0" } }, "4.0.0");
  expect(releaseNotesLink(container)!.getAttribute("href")).toBe(releaseUrl("3.9.0"));
  await act(async () => void syncButton(container)!.click());
  expect(textOf(remoteVersionRow(container))).toContain("The daemon is downloading version 4.0.0…");
  expect(releaseNotesLink(container)!.getAttribute("href")).toBe(releaseUrl("4.0.0"));
});

it("links What is new to the version installed, over the one on offer and the one running", async () => {
  const { container } = await mountSync({ ...IDLE, phase: "installed", available: { ...AVAILABLE, version: "5.0.0" }, installed: { version: "4.0.0", holder_floor: null } }, "4.0.0");
  expect(releaseNotesLink(container)!.getAttribute("href")).toBe(releaseUrl("4.0.0"));
});

it("links What is new to the version on offer over the one running, and to the one running where nothing is on offer", async () => {
  const offered = await mountSync({ ...IDLE, available: { ...AVAILABLE, version: "3.9.0" } }, "3.4.5");
  expect(releaseNotesLink(offered.container)!.getAttribute("href")).toBe(releaseUrl("3.9.0"));
  const none = await mountSync(IDLE, "3.4.5");
  expect(releaseNotesLink(none.container)!.getAttribute("href")).toBe(releaseUrl("3.4.5"));
});

it("hands focus to What is new when the button that held it goes and no action remains", async () => {
  const { container, daemon } = await mountSync(IDLE, "4.0.0");
  act(() => syncButton(container)!.focus());
  expect(document.activeElement).toBe(syncButton(container));
  // The daemon greets with the application's version, and Update to is gone.
  act(() => daemon.store.setState({ daemon: { version: "4.0.0", generation: 2 } }));
  expect(syncButton(container)).toBeUndefined();
  expect(document.activeElement).toBe(releaseNotesLink(container));
});

it("leaves focus alone when the button goes while it is elsewhere", async () => {
  const { container, daemon } = await mountSync(IDLE, "4.0.0");
  const outside = document.body.appendChild(document.createElement("button"));
  onTestFinished(() => outside.remove());
  act(() => outside.focus());
  act(() => daemon.store.setState({ daemon: { version: "4.0.0", generation: 2 } }));
  expect(syncButton(container)).toBeUndefined();
  expect(document.activeElement).toBe(outside);
});

it("leaves the update out while the daemon's status is one held from the daemon before this one greeted", async () => {
  const { container } = await mountSync(IDLE, "4.0.0", { stale: true });
  expect(syncButton(container)).toBeUndefined();
});

it("leaves the update out in the application's local window, whatever the versions", async () => {
  const { container } = mountDesktop(IDLE, {}, { daemonVersion: "3.4.5", appVersion: "4.0.0" });
  await settled();
  expect(syncButton(container)).toBeUndefined();
});

it("takes the update back out once the daemon greets with the application's version", async () => {
  const { container, daemon } = await mountSync(IDLE, "4.0.0");
  expect(syncButton(container)).toBeDefined();
  act(() => daemon.store.setState({ daemon: { version: "4.0.0", generation: 2 } }));
  expect(syncButton(container)).toBeUndefined();
  expect(textOf(remoteVersionRow(container))).toContain("The daemon is running version 4.0.0.");
});

it("raises the failure to install, and leaves the update to be pressed again, when the daemon refuses the version", async () => {
  onTestFinished(() => acknowledgeAllAlerts());
  const { container, request } = await mountSync(IDLE, "4.0.0");
  request.mockRejectedValueOnce(new CodedError("not newer", "daemon_update_not_newer", {}));
  await act(async () => void syncButton(container)!.click());
  expect(errorAlerts.getSnapshot().map((alert) => alert.title)).toEqual(["Could not install the update"]);
  expect(syncButton(container)).toBeDefined();
  await act(async () => void syncButton(container)!.click());
  expect(request).toHaveBeenCalledTimes(2);
});

it("shows the daemon's download in the row of a window of a daemon elsewhere: its own sentence, a progress bar named by it, no update to press for a download another client started, and no restart", async () => {
  const { container, daemon } = await mountSync({ ...IDLE, phase: "downloading", available: AVAILABLE, progress: { downloaded: 25, total: 100 } }, "4.0.0");
  const row = remoteVersionRow(container);
  expect(textOf(row)).toContain("The daemon is downloading an update…");
  expect(textOf(row)).not.toContain("is running version");
  const bar = progressBar(container)!;
  expect(accessibleName(bar)).toBe("The daemon is downloading an update…");
  expect(bar.getAttribute("aria-valuenow")).toBe("25");
  expect(bar.getAttribute("aria-valuetext")).toBe("25%");
  expect(syncButton(container)).toBeUndefined();
  expect(button(container, "Restart now")).toBeUndefined();
  expect(remoteGroup(container)).toBeNull();
  // Without a size the bar is indeterminate.
  act(() => daemon.store.setState({ daemonUpdate: { ...IDLE, phase: "downloading", available: AVAILABLE, progress: { downloaded: 25, total: null } } }));
  expect(progressBar(container)!.hasAttribute("aria-valuenow")).toBe(false);
  // And gone once the download is.
  act(() => daemon.store.setState({ daemonUpdate: IDLE }));
  expect(progressBar(container)).toBeNull();
  expect(textOf(row)).toContain("The daemon is running version 3.4.5.");
});

it("follows what the daemon does after the update was pressed: the download, then the installed version with Restart now", async () => {
  const { container, daemon } = await mountSync(IDLE, "4.0.0");
  await act(async () => void syncButton(container)!.click());
  act(() => daemon.store.setState({ daemonUpdate: { ...IDLE, phase: "downloading", progress: { downloaded: 1, total: 4 } } }));
  expect(progressBar(container)!.getAttribute("aria-valuenow")).toBe("25");
  expect(syncButton(container)!.getAttribute("aria-busy")).toBe("true");
  act(() => daemon.store.setState({ daemonUpdate: { ...IDLE, phase: "installed", installed: { version: "4.0.0", holder_floor: null } } }));
  expect(progressBar(container)).toBeNull();
  expect(textOf(remoteVersionRow(container))).toContain("Version 4.0.0 is installed on the daemon. It takes effect after the daemon restarts.");
  expect(button(container, "Restart now")).toBeDefined();
  expect(syncButton(container)).toBeUndefined();
});

it("says the installed version on the daemon, links to its notes and offers Restart now, which asks the window's exit flow with the update's floor and version and sends nothing itself", async () => {
  const onRestart = vi.fn(async () => {});
  const { container, request } = await mountSync({ ...IDLE, phase: "installed", installed: { version: "4.0.0", holder_floor: "3.0.0" } }, "4.0.0", { onRestart });
  expect(textOf(remoteVersionRow(container))).toContain("Version 4.0.0 is installed on the daemon. It takes effect after the daemon restarts.");
  expect(releaseNotesLink(container)!.getAttribute("href")).toBe(releaseUrl("4.0.0"));
  const restart = button(container, "Restart now")!;
  expect(restart.hasAttribute("aria-disabled")).toBe(false);
  await act(async () => void restart.click());
  expect(onRestart).toHaveBeenCalledExactlyOnceWith("3.0.0", "4.0.0");
  expect(request.mock.calls.some(([body]) => body.type === "restart_daemon")).toBe(false);
});

it("says an update is installed on the daemon when the version installed is not known", async () => {
  const { container } = await mountSync({ ...IDLE, phase: "installed", installed: null }, "4.0.0");
  expect(textOf(remoteVersionRow(container))).toContain("An update is installed on the daemon. It takes effect after the daemon restarts.");
  expect(button(container, "Restart now")).toBeDefined();
});

it("leaves Restart now unavailable, with the reason, while an agent's update runs on the daemon, and a press asks nothing of the exit flow", async () => {
  const onRestart = vi.fn(async () => {});
  const { container, daemon } = await mountSync({ ...IDLE, phase: "installed", installed: { version: "4.0.0", holder_floor: null } }, "4.0.0", { onRestart, agentCliStatuses: UPDATING_AGENT });
  expect(textOf(remoteVersionRow(container))).toContain("Version 4.0.0 is installed. Restart when the agent update finishes.");
  const restart = rowRestart(container);
  expect(restart.getAttribute("aria-disabled")).toBe("true");
  expect(document.getElementById(restart.getAttribute("aria-describedby")!)!.textContent).toBe("An agent is being updated. Restart when the update finishes.");
  await act(async () => void restart.click());
  expect(onRestart).not.toHaveBeenCalled();
  // Available again once that update has ended.
  act(() => daemon.store.setState({ agentCliStatuses: agentCliStatusesOf([agentCliStatusOf("claude")]) }));
  expect(rowRestart(container).hasAttribute("aria-disabled")).toBe(false);
  expect(textOf(remoteVersionRow(container))).toContain("It takes effect after the daemon restarts.");
});

it("shows the daemon's own values in the window of a daemon elsewhere", () => {
  inRemoteWindow();
  const { container } = mountDesktop(IDLE, { daemon_update_check: false, daemon_update_channel: "beta" });
  expect(container.querySelector<HTMLInputElement>("input[type=checkbox]")!.checked).toBe(false);
  expect(channelButton(container).textContent).toContain("Beta");
});

it("shows an update channel this build does not know as an empty choice, and replaces it by choosing a known one", async () => {
  inRemoteWindow();
  const { container, request } = mountDesktop(IDLE, { daemon_update_channel: "nightly" });
  expect(channelButton(container).textContent).not.toMatch(/nightly|Stable|Beta/);
  await act(async () => channelButton(container).click());
  await act(async () => Array.from(document.body.querySelectorAll<HTMLElement>("[role=option]")).find((option) => option.textContent?.includes("Stable"))!.click());
  expect(request).toHaveBeenCalledExactlyOnceWith({ type: "update_settings", daemon_update_channel: "stable", base_versions: { daemon_update_channel: 2 } });
});

it("offers no download, restart or manual command for a status of a phase this build does not know", () => {
  const { container } = mount({ ...IDLE, phase: "from_a_newer_daemon", available: AVAILABLE, installed: { version: "99.0.0", holder_floor: null }, manual: { reason: "not_writable", path: "/x", command: MANUAL_COMMAND } });
  for (const name of ["Update", "Restart now", "Copy install command"]) expect(button(container, name)).toBeUndefined();
  expect(button(container, "Check for updates")).toBeDefined();
});

it("words the automatic check as the daemon's own in the window of a daemon elsewhere, and as the application's in the local window", async () => {
  inRemoteWindow();
  const remote = mountDesktop(IDLE);
  expect(textOf(remote.container)).toContain("The daemon checks for updates in the background.");
  expect(textOf(remote.container)).not.toContain("The app checks");
  window.history.replaceState({}, "", "/");
  vi.unstubAllGlobals();
  const local = mountDesktop(IDLE);
  await act(async () => {});
  expect(textOf(local.container)).toContain("The app checks for updates in the background.");
  expect(textOf(local.container)).not.toContain("The daemon checks");
});

it("writes the automatic check through the normal settings write, based on the version held, and never asks the daemon or the application to check", async () => {
  inRemoteWindow();
  const { container, request, check } = mountDesktop(IDLE);
  await act(async () => void container.querySelector<HTMLInputElement>("input[type=checkbox]")!.click());
  expect(request).toHaveBeenCalledExactlyOnceWith({ type: "update_settings", daemon_update_check: false, base_versions: { daemon_update_check: 1 } });
  expect(check).not.toHaveBeenCalled();
});

it("writes the update channel through the normal settings write, based on the version held, and does not look again", async () => {
  inRemoteWindow();
  const { container, request, check } = mountDesktop(IDLE);
  await act(async () => channelButton(container).click());
  await act(async () => Array.from(document.body.querySelectorAll<HTMLElement>("[role=option]")).find((option) => option.textContent?.includes("Beta"))!.click());
  expect(request).toHaveBeenCalledExactlyOnceWith({ type: "update_settings", daemon_update_channel: "beta", base_versions: { daemon_update_channel: 2 } });
  expect(check).not.toHaveBeenCalled();
});

it("keeps the full section, with its version and buttons, in the application's local window", async () => {
  const { container } = mountDesktop(IDLE);
  // The application's own version is asked of the shell.
  await act(async () => {});
  expect(textOf(container)).toContain("You are using version 7.7.7.");
  expect(button(container, "Check for updates")).toBeDefined();
  expect(rowLabels(container)).toEqual(expect.arrayContaining(["Check for updates automatically", "Update channel"]));
});

const NOW = 1_700_000_000_000;
const CHECKED = (at: number, outcome: "up_to_date" | "failed" = "up_to_date") => ({ outcome, at, error: outcome === "failed" ? "daemon_update_check_failed" : null, detail: outcome === "failed" ? "offline" : null });
const versionDescription = (container: HTMLElement) => container.querySelector<HTMLElement>("[data-settings-search-id='updates.version'] [data-setting-description]")!;
const progressBar = (container: HTMLElement) => container.querySelector<HTMLElement>("[role=progressbar]");

it("keeps a second line under the Version row's sentence, empty before any check has ended, so the row keeps its height", () => {
  fakeTimers({ now: NOW });
  const { container } = mount(IDLE, undefined, { notice: false });
  expect(versionDescription(container).children).toHaveLength(2);
  expect(textOf(versionDescription(container).children[1]!)).toBe("");
});

it.each([
  ["idle", { phase: "idle" }],
  ["checking", { phase: "checking" }],
  ["a check that did not finish", { phase: "idle", last_check: CHECKED(NOW - 5 * 60_000, "failed") }],
] as const)("words when the last check ended on the second line, kept through %s", (_name, change) => {
  fakeTimers({ now: NOW });
  const { container } = mount({ ...IDLE, last_check: CHECKED(NOW - 5 * 60_000), ...change }, undefined, { notice: false });
  expect(versionDescription(container).children).toHaveLength(2);
  expect(textOf(versionDescription(container).children[1]!)).toBe("Last checked 5 minutes ago");
});

it("says the last check was just now while it is under a minute back, as a check starts and ends", () => {
  fakeTimers({ now: NOW });
  const { container, daemon } = mount({ ...IDLE, last_check: CHECKED(NOW - 10_000) }, undefined, { notice: false });
  expect(textOf(versionDescription(container).children[1]!)).toBe("Last checked just now");
  act(() => daemon.store.setState({ daemonUpdate: { ...IDLE, phase: "checking", last_check: CHECKED(NOW - 10_000) } }));
  expect(textOf(versionDescription(container).children[1]!)).toBe("Last checked just now");
  act(() => daemon.store.setState({ daemonUpdate: { ...IDLE, last_check: CHECKED(NOW) } }));
  expect(textOf(versionDescription(container).children[1]!)).toBe("Last checked just now");
});

it("shows the daemon's download as a progress bar in place of the last check's line, named by the row's sentence, with its percentage", () => {
  fakeTimers({ now: NOW });
  const { container } = mount({ ...IDLE, phase: "downloading", available: AVAILABLE, progress: { downloaded: 25, total: 100 }, last_check: CHECKED(NOW - 60_000) }, undefined, { notice: false });
  const bar = progressBar(container)!;
  expect(bar).not.toBeNull();
  expect(accessibleName(bar)).toBe("Downloading version \u{2068}99.0.0\u{2069}…");
  expect(bar.getAttribute("aria-valuenow")).toBe("25");
  expect(bar.getAttribute("aria-valuetext")).toBe("25%");
  expect(textOf(versionDescription(container))).toContain("25%");
  expect(textOf(versionDescription(container))).not.toContain("Last checked");
});

it("shows an indeterminate progress bar without a percentage while the daemon's download has no known size", () => {
  fakeTimers({ now: NOW });
  const { container, daemon } = mount({ ...IDLE, phase: "downloading", available: AVAILABLE, progress: { downloaded: 25, total: null }, last_check: CHECKED(NOW - 60_000) }, undefined, { notice: false });
  const bar = progressBar(container)!;
  expect(bar).not.toBeNull();
  expect(bar.hasAttribute("aria-valuenow")).toBe(false);
  expect(textOf(versionDescription(container))).not.toContain("%");
  expect(textOf(versionDescription(container))).not.toContain("Last checked");
  // Once the daemon says how big the archive is, the bar turns determinate.
  act(() => daemon.store.setState({ daemonUpdate: { ...IDLE, phase: "downloading", available: AVAILABLE, progress: { downloaded: 25, total: 50 }, last_check: CHECKED(NOW - 60_000) } }));
  expect(progressBar(container)!.getAttribute("aria-valuetext")).toBe("50%");
});

it("puts the last check's line back, and no progress bar, once the daemon's download is done", () => {
  fakeTimers({ now: NOW });
  const { container, daemon } = mount({ ...IDLE, phase: "downloading", available: AVAILABLE, progress: { downloaded: 25, total: 100 }, last_check: CHECKED(NOW - 60_000) }, undefined, { notice: false });
  expect(progressBar(container)).not.toBeNull();
  act(() => daemon.store.setState({ daemonUpdate: { ...INSTALLED, last_check: CHECKED(NOW - 60_000) } }));
  expect(progressBar(container)).toBeNull();
  expect(textOf(versionDescription(container).children[1]!)).toBe("Last checked 1 minute ago");
});
