// @vitest-environment jsdom
import { act, useEffect } from "react";
import { afterEach, expect, it, vi } from "vitest";

import { App } from "./App";
import { resetAppPreferences, stubWindow } from "./appTestSupport";
import { PanelHeader } from "./components/panel/PanelHeader";
import { mountForTooltip } from "./components/hint/tooltipTestSupport";
import { consoleOf, projectOf, sessionOf, snapshotState } from "./fixtures/builders";
import { isolate } from "./i18n/isolate";
import { PlatformProvider } from "./platform/react";
import type { ClientRequestBody } from "./protocol";
import { defaultStack } from "./panels/stackState";
import { stacksPreference } from "./panels/usePanelStacks";
import { consolePreference, DaemonProvider, type Daemon } from "./store";
import { defaultDaemonReply, testDaemon } from "./test/testDaemon";
import { ThemeProvider } from "./preferences/theme";
import { BROWSER_HOST } from "./test/hosts";
import type { ShellTerminalScope } from "./terminal/shell/shellTerminalScope";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("./project-browser/LazyProjectBrowser", () => ({ LazyProjectBrowser: () => <PanelHeader title="Files" /> }));
// The panel states the scope it is given, which is what a console's terminals are about.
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
  const main = consoleOf("c-main", "Main");
  const other = consoleOf("c-other", "Other");
  const project = projectOf("p-site", main.id, "Website");
  const sessions = [sessionOf("s-hub", main.id, undefined, "Hub", "idle"), sessionOf("s-beta", main.id, undefined, "Beta", "idle"), sessionOf("s-work", main.id, project.id, "Work", "idle"), sessionOf("s-away", other.id, undefined, "Away", "idle")];
  const request = vi.fn(async (body: ClientRequestBody) => defaultDaemonReply(body)) as Daemon["request"] & ReturnType<typeof vi.fn>;
  const daemon = testDaemon({ state: snapshotState({ consoles: [main, other], projects: [project], sessions }), request, showNotice: vi.fn() });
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

it("offers the Terminal toggle with no session selected, opening the current console's terminals", async () => {
  mountApp();
  expect(toggle("Show report panel")).toBeNull();
  expect(toggle("Show files panel")).toBeNull();
  expect(toggle("Show processes panel")).toBeNull();
  await press(toggle("Show terminal panel"));
  expect(started).toEqual([{ kind: "console", console: "c-main" }]);
  expect(JSON.parse(shownScope()!)).toEqual({ kind: "console", console: "c-main" });
  await press(toggle("Hide terminal panel"));
  expect(document.getElementById("panel-terminal")).toBeNull();
});

it("shows a console session's Terminal panel with its console's terminals", async () => {
  mountApp();
  await press(row("Hub"));
  expect(toggle("Show terminal panel")).not.toBeNull();
  await press(toggle("Show terminal panel"));
  expect(JSON.parse(shownScope()!)).toEqual({ kind: "console", console: "c-main" });
  expect(started).toEqual([{ kind: "console", console: "c-main" }]);
});

it("keeps a project session's Terminal panel on the project's terminals, not the console's", async () => {
  mountApp();
  await press(row("Work"));
  await press(toggle("Show terminal panel"));
  expect(JSON.parse(shownScope()!)).toEqual({ kind: "project", project: "p-site" });
  expect(document.getElementById("panel-terminal")?.closest("[role=region]")?.getAttribute("aria-label")).toBe(`Terminals of ${isolate("Website")}`);
});

it("moves the console's Terminal panel to the console made current", async () => {
  mountApp();
  await press(toggle("Show terminal panel"));
  expect(JSON.parse(shownScope()!)).toEqual({ kind: "console", console: "c-main" });
  expect(document.getElementById("panel-terminal")?.closest("[role=region]")?.getAttribute("aria-label")).toBe(`Terminals of console ${isolate("Main")}`);
  await act(async () => consolePreference.set("c-other"));
  expect(JSON.parse(shownScope()!)).toEqual({ kind: "console", console: "c-other" });
  expect(document.getElementById("panel-terminal")?.closest("[role=region]")?.getAttribute("aria-label")).toBe(`Terminals of console ${isolate("Other")}`);
});

/** Stacks with the Terminal panel open for a console session and for a console, as a user who opened both left them. */
const openTerminalEverywhere = () =>
  act(() => stacksPreference.set({ project: defaultStack("project"), report: { open: ["report", "terminal"], shares: {} }, console: { open: ["terminal"], shares: {} } }));

it("keeps the console's Terminal panel mounted, and not sliding in, as the selection moves between its console sessions", async () => {
  mountApp();
  await press(row("Beta"));
  await press(toggle("Show terminal panel"));
  expect(mounts).toEqual([{ scope: JSON.stringify({ kind: "console", console: "c-main" }), switching: false }]);
  await press(row("Hub"));
  expect(JSON.parse(shownScope()!)).toEqual({ kind: "console", console: "c-main" });
  expect(mounts).toHaveLength(1);
});

it("keeps the console's Terminal panel mounted, and not sliding in, between the view with no session and a console session of that console", async () => {
  openTerminalEverywhere();
  mountApp();
  expect(JSON.parse(shownScope()!)).toEqual({ kind: "console", console: "c-main" });
  expect(mounts).toHaveLength(1);
  await press(row("Hub"));
  expect(JSON.parse(shownScope()!)).toEqual({ kind: "console", console: "c-main" });
  expect(mounts).toEqual([{ scope: JSON.stringify({ kind: "console", console: "c-main" }), switching: false }]);
});

it("mounts the Terminal panel afresh, sliding in, for a console session of another console", async () => {
  openTerminalEverywhere();
  mountApp();
  await press(row("Hub"));
  await act(async () => consolePreference.set("c-other"));
  await press(row("Away"));
  expect(JSON.parse(shownScope()!)).toEqual({ kind: "console", console: "c-other" });
  expect(mounts).toEqual([
    { scope: JSON.stringify({ kind: "console", console: "c-main" }), switching: false },
    { scope: JSON.stringify({ kind: "console", console: "c-other" }), switching: true },
  ]);
});
