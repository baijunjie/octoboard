// @vitest-environment jsdom
import { format, messageText } from "../../i18n/catalog";
import { act, useEffect, useImperativeHandle } from "react";
import { createRoot } from "react-dom/client";
import { getInteractionModality } from "react-aria/private/interactions/useFocusVisible";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";

import { partSelector } from "../../primitives";
import { setGitModeWorktree } from "../../project-browser/gitModeWorktree";
import { CodedError } from "../../errors/codedError";
import { errorAlerts } from "../../components/alerts/errorAlerts";
import { presence, stubListMotion } from "../../components/motion/listMotionTestSupport";
import { tap, press as pressMark } from "../../components/hint/tooltipTestSupport";
import { framesAsTimers, settleFrames, trackMountRefocus, withModality } from "../../components/dialog/dialogTestSupport";
import { isolate } from "../../i18n/isolate";
import { currentLanguage, setLanguage } from "../../i18n/language";
import { PanelFrameProvider, type PanelFrame } from "../../components/panel/PanelHeader";
import { PlatformProvider } from "../../platform/react";
import type { Event, ClientRequestBody, ShellTerminal } from "../../protocol";
import { applyDaemonEvent, createStateStore, DaemonProvider, seedShellTerminal } from "../../store";
import { FAKE_FRAME_MS, fakeTimers } from "../../test/clock";
import { stubTerminalLayout } from "./shellTerminalGridTestSupport";
import { testDaemon } from "../../test/testDaemon";
import { ShellTerminalPanel } from "./ShellTerminalPanel";
import type { ShellTerminalScope } from "./shellTerminalScope";
import { activePreference, setActiveShellTerminal, startShellTerminal, takeShellTerminalFocus } from "./shellTerminals";
import { BROWSER_HOST } from "../../test/hosts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const focused = vi.hoisted(() => [] as string[]);
const mountedViews = vi.hoisted(() => [] as string[]);
// Whether a view's `focus()` also moves the page's focus into it, as the real view's does; off, it only records the call.
const viewsTakeFocus = vi.hoisted(() => ({ on: false }));
// `focus` as the page had it before react-aria patched it: the patched one counts as an input event before the focus,
// which a focus the browser itself moves (the `mousedown` default on a tab) does not.
const nativeFocus = vi.hoisted(() => HTMLElement.prototype.focus);

// The view stands in for the terminal itself, which needs a real browser: it says which terminal
// it is and whether its tab is the one shown, and records the focus it is given and each mount, where
// the real view attaches to its terminal.
vi.mock("./ShellTerminalView", () => ({
  ShellTerminalView: ({ terminal, shown, ref }: { terminal: ShellTerminal; shown: boolean; ref?: React.Ref<{ focus: () => void }> }) => {
    useEffect(() => void mountedViews.push(terminal.id), []);
    useImperativeHandle(ref, () => ({
      focus: () => {
        focused.push(terminal.id);
        if (viewsTakeFocus.on) document.getElementById(`shell-terminal-${terminal.id}`)?.focus();
      },
    }), [terminal.id]);
    return <div id={`shell-terminal-${terminal.id}`} tabIndex={-1} data-view={terminal.id} data-shown={String(shown)} />;
  },
}));

const PROJECT: ShellTerminalScope = { kind: "project", project: "p" };
const WORKSPACE: ShellTerminalScope = { kind: "workspace", workspace: "c" };
const shell = (id: string, created: number, extra: Partial<ShellTerminal> = {}): ShellTerminal => ({
  id, project_id: "p", worktree: null, cwd: "/p", title: `shell ${id}`, renamed: false, state: "running", busy: false, created_at: created, ...extra,
});

let cleanup: (() => void) | undefined;
// A touch press also persists in lastInput's record; script clicks do not replace it. Start each test with the
// desktop input these focus-ring assertions exercise, independently of a preceding test's touch interaction.
beforeEach(() => pointerModality());
afterEach(() => {
  cleanup?.();
  cleanup = undefined;
  focused.length = 0;
  mountedViews.length = 0;
  viewsTakeFocus.on = false;
  activePreference.set({});
  localStorage.clear();
  setGitModeWorktree("p", undefined);
  while (errorAlerts.getSnapshot().length) errorAlerts.acknowledge();
});

// `eventFirst`: the broadcast of the new record arrives before the reply that names it; otherwise
// it arrives after, as `lateEvent` releases it. The broadcast carries a newer title than the reply
// does, as one that came after a rename would.
function mount(terminals: ShellTerminal[], { holdCreate, eventFirst = true, frame, scope = PROJECT }: { holdCreate?: Promise<void>; eventFirst?: boolean; frame?: PanelFrame; scope?: ShellTerminalScope } = {}) {
  // What a terminal started in the scope is: a workspace's has no project.
  const owned: Partial<ShellTerminal> = scope.kind === "workspace" ? { project_id: null, workspace_id: scope.workspace } : {};
  const store = createStateStore({ shellTerminals: new Map(terminals.map((terminal) => [terminal.id, terminal])) });
  const broadcast = () => applyDaemonEvent(store, { type: "shell_terminal_upserted", shell_terminal: shell("new", 99, { ...owned, title: "newer" }) });
  const request = vi.fn(async (body: ClientRequestBody): Promise<Event> => {
    if (body.type === "create_shell_terminal") {
      await holdCreate;
      if (eventFirst) broadcast();
      return { type: "shell_terminal_created", id: null, shell_terminal: shell("new", 99, owned) };
    }
    return { type: "ack", id: null } as Event;
  });
  const daemon = testDaemon({ store, request, showNotice: vi.fn() });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  act(() =>
    root.render(
      <PlatformProvider value={{ kind: "browser", host: BROWSER_HOST }}>
        <DaemonProvider value={daemon}>
          <PanelFrameProvider value={frame}>
            <ShellTerminalPanel scope={scope} switching={false} />
          </PanelFrameProvider>
        </DaemonProvider>
      </PlatformProvider>,
    ),
  );
  cleanup = () => {
    act(() => root.unmount());
    container.remove();
  };
  const tabs = () => Array.from(container.querySelectorAll<HTMLElement>("[role=tab]"));
  return {
    container,
    daemon,
    request,
    store,
    tabs,
    heading: () => container.querySelector("h2")!.parentElement!.textContent,
    lateEvent: broadcast,
    shown: () => container.querySelector("[data-shown=true]")?.getAttribute("data-view"),
  };
}

it("keeps the New terminal button and its focus when another client adds or removes the last terminal", () => {
  const panel = mount([]);
  const button = panel.container.querySelector<HTMLButtonElement>('button[aria-label="New terminal"]')!;
  act(() => button.focus());
  for (const terminals of [[shell("remote", 1)], []]) {
    act(() => panel.store.setState({ shellTerminals: new Map(terminals.map((terminal) => [terminal.id, terminal])) }));
    expect(panel.container.querySelector('button[aria-label="New terminal"]')).toBe(button);
    expect(document.activeElement).toBe(button);
    expect(button.hasAttribute("data-region-landing")).toBe(terminals.length === 0);
  }
});

it("counts open project tabs including exited shells until each tab is removed, hiding zero", () => {
  const panel = mount([shell("a", 1, { state: "exited" }), shell("b", 2), shell("other", 3, { project_id: "other" }), shell("home", 4, { project_id: null, workspace_id: "c" })]);
  expect(panel.heading()).toBe("Terminal2");
  remove(panel, "b");
  expect(panel.heading()).toBe("Terminal1");
  remove(panel, "a");
  expect(panel.heading()).toBe("Terminal");
});

it("lists the project's terminals oldest first, shows the newest, and names the box of terminals as that tab's panel", () => {
  const panel = mount([shell("b", 2), shell("a", 1, { state: "exited" }), { ...shell("x", 3), project_id: "other" }]);
  expect(panel.tabs().map((tab) => tab.textContent)).toEqual([`${isolate("shell a")} (exited)`, "shell b"]);
  expect(panel.container.querySelectorAll("[data-view]")).toHaveLength(2);
  expect(panel.shown()).toBe("b");
  const tabpanel = panel.container.querySelector("[role=tabpanel]")!;
  const selected = panel.tabs().find((tab) => tab.getAttribute("aria-selected") === "true")!;
  expect(tabpanel.getAttribute("aria-labelledby")).toBe(selected.id);
  expect(tabpanel.id).toBe(selected.getAttribute("aria-controls"));
});

it("mounts one view per terminal, so each terminal has one emulator and one connection", () => {
  mount([shell("a", 1), shell("b", 2)]);
  expect([...mountedViews].sort()).toEqual(["a", "b"]);
});

it("holds a workspace's terminals alone, started with the workspace and no place, and says the shell runs in the home folder", async () => {
  const workspaceShell = (id: string, created: number) => shell(id, created, { project_id: null, workspace_id: "c", cwd: "/home/user" });
  const panel = mount([workspaceShell("c1", 1), shell("p1", 2), shell("other-workspace", 3, { project_id: null, workspace_id: "other" })], { scope: WORKSPACE });
  expect(panel.tabs().map((tab) => tab.textContent)).toEqual(["shell c1"]);
  expect(panel.heading()).toBe("Terminal1");
  expect(panel.shown()).toBe("c1");
  setGitModeWorktree("c", "w-side");
  await act(async () => {
    panel.container.querySelector<HTMLButtonElement>('button[aria-label="New terminal"]')!.click();
  });
  expect(panel.request).toHaveBeenCalledWith({ type: "create_shell_terminal", workspace: "c" });
  expect(panel.shown()).toBe("new");
  expect(panel.tabs().map((tab) => tab.textContent)).toEqual(["shell c1", "newer"]);
  expect(panel.heading()).toBe("Terminal2");
});

it("shows a workspace's empty state with the home folder line, and a project's with its own", () => {
  const workspacePanel = mount([shell("p1", 1)], { scope: WORKSPACE });
  expect(workspacePanel.container.textContent).toContain(format("en", "shellTerminal.none"));
  expect(workspacePanel.container.textContent).toContain(messageText("en", "shellTerminal.none.description.workspace"));
  cleanup?.();
  const projectPanel = mount([]);
  expect(projectPanel.container.textContent).toContain(messageText("en", "shellTerminal.none.description"));
});

it("starts a terminal in the worktree the Git mode shows, and shows it once the daemon has it", async () => {
  const panel = mount([shell("a", 1)]);
  setGitModeWorktree("p", "w-side");
  await act(async () => panel.container.querySelector<HTMLButtonElement>("button[aria-label='New terminal']")!.click());
  expect(panel.request).toHaveBeenCalledWith({ type: "create_shell_terminal", project: "p", worktree: "w-side" });
  expect(panel.shown()).toBe("new");
});

it("closes an idle tab at once and asks before closing one that is running something", async () => {
  const panel = mount([shell("a", 1), shell("b", 2, { busy: true })]);
  const [idle, busy] = panel.tabs();
  await act(async () => idle.querySelector<HTMLElement>("span[aria-hidden=true]")!.click());
  expect(panel.request).toHaveBeenCalledWith({ type: "close_shell_terminal", shell_terminal: "a" });
  panel.request.mockClear();
  await act(async () => busy.querySelector<HTMLElement>("span[aria-hidden=true]")!.click());
  expect(panel.request).not.toHaveBeenCalled();
  expect(document.querySelector("[role=alertdialog], [role=dialog]")).not.toBeNull();
});

it("offers to start a terminal while the project has none", () => {
  const panel = mount([]);
  expect(panel.container.textContent).toContain(format("en", "shellTerminal.none"));
  expect(panel.container.querySelector("[role=tabpanel]")).toBeNull();
});

it("keeps a closed tab shown until the daemon has ended it, then shows the tab after it", async () => {
  const panel = mount([shell("a", 1), shell("b", 2), shell("c", 3)]);
  await act(async () => panel.tabs()[1].click());
  expect(panel.shown()).toBe("b");
  await act(async () => panel.tabs()[1].querySelector<HTMLElement>("span[aria-hidden=true]")!.click());
  expect(panel.shown()).toBe("b");
  act(() => panel.store.setState((state) => {
    const shellTerminals = new Map(state.shellTerminals);
    shellTerminals.delete("b");
    return { shellTerminals };
  }));
  expect(panel.shown()).toBe("c");
});

it("shows a start in flight instead of the empty state, which would offer a second one", async () => {
  let release!: () => void;
  const panel = mount([], { holdCreate: new Promise<void>((resolve) => (release = resolve)) });
  let started!: Promise<string | undefined>;
  act(() => {
    started = startShellTerminal(panel.daemon, PROJECT, { ifNone: true });
  });
  expect(panel.container.textContent).toContain(format("en", "shellTerminal.starting"));
  expect(panel.container.querySelector(partSelector.spinner)).not.toBeNull();
  expect(panel.container.textContent).not.toContain(format("en", "shellTerminal.none"));
  await act(async () => {
    release();
    await started;
  });
  expect(panel.container.textContent).not.toContain(format("en", "shellTerminal.starting"));
  expect(panel.shown()).toBe("new");
});

it("shows a workspace's start in flight on that workspace's panel only, not on one for a project's start", async () => {
  let release!: () => void;
  const panel = mount([], { scope: WORKSPACE, holdCreate: new Promise<void>((resolve) => (release = resolve)) });
  let projectStart!: Promise<string | undefined>;
  act(() => {
    projectStart = startShellTerminal(panel.daemon, PROJECT);
  });
  expect(panel.container.textContent).toContain(format("en", "shellTerminal.none"));
  expect(panel.container.textContent).not.toContain(format("en", "shellTerminal.starting"));
  let workspaceStart!: Promise<string | undefined>;
  act(() => {
    workspaceStart = startShellTerminal(panel.daemon, WORKSPACE, { ifNone: true });
  });
  expect(panel.container.textContent).toContain(format("en", "shellTerminal.starting"));
  expect(panel.container.textContent).not.toContain(format("en", "shellTerminal.none"));
  await act(async () => {
    release();
    await Promise.all([projectStart, workspaceStart]);
  });
  expect(panel.container.textContent).not.toContain(format("en", "shellTerminal.starting"));
});

it.each([true, false])("ends the pending start only with the new record held, with the broadcast first: %s", async (eventFirst) => {
  const panel = mount([], { eventFirst });
  await act(async () => {
    await startShellTerminal(panel.daemon, PROJECT, { ifNone: true });
  });
  // Whichever came first, the panel never shows the empty state between the reply and the record.
  expect(panel.container.textContent).not.toContain(format("en", "shellTerminal.none"));
  expect(panel.shown()).toBe("new");
  act(() => panel.lateEvent());
  expect(panel.tabs().map((tab) => tab.textContent)).toEqual(["newer"]);
  expect(panel.shown()).toBe("new");
});

it.each([true, false])("focuses the terminal a start from the panel made with the broadcast first: %s", async (eventFirst) => {
  const panel = mount([shell("a", 1)], { eventFirst });
  await act(async () => panel.container.querySelector<HTMLButtonElement>("button[aria-label='New terminal']")!.click());
  act(() => panel.lateEvent());
  await vi.waitFor(() => expect(focused).toEqual(["new"]));
});

it("takes a focus request once its terminal is shown, so none is left to act on a later choice of that tab", async () => {
  const panel = mount([shell("a", 1)]);
  await act(async () => {
    await startShellTerminal(panel.daemon, PROJECT, { focus: true });
  });
  await vi.waitFor(() => expect(focused).toEqual(["new"]));
  expect(takeShellTerminalFocus("new")).toBe(false);
});

it("starts a terminal in the place given, and focuses it once shown when asked from outside the panel", async () => {
  const panel = mount([shell("a", 1)]);
  await act(async () => {
    await startShellTerminal(panel.daemon, PROJECT, { place: { worktree: "w", path: "src/ui" }, focus: true });
  });
  expect(panel.request).toHaveBeenCalledWith({ type: "create_shell_terminal", project: "p", worktree: "w", path: "src/ui" });
  expect(panel.shown()).toBe("new");
  await vi.waitFor(() => expect(focused).toEqual(["new"]));
});

it("starts a terminal at the grid the panel's body holds", async () => {
  stubTerminalLayout({ width: 800, height: 400, cell: { width: 7, height: 14.5 } });
  const panel = mount([shell("a", 1)]);
  await act(async () => panel.container.querySelector<HTMLButtonElement>("button[aria-label='New terminal']")!.click());
  expect(panel.request).toHaveBeenCalledWith({ type: "create_shell_terminal", project: "p", cols: 111, rows: 26 });
});

it("starts a terminal in the project's own directory for an empty place, not in the Git mode's worktree", async () => {
  const panel = mount([shell("a", 1)]);
  await act(async () => {
    await startShellTerminal(panel.daemon, PROJECT, { place: {} });
  });
  expect(panel.request).toHaveBeenCalledWith({ type: "create_shell_terminal", project: "p" });
});

it("words a refused start in a folder as that folder being gone, and a refused start elsewhere by its own code", async () => {
  const gone = new CodedError("not a folder", "path_not_a_directory", { path: "/w/src" });
  const daemon = testDaemon({ request: vi.fn(async () => { throw gone; }) });
  await startShellTerminal(daemon, PROJECT, { place: { path: "src" } });
  // The same failure without the folder's remedy is a second alert rather than a copy of the first.
  await startShellTerminal(daemon, PROJECT, { place: {} });
  expect(errorAlerts.getSnapshot().map((alert) => alert.recovery)).toEqual(["hostPathGone", undefined]);
});

it("starts no second terminal from the header while the first, with none yet, is being started", async () => {
  let release!: () => void;
  const panel = mount([], { holdCreate: new Promise<void>((resolve) => (release = resolve)) });
  const create = () => panel.request.mock.calls.filter(([body]) => body.type === "create_shell_terminal");
  act(() => panel.container.querySelector<HTMLButtonElement>("button[aria-label='New terminal']")!.click());
  expect(panel.container.textContent).toContain(format("en", "shellTerminal.starting"));
  await act(async () => panel.container.querySelector<HTMLButtonElement>("button[aria-label='New terminal']")!.click());
  expect(create()).toHaveLength(1);
  await act(async () => release());
  expect(panel.shown()).toBe("new");
  // The press that found a start in flight waits for it too, and focuses what it made.
  await vi.waitFor(() => expect(focused).toEqual(["new", "new"]));
});

it("keeps one status region mounted for the starting state and hides the visible copy", async () => {
  let release!: () => void;
  const panel = mount([], { holdCreate: new Promise<void>((resolve) => (release = resolve)) });
  const region = panel.container.querySelector<HTMLElement>("[role=status].sr-only")!;
  expect(region.textContent).toBe("");
  act(() => void startShellTerminal(panel.daemon, PROJECT, { ifNone: true }));
  expect(panel.container.querySelector("[role=status].sr-only")).toBe(region);
  await vi.waitFor(() => expect(region.textContent).toBe(messageText("en", "shellTerminal.starting")));
  expect(Array.from(panel.container.querySelectorAll("[aria-hidden=true]")).some((el) => el.textContent?.includes("Starting terminal"))).toBe(true);
  await act(async () => release());
});

it("hands focus from the empty state's button to the header's before the start begins", async () => {
  let release!: () => void;
  const panel = mount([], { holdCreate: new Promise<void>((resolve) => (release = resolve)) });
  const empty = Array.from(panel.container.querySelectorAll<HTMLButtonElement>("button")).find((button) => !button.hasAttribute("aria-label") && button.textContent?.includes("New terminal"))!;
  act(() => empty.focus());
  act(() => empty.click());
  expect(document.activeElement).toBe(panel.container.querySelector("button[aria-label='New terminal']"));
  await act(async () => release());
});

it("keeps a record the broadcast brought when the reply names the same terminal", () => {
  const store = createStateStore({});
  applyDaemonEvent(store, { type: "shell_terminal_upserted", shell_terminal: shell("x", 1, { title: "newer" }) });
  seedShellTerminal(store, shell("x", 1, { title: "older" }));
  expect(store.getState().shellTerminals.get("x")?.title).toBe("newer");
});

it("joins the earlier start still pending when the later one has already settled", async () => {
  fakeTimers();
  const store = createStateStore({});
  const holds: Array<(reply: Event) => void> = [];
  const request = vi.fn((body: ClientRequestBody) => new Promise<Event>((resolve) => {
    if (body.type === "create_shell_terminal") holds.push(resolve);
  }));
  const daemon = testDaemon({ store, request });
  const created = (id: string) => ({ type: "shell_terminal_created", id: null, shell_terminal: shell(id, 1) }) as Event;
  const first = startShellTerminal(daemon, PROJECT);
  const second = startShellTerminal(daemon, PROJECT);
  // A start measures where its terminal will be shown before it asks the daemon, and with no panel for the project
  // gives it two frames to appear, so the requests come after them.
  await vi.advanceTimersByTimeAsync(2 * FAKE_FRAME_MS);
  expect(holds).toHaveLength(2);
  holds[1]!(created("second"));
  expect(await second).toBe("second");
  const joined = startShellTerminal(daemon, PROJECT, { ifNone: true });
  expect(request).toHaveBeenCalledTimes(2);
  holds[0]!(created("first"));
  expect(await joined).toBe("first");
  expect(await first).toBe("first");
});

it("moves its tabs with the collection motion: none as it opens, a tab arriving enters, and one gone leaves only an inert copy", async () => {
  const motion = stubListMotion();
  const panel = mount([shell("a", 1), shell("b", 2)]);
  expect(motion.played()).toEqual([]);
  act(() => applyDaemonEvent(panel.store, { type: "shell_terminal_upserted", shell_terminal: shell("c", 3) }));
  const arrived = panel.tabs().find((tab) => tab.textContent === "shell c")!;
  expect(motion.played().map(({ element, frames }) => [element, presence(frames)])).toEqual([[arrived, "enter"]]);
  motion.clear();
  await act(async () => panel.tabs()[1].click());
  act(() => panel.container.querySelector<HTMLElement>("[data-view=b]")!.focus());
  focused.length = 0;
  act(() => applyDaemonEvent(panel.store, { type: "shell_terminal_deleted", shell_terminal: "b" }));
  expect(motion.played().map(({ frames }) => presence(frames))).toEqual(["exit"]);
  const copy = panel.container.querySelector<HTMLElement>("[data-list-motion-exit]")!;
  expect(copy.getAttribute("aria-hidden")).toBe("true");
  expect(copy.hasAttribute("inert")).toBe(true);
  expect(copy.querySelector("[id]")).toBeNull();
  // The strip names only the tabs that are left, and the terminal shown in place of the closed one takes focus.
  expect(panel.tabs().filter((tab) => !copy.contains(tab)).map((tab) => tab.textContent)).toEqual(["shell a", "shell c"]);
  expect(panel.shown()).toBe("c");
  await vi.waitFor(() => expect(focused).toContain("c"));
  expect(new Set(focused)).toEqual(new Set(["c"]));
});

it("drops a closed tab at once, with no copy, while reduced motion is asked for", () => {
  const motion = stubListMotion();
  const panel = mount([shell("a", 1), shell("b", 2)]);
  motion.reduce();
  act(() => applyDaemonEvent(panel.store, { type: "shell_terminal_deleted", shell_terminal: "a" }));
  act(() => applyDaemonEvent(panel.store, { type: "shell_terminal_upserted", shell_terminal: shell("c", 3) }));
  expect(motion.played()).toEqual([]);
  expect(panel.container.querySelector("[data-list-motion-exit]")).toBeNull();
});

const remove = (panel: ReturnType<typeof mount>, id: string) =>
  act(() => panel.store.setState((state) => ({ shellTerminals: new Map([...state.shellTerminals].filter(([key]) => key !== id)) })));

/** Puts the interaction in the pointer's modality, as a press just before the change under test leaves it. */
function pointerModality() {
  document.dispatchEvent(new PointerEvent("pointerdown", { pointerType: "mouse", bubbles: true }));
  withModality("pointer");
}

it.each([true, false])("focuses New terminal after the last tab goes with canMaximize=%s", async (canMaximize) => {
  const panel = mount([shell("a", 1)], {
    frame: { canMaximize, maximized: false, onToggleMaximized: vi.fn(), onClose: vi.fn() },
  });
  act(() => panel.tabs()[0].focus());
  remove(panel, "a");
  await vi.waitFor(() => expect(document.activeElement).toBe(panel.container.querySelector('button[aria-label="New terminal"]')));
});

it("hands focus on a tab that goes to the shown tab, without a focus ring after a mouse press, never to the departing copy", async () => {
  stubListMotion();
  const panel = mount([shell("a", 1), shell("b", 2), shell("c", 3)]);
  await act(async () => panel.tabs()[1].click());
  act(() => panel.tabs()[1].focus());
  pointerModality();
  remove(panel, "b");
  expect(panel.container.querySelector("[data-list-motion-exit]")).not.toBeNull();
  await vi.waitFor(() => expect(document.activeElement).toBe(panel.tabs().find((tab) => tab.textContent === "shell c")));
  expect(document.activeElement!.closest("[data-list-motion-exit]")).toBeNull();
  expect(getInteractionModality()).toBe("pointer");
});

it("hands focus to the shown tab, without a focus ring after a mouse press, when the tab goes with its context menu open", async () => {
  const panel = mount([shell("a", 1), shell("b", 2)]);
  act(() => panel.tabs()[0].dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 20, clientY: 30 })));
  await vi.waitFor(() => expect(document.activeElement?.closest("[role=menu]")).not.toBeNull());
  pointerModality();
  remove(panel, "a");
  await vi.waitFor(() => expect(document.activeElement).toBe(panel.tabs()[0]));
  expect(panel.tabs()[0].textContent).toBe("shell b");
  expect(document.querySelector("[role=menu]")).toBeNull();
  expect(getInteractionModality()).toBe("pointer");
});

it("hands focus to the New terminal button when the last tab goes while it holds focus", async () => {
  const panel = mount([shell("a", 1)]);
  act(() => panel.tabs()[0].focus());
  remove(panel, "a");
  await vi.waitFor(() => expect(document.activeElement).toBe(panel.container.querySelector("button[aria-label='New terminal']")));
});

it("leaves focus alone when a tab goes while the header's menu, not that tab's, holds it", async () => {
  framesAsTimers("pointer");
  const panel = mount([shell("a", 1), shell("b", 2)]);
  const header = panel.container.querySelector<HTMLElement>("button[aria-label^='Actions for terminal']:not([hidden])")!;
  act(() => header.focus());
  act(() => header.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
  await vi.waitFor(() => expect(document.activeElement?.closest("[role=menu]")).not.toBeNull());
  const menu = document.activeElement!.closest("[role=menu]")!;
  pointerModality();
  remove(panel, "a");
  await settleFrames();
  expect(document.activeElement?.closest("[role=menu]")).toBe(menu);
  expect(getInteractionModality()).toBe("pointer");
});

it("leaves focus where the user put it after the tab that held it has gone", async () => {
  framesAsTimers("pointer");
  const panel = mount([shell("a", 1), shell("b", 2)]);
  act(() => panel.tabs()[0].focus());
  const elsewhere = document.body.appendChild(document.createElement("button"));
  onTestFinished(() => elsewhere.remove());
  remove(panel, "a");
  act(() => elsewhere.focus());
  await settleFrames();
  expect(document.activeElement).toBe(elsewhere);
});

/** Has the daemon end a terminal as it answers its close, as it does for one already idle at the prompt. */
function closesAtOnce(panel: ReturnType<typeof mount>) {
  panel.request.mockImplementation(async (body: ClientRequestBody): Promise<Event> => {
    if (body.type === "close_shell_terminal") remove(panel, body.shell_terminal);
    return { type: "ack", id: null } as Event;
  });
}

/** Opens the context menu of `tab` and chooses Close terminal, which asks about a busy terminal first. */
async function closeFromContextMenu(tab: HTMLElement) {
  act(() => tab.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 20, clientY: 30 })));
  await vi.waitFor(() => expect(document.activeElement?.closest("[role=menu]")).not.toBeNull());
  const item = Array.from(document.querySelectorAll<HTMLElement>("[role=menuitem]")).find((each) => each.textContent === "Close terminal")!;
  await act(async () => item.click());
  await vi.waitFor(() => expect(document.querySelector("[role=alertdialog]")).not.toBeNull());
}

const dialogButton = (name: string) =>
  Array.from(document.querySelectorAll<HTMLButtonElement>("[role=alertdialog] button")).find((button) => button.textContent === name)!;

it("hands focus to the shown tab, without a focus ring after a mouse press, when a busy tab closed from its context menu goes on confirming", async () => {
  const panel = mount([shell("a", 1, { busy: true }), shell("b", 2)]);
  closesAtOnce(panel);
  await closeFromContextMenu(panel.tabs()[0]);
  act(() => dialogButton("Close terminal").focus());
  pointerModality();
  await act(async () => dialogButton("Close terminal").click());
  expect(panel.request).toHaveBeenCalledWith({ type: "close_shell_terminal", shell_terminal: "a" });
  await vi.waitFor(() => expect(document.activeElement).toBe(panel.tabs()[0]));
  expect(panel.tabs().map((tab) => tab.textContent)).toEqual(["shell b"]);
  expect(document.querySelector("[role=alertdialog]")).toBeNull();
  expect(getInteractionModality()).not.toBe("keyboard");
});

it("hands focus to the New terminal button when the last tab, busy, goes on confirming its close", async () => {
  const panel = mount([shell("a", 1, { busy: true })]);
  closesAtOnce(panel);
  await closeFromContextMenu(panel.tabs()[0]);
  act(() => dialogButton("Close terminal").focus());
  await act(async () => dialogButton("Close terminal").click());
  await vi.waitFor(() => expect(document.activeElement).toBe(panel.container.querySelector("button[aria-label='New terminal']")));
});

it("hands focus to the shown terminal when the shown tab, busy, closed from its close mark goes on confirming", async () => {
  const panel = mount([shell("a", 1), shell("b", 2, { busy: true })]);
  closesAtOnce(panel);
  act(() => panel.container.querySelector<HTMLElement>("[data-view=b]")!.focus());
  await act(async () => panel.tabs()[1].querySelector<HTMLElement>("span[aria-hidden=true]")!.click());
  await vi.waitFor(() => expect(document.querySelector("[role=alertdialog]")).not.toBeNull());
  focused.length = 0;
  act(() => dialogButton("Close terminal").focus());
  await act(async () => dialogButton("Close terminal").click());
  await vi.waitFor(() => expect(focused).toEqual(["a"]));
  expect(panel.shown()).toBe("a");
});

// Where focus goes back to after Cancel is the dialog's own return, which needs a browser (the gallery's
// shell-panel-tab-menu-focused); here only that the panel moves it nowhere itself.
it("hands nothing on when the close of a busy tab is declined", async () => {
  framesAsTimers("pointer");
  const panel = mount([shell("a", 1, { busy: true }), shell("b", 2)]);
  await closeFromContextMenu(panel.tabs()[0]);
  act(() => dialogButton("Cancel").focus());
  await act(async () => dialogButton("Cancel").click());
  await vi.waitFor(() => expect(document.querySelector("[role=alertdialog]")).toBeNull());
  await settleFrames();
  expect(document.activeElement).not.toBe(panel.tabs()[1]);
  // The click's own modality: no handoff asked for the focus ring.
  expect(getInteractionModality()).toBe("virtual");
  expect(panel.request).not.toHaveBeenCalledWith({ type: "close_shell_terminal", shell_terminal: "a" });
});

// jsdom runs no restore of focus as a dialog closes, so the test puts focus back where React Aria would: on the
// shown terminal that held it when the close mark was pressed.
it("leaves focus where the confirmation put it back, with no ring, when the daemon refuses a busy tab's close", async () => {
  framesAsTimers("pointer");
  const panel = mount([shell("a", 1, { busy: true }), shell("b", 2)]);
  panel.request.mockImplementation(async (body: ClientRequestBody): Promise<Event> => {
    if (body.type === "close_shell_terminal") throw new Error("refused");
    return { type: "ack", id: null } as Event;
  });
  const view = panel.container.querySelector<HTMLElement>("[data-view=b]")!;
  act(() => view.focus());
  await act(async () => panel.tabs()[0].querySelector<HTMLElement>("span[aria-hidden=true]")!.click());
  await vi.waitFor(() => expect(document.querySelector("[role=alertdialog]")).not.toBeNull());
  act(() => dialogButton("Close terminal").focus());
  pointerModality();
  act(() => dialogButton("Close terminal").click());
  expect(document.querySelector("[role=alertdialog]")).toBeNull();
  act(() => view.focus());
  await settleFrames();
  expect(panel.request).toHaveBeenCalledWith({ type: "close_shell_terminal", shell_terminal: "a" });
  expect(document.activeElement).toBe(view);
  expect(getInteractionModality()).not.toBe("keyboard");
  expect(panel.tabs()).toHaveLength(2);
});

const RECOVERED = "Recovered terminal display";
const BODY = "The display was rebuilt after a connection interruption. Earlier output and parts of the screen may be missing.";
const marks = (panel: ReturnType<typeof mount>) => Array.from(panel.container.querySelectorAll<HTMLButtonElement>("button[data-status-mark]"));
const popover = () => document.querySelector('[role="dialog"]');
const setTerminals = (panel: ReturnType<typeof mount>, terminals: ShellTerminal[]) =>
  act(() => panel.store.setState({ shellTerminals: new Map(terminals.map((terminal) => [terminal.id, terminal])) }));

it("draws no note while the flag is false or absent", () => {
  expect(marks(mount([shell("a", 1), shell("b", 2, { screen_inexact: false })]))).toEqual([]);
});

it("draws one note, outside every tab, for the shown terminal alone, named for that terminal", () => {
  const panel = mount([shell("older", 1, { screen_inexact: true }), shell("newer", 2)]);
  // `newer` is shown, so `older`'s flag draws nothing.
  expect(marks(panel)).toEqual([]);
  setTerminals(panel, [shell("older", 1, { screen_inexact: true }), shell("newer", 2, { screen_inexact: true })]);
  const [mark, ...rest] = marks(panel);
  expect(rest).toEqual([]);
  expect(mark.getAttribute("aria-label")).toBe(`${RECOVERED} (${isolate("shell newer")})`);
  expect(mark.querySelector("svg.lucide-info")).not.toBeNull();
  expect(mark.closest("[role=tab]")).toBeNull();
  expect(panel.tabs().some((tab) => tab.querySelector("[data-status-mark]"))).toBe(false);
});

it("keeps the note while the flag stays true across a redraw of the record, and drops it when the flag goes", () => {
  const panel = mount([shell("a", 1, { screen_inexact: true })]);
  const mark = marks(panel)[0];
  setTerminals(panel, [shell("a", 1, { screen_inexact: true, busy: true, title: "renamed" })]);
  expect(marks(panel)).toHaveLength(1);
  expect(marks(panel)[0].getAttribute("aria-label")).toBe(`${RECOVERED} (${isolate("renamed")})`);
  expect(mark.isConnected).toBe(true);
  setTerminals(panel, [shell("a", 1, { screen_inexact: false })]);
  expect(marks(panel)).toEqual([]);
});

it("opens the explanation from the keyboard and from a touch", () => {
  const panel = mount([shell("a", 1, { screen_inexact: true })]);
  const mark = marks(panel)[0];
  act(() => mark.focus());
  tap(mark, "Enter");
  expect(popover()?.getAttribute("aria-label")).toBe(`${RECOVERED} (${isolate("shell a")})`);
  expect(popover()?.textContent).toBe(BODY);
  act(() => void popover()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  expect(popover()).toBeNull();
  pressMark(mark, "touch");
  expect(popover()?.textContent).toBe(BODY);
});

it("words the note in the interface language and places it by flow, not by a physical side, under right-to-left", () => {
  const before = currentLanguage();
  setLanguage("ar");
  onTestFinished(() => setLanguage(before));
  const panel = mount([shell("a", 1, { screen_inexact: true })]);
  const mark = marks(panel)[0];
  expect(mark.getAttribute("aria-label")).toContain(messageText("ar", "terminal.recovered.title"));
  const box = mark.parentElement!;
  expect(`${box.className} ${mark.className}`).not.toMatch(/(^|\s)(ml|mr|left|right|pl|pr)-/);
});

it("hands focus to the shown tab, without a focus ring after a mouse press, when the note goes while the mark holds focus", async () => {
  const panel = mount([shell("a", 1, { screen_inexact: true })]);
  act(() => marks(panel)[0].focus());
  pointerModality();
  setTerminals(panel, [shell("a", 1, { screen_inexact: false })]);
  expect(marks(panel)).toEqual([]);
  await vi.waitFor(() => expect(document.activeElement).toBe(panel.tabs()[0]));
  expect(getInteractionModality()).toBe("pointer");
});

it("leaves focus alone when the note goes while focus is elsewhere", () => {
  const panel = mount([shell("a", 1, { screen_inexact: true })]);
  const button = panel.container.querySelector<HTMLButtonElement>('button[aria-label="New terminal"]')!;
  act(() => button.focus());
  setTerminals(panel, [shell("a", 1, { screen_inexact: false })]);
  expect(document.activeElement).toBe(button);
});

it.each(["trigger", "explanation"] as const)("hands focus to the remaining tab when its own recovered mark replaces the closed terminal's focused %s", async (from) => {
  framesAsTimers();
  const remaining = shell("a", 1, { screen_inexact: true });
  const panel = mount([remaining, shell("b", 2, { screen_inexact: true })]);
  await act(async () => panel.tabs()[1].click());
  expect(panel.shown()).toBe("b");
  act(() => marks(panel)[0].focus());
  if (from === "explanation") {
    tap(marks(panel)[0], "Enter");
    const mountSettled = trackMountRefocus();
    await settleFrames();
    await mountSettled();
    act(() => (popover() as HTMLElement).focus());
  }
  setTerminals(panel, [remaining]);
  await settleFrames();
  expect(panel.shown()).toBe("a");
  expect(document.activeElement).toBe(panel.tabs()[0]);
  expect(marks(panel)[0].getAttribute("aria-label")).toBe(`${RECOVERED} (${isolate("shell a")})`);
  // The explanation was opened with a key, whose ring the handoff follows; the trigger was only pressed.
  if (from === "explanation") expect(getInteractionModality()).toBe("keyboard");
  else expect(getInteractionModality()).not.toBe("keyboard");
});

it("draws no mark or state for a terminal whose process cannot be reached, which stays a running tab among the others", () => {
  const panel = mount([shell("a", 1), shell("b", 2, { holder_link: "pending" })]);
  expect(panel.tabs().map((tab) => tab.textContent)).toEqual(["shell a", "shell b"]);
  expect(panel.container.querySelectorAll("[data-status-mark-id]")).toHaveLength(0);
  expect(panel.container.querySelectorAll("[data-view]")).toHaveLength(2);
});

/** The mouse going down on `tab` as a browser delivers it: `pointerdown` (which chooses the tab), then the `mousedown`
 * default that focuses the tab. The default is the page's own `focus`, which react-aria sees no input event before, as
 * it does of a focus the browser moves; a focus the app scripts goes through react-aria's patched one. Returns the
 * release (`pointerup`), which a press lasting longer than a frame makes after the frame the choice asked for. */
function mouseDown(tab: HTMLElement): () => void {
  const init = { bubbles: true, cancelable: true, button: 0, pointerId: 1, isPrimary: true, pointerType: "mouse", width: 20, height: 20 };
  act(() => void tab.dispatchEvent(new PointerEvent("pointerdown", init)));
  act(() => nativeFocus.call(tab));
  return () => act(() => void tab.dispatchEvent(new PointerEvent("pointerup", init)));
}

/** A quick press of `tab`: the mouse down and up with no frame between. */
const pressWithMouse = (tab: HTMLElement) => mouseDown(tab)();

/** Mounts the panel with `shown` the terminal it shows, and focus in that terminal's view. */
function mountFocusedIn(shown: string, terminals: ShellTerminal[]) {
  framesAsTimers("pointer");
  viewsTakeFocus.on = true;
  activePreference.set({ p: shown });
  const panel = mount(terminals);
  // The saved `focus` must be the page's own, or the press's native focus would count as an input event too.
  expect(HTMLElement.prototype.focus).not.toBe(nativeFocus);
  expect(panel.shown()).toBe(shown);
  act(() => panel.container.querySelector<HTMLElement>(`[data-view=${shown}]`)!.focus());
  focused.length = 0;
  pointerModality();
  return panel;
}

it("leaves the focus move for a tab pressed with the mouse to the next frame, and keeps the pointer's modality through it", async () => {
  const panel = mountFocusedIn("a", [shell("a", 1), shell("b", 2)]);

  const release = mouseDown(panel.tabs()[1]);

  expect(panel.shown()).toBe("b");
  // Focus moved into the new view inside the press's `pointerdown` would be taken away at once by the tab's own focus,
  // which react-aria then reads as a focus with no input behind it: the ring of a keyboard focus on what comes next.
  expect(focused).toEqual([]);
  expect(document.activeElement).toBe(panel.tabs()[1]);
  await settleFrames();
  expect(focused).toEqual(["b"]);
  expect(document.activeElement).toBe(document.getElementById("shell-terminal-b"));
  // Read before the release, whose `pointerup` would set the pointer's modality itself.
  expect(getInteractionModality()).toBe("pointer");
  release();
});

it("still hands focus to a terminal chosen from elsewhere while focus is in the one it replaces", () => {
  const panel = mountFocusedIn("a", [shell("a", 1), shell("b", 2)]);
  act(() => setActiveShellTerminal(PROJECT, "b"));
  expect(panel.shown()).toBe("b");
  expect(focused).toEqual(["b"]);
  expect(document.activeElement).toBe(document.getElementById("shell-terminal-b"));
});

it("does not let a mouse press of one tab stop the handoff for a terminal chosen from elsewhere afterwards", async () => {
  const panel = mountFocusedIn("a", [shell("a", 1), shell("b", 2), shell("c", 3)]);
  pressWithMouse(panel.tabs()[1]);
  await settleFrames();
  expect(panel.shown()).toBe("b");
  focused.length = 0;
  act(() => panel.container.querySelector<HTMLElement>("[data-view=b]")!.focus());
  act(() => setActiveShellTerminal(PROJECT, "c"));
  expect(panel.shown()).toBe("c");
  expect(focused).toEqual(["c"]);
});

it("hands focus to a terminal that arrives as the shown one while focus is in the one it replaces", () => {
  const panel = mountFocusedIn("a", [shell("a", 1)]);
  act(() => {
    applyDaemonEvent(panel.store, { type: "shell_terminal_upserted", shell_terminal: shell("c", 3) });
    setActiveShellTerminal(PROJECT, "c");
  });
  expect(panel.shown()).toBe("c");
  expect(focused).toEqual(["c"]);
});

it("focuses a pressed tab's view only at the next frame when a start had asked for it, and takes the request", async () => {
  const panel = mountFocusedIn("a", [shell("a", 1), shell("b", 2)]);
  panel.request.mockImplementation(async (body: ClientRequestBody): Promise<Event> =>
    body.type === "create_shell_terminal" ? { type: "shell_terminal_created", id: null, shell_terminal: shell("b", 2) } : ({ type: "ack", id: null } as Event));
  // Frames are held, to be run by the test: a press has the request still pending only in the instant between the
  // start's reply, which asks for b's focus and chooses b, and the render of that choice. The press is made as the choice
  // is announced, which is inside that instant.
  const frames: FrameRequestCallback[] = [];
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => frames.push(callback));
  let pressed = false;
  onTestFinished(activePreference.subscribe(() => {
    if (pressed || activePreference.get().p !== "b") return;
    pressed = true;
    pressWithMouse(panel.tabs()[1]);
  }));
  await act(async () => {
    await startShellTerminal(panel.daemon, PROJECT, { focus: true });
  });
  expect(pressed).toBe(true);
  expect(panel.shown()).toBe("b");
  expect(focused).toEqual([]);
  act(() => frames.forEach((callback) => callback(0)));
  expect(focused).toEqual(["b"]);
  expect(takeShellTerminalFocus("b")).toBe(false);
});

it("keeps focus in the strip when a tab is chosen with the arrow keys", async () => {
  framesAsTimers("keyboard");
  activePreference.set({ p: "a" });
  const panel = mount([shell("a", 1), shell("b", 2)]);
  act(() => panel.tabs()[0].focus());
  focused.length = 0;
  act(() => void panel.tabs()[0].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true })));
  await settleFrames();
  expect(panel.shown()).toBe("b");
  expect(document.activeElement).toBe(panel.tabs()[1]);
  expect(focused).toEqual([]);
});

/** A strip 300 pixels wide, its tabs 120 wide each, laid out by hand since jsdom lays nothing out: a tab sits at its
 * place in the row less where the strip is scrolled to. Returns the strip, the width it is given and the notice a
 * resize of it sends. */
function stubTabStrip() {
  const scrolls = new WeakMap<Element, number>();
  const strip = { width: 300 };
  vi.spyOn(Element.prototype, "scrollLeft", "get").mockImplementation(function (this: Element) {
    return scrolls.get(this) ?? 0;
  });
  vi.spyOn(Element.prototype, "scrollLeft", "set").mockImplementation(function (this: Element, value: number) {
    scrolls.set(this, value);
  });
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    if (this.matches(partSelector.tabScroller)) return new DOMRect(0, 0, strip.width, 40);
    if (!this.matches("[role=tab]")) return new DOMRect(0, 0, 0, 0);
    const place = Array.from(document.querySelectorAll("[role=tab]")).indexOf(this);
    const scroller = this.closest(partSelector.tabScroller)!;
    return new DOMRect(place * 120 - (scrolls.get(scroller) ?? 0), 0, 120, 30);
  });
  const observed: { notify: ResizeObserverCallback; targets: Element[] }[] = [];
  vi.stubGlobal("ResizeObserver", class {
    private readonly entry: (typeof observed)[number];
    constructor(notify: ResizeObserverCallback) {
      this.entry = { notify, targets: [] };
      observed.push(this.entry);
    }
    observe(target: Element): void { this.entry.targets.push(target); }
    unobserve(): void {}
    disconnect(): void { this.entry.targets.length = 0; }
  });
  onTestFinished(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
  return {
    strip,
    /** The strip changes size, as when the panel or its row changes width. */
    resize(scroller: Element, width: number) {
      strip.width = width;
      for (const { notify, targets } of observed) if (targets.includes(scroller)) act(() => notify([], undefined as never));
    },
    scrollTo(scroller: Element, left: number) {
      scrolls.set(scroller, left);
      act(() => void scroller.dispatchEvent(new Event("scroll")));
    },
    left: (scroller: Element) => scrolls.get(scroller) ?? 0,
  };
}

it("scrolls the shown tab into view in the strip as it arrives, and again whenever the strip resizes", () => {
  const layout = stubTabStrip();
  const panel = mount([shell("a", 1), shell("b", 2), shell("c", 3)]);
  const scroller = panel.container.querySelector(partSelector.tabScroller)!;
  // The third tab ends at 360 in a strip 300 wide.
  expect(layout.left(scroller)).toBe(60);
  layout.resize(scroller, 200);
  expect(layout.left(scroller)).toBe(160);
  // Wherever the strip was scrolled to meanwhile.
  layout.scrollTo(scroller, 0);
  layout.resize(scroller, 150);
  expect(layout.left(scroller)).toBe(210);
});

it("scrolls a tab that becomes the shown one into view, and follows it on a resize", () => {
  const layout = stubTabStrip();
  layout.strip.width = 200;
  const panel = mount([shell("a", 1), shell("b", 2), shell("c", 3)]);
  const scroller = panel.container.querySelector(partSelector.tabScroller)!;
  expect(layout.left(scroller)).toBe(160);
  layout.scrollTo(scroller, 0);
  act(() => setActiveShellTerminal(PROJECT, "b"));
  // The second tab spans 120 to 240 in a strip 200 wide.
  expect(layout.left(scroller)).toBe(40);
  layout.resize(scroller, 100);
  expect(layout.left(scroller)).toBe(120);
});
