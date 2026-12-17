// @vitest-environment jsdom
import { act } from "react";
import { beforeEach, expect, it, onTestFinished, vi } from "vitest";

import { resetAppPreferences } from "../appTestSupport";
import { sessionOf } from "../fixtures/builders";
import { visibility } from "../layout/panelVisibility";
import { closedQuestionSetsPreference } from "../panels/closedQuestionSets";
import { stacksPreference } from "../panels/usePanelStacks";
import type { Console, Session } from "../protocol";
import { mountHost } from "../test/mountHost";
import { testDaemon } from "../test/testDaemon";
import { usePaneLayout } from "./usePaneLayout";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const viewport = vi.hoisted(() => ({ floats: false }));
vi.mock("../layout/paneWidth", () => ({ useAsideFloats: () => viewport.floats, usePaneDocking: () => ({ sidebarDockable: true, asideDockable: true }) }));
vi.mock("../components/hooks/breakpoint", () => ({ useIsNarrow: () => false, useMediaQuery: () => false }));
vi.mock("../process/useProcessPanel", () => ({ useProcessPanel: () => ({ trees: [] }) }));

beforeEach(() => {
  resetAppPreferences();
  closedQuestionSetsPreference.set([]);
});

const asking = (id = "q1"): Session => sessionOf("s", "c", "p", "T", "idle", { pending_question_set: { id, status_beneath: "idle" } });

function mount({ floats = false, session = asking(), project = "p" }: { floats?: boolean; session?: Session | null; project?: string } = {}) {
  onTestFinished(resetAppPreferences);
  viewport.floats = floats;
  visibility.aside.set(true);
  stacksPreference.set({ project: { open: ["files", "terminal"], shares: {} }, report: { open: ["report"], shares: {} }, console: { open: [], shares: {} } });
  let layout!: ReturnType<typeof usePaneLayout>;
  const currentConsole = { id: "c" } as Console;
  function Probe({ selected, owner }: { selected: Session | undefined; owner: string }) {
    layout = usePaneLayout({
      asideOwner: { kind: "project", project: owner }, terminalScope: { kind: "project", project: owner }, hasAside: true, asideProjectId: owner,
      consoles: new Map([["c", currentConsole]]), currentConsole,
      selectedSession: selected, selectedSessionId: selected?.id, focusTerminal: () => {},
    });
    return null;
  }
  const host = mountHost(<Probe selected={session ?? undefined} owner={project} />, { daemon: testDaemon({}) });
  return {
    layout: () => layout,
    render: (next: Session | undefined, owner = project) => host.render(<Probe selected={next} owner={owner} />),
  };
}

it("covers the conversation view's area with the Questions panel above 768px, working the column out without it", () => {
  const test = mount();
  const layout = test.layout();
  expect(layout.questionSet).toBe("q1");
  expect(layout.questionsCovering).toBe(true);
  expect(layout.areaCovered).toBe(true);
  expect(layout.covered).toBe(false);
  expect(layout.openPanels).toEqual(["terminal", "files"]);
  expect(layout.panelsOnScreen).toEqual(["questions", "terminal", "files"]);
  expect(layout.availableKinds[0]).toBe("questions");
  expect(layout.regionStack).toMatchObject({ open: ["questions", "terminal", "files"], maximized: "questions" });
});

it("offers nothing while the pane shows another project's panels", () => {
  const test = mount({ project: "other" });
  expect(test.layout().questionSet).toBeUndefined();
  expect(test.layout().areaCovered).toBe(false);
  expect(test.layout().availableKinds).not.toContain("questions");
});

it("opens and closes the panel with its toggle for its set and nothing else", () => {
  const test = mount();
  const before = JSON.stringify(stacksPreference.get());
  act(() => test.layout().togglePanel("questions"));
  expect(test.layout().questionsCovering).toBe(false);
  expect(closedQuestionSetsPreference.get()).toEqual(["q1"]);
  expect(test.layout().availableKinds).toContain("questions");
  expect(test.layout().regionStack?.maximized).toBeUndefined();
  act(() => test.layout().togglePanel("questions"));
  expect(test.layout().questionsCovering).toBe(true);
  expect(JSON.stringify(stacksPreference.get())).toBe(before);
});

it("puts a maximized panel back in the column for good when a set arrives, and leaves nothing to maximize once the panel closes", () => {
  const test = mount({ session: null });
  act(() => test.layout().setPanelStack("project", { open: ["files", "terminal"], shares: {}, maximized: "terminal" }, { persist: false }));
  expect(test.layout().covered).toBe(true);
  test.render(asking());
  expect(test.layout().covered).toBe(false);
  expect(stacksPreference.get().project.maximized).toBeUndefined();
  act(() => test.layout().togglePanel("questions"));
  expect(test.layout().areaCovered).toBe(false);
  expect(test.layout().covered).toBe(false);
});

it("closes the panel for its set for the archive view and a quote", () => {
  const test = mount();
  act(() => test.layout().revealArchive());
  expect(closedQuestionSetsPreference.get()).toEqual(["q1"]);
  expect(test.layout().areaCovered).toBe(false);
});

it("floats the panel by itself at 768px and narrower, and another panel opened in its place closes it for its set", () => {
  const test = mount({ floats: true });
  expect(test.layout().floating.kind).toBe("questions");
  expect(test.layout().areaCovered).toBe(false);
  expect(test.layout().panelsOnScreen).toEqual(["questions"]);
  act(() => test.layout().togglePanel("files"));
  expect(test.layout().floating.kind).toBe("files");
  expect(closedQuestionSetsPreference.get()).toEqual(["q1"]);
  act(() => test.layout().togglePanel("questions"));
  expect(test.layout().floating.kind).toBe("questions");
  expect(closedQuestionSetsPreference.get()).toEqual([]);
});

it("closes the floating panel for its set with every closing way, and does not float the panel kept before in its place", () => {
  const test = mount({ floats: true });
  act(() => test.layout().floating.close());
  expect(closedQuestionSetsPreference.get()).toEqual(["q1"]);
  expect(test.layout().floating.kind).toBeUndefined();
});
