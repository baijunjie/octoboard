// @vitest-environment jsdom
import { act } from "react";
import { expect, it, onTestFinished, vi } from "vitest";

import { resetAppPreferences } from "../appTestSupport";
import { mountHost } from "../test/mountHost";
import { testDaemon } from "../test/testDaemon";
import { visibility } from "../layout/panelVisibility";
import { DEFAULT_SETTINGS } from "../store";
import type { ClientRequestBody, Workspace, Event, ShellTerminal } from "../protocol";
import { usePaneLayout } from "./usePaneLayout";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const viewport = vi.hoisted(() => ({ floats: false, narrow: false, noHover: false }));
vi.mock("../layout/paneWidth", () => ({ useAsideFloats: () => viewport.floats, usePaneDocking: () => ({ sidebarDockable: !viewport.narrow, asideDockable: !viewport.narrow }) }));
vi.mock("../components/hooks/breakpoint", () => ({
  useIsNarrow: () => viewport.narrow,
  useMediaQuery: () => viewport.noHover,
}));
vi.mock("../process/useProcessPanel", () => ({ useProcessPanel: () => ({ trees: [] }) }));

const shell = (id: string, extra: Partial<ShellTerminal> = {}): ShellTerminal => ({
  id, project_id: "p", worktree: null, cwd: "/p", title: id, renamed: false,
  state: "running", busy: false, created_at: 0, ...extra,
});

function mount(enabled: boolean, { floats = false, narrow = false, pinned = true, noHover = false, workspaceTerminals = true } = {}) {
  onTestFinished(resetAppPreferences);
  viewport.floats = floats;
  viewport.narrow = narrow;
  viewport.noHover = noHover;
  visibility.aside.set(pinned);
  const request = vi.fn(async (body: ClientRequestBody): Promise<Event> => {
    if (body.type !== "create_shell_terminal") return { type: "ack", id: null };
    return { type: "shell_terminal_created", id: null, shell_terminal: shell("started", { project_id: null, workspace_id: body.workspace }) };
  });
  const terminals = [
    shell("idle"), shell("exited", { state: "exited" }), shell("busy", { busy: true }), shell("other", { project_id: "other" }),
    ...(workspaceTerminals ? [shell("workspace-idle", { project_id: null, workspace_id: "c" })] : []), shell("other-workspace", { project_id: null, workspace_id: "other" }),
  ];
  const daemon = testDaemon({ state: {
    settings: { ...DEFAULT_SETTINGS, auto_close_idle_shell_terminals: enabled },
    shellTerminals: new Map(terminals.map((terminal) => [terminal.id, terminal])),
  }, request });
  let layout!: ReturnType<typeof usePaneLayout>;
  const owner = { kind: "project" as const, project: "p" };
  const currentWorkspace = { id: "c" } as Workspace;
  function Probe({ project = "p", report = false, workspace: workspaceOwner = false }: { project?: string; report?: boolean; workspace?: boolean }) {
    layout = usePaneLayout({
      terminalScope: workspaceOwner || report ? { kind: "workspace", workspace: "c" } : { kind: "project", project },
      asideOwner: workspaceOwner ? { kind: "workspace", workspace: "c" } : report ? { kind: "report", hubSession: "s" } : { ...owner, project }, hasAside: true, asideProjectId: report || workspaceOwner ? undefined : project,
      workspaces: new Map([["c", currentWorkspace]]), currentWorkspace,
      selectedSession: undefined, selectedSessionId: undefined, focusTerminal: () => {},
    });
    return null;
  }
  const host = mountHost(<Probe />, { daemon });
  act(() => layout.setPanelStack("project", { open: ["terminal"], shares: {} }));
  if (floats) act(() => layout.openFloating("project", "terminal"));
  request.mockClear();
  return {
    layout: () => layout, request, daemon,
    render: (project = "p") => { host.render(<Probe project={project} />); },
    renderReport: () => { host.render(<Probe report />); },
    renderWorkspace: () => { host.render(<Probe workspace />); },
  };
}

it.each([false, true])("only cleans up on explicit closes when enabled: %s", async (enabled) => {
  const test = mount(enabled);
  await act(async () => test.layout().togglePanel("terminal"));
  expect(test.request.mock.calls).toHaveLength(enabled ? 3 : 0);
  if (enabled) expect(test.request.mock.calls.map(([body]) => body)).toEqual([
    { type: "close_shell_terminal", shell_terminal: "idle", only_if_idle: true },
    { type: "close_shell_terminal", shell_terminal: "exited", only_if_idle: true },
    { type: "close_shell_terminal", shell_terminal: "busy", only_if_idle: true },
  ]);
});

it("opens a workspace's Terminal panel without starting a terminal while the workspace holds one, and on an explicit close cleans up only that workspace's", async () => {
  const test = mount(true);
  test.renderWorkspace();
  act(() => test.layout().setPanelStack("workspace", { open: [], shares: {} }));
  await act(async () => test.layout().togglePanel("terminal"));
  expect(test.request).not.toHaveBeenCalled();
  await act(async () => test.layout().togglePanel("terminal"));
  expect(test.request.mock.calls.map(([body]) => body)).toEqual([{ type: "close_shell_terminal", shell_terminal: "workspace-idle", only_if_idle: true }]);
});

it("starts a terminal for the workspace when its Terminal panel opens and the workspace has none", async () => {
  const test = mount(true, { workspaceTerminals: false });
  test.renderWorkspace();
  act(() => test.layout().setPanelStack("workspace", { open: [], shares: {} }));
  await act(async () => test.layout().togglePanel("terminal"));
  await vi.waitFor(() => expect(test.request).toHaveBeenCalledWith(expect.objectContaining({ type: "create_shell_terminal", workspace: "c" })));
  expect(test.request.mock.calls.map(([body]) => body).filter((body) => body.type === "create_shell_terminal")).toHaveLength(1);
});

it("cleans up on an explicit header close", async () => {
  const test = mount(true);
  await act(async () => test.layout().notePanelClosed("terminal"));
  expect(test.request).toHaveBeenCalledTimes(3);
});

it.each(["toggle", "close"])("cleans up an explicitly closed narrow panel: %s", async (how) => {
  const test = mount(true, { floats: true });
  await act(async () => how === "toggle" ? test.layout().togglePanel("terminal") : test.layout().floating.close());
  expect(test.request).toHaveBeenCalledTimes(3);
});

it("does not clean up when archive navigation hides a narrow panel", () => {
  const test = mount(true, { floats: true });
  act(() => test.layout().revealArchive());
  expect(test.request).not.toHaveBeenCalled();
});

const MAXIMIZED = { open: ["terminal"], shares: {}, maximized: "terminal" } as const;

it("closes the panel floating over the terminal for the archive view, and leaves the stored maximization alone", () => {
  const test = mount(false, { floats: true });
  act(() => test.layout().setPanelStack("project", MAXIMIZED));
  expect(test.layout().floating.kind).toBe("terminal");
  act(() => test.layout().revealArchive());
  expect(test.layout().floating.kind).toBeUndefined();
  expect(test.layout().panelStacks.project).toEqual(MAXIMIZED);
});

it("sends away a group that floats in on hover for the archive view, and leaves the stored maximization alone", () => {
  const test = mount(false, { pinned: false });
  act(() => test.layout().setPanelStack("project", MAXIMIZED));
  act(() => test.layout().stableHoverPanelToggle("terminal", true));
  expect(test.layout().panes.asidePeek.active).toBe(true);
  act(() => test.layout().revealArchive());
  expect(test.layout().panes.asidePeek.active).toBe(false);
  expect(test.layout().panelStacks.project).toEqual(MAXIMIZED);
});

it("restores a docked maximized panel for the archive view, keeping it open", () => {
  const test = mount(false);
  act(() => test.layout().setPanelStack("project", MAXIMIZED));
  expect(test.layout().covered).toBe(true);
  act(() => test.layout().revealArchive());
  expect(test.layout().covered).toBe(false);
  expect(test.layout().panelStacks.project).toEqual({ open: ["terminal"], shares: {} });
});

it("does not clean up when hover reveal ends", () => {
  const test = mount(true, { narrow: true });
  act(() => test.layout().stableHoverPanelToggle("terminal", true));
  act(() => test.layout().panes.asidePeek.hide());
  expect(test.request).not.toHaveBeenCalled();
});

it("does not clean up when the project or viewport changes", () => {
  const test = mount(true);
  test.render("other");
  viewport.floats = true;
  test.render("other");
  viewport.floats = false;
  test.render("p");
  expect(test.request).not.toHaveBeenCalled();
});

it.each(["empty", "open", "maximized"] as const)("does not reveal panels on hover while docked with an %s column", (state) => {
  const test = mount(false);
  act(() => test.layout().setPanelStack("project", {
    open: state === "empty" ? [] : ["terminal"], shares: {},
    ...(state === "maximized" ? { maximized: "terminal" } : {}),
  }));
  const before = test.layout().openPanels;
  for (const kind of ["terminal", "files"] as const) {
    act(() => test.layout().stableHoverPanelToggle(kind, true));
    expect(test.layout().panes.asidePeek.active).toBe(false);
    expect(test.layout().openPanels).toEqual(before);
    expect(test.layout().visibleProjectPanels?.kinds).toEqual(before);
  }
  act(() => test.layout().stableHoverAside(true));
  expect(test.layout().panes.asidePeek.active).toBe(false);
});

it.each(["manual", "automatic"] as const)("does not reveal an empty %s floating group from any hover entry", (mode) => {
  const test = mount(false, { pinned: mode !== "manual", narrow: mode === "automatic" });
  act(() => test.layout().setPanelStack("project", { open: [], shares: {} }));
  expect(test.layout().asideOverlay).toBe(true);
  act(() => test.layout().stableHoverAside(true));
  expect(test.layout().panes.asidePeek.active).toBe(false);
  act(() => test.layout().stableHoverPanelToggle("terminal", true));
  expect(test.layout().panes.asidePeek.active).toBe(false);
  expect(test.layout().visibleProjectPanels?.kinds).toEqual([]);
  expect(test.request).not.toHaveBeenCalled();
});

it.each(["manual", "automatic"] as const)("reveals only open cards when hovering a closed toggle in a %s floating group", (mode) => {
  const test = mount(false, { pinned: mode !== "manual", narrow: mode === "automatic" });
  act(() => test.layout().setPanelStack("project", { open: ["files", "processes"], shares: {} }));
  act(() => test.layout().stableHoverPanelToggle("terminal", true));
  expect(test.layout().panes.asidePeek.active).toBe(true);
  expect(test.layout().openPanels).toEqual(["files", "processes"]);
  expect(test.layout().visibleProjectPanels?.kinds).toEqual(["files", "processes"]);
  expect(test.request).not.toHaveBeenCalled();
  act(() => test.layout().panes.asidePeek.hide());
  act(() => test.layout().stableHoverAside(true));
  expect(test.layout().panes.asidePeek.active).toBe(true);
  expect(test.layout().visibleProjectPanels?.kinds).toEqual(["files", "processes"]);
});

it("keeps an empty automatically floating group hidden on repeated group presses", () => {
  const test = mount(false, { narrow: true });
  act(() => test.layout().setPanelStack("project", { open: [], shares: {} }));
  for (let press = 0; press < 2; press += 1) {
    act(() => test.layout().toggleAsideDocked());
    expect(test.layout().panes.asidePeek.active).toBe(false);
    expect(test.layout().visibleProjectPanels?.kinds).toEqual([]);
    expect(test.layout().asidePinned).toBe(true);
  }
});

it("keeps an empty group hidden when switching to manual floating", () => {
  const test = mount(false);
  act(() => test.layout().setPanelStack("project", { open: [], shares: {} }));
  act(() => test.layout().toggleAsideDocked());
  expect(test.layout().asideOverlay).toBe(true);
  expect(test.layout().panes.asidePeek.active).toBe(false);
  act(() => test.layout().stableHoverAside(true));
  expect(test.layout().panes.asidePeek.active).toBe(false);
});

it.each(["manual", "automatic"] as const)("opens on a click and does not reveal a preview after closing the last %s floating card", (mode) => {
  const test = mount(false, { pinned: mode !== "manual", narrow: mode === "automatic" });
  act(() => test.layout().setPanelStack("project", { open: [], shares: {} }));
  act(() => test.layout().togglePanel("files"));
  expect(test.layout().panes.asidePeek.active).toBe(true);
  expect(test.layout().visibleProjectPanels?.kinds).toEqual(["files"]);
  act(() => test.layout().togglePanel("files"));
  expect(test.layout().panes.asidePeek.active).toBe(false);
  expect(test.layout().openPanels).toEqual([]);
  act(() => test.layout().stableHoverPanelToggle("terminal", true));
  act(() => test.layout().stableHoverAside(true));
  expect(test.layout().panes.asidePeek.active).toBe(false);
  expect(test.layout().visibleProjectPanels?.kinds).toEqual([]);
});

it("opens a docked panel by clicking its toggle after hover left it closed", () => {
  const test = mount(false);
  act(() => test.layout().setPanelStack("project", { open: [], shares: {} }));
  act(() => test.layout().stableHoverPanelToggle("files", true));
  expect(test.layout().openPanels).toEqual([]);
  act(() => test.layout().togglePanel("files"));
  expect(test.layout().asideDocked).toBe(true);
  expect(test.layout().visibleProjectPanels?.kinds).toEqual(["files"]);
});

it("does not reveal a floating group on hover without a hover-capable input", () => {
  const test = mount(false, { pinned: false, noHover: true });
  act(() => test.layout().stableHoverAside(true));
  act(() => test.layout().stableHoverPanelToggle("terminal", true));
  expect(test.layout().panes.asidePeek.active).toBe(false);
  expect(test.layout().openPanels).toEqual(["terminal"]);
  act(() => test.layout().togglePanel("terminal"));
  expect(test.layout().panes.asidePeek.active).toBe(true);
  expect(test.layout().visibleProjectPanels?.kinds).toEqual(["terminal"]);
});

it("keeps mobile panels controlled by clicks rather than hover", () => {
  const test = mount(false, { floats: true });
  act(() => test.layout().floating.close());
  act(() => test.layout().stableHoverAside(true));
  act(() => test.layout().stableHoverPanelToggle("files", true));
  expect(test.layout().panes.asidePeek.active).toBe(false);
  expect(test.layout().floating.kind).toBeUndefined();
  act(() => test.layout().togglePanel("files"));
  expect(test.layout().floating.kind).toBe("files");
  expect(test.layout().panelStacks.project.open).toEqual(["terminal"]);
});

it("does not carry a revealed owner's card into another owner's empty stack", () => {
  const test = mount(false, { pinned: false });
  act(() => {
    test.layout().setPanelStack("project", { open: [], shares: {} });
    test.layout().setPanelStack("report", { open: ["processes"], shares: {} });
  });
  test.renderReport();
  act(() => test.layout().stableHoverAside(true));
  expect(test.layout().panes.asidePeek.active).toBe(true);
  expect(test.layout().visibleProjectPanels).toBeUndefined();
  test.render();
  expect(test.layout().peekKind).toBeUndefined();
  expect(test.layout().panes.asidePeek.active).toBe(false);
  expect(test.layout().visibleProjectPanels?.kinds).toEqual([]);
});

it("does not retain a hovered card when widening restores a docked maximized panel", () => {
  const test = mount(false, { narrow: true });
  act(() => test.layout().setPanelStack("project", { open: ["terminal"], shares: {}, maximized: "terminal" }));
  act(() => test.layout().stableHoverPanelToggle("terminal", true));
  expect(test.layout().asideOverlay).toBe(true);
  expect(test.layout().panes.asidePeek.active).toBe(true);
  expect(test.layout().peekKind).toBe("terminal");
  viewport.narrow = false;
  test.render();
  expect(test.layout().asideOverlay).toBe(false);
  expect(test.layout().covered).toBe(true);
  expect(test.layout().columnShown).toBe(false);
  expect(test.layout().peekKind).toBeUndefined();
  expect(test.layout().panes.asidePeek.active).toBe(false);
});
