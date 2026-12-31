// @vitest-environment jsdom
import { format, messageText } from "../i18n/catalog";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";

import { errorAlerts } from "../components/alerts/errorAlerts";
import { agentCliStatusesOf, agentCliStatusOf, agentCliUpdateOf } from "../fixtures/builders";
import { LanguageProvider } from "../i18n/react";
import type { PlatformAdapter } from "../platform";
import { PlatformProvider } from "../platform/react";
import type { DaemonUpdateStatus } from "../protocol";
import { DaemonProvider, type State } from "../store";
import { BROWSER_HOST } from "../test/hosts";
import { acknowledgeAllAlerts } from "../test/alertQueue";
import { testDaemon } from "../test/testDaemon";
import { reloadPage } from "../platform/reloadPage";
import { answerDaemonUpdateRequest } from "./daemonUpdateTestSupport";
import { UpdateNotice } from "./UpdateNotice";
import { UpdatesProvider } from "./UpdatesProvider";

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
  vi.mocked(reloadPage).mockClear();
});

/** The command the daemon hands over for an upgrade by hand: its own, not one the application makes up. */
const MANUAL_COMMAND = "curl -fsSL https://example.test/install.sh | sh -s -- --bin-dir /opt/octoboard --beta";
const IDLE: DaemonUpdateStatus = { phase: "idle", available: null, progress: null, installed: null, last_check: null, install: null, manual: null, updated_from: null, installs_version: true };
const AVAILABLE = { version: "99.0.0", holder_floor: null, channel: "stable" } as const;

function mount(status: DaemonUpdateStatus, clipboard?: PlatformAdapter["clipboard"], agentCliStatuses?: State["agentCliStatuses"]) {
  const request = vi.fn(answerDaemonUpdateRequest);
  const daemon = testDaemon({ state: { daemon: { version: __OCTOBOARD_VERSION__, generation: 1 }, daemonUpdate: status, ...(agentCliStatuses && { agentCliStatuses }) }, request });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  onTestFinished(() => {
    act(() => root.unmount());
    container.remove();
  });
  act(() =>
    root.render(
      <PlatformProvider value={{ kind: "browser", host: BROWSER_HOST, clipboard }}>
        <LanguageProvider>
          <DaemonProvider value={daemon}>
            <UpdatesProvider firstCheckDelayMs={null}>
              <UpdateNotice focusTerminal={() => {}} />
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

it("offers an update the daemon found, and asks the daemon to install it on the user's press only", async () => {
  const { container, request } = mount({ ...IDLE, available: AVAILABLE });
  expect(textOf(container)).toContain(format("en", "updates.notice.available", { version: "99.0.0" }));
  expect(request).not.toHaveBeenCalled();
  await act(async () => void button(container, "Update")!.click());
  expect(request).toHaveBeenCalledExactlyOnceWith({ type: "update_daemon" });
});

it("says which file the daemon cannot replace, offers the install command to copy and no download, and can be dismissed", async () => {
  const writeText = vi.fn(async (_text: string) => {});
  const { container } = mount({ ...IDLE, available: AVAILABLE, manual: { reason: "not_writable", path: "/opt/octoboard/octoboardd", command: MANUAL_COMMAND } }, { writeText, readText: async () => "" });
  expect(textOf(container)).toContain(format("en", "updates.notice.manualInstall", { version: "99.0.0" }));
  expect(textOf(container)).not.toContain("/opt/octoboard/octoboardd");
  expect(button(container, "Update")).toBeUndefined();
  expect(container.textContent).toContain("What is new");
  await act(async () => void button(container, "Copy install command")!.click());
  expect(writeText).toHaveBeenCalledExactlyOnceWith(MANUAL_COMMAND);
  await act(async () => void container.querySelector<HTMLButtonElement>("button[aria-label=Later]")!.click());
  expect(container.textContent).not.toContain("Version 99.0.0");
});

it("asks for a reload once the daemon runs another version than the page was loaded for, which cannot be dismissed", async () => {
  const { container, daemon } = mount({ ...IDLE, available: AVAILABLE });
  act(() => daemon.store.setState({ daemon: { version: "99.0.0", generation: 1 } }));
  expect(textOf(container)).toContain(format("en", "updates.notice.reloadNow", { version: "99.0.0" }));
  expect(container.querySelector("button[aria-label=Later]")).toBeNull();
  expect(button(container, "Update")).toBeUndefined();
  expect(reloadPage).not.toHaveBeenCalled();
  await act(async () => void button(container, "Reload")!.click());
  expect(reloadPage).toHaveBeenCalledOnce();
});

it("tells an installed update takes effect after the restart, and shows nothing for a daemon with nothing to say", () => {
  expect(textOf(mount({ ...IDLE, phase: "installed", installed: { version: "99.0.0", holder_floor: null } }).container)).toContain(format("en", "updates.notice.installed", { version: "99.0.0" }));
  expect(mount(IDLE).container.textContent).toBe("");
});

const INSTALLED: DaemonUpdateStatus = { ...IDLE, phase: "installed", installed: { version: "99.0.0", holder_floor: null } };
const UPDATING_AGENT = agentCliStatusesOf([agentCliStatusOf("claude"), agentCliStatusOf("codex", { update: agentCliUpdateOf() })]);
/** Found by its accessible name, which stays "Restart now" while the reason sits inside the button for a screen reader. */
const restartNow = (container: HTMLElement) => container.querySelector<HTMLButtonElement>("button[aria-label='Restart now']")!;

it("says the restart waits for an agent's update, leaves Restart now unavailable with the reason, and asks for no restart and raises nothing when it is pressed", async () => {
  const { container, request } = mount(INSTALLED, undefined, UPDATING_AGENT);
  expect(textOf(container)).toContain(format("en", "updates.notice.installedAgentUpdate", { version: "99.0.0" }));
  const restart = restartNow(container);
  expect(restart.getAttribute("aria-label")).toBe("Restart now");
  expect(restart.getAttribute("aria-disabled")).toBe("true");
  expect(document.getElementById(restart.getAttribute("aria-describedby")!)!.textContent).toBe(messageText("en", "updates.restartBlocked"));
  expect(errorAlerts.getSnapshot()).toHaveLength(0);
  await act(async () => void restart.click());
  expect(request.mock.calls.some(([body]) => body.type === "restart_daemon")).toBe(false);
  expect(errorAlerts.getSnapshot()).toHaveLength(0);
});

it("keeps Restart now as it was while no agent's update runs", async () => {
  const { container } = mount(INSTALLED, undefined, agentCliStatusesOf([agentCliStatusOf("claude")]));
  expect(textOf(container)).toContain(format("en", "updates.notice.installed", { version: "99.0.0" }));
  expect(restartNow(container).hasAttribute("aria-disabled")).toBe(false);
  expect(restartNow(container).hasAttribute("aria-describedby")).toBe(false);
  await act(async () => void restartNow(container).click());
  expect(errorAlerts.getSnapshot()).toHaveLength(0);
});

it("follows the agent's update through its start and its end, and leaves Later as it is", async () => {
  const { container, daemon } = mount(INSTALLED);
  expect(restartNow(container).hasAttribute("aria-disabled")).toBe(false);
  act(() => daemon.store.setState({ agentCliStatuses: UPDATING_AGENT }));
  expect(textOf(container)).toContain(format("en", "updates.notice.installedAgentUpdate", { version: "99.0.0" }));
  expect(restartNow(container).getAttribute("aria-disabled")).toBe("true");
  expect(button(container, "Later")).toBeDefined();
  act(() => daemon.store.setState({ agentCliStatuses: agentCliStatusesOf([agentCliStatusOf("codex", { update: agentCliUpdateOf({ state: "succeeded", finished_at: 2 }) })]) }));
  expect(textOf(container)).toContain(format("en", "updates.notice.installed", { version: "99.0.0" }));
  expect(restartNow(container).hasAttribute("aria-disabled")).toBe(false);
  act(() => daemon.store.setState({ agentCliStatuses: UPDATING_AGENT }));
  await act(async () => void button(container, "Later")!.click());
  expect(container.textContent).not.toContain("Version 99.0.0");
});

it("says an installed update of no known version waits for the agent's update too, and takes the restart's hold off with it", () => {
  const { container, daemon } = mount({ ...IDLE, phase: "installed", installed: { version: null, holder_floor: null } }, undefined, UPDATING_AGENT);
  expect(textOf(container)).toContain(messageText("en", "updates.notice.installedAgentUpdateUnknown"));
  expect(restartNow(container).getAttribute("aria-disabled")).toBe("true");
  act(() => daemon.store.setState({ agentCliStatuses: agentCliStatusesOf([agentCliStatusOf("codex")]) }));
  expect(textOf(container)).toContain(format("en", "updates.notice.installedUnknown"));
  expect(restartNow(container).hasAttribute("aria-disabled")).toBe(false);
});

it("keeps the focus on Restart now, the same button, as the agent's update starts and ends", () => {
  const { container, daemon } = mount(INSTALLED);
  const restart = restartNow(container);
  restart.focus();
  expect(document.activeElement).toBe(restart);
  act(() => daemon.store.setState({ agentCliStatuses: UPDATING_AGENT }));
  expect(restartNow(container)).toBe(restart);
  expect(document.activeElement).toBe(restart);
  act(() => daemon.store.setState({ agentCliStatuses: agentCliStatusesOf([agentCliStatusOf("codex", { update: agentCliUpdateOf({ state: "succeeded", finished_at: 2 }) })]) }));
  expect(restartNow(container)).toBe(restart);
  expect(document.activeElement).toBe(restart);
});

it("drops the hover and press fills of Restart now while it is unavailable, and keeps them for Later and for Restart now once it is available", () => {
  const { container, daemon } = mount(INSTALLED);
  // The installed strip's Later is a text button, found by its text (the dismiss icon button of an available update has the label).
  const later = () => button(container, "Later")!;
  // An unavailable button takes the resting fills over the notice's own tints.
  const resting = "[--button-bg-hover:var(--button-bg)]!";
  expect(restartNow(container).className).not.toContain(resting);
  act(() => daemon.store.setState({ agentCliStatuses: UPDATING_AGENT }));
  expect(restartNow(container).className).toContain(resting);
  expect(later().className).toContain("var(--accent-hover)");
  act(() => daemon.store.setState({ agentCliStatuses: agentCliStatusesOf([agentCliStatusOf("codex")]) }));
  expect(restartNow(container).className).toContain("var(--accent-hover)");
});

it.each([
  ["an update the daemon found", { ...IDLE, available: AVAILABLE }, __OCTOBOARD_VERSION__],
  ["an update the daemon found that it cannot install by itself", { ...IDLE, available: AVAILABLE, manual: { reason: "not_writable", path: "/opt/octoboard/octoboardd", command: MANUAL_COMMAND } }, __OCTOBOARD_VERSION__],
  ["an update the daemon installed", { ...IDLE, phase: "installed", installed: { version: "99.0.0", holder_floor: null } }, __OCTOBOARD_VERSION__],
  ["a download under way", { ...IDLE, phase: "downloading", available: AVAILABLE, progress: { downloaded: 1, total: 2 } }, __OCTOBOARD_VERSION__],
  ["a daemon that runs another version than the page's build", IDLE, "99.0.0"],
] as const)("shows no notice, and asks for no reload, in the window of a daemon elsewhere over %s", (_name, status, daemonVersion) => {
  vi.stubGlobal("__TAURI_INTERNALS__", {});
  window.history.replaceState({}, "", "/?remote=server&daemon=me%40server");
  onTestFinished(() => window.history.replaceState({}, "", "/"));
  const daemon = testDaemon({ state: { daemon: { version: daemonVersion, generation: 1 }, daemonUpdate: status as DaemonUpdateStatus }, request: vi.fn(answerDaemonUpdateRequest) });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  onTestFinished(() => {
    act(() => root.unmount());
    container.remove();
  });
  act(() =>
    root.render(
      <PlatformProvider value={{ kind: "tauri", host: BROWSER_HOST }}>
        <LanguageProvider>
          <DaemonProvider value={daemon}>
            <UpdatesProvider firstCheckDelayMs={null}>
              <UpdateNotice focusTerminal={() => {}} />
            </UpdatesProvider>
          </DaemonProvider>
        </LanguageProvider>
      </PlatformProvider>,
    ),
  );
  expect(container.textContent).toBe("");
  expect(container.querySelector("button")).toBeNull();
  expect(reloadPage).not.toHaveBeenCalled();
});
