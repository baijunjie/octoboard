// @vitest-environment jsdom
import { messageText } from "./i18n/catalog";
import { act, useEffect } from "react";
import { afterEach, expect, it, vi } from "vitest";

import { App } from "./App";
import { resetAppPreferences, stubWindow } from "./appTestSupport";
import { PanelHeader } from "./components/panel/PanelHeader";
import { mountForTooltip } from "./components/hint/tooltipTestSupport";
import { workspaceOf, projectOf, sessionOf, snapshotState } from "./fixtures/builders";
import { isolate } from "./i18n/isolate";
import { PlatformProvider } from "./platform/react";
import type { ClientRequestBody } from "./protocol";
import { defaultStack } from "./panels/stackState";
import { stacksPreference } from "./panels/usePanelStacks";
import { workspacePreference, DaemonProvider, type Daemon } from "./store";
import { defaultDaemonReply, testDaemon } from "./test/testDaemon";
import { ThemeProvider } from "./preferences/theme";
import { BROWSER_HOST } from "./test/hosts";
import type { ShellTerminalScope } from "./terminal/shell/shellTerminalScope";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("./project-browser/LazyProjectBrowser", () => ({ LazyProjectBrowser: () => <PanelHeader title="Files" /> }));
// The panel states the scope it is given, which is what a workspace's terminals are about.
vi.mock("./terminal/shell/ShellTerminalPanel", () => ({
  ShellTerminalPanel: ({ scope, switching }: { scope: ShellTerminalScope; switching: boolean }) => {
    useEffect(() => void mounts.push({ scope: JSON.stringify(scope), switching }), []);
    return (
      <>
        <PanelHeader title="Terminal" />
        <span data-terminal-scope={JSON.stringify(scope)} />
      </>
    );
  },
}));
const mounts = vi.hoisted(() => [] as { scope: string; switching: boolean }[]);
const started = vi.hoisted(() => [] as unknown[]);
vi.mock("./terminal/shell/shellTerminals", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./terminal/shell/shellTerminals")>();
  return {
    ...actual,
    startShellTerminal: vi.fn(async (_daemon: unknown, scope: unknown) => {
      started.push(scope);
      return undefined;
    }),
  };
});
vi.mock("./terminal/TerminalController", () => ({
  TerminalController: class {
    constructor() {
      return new Proxy(this, { get: (target, key) => (key === "then" ? undefined : key in target ? Reflect.get(target, key) : () => {}) });
    }
  },
}));

afterEach(() => {
  resetAppPreferences();
  localStorage.clear();
});

function mountApp() {
  stubWindow(1400);
  started.length = 0;
  mounts.length = 0;
  const main = workspaceOf("c-main", "Main");
  const other = workspaceOf("c-other", "Other");
  const project = projectOf("p-site", main.id, "Website");
  const sessions = [sessionOf("s-hub", main.id, undefined, "Hub", "idle"), sessionOf("s-beta", main.id, undefined, "Beta", "idle"), sessionOf("s-work", main.id, project.id, "Work", "idle"), sessionOf("s-away", other.id, undefined, "Away", "idle")];
  const request = vi.fn(async (body: ClientRequestBody) => defaultDaemonReply(body)) as Daemon["request"] & ReturnType<typeof vi.fn>;
  const daemon = testDaemon({ state: snapshotState({ workspaces: [main, other], projects: [project], sessions }), request, showNotice: vi.fn() });
  mountForTooltip(
    <PlatformProvider value={{ kind: "browser", host: BROWSER_HOST }}>
      <ThemeProvider><DaemonProvider value={daemon}><App /></DaemonProvider></ThemeProvider>
    </PlatformProvider>,
  );
}

const press = (element: HTMLElement | null | undefined) => {
  expect(element).toBeTruthy();
  return act(async () => element!.click());
};
const toggle = (label: string) => document.querySelector<HTMLElement>(`[data-region=topbar] [aria-label="${label}"]`);
const row = (title: string) =>
  Array.from(document.querySelectorAll<HTMLElement>("[data-region=sidebar] [role=button]")).filter((element) => element.textContent?.includes(title)).at(-1);
const shownScope = () => document.getElementById("panel-terminal")?.querySelector("[data-terminal-scope]")?.getAttribute("data-terminal-scope");

it("offers the Terminal toggle with no session selected, opening the current workspace's terminals", async () => {
  mountApp();
  expect(toggle(messageText("en", "titleBar.report.show"))).toBeNull();
  expect(toggle(messageText("en", "titleBar.files.show"))).toBeNull();
  expect(toggle(messageText("en", "titleBar.processes.show"))).toBeNull();
  await press(toggle("Show terminal panel"));
  expect(started).toEqual([{ kind: "workspace", workspace: "c-main" }]);
  expect(JSON.parse(shownScope()!)).toEqual({ kind: "workspace", workspace: "c-main" });
  await press(toggle("Hide terminal panel"));
  expect(document.getElementById("panel-terminal")).toBeNull();
});

it("shows a hub session's Terminal panel with its workspace's terminals", async () => {
  mountApp();
  await press(row("Hub"));
  expect(toggle(messageText("en", "titleBar.terminal.show"))).not.toBeNull();
  await press(toggle("Show terminal panel"));
  expect(JSON.parse(shownScope()!)).toEqual({ kind: "workspace", workspace: "c-main" });
  expect(started).toEqual([{ kind: "workspace", workspace: "c-main" }]);
});

it("keeps a project session's Terminal panel on the project's terminals, not the workspace's", async () => {
  mountApp();
  await press(row("Work"));
  await press(toggle("Show terminal panel"));
  expect(JSON.parse(shownScope()!)).toEqual({ kind: "project", project: "p-site" });
  expect(document.getElementById("panel-terminal")?.closest("[role=region]")?.getAttribute("aria-label")).toBe(`Terminals of ${isolate("Website")}`);
});

it("moves the workspace's Terminal panel to the workspace made current", async () => {
  mountApp();
  await press(toggle("Show terminal panel"));
  expect(JSON.parse(shownScope()!)).toEqual({ kind: "workspace", workspace: "c-main" });
  expect(document.getElementById("panel-terminal")?.closest("[role=region]")?.getAttribute("aria-label")).toBe(`Terminals of workspace ${isolate("Main")}`);
  await act(async () => workspacePreference.set("c-other"));
  expect(JSON.parse(shownScope()!)).toEqual({ kind: "workspace", workspace: "c-other" });
  expect(document.getElementById("panel-terminal")?.closest("[role=region]")?.getAttribute("aria-label")).toBe(`Terminals of workspace ${isolate("Other")}`);
});

/** Stacks with the Terminal panel open for a hub session and for a workspace, as a user who opened both left them. */
const openTerminalEverywhere = () =>
  act(() => stacksPreference.set({ project: defaultStack("project"), report: { open: ["report", "terminal"], shares: {} }, workspace: { open: ["terminal"], shares: {} } }));

it("keeps the workspace's Terminal panel mounted, and not sliding in, as the selection moves between its hub sessions", async () => {
  mountApp();
  await press(row("Beta"));
  await press(toggle("Show terminal panel"));
  expect(mounts).toEqual([{ scope: JSON.stringify({ kind: "workspace", workspace: "c-main" }), switching: false }]);
  await press(row("Hub"));
  expect(JSON.parse(shownScope()!)).toEqual({ kind: "workspace", workspace: "c-main" });
  expect(mounts).toHaveLength(1);
});

it("keeps the workspace's Terminal panel mounted, and not sliding in, between the view with no session and a hub session of that workspace", async () => {
  openTerminalEverywhere();
  mountApp();
  expect(JSON.parse(shownScope()!)).toEqual({ kind: "workspace", workspace: "c-main" });
  expect(mounts).toHaveLength(1);
  await press(row("Hub"));
  expect(JSON.parse(shownScope()!)).toEqual({ kind: "workspace", workspace: "c-main" });
  expect(mounts).toEqual([{ scope: JSON.stringify({ kind: "workspace", workspace: "c-main" }), switching: false }]);
});

it("mounts the Terminal panel afresh, sliding in, for a hub session of another workspace", async () => {
  openTerminalEverywhere();
  mountApp();
  await press(row("Hub"));
  await act(async () => workspacePreference.set("c-other"));
  await press(row("Away"));
  expect(JSON.parse(shownScope()!)).toEqual({ kind: "workspace", workspace: "c-other" });
  expect(mounts).toEqual([
    { scope: JSON.stringify({ kind: "workspace", workspace: "c-main" }), switching: false },
    { scope: JSON.stringify({ kind: "workspace", workspace: "c-other" }), switching: true },
  ]);
});
