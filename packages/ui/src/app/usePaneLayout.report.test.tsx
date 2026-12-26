// @vitest-environment jsdom
import { act } from "react";
import { beforeEach, expect, it, onTestFinished, vi } from "vitest";

import { resetAppPreferences } from "../appTestSupport";
import { pageOf, sessionOf } from "../fixtures/builders";
import { visibility } from "../layout/panelVisibility";
import { restoreStack } from "../panels/stackState";
import { closedReportsPreference, stacksPreference } from "../panels/usePanelStacks";
import { collapsedQuestionSetsPreference } from "../questions/collapsedQuestionSets";
import type { AsideOwner } from "../layout/asideOwner";
import type { Workspace, Page, Session } from "../protocol";
import { applyDaemonEvent } from "../store";
import type { ShellTerminalScope } from "../terminal/shell/shellTerminalScope";
import { mountHost } from "../test/mountHost";
import { testDaemon } from "../test/testDaemon";
import { useMaximizedPanelTakeover } from "./useMaximizedPanelTakeover";
import { usePaneLayout } from "./usePaneLayout";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const viewport = vi.hoisted(() => ({ floats: false }));
vi.mock("../layout/paneWidth", () => ({ useAsideFloats: () => viewport.floats, usePaneDocking: () => ({ sidebarDockable: true, asideDockable: true }) }));
vi.mock("../components/hooks/breakpoint", () => ({ useIsNarrow: () => false, useMediaQuery: () => false }));
vi.mock("../process/useProcessPanel", () => ({ useProcessPanel: () => ({ trees: [], sessionId: undefined }) }));

beforeEach(() => {
  resetAppPreferences();
  collapsedQuestionSetsPreference.set([]);
});

const plain = (id = "s"): Session => sessionOf(id, "c", "p", "T", "idle");
const asking = (set: string, id = "s"): Session => sessionOf(id, "c", "p", "T", "idle", { pending_question_set: { id: set, status_beneath: "idle" } });
const page = (session: string, id: string, revision = 1): Page => ({ ...pageOf(id, session, { body: [] }, 1), content_revision: revision });

/** `cardOnScreen` stands for App's archive view and pages not covering the terminal the Questions card floats over. */
const screen = { cardOnScreen: true };

function mount({ session = plain(), owner = "p", floats = false, project = ["files", "terminal"] }: { session?: Session | null; owner?: string; floats?: boolean; project?: string[] } = {}) {
  onTestFinished(resetAppPreferences);
  viewport.floats = floats;
  screen.cardOnScreen = true;
  visibility.aside.set(true);
  stacksPreference.set({ project: { open: project, shares: {} }, report: { open: [], shares: {} }, workspace: { open: [], shares: {} } });
  let layout!: ReturnType<typeof usePaneLayout>;
  const currentWorkspace = { id: "c" } as Workspace;
  function Probe({ selected, owner }: { selected: Session | undefined; owner: string }) {
    const asideOwner: AsideOwner = owner.startsWith("report:") ? { kind: "report", hubSession: owner.slice(7) } : { kind: "project", project: owner };
    const terminalScope: ShellTerminalScope = { kind: "project", project: "p" };
    layout = usePaneLayout({
      asideOwner, terminalScope, hasAside: true, asideProjectId: asideOwner.kind === "project" ? asideOwner.project : undefined,
      workspaces: new Map([["c", currentWorkspace]]), currentWorkspace,
      selectedSession: selected, selectedSessionId: selected?.id, focusTerminal: () => {},
    });
    useMaximizedPanelTakeover({
      ownerKind: layout.ownerKind, ownerOrder: layout.ownerOrder, panelStacks: layout.panelStacks, setPanelStack: layout.setPanelStack,
      revealReport: layout.revealReport, reportSession: layout.watchedReportSession, selectedSessionId: selected?.id, questionSet: layout.questionSet,
      questionsCardShown: screen.cardOnScreen && layout.questionsOpen,
    });
    return null;
  }
  const daemon = testDaemon({ state: { hosts: new Map() } });
  const host = mountHost(<Probe selected={session ?? undefined} owner={owner} />, { daemon });
  const { store } = daemon;
  return {
    layout: () => layout,
    render: (next: Session | undefined, to = owner) => host.render(<Probe selected={next} owner={to} />),
    /** The daemon's answer to listing a session's pages. */
    list: (session: string, ...pages: Page[]) => act(() => applyDaemonEvent(store, { type: "page_list", id: null, session_id: session, pages })),
    /** The agent pushes a page (`page_created`), or revises one (`page_updated`). */
    push: (next: Page) => act(() => applyDaemonEvent(store, { type: "page_created", page: next })),
    revise: (next: Page) => act(() => applyDaemonEvent(store, { type: "page_updated", page: next })),
    remove: (session: string, ...ids: string[]) => act(() => applyDaemonEvent(store, { type: "pages_deleted", session_id: session, pages: ids })),
    restore: () => act(() => layout.setPanelStack(layout.ownerKind!, restoreStack(layout.ownerStack!), { persist: false })),
  };
}

it("maximizes the Report panel when the selected session gets a new page, and again after the user restores it", () => {
  const test = mount();
  test.list("s", page("s", "pg"));
  expect(test.layout().covered).toBe(false);
  test.push(page("s", "pg2"));
  expect(test.layout().covered).toBe(true);
  expect(test.layout().ownerStack?.maximized).toBe("report");
  test.restore();
  expect(test.layout().covered).toBe(false);
  test.revise(page("s", "pg", 2));
  expect(test.layout().covered).toBe(true);
});

it("opens a Report panel the user closed when a page is updated", () => {
  const test = mount();
  test.list("s", page("s", "pg"));
  act(() => test.layout().togglePanel("report"));
  expect(test.layout().openPanels).not.toContain("report");
  test.revise(page("s", "pg", 2));
  expect(test.layout().openPanels).toContain("report");
  expect(test.layout().ownerStack?.maximized).toBe("report");
  expect(closedReportsPreference.get()).not.toContain("s");
});

it("maximizes the first page of a session whose pages were listed empty", () => {
  const test = mount();
  test.list("s");
  expect(test.layout().openPanels).not.toContain("report");
  test.push(page("s", "pg"));
  expect(test.layout().openPanels).toContain("report");
  expect(test.layout().covered).toBe(true);
});

it("opens and maximizes the closed Report panel of a hub session for a first page, with no listing answered", () => {
  const test = mount({ session: null, owner: "report:cs" });
  expect(test.layout().openPanels).toEqual([]);
  test.push(page("cs", "pg"));
  expect(test.layout().openPanels).toEqual(["report"]);
  expect(test.layout().covered).toBe(true);
});

it("maximizes nothing for pages listed as the window opens, or listed again with newer ones after a reconnect", () => {
  const test = mount();
  test.list("s", page("s", "pg"));
  expect(test.layout().covered).toBe(false);
  test.list("s", page("s", "pg", 3), page("s", "pg2"));
  expect(test.layout().covered).toBe(false);
});

it("maximizes nothing for another session's page, a deletion or a page the window already holds", () => {
  const test = mount();
  test.list("s", page("s", "pg"));
  test.push(page("s2", "other"));
  expect(test.layout().covered).toBe(false);
  test.push(page("s", "pg"));
  expect(test.layout().covered).toBe(false);
  test.remove("s", "pg");
  expect(test.layout().covered).toBe(false);
});

it("maximizes nothing for a repeated update the window already holds", () => {
  const test = mount();
  test.list("s", page("s", "pg"));
  test.revise(page("s", "pg", 2));
  expect(test.layout().covered).toBe(true);
  test.restore();
  test.revise(page("s", "pg", 2));
  expect(test.layout().covered).toBe(false);
});

it("takes the selected session's arrivals only while it stays selected", () => {
  const test = mount();
  test.list("s", page("s", "pg"));
  test.list("s2", page("s2", "pg2"));
  test.push(page("s2", "pg3"));
  test.render(plain("s2"));
  expect(test.layout().covered).toBe(false);
  test.revise(page("s2", "pg2", 2));
  expect(test.layout().covered).toBe(true);
});

it("lets the latest of a report arrival and a question set win, the card staying expanded beneath the maximized panel", () => {
  const test = mount({ session: asking("q1") });
  test.list("s", page("s", "pg"));
  test.revise(page("s", "pg", 2));
  expect(test.layout().covered).toBe(true);
  expect(test.layout().questionsOpen).toBe(true);
  test.render(asking("q2"));
  expect(test.layout().covered).toBe(false);
  test.revise(page("s", "pg", 3));
  expect(test.layout().covered).toBe(true);
});

it("puts a maximized panel back in the column once when a question set arrives, and lets it be maximized again", () => {
  const test = mount();
  act(() => test.layout().setPanelStack("project", { open: ["files", "terminal"], shares: {}, maximized: "terminal" }, { persist: false }));
  expect(test.layout().covered).toBe(true);
  test.render(asking("q1"));
  expect(test.layout().covered).toBe(false);
  act(() => test.layout().setPanelStack("project", { open: ["files", "terminal"], shares: {}, maximized: "terminal" }, { persist: false }));
  expect(test.layout().covered).toBe(true);
  expect(test.layout().questionsOpen).toBe(true);
});

it("restores nothing when a session that already asks is selected again, nor while the card is not on screen", () => {
  const test = mount({ session: asking("q1", "s2") });
  const maximize = () => act(() => test.layout().setPanelStack("project", { open: ["files", "terminal"], shares: {}, maximized: "terminal" }, { persist: false }));
  maximize();
  test.render(asking("q1"));
  expect(test.layout().covered).toBe(true);
  test.render(asking("q1", "s2"));
  expect(test.layout().covered).toBe(true);
  screen.cardOnScreen = false;
  test.render(asking("q2", "s2"));
  expect(test.layout().covered).toBe(true);
});

it("floats a revised report at 768px and narrower and remembers maximization for docking", () => {
  closedReportsPreference.set(["s"]);
  const test = mount({ floats: true });
  test.list("s", page("s", "pg"));
  act(() => test.layout().floating.close());
  test.revise(page("s", "pg", 2));
  expect(test.layout().floating.kind).toBe("report");
  expect(test.layout().covered).toBe(false);
  expect(closedReportsPreference.get()).not.toContain("s");
  expect(stacksPreference.get().project.maximized).toBe("report");
});
