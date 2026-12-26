// @vitest-environment jsdom
import { act } from "react";
import { beforeEach, expect, it, onTestFinished, vi } from "vitest";

import { App } from "./App";
import { pressMenuItem, resetAppPreferences, stubWindow } from "./appTestSupport";
import { press } from "./components/hint/tooltipTestSupport";
import { isolate } from "./i18n/isolate";
import { mountForTooltip } from "./components/hint/tooltipTestSupport";
import { PanelHeader } from "./components/panel/PanelHeader";
import { createFixtureDaemon } from "./fixtures/fixtureDaemon";
import { workspaceOf, projectOf, questionSetContent, questionSetOf, sessionOf, snapshotState } from "./fixtures/builders";
import { PlatformProvider } from "./platform/react";
import type { Project, Session } from "./protocol";
import { DaemonProvider, type Daemon } from "./store";
import { ThemeProvider } from "./preferences/theme";
import { defaultDaemonReply, testDaemon } from "./test/testDaemon";
import { BROWSER_HOST } from "./test/hosts";
import { fakeTimers } from "./test/clock";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.setConfig({ testTimeout: 20_000 });

vi.mock("./project-browser/LazyProjectBrowser", () => ({
  LazyProjectBrowser: ({ project }: { project: Project }) => (
    <>
      <PanelHeader title={project.name} />
      <button type="button">in files</button>
    </>
  ),
}));
vi.mock("./terminal/shell/ShellTerminalPanel", () => ({
  ShellTerminalPanel: () => (
    <>
      <PanelHeader title="Terminal" />
      <button type="button" data-region-landing>shell input</button>
    </>
  ),
}));
vi.mock("./terminal/shell/shellTerminals", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./terminal/shell/shellTerminals")>();
  return { ...actual, startShellTerminal: vi.fn(async () => undefined) };
});
vi.mock("./report/ReportPanel", () => ({ ReportPanel: () => <PanelHeader title="Report" /> }));
// The agent terminal's controller does nothing; its `focus` is where focus handed to the conversation view arrives.
const terminalFocus = vi.hoisted(() => vi.fn());
vi.mock("./terminal/TerminalController", () => ({
  TerminalController: class {
    constructor() {
      return new Proxy(this, { get: (target, key) => (key === "then" ? undefined : key === "focus" ? terminalFocus : key in target ? Reflect.get(target, key) : () => {}) });
    }
  },
}));

beforeEach(() => resetAppPreferences());

const asking = (id: string, session: Session): Session => ({ ...session, status: "waiting_user", pending_question_set: { id, status_beneath: "idle" } });

function mountApp(sessionsOf: (workspace: string, project: string) => Session[], width = 1400) {
  stubWindow(width);
  document.documentElement.style.setProperty("--breakpoint-tablet", "768px");
  document.documentElement.style.setProperty("--breakpoint-phone", "390px");
  onTestFinished(() => {
    document.documentElement.style.removeProperty("--breakpoint-tablet");
    document.documentElement.style.removeProperty("--breakpoint-phone");
  });
  fakeTimers();
  const workspace_ = workspaceOf("c-q", "Main");
  const project = projectOf("p-site", workspace_.id, "Website");
  const daemon = testDaemon({
    state: snapshotState({ workspaces: [workspace_], projects: [project], sessions: sessionsOf(workspace_.id, project.id) }),
    request: vi.fn(async (body: Parameters<typeof defaultDaemonReply>[0]) => defaultDaemonReply(body)) as Daemon["request"],
  });
  mountForTooltip(
    <PlatformProvider value={{ kind: "browser", host: BROWSER_HOST }}>
      <ThemeProvider><DaemonProvider value={daemon}><App /></DaemonProvider></ThemeProvider>
    </PlatformProvider>,
  );
  return daemon;
}

const pressElement = (element: HTMLElement | null | undefined) => {
  expect(element).toBeTruthy();
  return act(async () => element!.click());
};
const byLabel = (label: string, within: ParentNode = document) => within.querySelector<HTMLElement>(`[aria-label="${label}"]`);
const topbar = () => document.querySelector("[data-region=topbar]")!;
const toggle = (label: string) => byLabel(label, topbar());
const row = (title: string) =>
  Array.from(document.querySelectorAll<HTMLElement>("[data-region=sidebar] [role=button]")).filter((element) => element.textContent?.includes(title)).at(-1);
const card = () => document.getElementById("questions-card");
const banner = () => document.querySelector<HTMLElement>("[data-region=questions]:not(#questions-card)");
const showButton = () => Array.from(banner()?.querySelectorAll<HTMLElement>("button") ?? []).find((button) => button.textContent === "Show questions");
const root = () => document.querySelector<HTMLElement>("[data-questions-root]");
const isCovered = (selector: string) => document.querySelector(selector)?.closest("[inert]") != null;
const f6 = (shift = false) => act(async () => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "F6", shiftKey: shift, bubbles: true, cancelable: true })));
const regionOfFocus = () => document.activeElement?.closest("[data-region]")?.getAttribute("data-region");
const terminalCard = () => document.getElementById("panel-terminal");
const setSession = (daemon: Daemon, id: string, change: (session: Session) => Session) =>
  act(async () => daemon.store.setState({ sessions: new Map(daemon.store.getState().sessions).set(id, change(daemon.store.getState().sessions.get(id)!)) }));

const sessions = (workspace_: string, project: string) => [
  asking("q1", sessionOf("s-ask", workspace_, project, "Needs answers", "idle")),
  sessionOf("s-plain", workspace_, project, "Plain work", "idle"),
  asking("q9", sessionOf("s-other", workspace_, project, "Also asks", "idle")),
];

it("floats the card over the terminal's top for a selected session with a pending set, leaving the area, the column and the top bar usable", async () => {
  mountApp(sessions);
  expect(card()).toBeNull();
  await pressElement(row("Needs answers"));
  expect(card()).not.toBeNull();
  expect(card()!.getAttribute("aria-label")).toBe("Questions");
  expect(card()!.getAttribute("data-region")).toBe("questions");
  expect(card()!.closest("[data-region=terminal]")).not.toBeNull();
  for (const region of ["rail", "sidebar", "topbar", "terminal", "panel-files"]) expect(isCovered(`[data-region=${region}]`), region).toBe(false);
  expect(card()!.closest("[inert]")).toBeNull();
  expect(document.querySelector("[data-questions-backdrop]")).toBeNull();
  expect(banner()).toBeNull();
  // It has Collapse and no Close or Maximize, and the top bar has no toggle for it.
  expect(byLabel("Collapse questions", card()!)).not.toBeNull();
  expect(byLabel("Close panel", card()!)).toBeNull();
  expect(byLabel("Maximize panel", card()!)).toBeNull();
  expect(topbar().querySelector("#panel-toggle-questions")).toBeNull();
});

it("offers no card or banner for a session without a pending set", async () => {
  mountApp(sessions);
  await pressElement(row("Plain work"));
  expect(card()).toBeNull();
  expect(banner()).toBeNull();
});

it("collapses with its header button into the terminal's banner, keeping the set, and expands again with the banner's button", async () => {
  mountApp(sessions);
  await pressElement(row("Needs answers"));
  await pressElement(byLabel("Collapse questions", card()!));
  expect(card()).toBeNull();
  expect(showButton()).toBeTruthy();
  expect(banner()!.closest("[data-region=terminal]")).not.toBeNull();
  expect(isCovered("[data-region=terminal]")).toBe(false);
  // The sentence is hidden from assistive technology and describes the button instead.
  const describedBy = showButton()!.getAttribute("aria-describedby");
  expect(describedBy && document.getElementById(describedBy)?.textContent).toBeTruthy();
  await pressElement(showButton());
  expect(card()).not.toBeNull();
  expect(banner()).toBeNull();
  // A deliberate expand lands focus in the card, where F6 would.
  expect(document.activeElement).toBe(root());
});

it("lands focus in the card, not the terminal, when the banner's button that held it expands the card", async () => {
  mountApp(sessions);
  await pressElement(row("Needs answers"));
  await pressElement(byLabel("Collapse questions", card()!));
  await act(async () => row("Needs answers")!.focus());
  await f6();
  expect(document.activeElement).toBe(showButton());
  terminalFocus.mockClear();
  // The button goes with the banner, and the banner's handoff moves focus on to the terminal as it does.
  await pressElement(showButton());
  expect(card()).not.toBeNull();
  expect(document.activeElement).toBe(root());
});

it("remembers a collapsed set across a switch of session, and shows the card of another session's set", async () => {
  mountApp(sessions);
  await pressElement(row("Needs answers"));
  await pressElement(byLabel("Collapse questions", card()!));
  await pressElement(row("Also asks"));
  expect(card()).not.toBeNull();
  await pressElement(row("Plain work"));
  expect(card()).toBeNull();
  expect(banner()).toBeNull();
  await pressElement(row("Needs answers"));
  expect(card()).toBeNull();
  expect(showButton()).toBeTruthy();
});

it("shows the card again when a replacing set arrives for a session whose set was collapsed", async () => {
  const daemon = mountApp(sessions);
  await pressElement(row("Needs answers"));
  await pressElement(byLabel("Collapse questions", card()!));
  expect(card()).toBeNull();
  await setSession(daemon, "s-ask", (before) => ({ ...before, pending_question_set: { id: "q2", status_beneath: "idle", supersedes: "q1" } }));
  expect(card()).not.toBeNull();
  expect(banner()).toBeNull();
  await pressElement(byLabel("Collapse questions", card()!));
  await setSession(daemon, "s-ask", (before) => ({ ...before, title: "Renamed" }));
  expect(card()).toBeNull();
  expect(showButton()).toBeTruthy();
});

/** Opens the project's archive view from the sidebar's menu. */
async function openArchive() {
  await pressElement(byLabel(`Actions for project ${isolate("Website")}`));
  await pressMenuItem("View archive");
  await pressMenuItem("View all");
}
const archiveSection = () => document.querySelector<HTMLElement>("[data-region=archive]");

it.each([
  ["expanded", false],
  ["collapsed", true],
])("shows neither the %s card nor its banner under the archive view, and again once the view closes", async (_, collapsed) => {
  mountApp((workspace_, project) => [...sessions(workspace_, project), sessionOf("s-old", workspace_, project, "Old fix", "archived")]);
  await pressElement(row("Needs answers"));
  if (collapsed) await pressElement(byLabel("Collapse questions", card()!));
  expect(collapsed ? showButton() : card()).toBeTruthy();
  await openArchive();
  expect(archiveSection()).not.toBeNull();
  expect(card()).toBeNull();
  expect(banner()).toBeNull();
  press(byLabel("Close", archiveSection()!)!, "mouse");
  await act(async () => {});
  expect(archiveSection()).toBeNull();
  expect(collapsed ? showButton() : card()).toBeTruthy();
});

it("takes the card away when the set is answered, handing focus held in it to the conversation view", async () => {
  const daemon = mountApp(sessions);
  await pressElement(row("Needs answers"));
  await act(async () => root()!.focus());
  terminalFocus.mockClear();
  await setSession(daemon, "s-ask", ({ pending_question_set: _gone, ...answered }) => ({ ...answered, status: "idle" }));
  expect(card()).toBeNull();
  expect(terminalFocus).toHaveBeenCalled();
});

it("offers nothing for a session with no running process, which keeps its Resume reachable", async () => {
  mountApp((workspace_, project) => [{ ...sessionOf("s-dead", workspace_, project, "Stopped", "interrupted"), pending_question_set: { id: "q1" } }]);
  await pressElement(row("Stopped"));
  expect(card()).toBeNull();
  expect(banner()).toBeNull();
});

it("visits the card in the F6 cycle ahead of the terminal, landing on its root", async () => {
  mountApp(sessions);
  await pressElement(row("Needs answers"));
  await act(async () => row("Needs answers")!.focus());
  expect(regionOfFocus()).toBe("sidebar");
  await f6();
  expect(regionOfFocus()).toBe("questions");
  expect(document.activeElement).toBe(root());
  // The terminal is next, which the stand-in controller cannot take focus into: it is asked for it.
  terminalFocus.mockClear();
  await f6();
  expect(terminalFocus).toHaveBeenCalled();
  await f6(true);
  expect(regionOfFocus()).toBe("sidebar");
});

it("visits the banner in the F6 cycle in the card's place while collapsed", async () => {
  mountApp(sessions);
  await pressElement(row("Needs answers"));
  await pressElement(byLabel("Collapse questions", card()!));
  await act(async () => row("Needs answers")!.focus());
  await f6();
  expect(regionOfFocus()).toBe("questions");
  expect(document.activeElement).toBe(showButton());
});

it("leaves the card out of the F6 cycle while a maximized panel covers it", async () => {
  mountApp((workspace_, project) => [asking("q1", sessionOf("s-ask", workspace_, project, "Needs answers", "idle"))]);
  await pressElement(row("Needs answers"));
  await pressElement(toggle("Show terminal panel"));
  await pressElement(byLabel("Maximize panel", terminalCard()!));
  expect(card()!.closest("[inert]")).not.toBeNull();
  await act(async () => row("Needs answers")!.focus());
  const visited = new Set<string | null | undefined>();
  for (let step = 0; step < 6; step += 1) {
    await f6();
    visited.add(regionOfFocus());
  }
  expect(visited.has("panel-terminal")).toBe(true);
  expect(visited.has("questions")).toBe(false);
});

it("does not take focus as it appears", async () => {
  const daemon = mountApp((workspace_, project) => [sessionOf("s-ask", workspace_, project, "Needs answers", "idle")]);
  await pressElement(row("Needs answers"));
  await act(async () => row("Needs answers")!.focus());
  await setSession(daemon, "s-ask", (before) => asking("q1", before));
  expect(card()).not.toBeNull();
  expect(document.activeElement).toBe(row("Needs answers"));
});

it("puts a maximized Terminal panel back in the column once when a set arrives, and lets it be maximized again over the card", async () => {
  const daemon = mountApp((workspace_, project) => [sessionOf("s-ask", workspace_, project, "Needs answers", "idle")]);
  await pressElement(row("Needs answers"));
  await pressElement(toggle("Show terminal panel"));
  await pressElement(byLabel("Maximize panel", terminalCard()!));
  expect(terminalCard()!.hasAttribute("data-panel-maximized")).toBe(true);
  await setSession(daemon, "s-ask", (before) => asking("q1", before));
  expect(card()).not.toBeNull();
  expect(terminalCard()!.hasAttribute("data-panel-maximized")).toBe(false);
  expect(card()!.closest("[inert]")).toBeNull();
  await pressElement(byLabel("Maximize panel", terminalCard()!));
  expect(terminalCard()!.hasAttribute("data-panel-maximized")).toBe(true);
  expect(card()).not.toBeNull();
  expect(card()!.closest("[inert]")).not.toBeNull();
});

it("keeps its card at 768px and narrower, a panel floating over it making it inert meanwhile", async () => {
  const daemon = mountApp((workspace_, project) => [sessionOf("s-ask", workspace_, project, "Needs answers", "idle")], 768);
  await pressElement(row("Needs answers"));
  await setSession(daemon, "s-ask", (before) => asking("q1", before));
  const floating = () => document.querySelector("[data-floating-panel]");
  expect(card()).not.toBeNull();
  expect(floating()!.querySelector("#panel-files")).not.toBeNull();
  expect(card()!.closest("[inert]")).not.toBeNull();
  await pressElement(toggle("Hide files panel"));
  expect(floating()).toBeNull();
  expect(card()!.closest("[inert]")).toBeNull();
});

/** The window over the fixture daemon, which holds the sets and answers `get_question_set` and `submit_question_set`. */
function mountOverFixtureDaemon() {
  stubWindow();
  fakeTimers();
  const workspace_ = workspaceOf("c-q", "Main");
  const project = projectOf("p-site", workspace_.id, "Website");
  const daemon = createFixtureDaemon({
    state: snapshotState({ workspaces: [workspace_], projects: [project], sessions: [sessionOf("s-ask", workspace_.id, project.id, "Needs answers", "idle")] }),
  });
  const content = (label: string) => questionSetContent([{ name: "color", label, options: [{ value: "red", label: "Red" }, { value: "blue", label: "Blue" }] }]);
  mountForTooltip(
    <PlatformProvider value={{ kind: "browser", host: BROWSER_HOST }}>
      <ThemeProvider><DaemonProvider value={daemon}><App /></DaemonProvider></ThemeProvider>
    </PlatformProvider>,
  );
  return { daemon, content };
}

const radio = (label: string) => [...document.querySelectorAll<HTMLInputElement>("input[type=radio]")].find((input) => input.closest("label")?.textContent?.startsWith(label))!;
const submitButton = () => document.getElementById("questions-submit");

it("opens by itself for a set the agent asks, is answered and submitted, and the card goes with the set", async () => {
  const { daemon, content } = mountOverFixtureDaemon();
  await pressElement(row("Needs answers"));
  expect(card()).toBeNull();
  await act(async () => daemon.askQuestions(questionSetOf("q1", "s-ask", content("Which color?"))));
  expect(card()).not.toBeNull();
  expect(daemon.store.getState().sessions.get("s-ask")).toMatchObject({ status: "waiting_user", pending_question_set: { id: "q1", status_beneath: "idle" } });
  expect(card()!.textContent).toContain("Which color?");
  await pressElement(radio("Blue"));
  await pressElement(submitButton());
  await act(async () => { await Promise.resolve(); });
  expect(card()).toBeNull();
  expect(daemon.store.getState().sessions.get("s-ask")).toMatchObject({ status: "idle" });
  expect(daemon.store.getState().sessions.get("s-ask")?.pending_question_set).toBeUndefined();
});

it("counts the questions in the banner once the set is loaded", async () => {
  const { daemon, content } = mountOverFixtureDaemon();
  await pressElement(row("Needs answers"));
  await act(async () => daemon.askQuestions(questionSetOf("q1", "s-ask", content("Which color?"))));
  await pressElement(byLabel("Collapse questions", card()!));
  expect(banner()!.textContent).toContain("1 unanswered question");
});

it("opens again for a second set after the first was collapsed, from its first question and with nothing of the old draft", async () => {
  const { daemon, content } = mountOverFixtureDaemon();
  await pressElement(row("Needs answers"));
  await act(async () => daemon.askQuestions(questionSetOf("q1", "s-ask", content("First?"))));
  await pressElement(radio("Red"));
  await pressElement(byLabel("Collapse questions", card()!));
  expect(card()).toBeNull();
  expect(showButton()).toBeTruthy();
  await act(async () => daemon.askQuestions(questionSetOf("q2", "s-ask", content("Second?"))));
  expect(card()).not.toBeNull();
  expect(card()!.textContent).toContain("Second?");
  expect(radio("Red").checked).toBe(false);
});

it.each(["radio", "scroller"])("shows a set replaced while the card shows it from its first question, handing focus from the old %s to the card's root", async (origin) => {
  const { daemon, content } = mountOverFixtureDaemon();
  await pressElement(row("Needs answers"));
  await act(async () => daemon.askQuestions(questionSetOf("q1", "s-ask", content("First?"))));
  await pressElement(radio("Red"));
  const focused = origin === "radio" ? radio("Red") : root()!.querySelector<HTMLElement>('[role="region"][aria-label="Questions"]')!;
  await act(async () => focused.focus());
  expect(document.activeElement).toBe(focused);
  await act(async () => daemon.askQuestions(questionSetOf("q2", "s-ask", content("Second?"))));
  expect(card()!.textContent).toContain("Second?");
  expect(card()!.textContent).not.toContain("First?");
  expect(radio("Red").checked).toBe(false);
  expect(document.activeElement).toBe(root());
});
