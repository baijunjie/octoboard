// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, onTestFinished, vi } from "vitest";

import { PREFERENCE_KEYS } from "../preferences/preferenceKeys";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeEach(() => {
  localStorage.clear();
  vi.resetModules();
});

/** Loads the module afresh, as a page load does, since it reads storage as it is evaluated. */
async function load(reportSession?: string, questions?: { owner: "project" | "report"; set: string | undefined }) {
  const { usePanelStacks } = await import("./usePanelStacks");
  let latest!: ReturnType<typeof usePanelStacks>;
  function Probe({ session }: { session: string | undefined }) {
    latest = usePanelStacks(session, questions);
    return null;
  }
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  act(() => root.render(<Probe session={reportSession} />));
  onTestFinished(() => {
    act(() => root.unmount());
    container.remove();
  });
  const read = () => latest;
  /** Gives the hook another session's Report panel, as selecting another session does. */
  read.switchTo = (session: string | undefined) => act(() => root.render(<Probe session={session} />));
  return read;
}

it("opens every owner's kinds on a first load", async () => {
  const stacks = (await load())().stacks;
  expect(stacks.project.open).toEqual(["files"]);
  expect(stacks.report.open).toEqual(["report"]);
  // The console's stack holds the Terminal panel alone, which is not open until the user opens it.
  expect(stacks.console.open).toEqual([]);
});

it("carries a pane the old visibility preference hid over as no panel open, but only until a stack is stored", async () => {
  localStorage.setItem(PREFERENCE_KEYS.asideVisible, "false");
  const latest = await load();
  expect(latest().stacks.project.open).toEqual([]);
  expect(latest().stacks.report.open).toEqual([]);
  expect(latest().stacks.console.open).toEqual([]);
  act(() => latest().setStack("project", { open: ["files"], shares: {} }));
  vi.resetModules();
  expect((await load())().stacks.project.open).toEqual(["files"]);
});

it("keeps the stack of one owner when the other's changes, and writes it for the next load", async () => {
  const latest = await load();
  act(() => latest().setStack("report", { open: [], shares: {} }));
  expect(latest().stacks.project.open).toEqual(["files"]);
  vi.resetModules();
  const next = (await load())().stacks;
  expect(next.report.open).toEqual([]);
  expect(next.project.open).toEqual(["files"]);
});

it("reads a stack stored before consoles had terminals, giving the console's stack closed and keeping the console session's", async () => {
  localStorage.setItem(PREFERENCE_KEYS.panelStacks, JSON.stringify({ project: { open: ["files"], shares: {} }, report: { open: ["processes"], shares: {} } }));
  const stacks = (await load())().stacks;
  expect(stacks.report.open).toEqual(["processes"]);
  expect(stacks.console.open).toEqual([]);
});

it("keeps a console's open Terminal panel apart from a console session's, for the next load", async () => {
  const latest = await load();
  act(() => latest().setStack("console", { open: ["terminal"], shares: {} }));
  expect(latest().stacks.report.open).toEqual(["report"]);
  vi.resetModules();
  const next = (await load())().stacks;
  expect(next.console.open).toEqual(["terminal"]);
  expect(next.report.open).toEqual(["report"]);
});

it("carries a project session's Report panel in the project's stack, open until the user closes it for that session", async () => {
  const latest = await load("session-a");
  expect(latest().stacks.project.open).toEqual(["report", "files"]);
  expect(latest().stacks.report.open).toEqual(["report"]);

  act(() => latest().setStack("project", { open: ["files"], shares: {} }));
  expect(latest().stacks.project.open).toEqual(["files"]);
  // Another session's Report panel is still open, and the project's other panels are as they were.
  latest.switchTo("session-b");
  expect(latest().stacks.project.open).toEqual(["report", "files"]);
  act(() => latest().setStack("project", { open: ["terminal", "report"], shares: {} }));
  latest.switchTo("session-a");
  expect(latest().stacks.project.open).toEqual(["terminal"]);
  // With no session whose Report panel the stack carries, it has none.
  latest.switchTo(undefined);
  expect(latest().stacks.project.open).toEqual(["terminal"]);
  act(() => latest().setStack("project", { open: ["files", "terminal"], shares: {} }));
  latest.switchTo("session-b");
  expect(latest().stacks.project.open).toEqual(["report", "terminal", "files"]);
});

it("never stores the Report panel in the project's stack, and keeps which sessions closed theirs for the next load", async () => {
  const latest = await load("session-a");
  act(() => latest().setStack("project", { open: ["report", "files"], shares: { files: 0.5, report: 0.5 } }));
  act(() => latest().setStack("project", { open: ["files"], shares: {} }));
  expect(JSON.parse(localStorage.getItem(PREFERENCE_KEYS.panelStacks)!).project.open).toEqual(["files"]);
  expect(JSON.parse(localStorage.getItem(PREFERENCE_KEYS.closedReportPanels)!)).toEqual(["session-a"]);

  vi.resetModules();
  const next = await load("session-a");
  expect(next().stacks.project.open).toEqual(["files"]);
  act(() => next().setStack("project", { open: ["report", "files"], shares: {} }));
  expect(localStorage.getItem(PREFERENCE_KEYS.closedReportPanels)).toBeNull();
});

it("remembers only the most recent closed Report panels", async () => {
  const latest = await load("session-0");
  for (let index = 0; index < 205; index++) {
    latest.switchTo(`session-${index}`);
    act(() => latest().setStack("project", { open: ["files"], shares: {} }));
  }
  const closed: string[] = JSON.parse(localStorage.getItem(PREFERENCE_KEYS.closedReportPanels)!);
  expect(closed).toHaveLength(200);
  expect(closed.at(-1)).toBe("session-204");
  expect(closed).not.toContain("session-0");
});

const stored = async () => (await import("./usePanelStacks")).stacksPreference.get();

it("has the Questions panel open and maximized in the owner's stack while its set is offered and not closed, with nothing stored for it", async () => {
  const latest = await load(undefined, { owner: "project", set: "q1" });
  expect(latest().stacks.project.open).toEqual(["questions", "files"]);
  expect(latest().stacks.project.maximized).toBe("questions");
  expect(latest().questionsOpen).toBe(true);
  expect(latest().stacks.report.open).toEqual(["report"]);
  expect((await stored()).project.open).toEqual(["files"]);
  expect((await stored()).project.maximized).toBeUndefined();
});

it("has no Questions panel for no set, and closes and opens it for its set through the closed list alone", async () => {
  expect((await load(undefined, { owner: "project", set: undefined }))().stacks.project.open).toEqual(["files"]);
  const latest = await load(undefined, { owner: "report", set: "q1" });
  expect(latest().stacks.report.open).toEqual(["questions", "report"]);
  act(() => latest().closeQuestions());
  expect(latest().stacks.report.open).toEqual(["report"]);
  expect(latest().questionsOpen).toBe(false);
  act(() => latest().openQuestions());
  expect(latest().stacks.report.open).toEqual(["questions", "report"]);
  expect((await stored()).report.open).toEqual(["report"]);
});

it("keeps a set closed for good, and opens a replacing set by itself", async () => {
  const closed = await import("./closedQuestionSets");
  closed.closeQuestionSet("q1");
  expect((await load(undefined, { owner: "project", set: "q1" }))().questionsOpen).toBe(false);
  expect((await load(undefined, { owner: "project", set: "q2" }))().questionsOpen).toBe(true);
});

it("stores a stack without the Questions kind, its share included, and leaves the set open for any other write", async () => {
  const latest = await load(undefined, { owner: "project", set: "q1" });
  act(() => latest().setStack("project", { open: ["questions", "files", "processes"], shares: { questions: 0.5, files: 0.25, processes: 0.25 }, maximized: "questions" }));
  expect((await stored()).project).toMatchObject({ open: ["files", "processes"], shares: { files: 0.25, processes: 0.25 } });
  expect((await stored()).project.maximized).toBeUndefined();
  expect(latest().questionsOpen).toBe(true);
});

it("closes the Questions panel for its set, and stores the maximization, when another panel is maximized while it is open", async () => {
  const latest = await load(undefined, { owner: "project", set: "q1" });
  act(() => latest().setStack("project", { open: ["questions", "files"], shares: {}, maximized: "files" }, { persist: false }));
  expect(latest().questionsOpen).toBe(false);
  expect((await stored()).project.maximized).toBe("files");
  expect(latest().stacks.project.maximized).toBe("files");
  expect((await import("./closedQuestionSets")).closedQuestionSetsPreference.get()).toEqual(["q1"]);
});

it("keeps a maximization stored while the Questions panel is open under the panel, and does not close it for a write that restores", async () => {
  const latest = await load(undefined, { owner: "project", set: "q1" });
  const { stacksPreference } = await import("./usePanelStacks");
  act(() => stacksPreference.set({ ...stacksPreference.get(), project: { open: ["files", "terminal"], shares: {}, maximized: "terminal" } }, { persist: false }));
  expect(latest().stacks.project.maximized).toBe("questions");
  expect(latest().stored.project.maximized).toBe("terminal");
  act(() => latest().setStack("project", { ...latest().stored.project, maximized: undefined }, { persist: false }));
  expect(latest().questionsOpen).toBe(true);
  expect((await stored()).project.maximized).toBeUndefined();
});

it("keeps the stored console stack, unchanged, while a Report panel or an open Questions set is carried into the stacks", async () => {
  const plain = await load();
  act(() => plain().setStack("console", { open: ["terminal"], shares: { terminal: 1 } }));

  vi.resetModules();
  const withReport = await load("session-a");
  expect(withReport().stacks.project.open).toEqual(["report", "files"]);
  expect(withReport().stacks.console).toEqual({ open: ["terminal"], shares: { terminal: 1 } });
  expect(withReport().stacks.console).toBe(withReport().stored.console);

  vi.resetModules();
  const withQuestions = await load(undefined, { owner: "project", set: "q1" });
  expect(withQuestions().stacks.project.open).toEqual(["questions", "files"]);
  expect(withQuestions().stacks.console).toEqual({ open: ["terminal"], shares: { terminal: 1 } });

  vi.resetModules();
  const withBoth = await load("session-a", { owner: "report", set: "q1" });
  expect(withBoth().stacks.console).toEqual({ open: ["terminal"], shares: { terminal: 1 } });
});

it("has a console stack while a Report panel or an open Questions set is carried, even with nothing stored for it", async () => {
  const stacks = (await load("session-a", { owner: "project", set: "q1" }))().stacks;
  expect(stacks.console).toEqual({ open: [], shares: {} });
});
