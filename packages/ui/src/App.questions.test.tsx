// @vitest-environment jsdom
import { act } from "react";
import { beforeEach, expect, it, onTestFinished, vi } from "vitest";

import { App } from "./App";
import { resetAppPreferences, stubWindow } from "./appTestSupport";
import { mountForTooltip } from "./components/hint/tooltipTestSupport";
import { PanelHeader } from "./components/panel/PanelHeader";
import { createFixtureDaemon } from "./fixtures/fixtureDaemon";
import { consoleOf, projectOf, questionSetContent, questionSetOf, sessionOf, snapshotState } from "./fixtures/builders";
import { stacksPreference } from "./panels/usePanelStacks";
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

// The quote target's own hook, with the `uncoverTerminal` the window hands it kept: what a quote from the file viewer runs.
const quoting = vi.hoisted(() => ({ uncover: () => {} }));
vi.mock("./app/useTerminalQuoteTarget", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./app/useTerminalQuoteTarget")>();
  return {
    ...actual,
    useTerminalQuoteTarget: (...args: Parameters<typeof actual.useTerminalQuoteTarget>) => {
      quoting.uncover = args[2];
      return actual.useTerminalQuoteTarget(...args);
    },
  };
});

beforeEach(() => resetAppPreferences());

const asking = (id: string, session: Session): Session => ({ ...session, status: "waiting_user", pending_question_set: { id, status_beneath: "idle" } });

function mountApp(sessionsOf: (console: string, project: string) => Session[], width = 1400) {
  stubWindow(width);
  document.documentElement.style.setProperty("--breakpoint-tablet", "768px");
  document.documentElement.style.setProperty("--breakpoint-phone", "390px");
  onTestFinished(() => {
    document.documentElement.style.removeProperty("--breakpoint-tablet");
    document.documentElement.style.removeProperty("--breakpoint-phone");
  });
  fakeTimers();
  const console_ = consoleOf("c-q", "Main");
  const project = projectOf("p-site", console_.id, "Website");
  const daemon = testDaemon({
    state: snapshotState({ consoles: [console_], projects: [project], sessions: sessionsOf(console_.id, project.id) }),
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
const card = () => document.getElementById("panel-questions");
const root = () => document.querySelector<HTMLElement>("[data-questions-root]");
const isCovered = (selector: string) => document.querySelector(selector)?.closest("[inert]") != null;
const f6 = (shift = false) => act(async () => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "F6", shiftKey: shift, bubbles: true, cancelable: true })));
const regionOfFocus = () => document.activeElement?.closest("[data-region]")?.getAttribute("data-region");
/** The warning dot badge, which sits beside the toggle's button in the wrapper the button shares with it. */
const dotOf = (button: HTMLElement | null) => button?.parentElement?.querySelector(".badge--warning") ?? null;
const SHOW_WAITING = "Show questions panel (waiting for your answer)";
const terminalCard = () => document.getElementById("panel-terminal");
/** What is stored for a kind: it must never be the Questions kind, open or maximized. */
const storedKinds = () => JSON.stringify(stacksPreference.get());

const sessions = (console_: string, project: string) => [
  asking("q1", sessionOf("s-ask", console_, project, "Needs answers", "idle")),
  sessionOf("s-plain", console_, project, "Plain work", "idle"),
  asking("q9", sessionOf("s-other", console_, project, "Also asks", "idle")),
];

it("shows the panel over the conversation view's area for a selected session with a pending set, beside the docked panel, with the area inert beneath", async () => {
  mountApp(sessions);
  expect(card()).toBeNull();
  await pressElement(row("Needs answers"));
  expect(card()).not.toBeNull();
  expect(card()!.getAttribute("aria-label")).toBe("Questions");
  expect(card()!.hasAttribute("data-panel-maximized")).toBe(true);
  expect(card()!.getAttribute("data-region")).toBe("panel-questions");
  expect(isCovered("[data-region=terminal]")).toBe(true);
  for (const region of ["rail", "sidebar", "topbar", "panel-files"]) expect(isCovered(`[data-region=${region}]`), region).toBe(false);
  expect(card()!.closest("[inert]")).toBeNull();
  // The backdrop hiding the area is drawn in the area, over the area's own content, and nothing beside the area covers
  // the docked column, whose cards' hairline and outer shadow reach over the area's edge.
  const area = document.querySelector("[data-region=terminal]")!.closest<HTMLElement>("[inert]")!;
  const backdrops = document.querySelectorAll("[data-questions-backdrop]");
  expect(backdrops).toHaveLength(1);
  expect(backdrops[0].parentElement).toBe(area);
  expect(backdrops[0].getAttribute("aria-hidden")).toBe("true");
  expect(area.classList.contains("isolate")).toBe(true);
  expect([...card()!.parentElement!.children].filter((sibling) => sibling !== card() && sibling.matches("[aria-hidden=true]"))).toEqual([]);
  // The Files panel keeps the column beside it.
  expect(document.getElementById("panel-files")).not.toBeNull();
  expect(document.getElementById("panel-files")!.hasAttribute("data-panel-maximized")).toBe(false);
  // It has Close and no Maximize.
  expect(byLabel("Close panel", card()!)).not.toBeNull();
  expect(byLabel("Maximize panel", card()!)).toBeNull();
  expect(toggle("Hide questions panel")).not.toBeNull();
  expect(dotOf(toggle("Hide questions panel"))).toBeNull();
  expect(toggle("Hide questions panel")!.getAttribute("aria-controls")).toBe("panel-questions");
  expect(storedKinds()).not.toContain("questions");
});

it("shows the panel alone, reaching the window's end, when no other panel is open", async () => {
  mountApp(sessions);
  await pressElement(row("Needs answers"));
  await pressElement(toggle("Hide files panel"));
  expect(document.getElementById("panel-files")).toBeNull();
  expect(card()).not.toBeNull();
  expect(isCovered("[data-region=terminal]")).toBe(true);
});

it("puts the Questions toggle immediately left of the dock or float toggle, before the panels it floats", async () => {
  mountApp(sessions);
  await pressElement(row("Needs answers"));
  const labels = Array.from(topbar().querySelectorAll(".title-bar-end button")).map((button) => button.getAttribute("aria-label"));
  expect(labels.indexOf("Hide questions panel")).toBe(labels.indexOf("Float panels") - 1);
});

it("offers no panel or toggle for a session without a pending set", async () => {
  mountApp(sessions);
  await pressElement(row("Plain work"));
  expect(card()).toBeNull();
  expect(topbar().querySelector("#panel-toggle-questions")).toBeNull();
  expect(isCovered("[data-region=terminal]")).toBe(false);
});

it("closes with Close and the toggle, leaving a warning dot on the toggle while the set waits, and shows again with the toggle", async () => {
  mountApp(sessions);
  await pressElement(row("Needs answers"));
  await pressElement(byLabel("Close panel", card()!));
  expect(card()).toBeNull();
  expect(isCovered("[data-region=terminal]")).toBe(false);
  // The area's backdrop goes with the card.
  expect(document.querySelector("[data-questions-backdrop]")).toBeNull();
  expect(toggle(SHOW_WAITING)).not.toBeNull();
  expect(dotOf(toggle(SHOW_WAITING))).not.toBeNull();

  await act(async () => toggle(SHOW_WAITING)!.focus());
  await pressElement(toggle(SHOW_WAITING));
  expect(card()).not.toBeNull();
  // A press of the toggle moves no focus by itself, as with every panel toggle above 768 px.
  expect(document.activeElement).toBe(toggle("Hide questions panel"));
  await pressElement(toggle("Hide questions panel"));
  expect(card()).toBeNull();
  expect(storedKinds()).not.toContain("questions");
});

it("remembers a closed set across a switch of session, and shows the panel of another session's set", async () => {
  mountApp(sessions);
  await pressElement(row("Needs answers"));
  await pressElement(byLabel("Close panel", card()!));
  await pressElement(row("Also asks"));
  expect(card()).not.toBeNull();
  await pressElement(row("Plain work"));
  expect(card()).toBeNull();
  await pressElement(row("Needs answers"));
  expect(card()).toBeNull();
  expect(toggle(SHOW_WAITING)).not.toBeNull();
});

it("shows the panel again when a replacing set arrives for a session whose set was closed", async () => {
  const daemon = mountApp(sessions);
  await pressElement(row("Needs answers"));
  await pressElement(byLabel("Close panel", card()!));
  expect(card()).toBeNull();
  const before = daemon.store.getState().sessions.get("s-ask")!;
  await act(async () => daemon.store.setState({ sessions: new Map(daemon.store.getState().sessions).set("s-ask", { ...before, pending_question_set: { id: "q2", status_beneath: "idle" } }) }));
  expect(card()).not.toBeNull();
});

it("takes the panel away when the set is answered, handing focus held in it to the conversation view", async () => {
  const daemon = mountApp(sessions);
  await pressElement(row("Needs answers"));
  await act(async () => root()!.focus());
  terminalFocus.mockClear();
  const { pending_question_set: _gone, ...answered } = daemon.store.getState().sessions.get("s-ask")!;
  await act(async () => daemon.store.setState({ sessions: new Map(daemon.store.getState().sessions).set("s-ask", { ...answered, status: "idle" }) }));
  expect(card()).toBeNull();
  expect(terminalFocus).toHaveBeenCalled();
  expect(topbar().querySelector("#panel-toggle-questions")).toBeNull();
});

it("takes the panel away for a session with no running process, which keeps its Resume reachable", async () => {
  mountApp((console_, project) => [{ ...sessionOf("s-dead", console_, project, "Stopped", "interrupted"), pending_question_set: { id: "q1" } }]);
  await pressElement(row("Stopped"));
  expect(card()).toBeNull();
  expect(topbar().querySelector("#panel-toggle-questions")).toBeNull();
});

it("visits the panel first among the panels in the F6 cycle in place of the conversation view, landing on its root", async () => {
  mountApp(sessions);
  await pressElement(row("Needs answers"));
  await act(async () => row("Needs answers")!.focus());
  expect(regionOfFocus()).toBe("sidebar");
  await f6();
  expect(regionOfFocus()).toBe("panel-questions");
  expect(document.activeElement).toBe(root());
  await f6();
  expect(regionOfFocus()).toBe("panel-files");
  await f6(true);
  expect(regionOfFocus()).toBe("panel-questions");
  await f6(true);
  expect(regionOfFocus()).toBe("sidebar");
});

it("takes focus as it appears only from the conversation view it covers", async () => {
  const daemon = mountApp((console_, project) => [sessionOf("s-ask", console_, project, "Needs answers", "idle")]);
  await pressElement(row("Needs answers"));
  await act(async () => row("Needs answers")!.focus());
  await act(async () => daemon.store.setState({ sessions: new Map(daemon.store.getState().sessions).set("s-ask", asking("q1", daemon.store.getState().sessions.get("s-ask")!)) }));
  expect(card()).not.toBeNull();
  expect(document.activeElement).toBe(row("Needs answers"));
});

it("puts a maximized Terminal panel back in the column for good when a set arrives, and finds it restored once the panel closes", async () => {
  const daemon = mountApp((console_, project) => [sessionOf("s-ask", console_, project, "Needs answers", "idle")]);
  await pressElement(row("Needs answers"));
  await pressElement(toggle("Show terminal panel"));
  await pressElement(byLabel("Maximize panel", terminalCard()!));
  expect(terminalCard()!.hasAttribute("data-panel-maximized")).toBe(true);
  await act(async () => daemon.store.setState({ sessions: new Map(daemon.store.getState().sessions).set("s-ask", asking("q1", daemon.store.getState().sessions.get("s-ask")!)) }));
  expect(card()!.hasAttribute("data-panel-maximized")).toBe(true);
  expect(terminalCard()!.hasAttribute("data-panel-maximized")).toBe(false);
  expect(terminalCard()!.closest("[inert]")).toBeNull();
  await pressElement(byLabel("Close panel", card()!));
  expect(card()).toBeNull();
  expect(terminalCard()).not.toBeNull();
  expect(terminalCard()!.hasAttribute("data-panel-maximized")).toBe(false);
});

it("closes the panel for its set when another panel is maximized, which its marked toggle then opens again", async () => {
  mountApp(sessions);
  await pressElement(row("Needs answers"));
  await pressElement(toggle("Show terminal panel"));
  expect(card()).not.toBeNull();
  // The column's cards keep their own Maximize beside the Questions panel.
  await pressElement(byLabel("Maximize panel", terminalCard()!));
  expect(card()).toBeNull();
  expect(terminalCard()!.hasAttribute("data-panel-maximized")).toBe(true);
  expect(dotOf(toggle(SHOW_WAITING))).not.toBeNull();
  await pressElement(toggle(SHOW_WAITING));
  expect(card()).not.toBeNull();
  expect(terminalCard()!.hasAttribute("data-panel-maximized")).toBe(false);
  expect(storedKinds()).not.toContain("questions");
});

it("closes the panel when a quote is written into the conversation view it covers, and its toggle opens it again", async () => {
  mountApp(sessions);
  await pressElement(row("Needs answers"));
  expect(card()).not.toBeNull();
  act(() => quoting.uncover());
  expect(card()).toBeNull();
  expect(isCovered("[data-region=terminal]")).toBe(false);
  expect(toggle(SHOW_WAITING)).not.toBeNull();
});

it("keeps the same card element as the group floats and docks again, the floating group drawn above it", async () => {
  mountApp(sessions);
  await pressElement(row("Needs answers"));
  const element = card()!;
  await pressElement(byLabel("Float panels", topbar()));
  expect(card()).toBe(element);
  expect(card()!.hasAttribute("data-panel-maximized")).toBe(true);
  expect(isCovered("[data-region=terminal]")).toBe(true);
  expect(topbar().querySelector("#panel-toggle-questions")).not.toBeNull();
  await pressElement(byLabel("Dock panels", topbar()));
  expect(card()).toBe(element);
});

it("covers the area with its card at 768px and narrower, a panel opened over it floating above, and closes that panel when its toggle opens it", async () => {
  const daemon = mountApp((console_, project) => [sessionOf("s-ask", console_, project, "Needs answers", "idle")], 768);
  await pressElement(row("Needs answers"));
  await act(async () => daemon.store.setState({ sessions: new Map(daemon.store.getState().sessions).set("s-ask", asking("q1", daemon.store.getState().sessions.get("s-ask")!)) }));
  const floating = () => document.querySelector("[data-floating-panel]");
  // The card is the same one as above 768 px, never a floating panel's.
  expect(card()).not.toBeNull();
  expect(card()!.hasAttribute("data-panel-maximized")).toBe(true);
  expect(floating()?.querySelector("#panel-questions") ?? null).toBeNull();
  expect(toggle("Hide questions panel")).not.toBeNull();
  // The panel the stack seeds floats over it from the start.
  expect(floating()!.querySelector("#panel-files")).not.toBeNull();
  // Another panel floats above it and leaves it open.
  await pressElement(toggle("Show terminal panel"));
  expect(floating()!.querySelector("#panel-terminal")).not.toBeNull();
  expect(card()).not.toBeNull();
  expect(toggle("Hide questions panel")).not.toBeNull();
  // Closed for its set, its toggle waves; pressing it opens the card and closes the floating panel.
  await pressElement(toggle("Hide questions panel"));
  expect(card()).toBeNull();
  expect(storedKinds()).not.toContain("questions");
  expect(floating()!.querySelector("#panel-terminal")).not.toBeNull();
  expect(dotOf(toggle(SHOW_WAITING))).not.toBeNull();
  await pressElement(toggle(SHOW_WAITING));
  expect(card()).not.toBeNull();
  expect(floating()).toBeNull();
});

/** The window over the fixture daemon, which holds the sets and answers `get_question_set` and `submit_question_set`. */
function mountOverFixtureDaemon() {
  stubWindow();
  fakeTimers();
  const console_ = consoleOf("c-q", "Main");
  const project = projectOf("p-site", console_.id, "Website");
  const daemon = createFixtureDaemon({
    state: snapshotState({ consoles: [console_], projects: [project], sessions: [sessionOf("s-ask", console_.id, project.id, "Needs answers", "idle")] }),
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

it("opens by itself for a set the agent asks, is answered and submitted, and the panel and the hand go with the set", async () => {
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
  expect(topbar().querySelector("#panel-toggle-questions")).toBeNull();
  expect(daemon.store.getState().sessions.get("s-ask")).toMatchObject({ status: "idle" });
  expect(daemon.store.getState().sessions.get("s-ask")?.pending_question_set).toBeUndefined();
  expect(isCovered("[data-region=terminal]")).toBe(false);
  expect(storedKinds()).not.toContain("questions");
});

it("opens again for a second set after the first was closed, from its first question and with nothing of the old draft", async () => {
  const { daemon, content } = mountOverFixtureDaemon();
  await pressElement(row("Needs answers"));
  await act(async () => daemon.askQuestions(questionSetOf("q1", "s-ask", content("First?"))));
  await pressElement(radio("Red"));
  await pressElement(byLabel("Close panel", card()!));
  expect(card()).toBeNull();
  expect(toggle(SHOW_WAITING)).not.toBeNull();
  await act(async () => daemon.askQuestions(questionSetOf("q2", "s-ask", content("Second?"))));
  expect(card()).not.toBeNull();
  expect(card()!.textContent).toContain("Second?");
  expect(radio("Red").checked).toBe(false);
});

it("shows a set replaced while the panel shows it from its first question, handing the focus held in the old one to the panel's root", async () => {
  const { daemon, content } = mountOverFixtureDaemon();
  await pressElement(row("Needs answers"));
  await act(async () => daemon.askQuestions(questionSetOf("q1", "s-ask", content("First?"))));
  await pressElement(radio("Red"));
  await act(async () => radio("Red").focus());
  await act(async () => daemon.askQuestions(questionSetOf("q2", "s-ask", content("Second?"))));
  expect(card()!.textContent).toContain("Second?");
  expect(card()!.textContent).not.toContain("First?");
  expect(radio("Red").checked).toBe(false);
  expect(document.activeElement).toBe(root());
});
