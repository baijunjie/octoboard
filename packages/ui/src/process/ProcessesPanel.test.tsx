// @vitest-environment jsdom
import { act, useState } from "react";
import { getInteractionModality, setInteractionModality } from "react-aria/private/interactions/useFocusVisible";
import { expect, it, onTestFinished, vi } from "vitest";

import { partSelector } from "../primitives";
import { windowAttention } from "../components/announce/windowTestSupport";
import { AFTER_FOCUS_MOVE_DELAY_MS } from "../components/announce/StatusAnnouncer";
import { stickyScrollPaddingTop } from "../components/scroll/scrollFade";
import { CONTROL_TOOLTIP_DELAY_MS, enter, mountForTooltip, openTooltip } from "../components/hint/tooltipTestSupport";
import { CodedError } from "../errors/codedError";
import { errorAlerts } from "../components/alerts/errorAlerts";
import { consoleOf, projectOf, sessionOf } from "../fixtures/builders";
import type { PlatformAdapter } from "../platform";
import type { Event, ProcessTree, ClientRequestBody, Session } from "../protocol";
import { BROWSER_HOST } from "../test/hosts";
import { TestHost } from "../test/TestHost";
import { testDaemon } from "../test/testDaemon";
import { POLL_MS } from "./processPolling";
import { ProcessesPanel } from "./ProcessesPanel";
import { ProcessPanelProvider, useProcessPanel } from "./useProcessPanel";
import type { Project } from "../protocol";
import { fakeTimers } from "../test/clock";

type ProcessesScope = { session: Session } | { project: Project } | { console: Session };

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const console_ = consoleOf("c-1", "Main");
const project = projectOf("p-1", console_.id, "Search API");
const running = sessionOf("s-1", console_.id, project.id, "Fix search", "idle");
const second = sessionOf("s-2", console_.id, project.id, "Add filters", "working");
const NOW = Date.UTC(2026, 9, 28, 12, 0, 0);

const tree = (id: string, extra: Partial<ProcessTree> = {}): ProcessTree => ({
  id, session_id: running.id, command: "npm run dev", cwd: "/work/search", cwd_missing: false, kept: false, keepable: true,
  started_at: NOW - 5 * 60_000, process_count: 1, memory_bytes: 120_000_000, ports: [], ...extra,
});

/** Mounts the panel over a store holding `sessions`, with the daemon answering `request`. */
async function mount(scope: ProcessesScope, request: (body: ClientRequestBody) => Promise<Event>, sessions: Session[] = [running, second], platform?: PlatformAdapter) {
  fakeTimers({ now: NOW });
  const handler = vi.fn(request);
  const daemon = testDaemon({
    state: { sessions: new Map(sessions.map((s) => [s.id, s])), projects: new Map([[project.id, project]]) },
    request: handler,
    showNotice: vi.fn(),
  });
  let switchScope!: (scope: ProcessesScope) => void;
  function Panel() {
    const [view, setView] = useState(scope);
    switchScope = setView;
    const owner = "console" in view ? { kind: "report" as const, consoleSession: view.console.id } : { kind: "project" as const, project: "project" in view ? view.project.id : project.id };
    const data = useProcessPanel(owner, "session" in view ? view.session.id : undefined, "live");
    return <ProcessPanelProvider value={data}><section data-region="panel-processes" tabIndex={-1}><ProcessesPanel /></section></ProcessPanelProvider>;
  }
  mountForTooltip(<TestHost daemon={daemon} platform={platform}><Panel /></TestHost>);
  await act(async () => {});
  return { daemon, request: handler, switchScope };
}

const panel = () => document.querySelector('[data-region="panel-processes"]')!;
const rows = () => [...panel().querySelectorAll("li")];
const button = (label: string, row = rows()[0]) => [...row.querySelectorAll("button")].find((candidate) => candidate.textContent === label)!;
const confirmation = () => document.querySelector('[role="alertdialog"]')!;
const confirmStop = () => act(async () => confirmation().querySelector<HTMLButtonElement>('button[type="submit"]')!.click());
/** Confirms with the mouse: a press that leaves the interaction in the pointer's modality, which a script's `click()` does not. */
async function confirmWithPointer() {
  const submit = confirmation().querySelector<HTMLButtonElement>('button[type="submit"]')!;
  const before = getInteractionModality();
  onTestFinished(() => act(() => Reflect.apply(setInteractionModality, undefined, [before])));
  await act(async () => void document.dispatchEvent(new PointerEvent("pointerdown", { pointerType: "mouse", bubbles: true })));
  await act(async () => void submit.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 })));
}
const sent = (request: ReturnType<typeof vi.fn<(body: ClientRequestBody) => Promise<Event>>>, type: string) => request.mock.calls.map(([body]) => body).filter((body) => body.type === type);

it("lists a session's trees with their command, working directory, ports, memory, age and process count", async () => {
  await mount({ session: running }, async () => ({
    type: "processes_listed",
    id: null,
    trees: [tree("1:1", { ports: [3000, 5173], process_count: 3 }), tree("2:2", { command: "tail -f log", memory_bytes: 2_500_000 })],
  }));
  expect(rows()).toHaveLength(2);
  const text = rows()[0].textContent!.replace(/[\u2066-\u2069]/g, "");
  expect(text).toContain("npm run dev");
  expect(text).toContain("/work/search");
  expect(text).toContain("120 MB of memory · listening on ports 3000 and 5173 · started 5 minutes ago · 2 child processes");
  expect(rows()[1].textContent).toContain("2.5 MB of memory · started 5 minutes ago");
  expect(rows()[1].textContent).not.toContain("process");
  expect(panel().querySelector("h2")?.textContent).toBe("Processes");
});

it("links a tree's web ports from its card, but not from the confirmation of a stop", async () => {
  const open = vi.fn(async () => {});
  await mount(
    { session: running },
    async () => ({ type: "processes_listed", id: null, trees: [tree("1:1", { ports: [3000, 9229], http_ports: [3000] }), tree("2:2", { ports: [9229], http_ports: [] })] }),
    [running, second],
    { kind: "tauri", host: BROWSER_HOST, links: { open } },
  );
  const links = (scope: Element) => [...scope.querySelectorAll<HTMLAnchorElement>("a[data-external-link]")];
  expect(links(rows()[0]).map((anchor) => anchor.textContent)).toEqual(["localhost:3000"]);
  expect(links(rows()[1])).toEqual([]);
  await act(async () => links(rows()[0])[0].click());
  expect(open).toHaveBeenCalledExactlyOnceWith("http://localhost:3000/");

  await act(async () => button("Stop").click());
  expect(confirmation().textContent).toContain("npm run dev");
  expect(confirmation().textContent!.replace(/[\u2066-\u2069]/g, "")).toContain("listening on ports 3000 and 9229");
  expect(links(confirmation())).toEqual([]);
  expect(confirmation().textContent).not.toContain("localhost:3000");
});

it("words a command and a working directory that could not be read, and marks a deleted one", async () => {
  await mount({ session: running }, async () => ({
    type: "processes_listed",
    id: null,
    trees: [tree("1:1", { command: "", cwd: null }), tree("2:2", { cwd_missing: true })],
  }));
  expect(rows()[0].textContent).toContain("Unknown command");
  expect(rows()[0].textContent).toContain("Working directory unknown");
  expect(rows()[1].textContent).toContain("Directory deleted");
});

it("says there is nothing, not that it is loading, once the list comes back empty", async () => {
  await mount({ session: running }, async () => ({ type: "processes_listed", id: null, trees: [] }));
  expect(panel().textContent).toContain("No processes");
  expect(panel().textContent).toContain("Nothing the session started is still running.");
  expect(panel().textContent).not.toContain("Loading processes");
});

it("reads a session whose process has ended as having none, raising nothing", async () => {
  await mount({ session: running }, async () => { throw new CodedError("gone", "session_not_running", {}); });
  expect(panel().textContent).toContain("No processes");
  expect(errorAlerts.getSnapshot()).toHaveLength(0);
});

it("filters a project's trees through a labelled session selector and shows all trees when cleared", async () => {
  await mount({ project }, async () => ({
    type: "processes_listed",
    id: null,
    trees: [tree("1:1"), tree("2:2", { session_id: second.id, command: "vite" }), tree("3:3", { session_id: undefined, command: "node kept.js" })],
  }));
  expect(panel().querySelector('button[aria-haspopup="listbox"]')).toBeNull();
  act(() => panel().querySelector<HTMLButtonElement>('button[aria-label="Filter by session"]')!.click());
  const trigger = panel().querySelector<HTMLButtonElement>('button[aria-haspopup="listbox"]')!;
  const label = panel().querySelector<HTMLElement>(partSelector.fieldLabel)!;
  expect(document.activeElement).toBe(trigger);
  expect(trigger.textContent).toBe("All sessions");
  expect(label.textContent).toBe("Session");
  expect(trigger.getAttribute("aria-labelledby")?.split(" ")).toContain(label.id);
  expect(rows()).toHaveLength(3);
  const choose = (value: string) => act(() => {
    const native = panel().querySelector("select")!;
    native.value = value;
    native.dispatchEvent(new Event("change", { bubbles: true }));
  });
  choose(second.id);
  expect(trigger.textContent).toBe("Add filters");
  expect(rows().map((row) => row.textContent)).toEqual([expect.stringContaining("vite")]);
  expect(panel().querySelectorAll("h3")).toHaveLength(0);
  act(() => panel().querySelector<HTMLElement>(partSelector.selectClearButton)!.click());
  expect(trigger.textContent).toBe("All sessions");
  expect(rows()).toHaveLength(3);
  choose(second.id);
  expect(rows()).toHaveLength(1);
  act(() => { trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", bubbles: true })); });
  expect(trigger.textContent).toBe("All sessions");
  expect(rows()).toHaveLength(3);
});


it("hides an empty session filter on blur but keeps a selected session visible, including after clearing until focus leaves", async () => {
  await mount({ project }, async () => ({ type: "processes_listed", id: null, trees: [tree("1:1")] }));
  windowAttention();
  const toggle = () => panel().querySelector<HTMLButtonElement>("button[aria-expanded]")!;
  const trigger = () => panel().querySelector<HTMLButtonElement>('button[aria-haspopup="listbox"]');
  act(() => toggle().click());
  act(() => panel().querySelector<HTMLElement>('button[aria-label^="Keep "]')!.focus());
  await act(async () => vi.advanceTimersByTime(20));
  expect(trigger()).toBeNull();
  act(() => toggle().click());
  act(() => {
    const native = panel().querySelector("select")!;
    native.value = running.id;
    native.dispatchEvent(new Event("change", { bubbles: true }));
  });
  act(() => panel().querySelector<HTMLElement>('button[aria-label^="Keep "]')!.focus());
  await act(async () => vi.advanceTimersByTime(20));
  expect(trigger()?.textContent).toBe("Fix search");
  act(() => panel().querySelector<HTMLElement>(partSelector.selectClearButton)!.click());
  expect(trigger()?.textContent).toBe("All sessions");
  expect(document.activeElement).toBe(trigger());
  act(() => panel().querySelector<HTMLElement>('button[aria-label^="Keep "]')!.focus());
  await act(async () => vi.advanceTimersByTime(20));
  expect(trigger()).toBeNull();
});

it("closes and clears the session filter through its toggle and returns focus there", async () => {
  await mount({ session: running }, async () => ({ type: "processes_listed", id: null, trees: [tree("1:1"), tree("2:2", { session_id: second.id })] }));
  const trigger = panel().querySelector<HTMLButtonElement>('button[aria-haspopup="listbox"]')!;
  expect(trigger.textContent).toBe("Fix search");
  act(() => trigger.focus());
  act(() => panel().querySelector<HTMLButtonElement>('button[aria-label="Hide session filter"]')!.click());
  expect(panel().querySelector('button[aria-haspopup="listbox"]')).toBeNull();
  expect(rows()).toHaveLength(2);
  expect(document.activeElement).toBe(panel().querySelector('button[aria-label="Filter by session"]'));
});

it("keeps an empty session filter when the window loses focus", async () => {
  await mount({ project }, async () => ({ type: "processes_listed", id: null, trees: [] }));
  const attend = windowAttention();
  attend(false);
  act(() => panel().querySelector<HTMLButtonElement>('button[aria-label="Filter by session"]')!.click());
  const trigger = panel().querySelector<HTMLButtonElement>('button[aria-haspopup="listbox"]')!;
  act(() => trigger.blur());
  await act(async () => vi.advanceTimersByTime(20));
  expect(panel().querySelector('button[aria-haspopup="listbox"]')).toBe(trigger);
});

it("sets the panel's explanation and the Project processes note in one style", async () => {
  await mount({ project }, async () => ({ type: "processes_listed", id: null, trees: [tree("1:1"), tree("3:3", { session_id: undefined })] }));
  const notes = [...panel().querySelectorAll("p")].filter((p) => p.textContent === "Processes started by a session stop automatically when the session ends." || p.textContent?.startsWith("These processes belong to no session"));
  expect(notes).toHaveLength(2);
  expect(new Set(notes.map((note) => note.className)).size).toBe(1);
});

it("groups a project's trees under the sessions' titles and puts those no session owns under Project processes, kept or left behind", async () => {
  const { request } = await mount({ project }, async () => ({
    type: "processes_listed",
    id: null,
    trees: [
      tree("1:1"),
      tree("2:2", { session_id: second.id, command: "vite" }),
      tree("3:3", { session_id: undefined, kept: true, command: "node kept.js" }),
      tree("4:4", { session_id: undefined, command: "node old.js", cwd_missing: true }),
    ],
  }));
  expect(sent(request, "list_processes")).toEqual([{ type: "list_processes", project_id: project.id }]);
  const headings = [...panel().querySelectorAll("h3")].map((heading) => heading.textContent);
  expect(headings).toEqual(["Session processes", "Project processes"]);
  expect([...panel().querySelectorAll("h4")].map((heading) => heading.textContent)).toEqual(["Fix search", "Add filters"]);
  expect(panel().textContent).toContain("These processes belong to no session. They are never stopped automatically; only you can stop them.");
  const group = [...panel().querySelectorAll("section")].find((section) => section.querySelector(":scope > [data-sticky-heading] > h3")?.textContent === "Project processes")!;
  expect([...group.querySelectorAll("li")].map((row) => row.textContent)).toEqual([expect.stringContaining("node kept.js"), expect.stringMatching(/node old\.js.*Directory deleted/)]);
});

it("keeps focus scroll padding below both heading levels as notes resize and the list reaches another session or category", async () => {
  let categoryHeight = 60;
  const sessionHeight = 20;
  let visible: "first" | "second" | "project" = "first";
  const observers = new Set<() => void>();
  vi.stubGlobal("ResizeObserver", class {
    constructor(private callback: () => void) { observers.add(callback); }
    observe() {}
    unobserve() {}
    disconnect() { observers.delete(this.callback); }
  });
  onTestFinished(() => { vi.unstubAllGlobals(); });
  const bounds = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    let top = 100;
    let height = 0;
    if (this.hasAttribute("data-sticky-heading")) {
      const title = this.querySelector("h3, h4")?.textContent;
      if (title === "Session processes") {
        top = visible === "project" ? -200 : 100;
        height = categoryHeight;
      } else if (title === "Fix search") {
        top = visible === "first" ? 100 + categoryHeight : -200;
        height = sessionHeight;
      } else if (title === "Add filters") {
        top = visible === "first" ? 600 : visible === "second" ? 100 + categoryHeight : -100;
        height = sessionHeight;
      } else if (title === "Project processes") {
        top = visible === "project" ? 100 : 1000;
        height = categoryHeight;
      }
    }
    return { top, bottom: top + height, left: 0, right: 300, width: 300, height, x: 0, y: top, toJSON() {} };
  });
  onTestFinished(() => bounds.mockRestore());
  await mount({ project }, async () => ({
    type: "processes_listed", id: null,
    trees: [tree("1:1"), tree("2:2", { session_id: second.id }), tree("3:3", { session_id: undefined })],
  }));
  const scroller = panel().querySelector<HTMLElement>(".overflow-y-auto")!;
  expect(scroller.style.scrollPaddingTop).toBe(`${stickyScrollPaddingTop(categoryHeight + sessionHeight)}px`);

  categoryHeight = 90;
  act(() => [...observers].forEach((resize) => resize()));
  expect(scroller.style.scrollPaddingTop).toBe(`${stickyScrollPaddingTop(categoryHeight + sessionHeight)}px`);

  visible = "second";
  act(() => scroller.dispatchEvent(new Event("scroll")));
  expect(scroller.style.scrollPaddingTop).toBe(`${stickyScrollPaddingTop(categoryHeight + sessionHeight)}px`);

  visible = "project";
  act(() => scroller.dispatchEvent(new Event("scroll")));
  expect(scroller.style.scrollPaddingTop).toBe(`${stickyScrollPaddingTop(categoryHeight)}px`);
});

it("stops a tree on request, drops it from the list and says so", async () => {
  const stopped = new Set<string>();
  const { daemon, request } = await mount({ session: running }, async (body) => {
    if (body.type === "stop_processes") {
      body.ids.forEach((id) => stopped.add(id));
      return { type: "processes_stopped", id: null, ids: body.ids };
    }
    return { type: "processes_listed", id: null, trees: [tree("1:1"), tree("2:2", { command: "tail -f log" })].filter((candidate) => !stopped.has(candidate.id)) };
  });
  await act(async () => button("Stop").click());
  expect(sent(request, "stop_processes")).toEqual([]);
  await confirmStop();
  expect(sent(request, "stop_processes")).toEqual([{ type: "stop_processes", ids: ["1:1"] }]);
  expect(daemon.showNotice).toHaveBeenCalledWith("Stopped the process.");
  expect(rows().map((row) => row.textContent)).toEqual([expect.stringContaining("tail -f log")]);
});

it("offers Stop and Keep on a session's tree, each named by the command, and only Stop on one no session owns", async () => {
  await mount({ project }, async () => ({
    type: "processes_listed",
    id: null,
    trees: [tree("1:1"), tree("2:2", { session_id: undefined, command: "node old.js" }), tree("3:3", { command: "" })],
  }));
  expect([...rows()[0].querySelectorAll("button")].map((candidate) => candidate.textContent)).toEqual(["Keep", "Stop"]);
  expect(button("Stop").getAttribute("aria-label")).toBe("Stop \u2068npm run dev\u2069");
  expect(button("Keep").getAttribute("aria-label")).toBe("Keep \u2068npm run dev\u2069");
  expect(button("Keep", rows()[1]).getAttribute("aria-label")).toContain("Unknown command");
  expect(rows()[2].querySelectorAll("button")).toHaveLength(1);
  expect(button("Stop", rows()[2]).getAttribute("aria-label")).toContain("node old.js");
});

const AGENT_CONSOLE_REASON = "This process shares the agent's own conversation view, which closes when the session ends, so it cannot be kept.";
const keepOf = (row: Element) => row.querySelector<HTMLButtonElement>('button[aria-label^="Keep "]')!;
const describedBy = (element: Element) => (element.getAttribute("aria-describedby") ?? "").split(" ").filter(Boolean).map((id) => document.getElementById(id)?.textContent).join(" ");

it("leaves Keep unavailable on a tree that cannot be kept, saying why as its description and tooltip, while a tree that can be kept keeps it", async () => {
  const { request } = await mount({ project }, async () => ({
    type: "processes_listed",
    id: null,
    trees: [tree("1:1", { keepable: false, unkeepable_reason: "agent_console" }), tree("2:2", { command: "vite" })],
  }));
  const keep = keepOf(rows()[0]);
  // Focusable and marked unavailable rather than disabled, so the reason can be reached; its name stays the action.
  expect(keep.disabled).toBe(false);
  expect(keep.getAttribute("aria-disabled")).toBe("true");
  expect(keep.getAttribute("aria-label")).toBe("Keep \u2068npm run dev\u2069");
  expect(describedBy(keep)).toBe(AGENT_CONSOLE_REASON);
  enter(keep);
  // Control tooltips use HeroUI's CSS delay (react-stately's default without styles), not the popover delay.
  act(() => void vi.advanceTimersByTime(CONTROL_TOOLTIP_DELAY_MS));
  expect(openTooltip()?.textContent).toBe(AGENT_CONSOLE_REASON);
  // A press does nothing: no alert, no confirmation, no request.
  await act(async () => keep.click());
  expect(confirmation()).toBeNull();
  expect(sent(request, "keep_processes")).toEqual([]);
  expect(errorAlerts.getSnapshot()).toEqual([]);
  const other = keepOf(rows()[1]);
  expect(other.hasAttribute("aria-disabled")).toBe(false);
  expect(other.hasAttribute("aria-describedby")).toBe(false);
  await act(async () => other.click());
  expect(confirmation().textContent).toContain("Keep process");
});

const AGENT_COMMAND_GROUP_REASON = "This process runs inside a command the agent is still running, and the agent ends it when it exits, so it cannot be kept.";

it("leaves Keep unavailable on a tree in the process group of one of its agent's commands, saying so as its description, and a press does nothing", async () => {
  const { request } = await mount({ project }, async () => ({
    type: "processes_listed",
    id: null,
    trees: [tree("1:1", { keepable: false, unkeepable_reason: "agent_command_group" }), tree("2:2", { command: "vite" })],
  }));
  const keep = keepOf(rows()[0]);
  expect(keep.getAttribute("aria-disabled")).toBe("true");
  expect(describedBy(keep)).toBe(AGENT_COMMAND_GROUP_REASON);
  await act(async () => keep.click());
  expect(confirmation()).toBeNull();
  expect(sent(request, "keep_processes")).toEqual([]);
  expect(errorAlerts.getSnapshot()).toEqual([]);
  expect(keepOf(rows()[1]).hasAttribute("aria-disabled")).toBe(false);
});

it("says plainly that a tree cannot be kept when its reason is one this window does not know", async () => {
  await mount({ project }, async () => ({
    type: "processes_listed",
    id: null,
    trees: [tree("1:1", { keepable: false, unkeepable_reason: "from_a_newer_daemon" as never }), tree("2:2", { keepable: false })],
  }));
  for (const row of rows()) {
    expect(keepOf(row).getAttribute("aria-disabled")).toBe("true");
    expect(describedBy(keepOf(row))).toBe("This process cannot be kept.");
  }
});

it("puts actions beside single-line facts while the command and directory keep the card's whole width", async () => {
  await mount({ project }, async () => ({ type: "processes_listed", id: null, trees: [tree("1:1")] }));
  const line = button("Stop").parentElement!.parentElement!;
  expect(line.textContent).toContain("120 MB");
  expect(line.textContent).not.toContain("npm run dev");
  expect(line.textContent).not.toContain("/work/search");
  expect(line.querySelector(".whitespace-nowrap")?.textContent).toContain("120 MB");
  expect(rows()[0].textContent).toContain("npm run dev");
  expect(rows()[0].textContent).toContain("/work/search");
});

it("offers a console session's trees only Stop", async () => {
  const consoleSession = sessionOf("s-console", console_.id, undefined, "Main", "idle");
  await mount({ console: consoleSession }, async () => ({ type: "processes_listed", id: null, trees: [tree("1:1", { session_id: consoleSession.id })] }), [consoleSession]);
  expect(rows()).toHaveLength(1);
  expect([...rows()[0].querySelectorAll("button")].map((candidate) => candidate.textContent)).toEqual(["Stop"]);
});

it("keeps a tree on request after a confirmation, drops it from the list and says so", async () => {
  const kept = new Set<string>();
  const { daemon, request } = await mount({ session: running }, async (body) => {
    if (body.type === "keep_processes") {
      body.ids.forEach((id) => kept.add(id));
      return { type: "processes_kept", id: null, ids: body.ids };
    }
    return { type: "processes_listed", id: null, trees: [tree("1:1"), tree("2:2", { command: "tail -f log" })].filter((candidate) => !kept.has(candidate.id)) };
  });
  await act(async () => button("Keep").click());
  expect(sent(request, "keep_processes")).toEqual([]);
  expect(confirmation().textContent).toContain("Keep process");
  expect(confirmation().textContent).toContain("no longer stop when the session ends");
  await confirmStop();
  expect(sent(request, "keep_processes")).toEqual([{ type: "keep_processes", ids: ["1:1"] }]);
  expect(daemon.showNotice).toHaveBeenCalledWith("Kept the process.");
  expect(rows().map((row) => row.textContent)).toEqual([expect.stringContaining("tail -f log")]);
});

it("cancels a keep confirmation without sending a request", async () => {
  const { request } = await mount({ session: running }, async () => ({ type: "processes_listed", id: null, trees: [tree("1:1")] }));
  await act(async () => button("Keep").click());
  await act(async () => [...confirmation().querySelectorAll("button")].find((element) => element.textContent === "Cancel")!.click());
  expect(sent(request, "keep_processes")).toEqual([]);
  expect(confirmation()).toBeNull();
});

it("raises a refused keep as an error alert and keeps the tree listed", async () => {
  await mount({ session: running }, async (body) => {
    if (body.type === "keep_processes") throw new CodedError("no", "internal_error", {});
    return { type: "processes_listed", id: null, trees: [tree("1:1")] };
  });
  await act(async () => button("Keep").click());
  await confirmStop();
  expect(errorAlerts.getSnapshot().map((alert) => alert.title)).toEqual(["Could not keep the process"]);
  expect(rows()).toHaveLength(1);
});

it("shows the whole command in a confirmation, wrapped rather than cut", async () => {
  const command = "node ".concat("--flag=value ".repeat(30));
  await mount({ session: running }, async () => ({ type: "processes_listed", id: null, trees: [tree("1:1", { command })] }));
  await act(async () => button("Stop").click());
  expect(confirmation().textContent).toContain(command.trim());
  expect(confirmation().querySelector(".line-clamp-2")).toBeNull();
});

it("cancels a stop confirmation without sending a request", async () => {
  const { request } = await mount({ session: running }, async () => ({ type: "processes_listed", id: null, trees: [tree("1:1", { process_count: 4 })] }));
  await act(async () => button("Stop").click());
  expect(sent(request, "stop_processes")).toEqual([]);
  expect(confirmation().textContent).toContain("This process and its child processes will be stopped.");
  expect(confirmation().textContent).toContain("npm run dev");
  expect(confirmation().textContent).toContain("3 child processes");
  await act(async () => [...confirmation().querySelectorAll("button")].find((element) => element.textContent === "Cancel")!.click());
  expect(sent(request, "stop_processes")).toEqual([]);
  expect(rows()).toHaveLength(1);
});

it("raises a refused stop as an error alert and keeps the tree listed", async () => {
  let failing = true;
  const { request } = await mount({ session: running }, async (body) => {
    if (body.type === "stop_processes") {
      if (failing) throw new CodedError("no", "internal_error", {});
      return { type: "processes_stopped", id: null, ids: body.ids };
    }
    return { type: "processes_listed", id: null, trees: [tree("1:1")] };
  });
  await act(async () => button("Stop").click());
  await confirmStop();
  expect(errorAlerts.getSnapshot().map((alert) => alert.title)).toEqual(["Could not stop the process"]);
  expect(rows()).toHaveLength(1);
  expect(confirmation()).not.toBeNull();
  failing = false;
  await act(async () => errorAlerts.acknowledge());
  await confirmStop();
  expect(sent(request, "stop_processes")).toHaveLength(2);
});

it("raises a stop that left a process running as an error alert, worded by why, with no notice that it stopped", async () => {
  const { daemon } = await mount({ session: running }, async (body) => {
    if (body.type === "stop_processes") return { type: "processes_stopped", id: null, ids: [], not_stopped: [{ tree_id: "1:1", pid: 7, name: "node", reason: "access_denied" }] };
    return { type: "processes_listed", id: null, trees: [tree("1:1")] };
  });
  await act(async () => button("Stop").click());
  await confirmStop();
  expect(errorAlerts.getSnapshot().map((alert) => [alert.title, alert.message, alert.error])).toMatchObject([[
    "Could not stop the process",
    "The app does not have permission to stop the process or some of its child processes, so they are still running. To stop them, run the app with the same permissions as those processes.",
    { code: "process_not_stopped", params: { reason: "access_denied" } },
  ]]);
  expect(daemon.showNotice).not.toHaveBeenCalled();
  expect(rows()).toHaveLength(1);
  expect(confirmation()).not.toBeNull();
});

it("asks again every few seconds while open, and shows a failed refresh as an Alert over the last list, never as an error alert dialog", async () => {
  let failing = false;
  const { request } = await mount({ session: running }, async () => {
    if (failing) throw new CodedError("down", "internal_error", {});
    return { type: "processes_listed", id: null, trees: [tree("1:1", { ports: [3000] })] };
  });
  expect(sent(request, "list_processes")).toHaveLength(1);
  expect(panel().textContent).not.toContain("Could not refresh the list");
  await act(async () => void vi.advanceTimersByTime(POLL_MS.live));
  expect(sent(request, "list_processes")).toHaveLength(2);
  failing = true;
  await act(async () => void vi.advanceTimersByTime(POLL_MS.live));
  await act(async () => void vi.advanceTimersByTime(POLL_MS.live));
  expect(sent(request, "list_processes")).toHaveLength(4);
  expect(errorAlerts.getSnapshot()).toHaveLength(0);
  expect(panel().textContent).toContain("Could not refresh the list");
  expect(panel().textContent).toContain("The processes shown may be out of date.");
  expect(rows()).toHaveLength(1);
  failing = false;
  await act(async () => void vi.advanceTimersByTime(POLL_MS.live));
  expect(panel().textContent).not.toContain("Could not refresh the list");
});

it("keeps showing the refresh failure after a stop, which asks again at once", async () => {
  let failing = false;
  await mount({ session: running }, async (body) => {
    if (body.type === "stop_processes") return { type: "processes_stopped", id: null, ids: body.ids };
    if (failing) throw new CodedError("down", "internal_error", {});
    return { type: "processes_listed", id: null, trees: [tree("1:1"), tree("2:2")] };
  });
  failing = true;
  await act(async () => void vi.advanceTimersByTime(POLL_MS.live));
  await act(async () => button("Stop").click());
  await confirmStop();
  expect(errorAlerts.getSnapshot()).toHaveLength(0);
  expect(panel().textContent).toContain("Could not refresh the list");
});

it("shows a first-list failure in the panel and waits for explicit retry", async () => {
  let failing = true;
  const { request } = await mount({ session: running }, async () => {
    if (failing) throw new Error("socket closed");
    return { type: "processes_listed", id: null, trees: [tree("1:1")] };
  });
  expect(panel().textContent).toContain("Could not list the processes");
  expect(panel().querySelector("h2")?.textContent).toBe("Processes");
  expect(errorAlerts.getSnapshot()).toHaveLength(0);
  await act(async () => void vi.advanceTimersByTime(3 * POLL_MS.live));
  expect(sent(request, "list_processes")).toHaveLength(1);
  failing = false;
  await act(async () => [...panel().querySelectorAll("button")].find((candidate) => candidate.textContent === "Try again")!.click());
  expect(rows()).toHaveLength(1);
  await act(async () => void vi.advanceTimersByTime(POLL_MS.live));
  expect(sent(request, "list_processes")).toHaveLength(3);
});

it("makes row controls and Cancel unavailable while the confirmed stop is pending", async () => {
  await mount({ session: running }, async (body) => body.type === "stop_processes"
    ? new Promise<never>(() => {})
    : { type: "processes_listed", id: null, trees: [tree("1:1"), tree("2:2", { command: "tail -f log" })] });
  await act(async () => button("Stop").click());
  await confirmStop();
  expect([...confirmation().querySelectorAll("button")].find((element) => element.textContent === "Stop")!.hasAttribute("data-pending")).toBe(true);
  expect([...confirmation().querySelectorAll("button")].find((element) => element.textContent === "Cancel")!.disabled).toBe(true);
  expect(button("Stop", rows()[1]).disabled).toBe(true);

});


it("ignores a late action failure after the panel passes to another owner", async () => {
  let refuse!: (error: Error) => void;
  const { switchScope } = await mount({ session: running }, async (body) => {
    if (body.type === "stop_processes") return new Promise<Event>((_resolve, reject) => { refuse = reject; });
    return { type: "processes_listed", id: null, trees: [tree("1:1")] };
  });
  await act(async () => button("Stop").click());
  await confirmStop();
  await act(async () => switchScope({ project: { ...project, id: "other" } }));
  expect(button("Stop").disabled).toBe(false);
  await act(async () => refuse(new Error("late refusal")));
  expect(errorAlerts.getSnapshot()).toHaveLength(0);
  expect(rows()).toHaveLength(1);
});

it("hands focus back into the panel when a focused process row disappears during refresh", async () => {
  let gone = false;
  await mount({ session: running }, async () => ({ type: "processes_listed", id: null, trees: gone ? [] : [tree("1:1")] }));
  await act(async () => button("Stop").focus());
  gone = true;
  await act(async () => void vi.advanceTimersByTime(POLL_MS.live));
  expect(panel().contains(document.activeElement)).toBe(true);
  expect(rows()).toHaveLength(0);
});

it("dismisses the confirmation if its process disappears before confirmation", async () => {
  let gone = false;
  const { request } = await mount({ session: running }, async () => ({ type: "processes_listed", id: null, trees: gone ? [] : [tree("1:1")] }));
  await act(async () => button("Stop").click());
  gone = true;
  await act(async () => void vi.advanceTimersByTime(POLL_MS.live));
  expect(confirmation()).toBeNull();
  expect(sent(request, "stop_processes")).toEqual([]);
});

it("dismisses an unconfirmed stop when the owner changes without sending it", async () => {
  const { request, switchScope } = await mount({ session: running }, async () => ({ type: "processes_listed", id: null, trees: [tree("1:1")] }));
  await act(async () => button("Stop").click());
  await act(async () => switchScope({ project: { ...project, id: "other" } }));
  expect(confirmation()).toBeNull();
  expect(sent(request, "stop_processes")).toEqual([]);
});

const settleFocus = () => act(async () => void vi.advanceTimersByTime(100));

it("hands focus to the next row's first action after a confirmed stop, with the ring", async () => {
  const stopped = new Set<string>();
  await mount({ session: running }, async (body) => {
    if (body.type === "stop_processes") {
      body.ids.forEach((id) => stopped.add(id));
      return { type: "processes_stopped", id: null, ids: body.ids };
    }
    return { type: "processes_listed", id: null, trees: [tree("1:1"), tree("2:2", { command: "tail -f log" })].filter((candidate) => !stopped.has(candidate.id)) };
  });
  await act(async () => button("Stop").focus());
  // A hardware key, so the ring follows it whatever input an earlier test left behind.
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
  await act(async () => button("Stop").click());
  await confirmStop();
  await settleFocus();
  expect(rows()).toHaveLength(1);
  expect(document.activeElement).toBe(button("Keep"));
  expect(getInteractionModality()).toBe("keyboard");
});

it("hands focus on, with no ring, after a stop opened from the keyboard but confirmed with the pointer", async () => {
  const stopped = new Set<string>();
  await mount({ session: running }, async (body) => {
    if (body.type === "stop_processes") {
      body.ids.forEach((id) => stopped.add(id));
      return { type: "processes_stopped", id: null, ids: body.ids };
    }
    return { type: "processes_listed", id: null, trees: [tree("1:1"), tree("2:2", { command: "tail -f log" })].filter((candidate) => !stopped.has(candidate.id)) };
  });
  await act(async () => button("Stop").focus());
  await act(async () => button("Stop").click());
  await confirmWithPointer();
  await settleFocus();
  expect(rows()).toHaveLength(1);
  expect(document.activeElement).toBe(button("Keep"));
  expect(getInteractionModality()).not.toBe("keyboard");
});

it("leaves focus alone after a stop opened and confirmed with the pointer, with no ring", async () => {
  const stopped = new Set<string>();
  await mount({ session: running }, async (body) => {
    if (body.type === "stop_processes") {
      body.ids.forEach((id) => stopped.add(id));
      return { type: "processes_stopped", id: null, ids: body.ids };
    }
    return { type: "processes_listed", id: null, trees: [tree("1:1"), tree("2:2", { command: "tail -f log" })].filter((candidate) => !stopped.has(candidate.id)) };
  });
  await act(async () => button("Stop").click());
  await confirmWithPointer();
  await settleFocus();
  expect(rows()).toHaveLength(1);
  expect(panel().contains(document.activeElement)).toBe(false);
  expect(getInteractionModality()).toBe("pointer");
});

it("hands focus to the panel's landing, the session filter toggle of a project, after the last row is kept", async () => {
  const kept = new Set<string>();
  await mount({ project }, async (body) => {
    if (body.type === "keep_processes") {
      body.ids.forEach((id) => kept.add(id));
      return { type: "processes_kept", id: null, ids: body.ids };
    }
    return { type: "processes_listed", id: null, trees: [tree("1:1")].filter((candidate) => !kept.has(candidate.id)) };
  });
  await act(async () => button("Keep").focus());
  await act(async () => button("Keep").click());
  await confirmStop();
  await settleFocus();
  expect(rows()).toHaveLength(0);
  expect(document.activeElement).toBe(panel().querySelector('button[aria-label="Filter by session"]'));
});

it("keeps the confirmation, the notice and the focus handoff when a refresh takes the tree out while the stop is in flight", async () => {
  let gone = false;
  let answer!: (event: Event) => void;
  const { daemon } = await mount({ project }, async (body) => {
    if (body.type === "stop_processes") return new Promise<Event>((resolve) => { answer = resolve; });
    return { type: "processes_listed", id: null, trees: gone ? [] : [tree("1:1")] };
  });
  await act(async () => button("Stop").focus());
  await act(async () => button("Stop").click());
  await confirmStop();
  gone = true;
  await act(async () => void vi.advanceTimersByTime(POLL_MS.live));
  expect(confirmation()).not.toBeNull();
  await act(async () => answer({ type: "processes_stopped", id: null, ids: ["1:1"] }));
  await settleFocus();
  expect(daemon.showNotice).toHaveBeenCalledWith("Stopped the process.");
  expect(confirmation()).toBeNull();
  expect(document.activeElement).toBe(panel().querySelector('button[aria-label="Filter by session"]'));
});

const tryAgain = () => [...panel().querySelectorAll("button")].find((candidate) => candidate.textContent === "Try again")!;

it("gives the failed first list's place to the loading line when Try again starts, with focus going to the panel's landing first, and lands there once the list arrives", async () => {
  let failing = true;
  let answer!: (event: Event) => void;
  await mount({ project }, async () => {
    if (failing) throw new Error("socket closed");
    return new Promise<Event>((resolve) => { answer = resolve; });
  });
  await act(async () => tryAgain().focus());
  failing = false;
  await act(async () => tryAgain().click());
  expect(panel().textContent).toContain("Loading processes");
  expect(panel().textContent).not.toContain("Could not list the processes");
  expect(document.activeElement).toBe(panel().querySelector('button[aria-label="Filter by session"]'));
  await act(async () => answer({ type: "processes_listed", id: null, trees: [tree("1:1")] }));
  await settleFocus();
  expect(rows()).toHaveLength(1);
  expect(document.activeElement).toBe(panel().querySelector('button[aria-label="Filter by session"]'));
});

it("announces a retry that fails again as a new failure, once the focus move it came with has been spoken", async () => {
  await mount({ session: running }, async () => { throw new Error("socket closed"); });
  await act(async () => void vi.advanceTimersByTime(AFTER_FOCUS_MOVE_DELAY_MS));
  const first = panel().querySelector("[role=alert]");
  expect(first).not.toBeNull();
  await act(async () => tryAgain().click());
  expect(panel().querySelector("[role=alert]")).toBeNull();
  await act(async () => void vi.advanceTimersByTime(AFTER_FOCUS_MOVE_DELAY_MS));
  const again = panel().querySelector("[role=alert]");
  expect(again).not.toBeNull();
  expect(again).not.toBe(first);
});

const threeTrees = (without?: string) => [tree("1:1"), tree("2:2", { command: "tail -f log" }), tree("3:3", { command: "node third.js" })].filter((candidate) => candidate.id !== without);

it("hands focus to the card that followed the tree when a refresh took it out while its stop was in flight", async () => {
  let gone = false;
  let answer!: (event: Event) => void;
  await mount({ session: running }, async (body) => {
    if (body.type === "stop_processes") return new Promise<Event>((resolve) => { answer = resolve; });
    return { type: "processes_listed", id: null, trees: threeTrees(gone ? "2:2" : undefined) };
  });
  await act(async () => button("Stop", rows()[1]).focus());
  await act(async () => button("Stop", rows()[1]).click());
  await confirmStop();
  gone = true;
  await act(async () => void vi.advanceTimersByTime(POLL_MS.live));
  expect(rows()).toHaveLength(2);
  await act(async () => answer({ type: "processes_stopped", id: null, ids: ["2:2"] }));
  await settleFocus();
  expect(confirmation()).toBeNull();
  expect(document.activeElement).toBe(button("Keep", rows()[1]));
  expect(rows()[1].textContent).toContain("node third.js");
});

it("hands focus to the next row's first action when a refresh takes the tree out from under its open confirmation", async () => {
  let gone = false;
  await mount({ session: running }, async () => ({ type: "processes_listed", id: null, trees: threeTrees(gone ? "2:2" : undefined) }));
  await act(async () => button("Stop", rows()[1]).focus());
  await act(async () => button("Stop", rows()[1]).click());
  gone = true;
  await act(async () => void vi.advanceTimersByTime(POLL_MS.live));
  await settleFocus();
  expect(confirmation()).toBeNull();
  expect(rows()).toHaveLength(2);
  expect(document.activeElement).toBe(button("Keep", rows()[1]));
  expect(rows()[1].textContent).toContain("node third.js");
});

it("draws the session filter in HeroUI's default field variant, as a control on the pane's own background", async () => {
  await mount({ project }, async () => ({ type: "processes_listed", id: null, trees: [tree("1:1")] }));
  act(() => panel().querySelector<HTMLButtonElement>('button[aria-label="Filter by session"]')!.click());
  const select = panel().querySelector(partSelector.select)!;
  expect(select.classList.contains("select--primary")).toBe(true);
  expect(select.classList.contains("select--secondary")).toBe(false);
});
