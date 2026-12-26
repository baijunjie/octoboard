// @vitest-environment jsdom
import { act } from "react";
import { beforeEach, expect, it, onTestFinished, vi } from "vitest";

import { resetAppPreferences } from "../appTestSupport";
import { PANEL_FLASH_MS } from "../components/panel/PanelFlash";
import { pageOf, sessionOf } from "../fixtures/builders";
import { visibility } from "../layout/panelVisibility";
import { stacksPreference } from "../panels/usePanelStacks";
import { collapsedQuestionSetsPreference } from "../questions/collapsedQuestionSets";
import type { AsideOwner } from "../layout/asideOwner";
import type { PanelKind } from "../layout/panelKind";
import type { ShellTerminalScope } from "../terminal/shell/shellTerminalScope";
import type { Workspace, Page, Session } from "../protocol";
import { fakeTimers } from "../test/clock";
import { mountHost } from "../test/mountHost";
import { testDaemon } from "../test/testDaemon";
import { usePaneLayout } from "./usePaneLayout";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const viewport = vi.hoisted(() => ({ floats: false }));
vi.mock("../layout/paneWidth", () => ({ useAsideFloats: () => viewport.floats, usePaneDocking: () => ({ sidebarDockable: true, asideDockable: true }) }));
vi.mock("../components/hooks/breakpoint", () => ({ useIsNarrow: () => false, useMediaQuery: () => false }));
const processes = vi.hoisted(() => ({ filtered: undefined as string | undefined }));
vi.mock("../process/useProcessPanel", () => ({ useProcessPanel: () => ({ trees: [], sessionId: processes.filtered }) }));

beforeEach(() => {
  resetAppPreferences();
  collapsedQuestionSetsPreference.set([]);
});

const asking = (id = "q1"): Session => sessionOf("s", "c", "p", "T", "idle", { pending_question_set: { id, status_beneath: "idle" } });

/** `pages` is what the store holds of the sessions' pages: by default an empty list for each session the tests select, so the Report panel is settled as not offered. */
function mount({ floats = false, session = asking(), project = "p", ready = false, pages = new Map([["s", []], ["s2", []]]), stack = ["files", "terminal"] }: { floats?: boolean; session?: Session | null; project?: string; ready?: boolean; pages?: Map<string, Page[]>; stack?: PanelKind[] } = {}) {
  onTestFinished(resetAppPreferences);
  processes.filtered = undefined;
  viewport.floats = floats;
  visibility.aside.set(true);
  stacksPreference.set({ project: { open: stack, shares: {} }, report: { open: ["report"], shares: {} }, workspace: { open: [], shares: {} } });
  let layout!: ReturnType<typeof usePaneLayout>;
  const currentWorkspace = { id: "c" } as Workspace;
  function Probe({ selected, owner }: { selected: Session | undefined; owner: string | null }) {
    const asideOwner: AsideOwner | undefined = owner === null ? undefined : owner === "workspace" ? { kind: "workspace", workspace: "c" } : owner.startsWith("report:") ? { kind: "report", hubSession: owner.slice(7) } : { kind: "project", project: owner };
    const terminalScope: ShellTerminalScope | undefined = asideOwner?.kind === "project" ? { kind: "project", project: asideOwner.project } : asideOwner?.kind === "workspace" ? { kind: "workspace", workspace: asideOwner.workspace } : undefined;
    layout = usePaneLayout({
      asideOwner, terminalScope, hasAside: true, asideProjectId: asideOwner?.kind === "project" ? asideOwner.project : undefined,
      workspaces: new Map([["c", currentWorkspace]]), currentWorkspace,
      selectedSession: selected, selectedSessionId: selected?.id, focusTerminal: () => {},
    });
    return null;
  }
  const daemon = testDaemon(ready ? { state: { hosts: new Map(), pages } } : {});
  const host = mountHost(<Probe selected={session ?? undefined} owner={project} />, { daemon });
  return {
    daemon,
    layout: () => layout,
    render: (next: Session | undefined, owner: string | null = project) => host.render(<Probe selected={next} owner={owner} />),
  };
}

it("offers the card for the selected session's pending set, working the column out as without it", () => {
  const test = mount();
  const layout = test.layout();
  expect(layout.questionSet).toBe("q1");
  expect(layout.questionsOpen).toBe(true);
  expect(layout.covered).toBe(false);
  expect(layout.openPanels).toEqual(["terminal", "files"]);
  expect(layout.panelsOnScreen).toEqual(["terminal", "files"]);
  expect(layout.availableKinds).not.toContain("questions");
  expect(layout.regionStack?.open).toEqual(["files", "terminal"]);
});

it("offers the set whichever project owns the pane, and none for a session that asks nothing", () => {
  expect(mount({ project: "other" }).layout().questionSet).toBe("q1");
  expect(mount({ session: sessionOf("s", "c", "p", "T", "idle") }).layout().questionSet).toBeUndefined();
});

it("collapses and expands the card for its set and nothing else", () => {
  const test = mount();
  const before = JSON.stringify(stacksPreference.get());
  act(() => test.layout().collapseQuestions());
  expect(test.layout().questionsOpen).toBe(false);
  expect(collapsedQuestionSetsPreference.get()).toEqual(["q1"]);
  expect(test.layout().questionSet).toBe("q1");
  act(() => test.layout().expandQuestions());
  expect(test.layout().questionsOpen).toBe(true);
  expect(collapsedQuestionSetsPreference.get()).toEqual([]);
  expect(JSON.stringify(stacksPreference.get())).toBe(before);
});

it("arrives expanded for a replacing set while the first one stays collapsed", () => {
  const test = mount();
  act(() => test.layout().collapseQuestions());
  test.render(asking("q2"));
  expect(test.layout().questionsOpen).toBe(true);
  test.render(asking("q1"));
  expect(test.layout().questionsOpen).toBe(false);
});

it("leaves the card as it is for the archive view and a quote", () => {
  const test = mount();
  act(() => test.layout().revealArchive());
  expect(collapsedQuestionSetsPreference.get()).toEqual([]);
  expect(test.layout().questionsOpen).toBe(true);
});

it("offers the card at 768px and narrower too, the floating panel being the stack's own", () => {
  const test = mount({ floats: true });
  expect(test.layout().floating.kind).toBe("terminal");
  expect(test.layout().questionsOpen).toBe(true);
  expect(test.layout().panelsOnScreen).toEqual(["terminal"]);
  expect(test.layout().regionStack?.open).toEqual(["terminal"]);
});

it("floats another panel over the card at 768px and narrower, leaving it expanded", () => {
  const test = mount({ floats: true });
  act(() => test.layout().togglePanel("files"));
  expect(test.layout().floating.kind).toBe("files");
  expect(collapsedQuestionSetsPreference.get()).toEqual([]);
  expect(test.layout().questionsOpen).toBe(true);
  act(() => test.layout().floating.close());
  expect(test.layout().floating.kind).toBeUndefined();
  expect(collapsedQuestionSetsPreference.get()).toEqual([]);
});

it("leaves the floating panel open when a question set arrives by itself at 768px and narrower", () => {
  const test = mount({ ready: true, floats: true, session: null });
  test.render(asking());
  expect(test.layout().questionsOpen).toBe(true);
  expect(test.layout().floating.kind).toBe("terminal");
});

it("flashes the panels a pane gets in passing from its workspace fallback owner to a project, as for any other owner", () => {
  fakeTimers();
  const test = mount({ ready: true, session: null });
  test.render(undefined, "workspace");
  expect(test.layout().openPanels).toEqual([]);
  test.render(undefined, "p");
  expect(Object.keys(test.layout().panelFlashes).sort()).toEqual(["files", "terminal"]);
});

it("flashes the Questions card when a pane with nothing open passes to a project whose session asks", () => {
  fakeTimers();
  const test = mount({ ready: true, session: null, project: "other", stack: [] });
  expect(test.layout().openPanels).toEqual([]);
  test.render(asking(), "p");
  expect(Object.keys(test.layout().panelFlashes)).toContain("questions");
});

it("flashes the Report panel when a pane with nothing open passes to a hub session", () => {
  fakeTimers();
  const test = mount({ ready: true, session: null, project: "other", stack: [] });
  test.render(undefined, "report:cs");
  expect(Object.keys(test.layout().panelFlashes)).toEqual(["report"]);
});

it("does not flash the panels that are open as the window starts, the Questions card included", () => {
  fakeTimers();
  const test = mount({ ready: true });
  expect(test.layout().questionsOpen).toBe(true);
  expect(test.layout().panelFlashes).toEqual({});
});

it.each([false, true])("flashes the Questions card when a set arrives later, then drops the flash (narrow window: %s)", (floats) => {
  fakeTimers();
  const test = mount({ ready: true, floats, session: null });
  expect(test.layout().panelFlashes).toEqual({});
  test.render(asking());
  expect(Object.keys(test.layout().panelFlashes)).toContain("questions");
  act(() => void vi.advanceTimersByTime(PANEL_FLASH_MS));
  expect(test.layout().panelFlashes).toEqual({});
});

it("flashes the Questions card again when it is expanded from its banner", () => {
  fakeTimers();
  const test = mount({ ready: true });
  act(() => test.layout().collapseQuestions());
  expect(test.layout().panelFlashes.questions).toBeUndefined();
  act(() => test.layout().expandQuestions());
  expect(Object.keys(test.layout().panelFlashes)).toEqual(["questions"]);
});

it("flashes a panel that is not open when the user opens it, and no other", () => {
  fakeTimers();
  const test = mount({ ready: true, session: null });
  act(() => test.layout().togglePanel("processes"));
  expect(Object.keys(test.layout().panelFlashes)).toEqual(["processes"]);
});

it("does not flash the open panels whose content passes to another owner", () => {
  fakeTimers();
  const test = mount({ ready: true, session: null });
  test.render(undefined, "other");
  expect(test.layout().panelFlashes).toEqual({});
});

it("flashes nothing before the daemon's first snapshot", () => {
  fakeTimers();
  const test = mount({ session: null });
  test.render(asking());
  act(() => test.layout().togglePanel("processes"));
  expect(test.layout().panelFlashes).toEqual({});
});

it("flashes a panel on request although it is open on the same content", () => {
  fakeTimers();
  const test = mount({ ready: true, session: null });
  expect(test.layout().panelFlashes).toEqual({});
  act(() => test.layout().flashPanel("files"));
  expect(Object.keys(test.layout().panelFlashes)).toEqual(["files"]);
  act(() => void vi.advanceTimersByTime(PANEL_FLASH_MS));
  expect(test.layout().panelFlashes).toEqual({});
});

it("does not flash the Processes panel when the session it follows changes, nor when its filter does", () => {
  fakeTimers();
  const plain = sessionOf("s2", "c", "p", "T", "idle");
  const test = mount({ ready: true, session: null });
  act(() => test.layout().togglePanel("processes"));
  act(() => void vi.advanceTimersByTime(PANEL_FLASH_MS));
  expect(test.layout().panelFlashes).toEqual({});
  // The selected session changes while the panel follows it: the panel now lists another session's processes.
  processes.filtered = "s1";
  test.render(plain);
  act(() => void vi.advanceTimersByTime(PANEL_FLASH_MS));
  processes.filtered = "s2";
  test.render(plain);
  expect(test.layout().panelFlashes).toEqual({});
  // The user picks another session in the panel's own filter, or clears it.
  processes.filtered = "s9";
  test.render(plain);
  processes.filtered = undefined;
  test.render(plain);
  expect(test.layout().panelFlashes).toEqual({});
});

it("does not flash a restored Report panel when its pages are listed after the window starts, but flashes a first page that comes later", () => {
  fakeTimers();
  const session = sessionOf("s", "c", "p", "T", "idle");
  const test = mount({ ready: true, session, pages: new Map() });
  expect(test.layout().openPanels).not.toContain("report");
  // The listing answers: the session has pages, and the restored Report panel joins what is open.
  act(() => test.daemon.store.setState({ pages: new Map([["s", [pageOf("pg", "s", { body: [] }, 1)]]]) }));
  expect(test.layout().openPanels).toContain("report");
  expect(test.layout().panelFlashes).toEqual({});
  // Another session's Report panel, its first page arriving later, comes on screen as the pages arrive.
  act(() => test.daemon.store.setState({ pages: new Map([["s", []], ["s2", [pageOf("pg2", "s2", { body: [] }, 1)]]]) }));
  test.render(sessionOf("s2", "c", "p", "T", "idle"));
  expect(Object.keys(test.layout().panelFlashes)).toContain("report");
});

it("does not flash the panels that come back when the window widens from the floating panel to the docked column, nor on the way back", () => {
  fakeTimers();
  const test = mount({ ready: true, floats: true, session: null });
  expect(test.layout().floating.kind).toBe("terminal");
  viewport.floats = false;
  test.render(undefined);
  expect(test.layout().openPanels.length).toBeGreaterThan(1);
  expect(test.layout().panelFlashes).toEqual({});
  viewport.floats = true;
  test.render(undefined);
  expect(test.layout().panelFlashes).toEqual({});
});

it("keeps the Questions card out of the swipe's panels and the toggles", () => {
  const test = mount({ ready: true, floats: true });
  expect(test.layout().availableKinds).not.toContain("questions");
  expect(test.layout().swipeKinds).not.toContain("questions");
  expect(test.layout().swipeKinds).toContain("files");
});

it("flashes the panels of the first owner the pane gets, when the first session is selected", () => {
  fakeTimers();
  const test = mount({ ready: true, session: null, project: "p" });
  test.render(undefined, null);
  expect(test.layout().panelFlashes).toEqual({});
  test.render(asking(), "p");
  expect(Object.keys(test.layout().panelFlashes).sort()).toEqual(["files", "questions", "terminal"]);
});

it("does not flash the Questions card when its set is replaced by another while it is open", () => {
  fakeTimers();
  const test = mount({ ready: true, session: asking("q1") });
  expect(test.layout().questionSet).toBe("q1");
  test.render(asking("q2"));
  expect(test.layout().questionSet).toBe("q2");
  expect(test.layout().questionsOpen).toBe(true);
  expect(test.layout().panelFlashes).toEqual({});
});

it("flashes the panel that is asked for with the pane passing to another owner, and not the panels that stay", () => {
  fakeTimers();
  const test = mount({ ready: true, session: null });
  act(() => {
    test.layout().flashPanel("terminal");
    test.render(undefined, "other");
  });
  expect(Object.keys(test.layout().panelFlashes)).toEqual(["terminal"]);
});

it("flashes the Processes panel on request with the pane passing to another owner, and not the panels that stay", () => {
  fakeTimers();
  const test = mount({ ready: true, session: null });
  act(() => {
    test.layout().togglePanel("processes");
    test.render(undefined, "other");
  });
  expect(Object.keys(test.layout().panelFlashes)).toEqual(["processes"]);
});

it("does not flash the Report panel when the selected session changes to another one that has pages", () => {
  fakeTimers();
  const pages = new Map([["s", [pageOf("pg", "s", { body: [] }, 1)]], ["s2", [pageOf("pg2", "s2", { body: [] }, 1)]]]);
  const test = mount({ ready: true, session: sessionOf("s", "c", "p", "T", "idle"), pages });
  expect(test.layout().openPanels).toContain("report");
  test.render(sessionOf("s2", "c", "p", "T", "idle"));
  expect(test.layout().openPanels).toContain("report");
  expect(test.layout().panelFlashes).toEqual({});
});

it("flashes the panels again when the pane comes back from no owner at all", () => {
  fakeTimers();
  const test = mount({ ready: true, session: null });
  test.render(undefined, null);
  expect(test.layout().panelFlashes).toEqual({});
  test.render(undefined, "p");
  expect(Object.keys(test.layout().panelFlashes).sort()).toEqual(["files", "terminal"]);
});

it("flashes the panel that the toggle floats at 768px and narrower, and no other", () => {
  fakeTimers();
  const test = mount({ ready: true, floats: true, session: null });
  expect(test.layout().floating.kind).toBe("terminal");
  act(() => test.layout().togglePanel("files"));
  expect(test.layout().floating.kind).toBe("files");
  expect(Object.keys(test.layout().panelFlashes)).toEqual(["files"]);
});
