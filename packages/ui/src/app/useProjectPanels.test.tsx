// @vitest-environment jsdom
import { expect, it, vi } from "vitest";

import { projectOf } from "../fixtures/builders";
import { defaultStack, type PanelStacks } from "../panels/stackState";
import { mountHost } from "../test/mountHost";
import { testDaemon } from "../test/testDaemon";
import { useProjectPanels } from "./useProjectPanels";

const shells = vi.hoisted(() => ({ start: vi.fn(async () => {}) }));
vi.mock("../terminal/shell/shellTerminals", () => ({ startShellTerminal: shells.start }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const STACKS: PanelStacks = { project: { open: ["files"], shares: {} }, report: defaultStack("report"), workspace: defaultStack("workspace") };

const PROJECT = projectOf("p", "c", "App");

function mount(asideFloats: boolean) {
  const flashPanel = vi.fn();
  let panels!: ReturnType<typeof useProjectPanels>;
  function Probe() {
    panels = useProjectPanels({
      setOwnerByUser: () => {}, asideFloats, openFloating: () => {}, panelStacks: STACKS, setPanelStack: () => {}, noteOpened: () => {},
      flashPanel, sidebarOpen: false, closeSidebar: () => {}, showAllOf: () => {},
    });
    return null;
  }
  mountHost(<Probe />, { daemon: testDaemon({}) });
  return { panels: () => panels, flashPanel };
}

it.each([false, true])("asks the panel to announce itself whenever it is shown, open already or not (narrow window: %s)", (floats) => {
  const test = mount(floats);
  test.panels().stableShowPanel({ kind: "project", project: "p" }, "files");
  test.panels().stableShowPanel({ kind: "project", project: "p" }, "processes");
  expect(test.flashPanel.mock.calls).toEqual([["files"], ["processes"]]);
});

it.each([false, true])("asks for the panel to announce itself when the project's top-bar toggle opens it, whichever panel, open already or not (narrow window: %s)", (floats) => {
  const test = mount(floats);
  for (const kind of ["files", "terminal", "processes"] as const) test.panels().stableOpenProjectPanel(PROJECT, kind);
  expect(test.flashPanel.mock.calls).toEqual([["files"], ["terminal"], ["processes"]]);
});

it.each([false, true])("asks for the Terminal panel to announce itself when a shell terminal is opened in a folder, although the panel is open already (narrow window: %s)", (floats) => {
  const test = mount(floats);
  test.panels().stableOpenShellTerminal({ project: "p", path: "src" });
  expect(test.flashPanel.mock.calls).toEqual([["terminal"]]);
});
