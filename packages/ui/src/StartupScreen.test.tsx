// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, onTestFinished, vi } from "vitest";

import { partSelector } from "./primitives";
import { errorAlerts } from "./components/alerts/errorAlerts";
import { t } from "./i18n/language";
import type { ExitCapability, PlatformAdapter } from "./platform";
import { PlatformProvider } from "./platform/react";
import { DaemonFailedScreen, NoAddressMessage, StartupScreen } from "./StartupScreen";
import { BROWSER_HOST } from "./test/hosts";
import { fakeTimers } from "./test/clock";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const DIAGNOSTIC = "Error: listen EADDRINUSE: address already in use 127.0.0.1:4580";

function mount(screen: React.ReactElement = <DaemonFailedScreen error={DIAGNOSTIC} />, platform: PlatformAdapter = { kind: "browser", host: BROWSER_HOST }): HTMLElement {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  onTestFinished(() => {
    act(() => root.unmount());
    container.remove();
  });
  act(() => root.render(<PlatformProvider value={platform}>{screen}</PlatformProvider>));
  return container;
}

it("says the daemon's failure to start in the application's words and keeps its own message on a surface under them", () => {
  const container = mount();
  const panel = container.querySelector(partSelector.emptyState)!;
  expect(container.querySelector("h1")?.textContent).toBe(t("startup.daemonFailed.title"));
  // What the daemon is comes first, then what to do; the remedy stands outside the announcement.
  const lines = [...panel.querySelectorAll("p")].map((line) => line.textContent);
  expect(lines.slice(0, 2)).toEqual([t("startup.daemonFailed.description"), t("startup.daemonFailed.remedy")]);
  expect(panel.querySelector(`:scope > ${partSelector.surface} pre`)?.textContent).toBe(DIAGNOSTIC);
  // Report issue stands alone in the row, a link built from the daemon's own text under a neutral English title.
  const row = panel.lastElementChild!;
  expect([...row.children].map((child) => child.textContent)).toEqual([t("error.issue.report")]);
  const report = new URL((row.firstElementChild as HTMLAnchorElement).href);
  expect(report.searchParams.get("title")).toBe("The daemon failed to start");
  expect(report.searchParams.get("body")).toContain("EADDRINUSE");
  expect(report.searchParams.get("body")).toContain("Kind: known");
  expect(report.searchParams.get("body")).not.toContain("Kind: unexpected");
  // The sentence about reporting heads the surface, ahead of the raw text, and does not call the failure a bug.
  const [guidance, raw] = [...panel.querySelector(`:scope > ${partSelector.surface}`)!.children];
  expect(guidance.tagName).toBe("P");
  expect(guidance.textContent).toMatch(/^If the steps above do not resolve it, use Report issue to file an Issue/);
  expect(guidance.textContent).not.toContain("bug");
  expect(raw.querySelector("pre")?.textContent).toBe(DIAGNOSTIC);
  expect([...container.querySelectorAll("button")].map((button) => button.getAttribute("aria-label"))).toEqual(["Copy"]);
});

it.each([
  ["the daemon-failed page", <DaemonFailedScreen error={DIAGNOSTIC} />],
  ["the no-address screen", <StartupScreen message={<NoAddressMessage />} />],
])("has no Quit on %s and registers nothing with the shell, which quits natively", (_name, screen) => {
  const register = vi.fn(() => () => {});
  const exit: ExitCapability = { register, heartbeat: async () => {}, beginQuit: async () => {}, confirmQuit: async () => {} };
  const container = mount(screen, { kind: "tauri", host: BROWSER_HOST, exit });
  expect([...container.querySelectorAll("button")].map((button) => button.textContent)).not.toContain(t("common.quit"));
  expect(register).not.toHaveBeenCalled();
});

it("tells a held data folder apart from any other failed start by its own remedy, under the same heading and issue title", () => {
  const container = mount(<DaemonFailedScreen error={DIAGNOSTIC} cause="instanceLocked" />);
  const panel = container.querySelector(partSelector.emptyState)!;
  const lines = [...panel.querySelectorAll("p")].map((line) => line.textContent);
  expect(lines.slice(0, 2)).toEqual([t("startup.daemonFailed.description"), t("startup.daemonFailed.remedy.instanceLocked")]);
  expect(lines).not.toContain(t("startup.daemonFailed.remedy"));
  expect(t("startup.daemonFailed.remedy.instanceLocked")).not.toBe(t("startup.daemonFailed.remedy"));
  const report = new URL(panel.querySelector<HTMLAnchorElement>("a[data-external-link]")!.href);
  expect(container.querySelector("h1")?.textContent).toBe(t("startup.daemonFailed.title"));
  expect(report.searchParams.get("title")).toBe("The daemon failed to start");
  expect(report.searchParams.get("body")).toContain("EADDRINUSE");
  expect(panel.querySelector(`:scope > ${partSelector.surface} pre`)?.textContent).toBe(DIAGNOSTIC);
});

describe("restarting from the daemon-failed page", () => {
  const desktopExit = (confirmQuit: ExitCapability["confirmQuit"] = async () => {}) => {
    const register = vi.fn(() => () => {});
    const exit: ExitCapability = { register, heartbeat: vi.fn(async () => {}), beginQuit: vi.fn(async () => {}), confirmQuit: vi.fn(confirmQuit) };
    return { exit, register };
  };
  const restartButton = (container: HTMLElement) => [...container.querySelectorAll("button")].find((button) => button.textContent === t("common.restart"));

  it("offers Restart before Report issue under the desktop shell, for either cause", () => {
    for (const cause of [undefined, "instanceLocked"] as const) {
      const { exit } = desktopExit();
      const container = mount(<DaemonFailedScreen error={DIAGNOSTIC} cause={cause} />, { kind: "tauri", host: BROWSER_HOST, exit, links: { open: async () => {} } });
      expect(restartButton(container)?.classList.contains("button--primary")).toBe(true);
      const row = container.querySelector(partSelector.emptyState)!.lastElementChild!;
      expect([...row.children].map((child) => child.textContent)).toEqual([t("common.restart"), t("error.issue.report")]);
    }
  });

  it("asks the shell to restart directly, without registering with the exit flow or asking anything first", async () => {
    const { exit, register } = desktopExit();
    const container = mount(<DaemonFailedScreen error={DIAGNOSTIC} />, { kind: "tauri", host: BROWSER_HOST, exit });
    await act(async () => restartButton(container)!.click());
    expect(exit.confirmQuit).toHaveBeenCalledExactlyOnceWith({ restart: true });
    expect(exit.beginQuit).not.toHaveBeenCalled();
    expect(register).not.toHaveBeenCalled();
    expect(errorAlerts.getSnapshot()).toEqual([]);
  });

  it("holds Restart pending from the press, and keeps it so once the shell accepts", async () => {
    const { exit } = desktopExit();
    const container = mount(<DaemonFailedScreen error={DIAGNOSTIC} />, { kind: "tauri", host: BROWSER_HOST, exit });
    expect(restartButton(container)!.getAttribute("aria-busy")).not.toBe("true");
    await act(async () => restartButton(container)!.click());
    expect(restartButton(container)!.getAttribute("aria-busy")).toBe("true");
    // Pressed again while pending, it asks nothing more.
    await act(async () => restartButton(container)!.click());
    expect(exit.confirmQuit).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["an error", new Error("ipc: no such window"), "ipc: no such window"],
    ["a plain string", "no such window", "no such window"],
  ])("raises the restart-failed alert and releases Restart when the shell refuses with %s", async (_name, refusal, text) => {
    const { exit } = desktopExit(async () => { throw refusal; });
    const container = mount(<DaemonFailedScreen error={DIAGNOSTIC} />, { kind: "tauri", host: BROWSER_HOST, exit });
    await act(async () => restartButton(container)!.click());
    const [alert] = errorAlerts.getSnapshot();
    onTestFinished(() => act(() => errorAlerts.acknowledge()));
    expect(alert.title).toBe(t("exit.restartFailed.title"));
    expect(alert.message).toBe(t("exit.restartFailed"));
    expect(JSON.stringify(alert.details)).toContain(text);
    expect(restartButton(container)!.getAttribute("aria-busy")).not.toBe("true");
  });

  it("offers no button where there is no shell to relaunch", () => {
    const browser = mount(<DaemonFailedScreen error={DIAGNOSTIC} />);
    expect(restartButton(browser)).toBeUndefined();
    const withoutExit = mount(<DaemonFailedScreen error={DIAGNOSTIC} />, { kind: "tauri", host: BROWSER_HOST });
    expect(restartButton(withoutExit)).toBeUndefined();
  });
});

it("offers Report issue on the no-address screen, after the instructions and a sentence that does not call it a bug", () => {
  const container = mount(<StartupScreen message={<NoAddressMessage />} />);
  const link = container.querySelector<HTMLAnchorElement>("main a[data-external-link]")!;
  expect(link.textContent).toBe(t("error.issue.report"));
  const report = new URL(link.href);
  expect(report.searchParams.get("title")).toBe("No daemon address or key");
  expect(report.searchParams.get("body")).toContain("The UI was given no daemon address or key to connect with.");
  expect(report.searchParams.get("body")).not.toContain(t("startup.noAddress.description"));
  expect(report.searchParams.get("body")).toContain("Kind: known");
  expect(report.searchParams.get("body")).not.toContain("Kind: unexpected");
  const guidance = link.parentElement!.previousElementSibling!;
  expect(guidance.textContent).toMatch(/^If the steps above do not resolve it, use Report issue to file an Issue/);
  expect(guidance.textContent).not.toContain("bug");
  expect(guidance.previousElementSibling?.tagName).toBe("UL");
});

it("words the report guidance for a platform that cannot open links without calling the failure a bug", () => {
  const container = mount(<DaemonFailedScreen error={DIAGNOSTIC} />, { kind: "tauri", host: BROWSER_HOST });
  const panel = container.querySelector(partSelector.emptyState)!;
  expect(panel.querySelector("a[data-external-link]")).toBeNull();
  const guidance = panel.querySelector(`:scope > ${partSelector.surface} p`)!;
  expect(guidance.textContent).toMatch(/^If the steps above do not resolve it, open /);
  expect(guidance.textContent).not.toContain("bug");
});

it("keeps no danger tone on the page outside a glyph or an Alert", () => {
  for (const container of [mount(), mount(<NoAddressMessage />)]) {
    const tinted = [...container.querySelectorAll('[data-color="danger"]')].filter((element) => !element.closest(`[role="alert"], ${partSelector.alert}`));
    expect(tinted).toEqual([]);
  }
});

it("opens no error dialog over the page and announces the failure from the page itself, after the first paint", async () => {
  fakeTimers();
  const container = mount();
  expect(errorAlerts.getSnapshot()).toEqual([]);
  expect(container.querySelector('[role="alert"]')).toBeNull();
  await act(async () => { await vi.advanceTimersToNextTimerAsync(); });
  const announced = container.querySelector('[role="alert"]')!;
  expect(announced.querySelector("h1")?.textContent).toBe(t("startup.daemonFailed.title"));
  expect(announced.textContent).toContain(t("startup.daemonFailed.description"));
  expect(announced.textContent).not.toContain(DIAGNOSTIC);
});

it("uses an ampersand for the key after the port query parameter", () => {
  const container = mount(<NoAddressMessage />);
  const query = container.querySelector("li")!;
  expect(query.textContent).toContain("?port=");
  expect(query.textContent).toContain("&key=");
  expect(query.textContent).not.toContain("?key=");
});
