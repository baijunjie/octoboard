// @vitest-environment jsdom
// Loaded first, as `main.tsx` loads it, so a guard that swallows the window's focus events fails this test.
import { partSelector } from "../primitives";
import "../input/focusGuard";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, onTestFinished, vi } from "vitest";

import { TEST_AGENTS } from "../test/testProviders";
import { expectIndependentMarquees, stubMarquee } from "../components/motion/marqueeTestSupport";
import { isolate } from "../i18n/isolate";
import { accountOf, consoleOf, gitStatusOf, projectOf, sessionOf } from "../fixtures/builders";
import type { Agent, AgentAvailability, GitStatus, Session, Settings } from "../protocol";
import { PREFERENCE_KEYS } from "../preferences/preferenceKeys";
import { sessionColourHex } from "../sessions/sessionColours";
import { TestHost } from "../test/TestHost";
import { testDaemon } from "../test/testDaemon";
import { IS_MAC } from "../test/hosts";
import { ConsoleSessionFocusView, ProjectFocusView } from "./FocusView";
import { projectFocusIncludeConsoleSessions } from "./projectFocusPreference";
import type { SidebarHandlers } from "./types";
import { DEFAULT_GIT_WORKFLOW } from "../git/gitWorkflow";
import { DEFAULT_SETTINGS } from "../store/defaultSettings";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The clock's own timer would count as pending work in the marquee checks, which these tests do not use it for.
vi.mock("../format/useNow", () => ({ useNow: () => 0 }));

// Nor `matchMedia`, which `useListMotion` asks about reduced motion.
window.matchMedia ??= ((query: string) => ({ matches: false, media: query })) as unknown as typeof window.matchMedia;

const main = consoleOf("c-1", "Main");
const web = projectOf("p-web", main.id, "Website");
const api = projectOf("p-api", main.id, "Search API");
const hub1 = sessionOf("s-hub-1", main.id, undefined, "Hub", "idle", { colour: "teal" });
const hub2 = sessionOf("s-hub-2", main.id, undefined, "Hub 2", "idle", { colour: "pink" });
const hub3 = sessionOf("s-hub-3", main.id, undefined, "Hub 3", "archived", { colour: "lime" });
const sessions = [
  hub1,
  hub2,
  hub3,
  sessionOf("web-mine", main.id, web.id, "Fix the layout", "working", { bound_to: hub1.id, account_id: "work" }),
  sessionOf("web-hub-2", main.id, web.id, "Update the dependencies", "idle", { bound_to: hub2.id }),
  sessionOf("web-free", main.id, web.id, "Tidy the changelog", "idle"),
  sessionOf("web-old", main.id, web.id, "An old bound spike", "archived", { bound_to: hub1.id }),
  sessionOf("api-mine", main.id, api.id, "Add idempotency keys", "idle", { bound_to: hub1.id }),
];
const owners = new Map([hub1, hub2].map((s) => [s.id, s]));

// A team in `web`: an unbound session with one of its own, and a bound coordinator (bound to Hub) with
// one of its own, which the project's focus mode leaves to Hub's and Hub's nests under it.
const coordinator = sessionOf("web-coordinator", main.id, web.id, "Rework the gallery", "idle", { bound_to: hub1.id });
const underCoordinator = sessionOf("web-under-coordinator", main.id, web.id, "Chase the flaky test", "working", { bound_to: coordinator.id });
const underFree = sessionOf("web-under-free", main.id, web.id, "Measure the first paint", "idle", { bound_to: "web-free" });
const withTeams = [...sessions, coordinator, underCoordinator, underFree];

/** `stored` is what the store holds of the console's sessions, which a console session's focus mode's
 * project groups read themselves. */
function mount(render: (handlers: SidebarHandlers) => React.ReactElement, stored: Session[] = [], agentAvailability?: Map<Agent, AgentAvailability>, gitStatuses: GitStatus[] = [], settings: Partial<Settings> = {}): { text: () => string; container: HTMLElement; handlers: SidebarHandlers; unmount: () => void } {
  const daemon = testDaemon({
    state: { ...(agentAvailability && { agentAvailability }), gitStatuses: new Map(gitStatuses.map((status) => [status.project, status])), sessions: new Map(stored.map((session) => [session.id, session])), settings: { ...DEFAULT_SETTINGS, auto_pull_repositories: false, auto_delete_unresumable_archives: true, added_agents: null, default_clone_dir: "/p", git_workflow: DEFAULT_GIT_WORKFLOW, accounts: [accountOf("work", "claude", "Work", "/w")], ...settings } },
  });
  const handlers = { onFocus: vi.fn(), onOpenDialog: vi.fn(), onQuickCreateSession: vi.fn(), onOpenArchive: vi.fn(), onSelectSession: vi.fn(), onSetPinned: vi.fn(), onSetLocked: vi.fn(), onSwitchConsoleSession: vi.fn(), onPullProjectBranch: vi.fn() } as unknown as SidebarHandlers;
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  act(() => root.render(<TestHost daemon={daemon}>{render(handlers)}</TestHost>));
  const unmount = () => {
    // A held modifier outlives the view, so a test that leaves it down must not carry it on.
    act(() => void window.dispatchEvent(new Event("blur")));
    act(() => root.unmount());
    container.remove();
  };
  onTestFinished(unmount);
  return { text: () => container.textContent ?? "", container, handlers, unmount };
}

const inProject = (id: string) => sessions.filter((s) => s.project_id === id);
const sessionLabels = (container: HTMLElement) =>
  Array.from(container.querySelectorAll("div[role=button]")).map((row) => row.getAttribute("aria-label") ?? "");

it("a project's focus mode lists only its unbound sessions, its archived parent sessions, and one line for the rest", () => {
  const { container, text, handlers, unmount } = mount((h) => (
    <ProjectFocusView handlers={h} console={main} project={web} sessions={inProject(web.id)} owners={owners} />
  ));
  const labels = sessionLabels(container);
  expect(labels.some((l) => l.includes("Tidy the changelog"))).toBe(true);
  expect(labels.some((l) => l.includes("Fix the layout") || l.includes("Update the dependencies"))).toBe(false);
  expect(labels.some((l) => l.includes("An old bound spike"))).toBe(true);
  expect(text()).toContain("2 sessions in this project are under console sessions");
  expect(text().indexOf("2 sessions in this project")).toBeLessThan(text().indexOf("Archived (1)"));
  expect(Array.from(container.querySelectorAll(`button[aria-label^="Enter focus mode for "] ${partSelector.chip}[aria-hidden="true"]`)).map((badge) => badge.textContent)).toEqual(["1", "1"]);

  const hub2Link = container.querySelector<HTMLElement>(`button[aria-label="Enter focus mode for ${isolate("Hub 2")}, 1 session under it"]`);
  act(() => hub2Link?.click());
  expect(handlers.onFocus).toHaveBeenCalledWith({ consoleSession: hub2 });
  unmount();
});

it.each([
  ["empty", []],
  ["unbound sessions and a bound archive", inProject(web.id).filter((s) => !s.bound_to || s.status === "archived")],
  ["an unbound project session's team", [sessions.find((s) => s.id === "web-free")!, underFree]],
])("project focus hides the combined-view switch for %s", (_name, projectSessions) => {
  const { container, text } = mount((h) => (
    <ProjectFocusView handlers={h} console={main} project={web} sessions={projectSessions} owners={owners} />
  ));
  expect(text()).not.toContain("sessions in this project are under console sessions");
  expect(container.querySelector('input[role="switch"]')).toBeNull();
});

it("removing the last live console-bound session hides the switch, restores focus and preserves its preference", () => {
  projectFocusIncludeConsoleSessions.set(true);
  onTestFinished(() => projectFocusIncludeConsoleSessions.set(false));
  let archive!: () => void;
  function View({ handlers }: { handlers: SidebarHandlers }) {
    const [bound, setBound] = useState(coordinator);
    archive = () => setBound({ ...coordinator, status: "archived" });
    return <ProjectFocusView handlers={handlers} console={main} project={web} sessions={[bound]} owners={owners} />;
  }
  const { container } = mount((handlers) => <View handlers={handlers} />);
  const toggle = container.querySelector<HTMLInputElement>('input[role="switch"]')!;
  expect(toggle.checked).toBe(true);
  act(() => toggle.focus());
  expect(document.activeElement).toBe(toggle);
  act(archive);
  expect(container.querySelector('input[role="switch"]')).toBeNull();
  expect(document.activeElement?.getAttribute("aria-label")).toBe("Leave focus mode");
  expect(localStorage.getItem(PREFERENCE_KEYS.projectFocusIncludeConsoleSessions)).toBe("true");
});

it("a card shows its account before the model line, which its accessible name ends with", () => {
  const observed = sessionOf("web-observed", main.id, web.id, "Observe the model", "idle", { observed_model: "claude-opus-5-5", observed_effort: "high" });
  const { container, text, unmount } = mount((h) => (
    <ProjectFocusView handlers={h} console={main} project={web} sessions={[observed]} owners={owners} />
  ));
  expect(text()).toContain(`${isolate("Default")} · ${isolate("Opus 5.5")} · ${isolate("high")}`);
  expect(container.querySelector("[data-inline-reference]")).toBeNull();
  const label = sessionLabels(container).find((l) => l.includes("Observe the model"));
  expect(label?.endsWith(`${isolate("Opus 5.5")} · ${isolate("high")}`)).toBe(true);
  unmount();
});

it("an archived row's accessible name ends with its model line", () => {
  const archived = sessionOf("web-archived-observed", main.id, web.id, "Observed then archived", "archived", { observed_model: "claude-opus-5-5", observed_effort: "high", ended_at: 1 });
  const { container, unmount } = mount((h) => (
    <ProjectFocusView handlers={h} console={main} project={web} sessions={[archived]} owners={owners} />
  ));
  const label = sessionLabels(container).find((l) => l.includes("Observed then archived"));
  expect(label?.endsWith(`${isolate("Opus 5.5")} · ${isolate("high")}`)).toBe(true);
  unmount();
});

it("a console session's focus mode shows only its projects and sessions", () => {
  const { container, text, handlers, unmount } = mount((h) => (
    <ConsoleSessionFocusView handlers={h} console={main} consoleSession={hub1} projects={[web, api]} sessions={sessions} />
  ), sessions);
  const labels = sessionLabels(container);
  expect(labels.filter((l) => l.includes(" session,") && !l.startsWith(isolate("Hub"))).map((l) => l.split(" session,")[0]).sort()).toEqual(
    ["Add idempotency keys", "An old bound spike", "Fix the layout"].map(isolate).sort(),
  );
  expect(text()).toContain("Default model");
  expect(text()).toContain("Website");
  expect(text()).toContain("Search API");

  const newInProject = container.querySelector<HTMLElement>(`button[aria-label="New session in ${isolate("Website")}"]`);
  act(() => newInProject?.click());
  expect(handlers.onOpenDialog).toHaveBeenCalledWith(expect.objectContaining({ kind: "new-session", binding: { kind: "bound", to: hub1 } }));
  unmount();
});

const hold = () => act(() => void window.dispatchEvent(new KeyboardEvent("keydown", IS_MAC ? { metaKey: true } : { ctrlKey: true })));
const noAgent = new Map(TEST_AGENTS.map((value) => [value, { agent: value, availability: "unavailable" as const, default_account_dir: null }]));
const bound = { kind: "bound", to: hub1 } as const;

function createShortcut(quick = false, repeat = false): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { key: "n", code: "KeyN", ...(IS_MAC ? { metaKey: true } : { ctrlKey: true }), shiftKey: quick, repeat, cancelable: true, bubbles: true });
  act(() => void window.dispatchEvent(event));
  return event;
}

it.each([false, true])("project focus creation shortcut opens an unbound session (quick: %s)", (quick) => {
  const { handlers } = mount((h) => (
    <ProjectFocusView handlers={h} console={main} project={web} sessions={[]} owners={owners} />
  ));
  expect(createShortcut(quick).defaultPrevented).toBe(true);
  const request = { kind: "new-session", console: main, project: web, binding: { kind: "unbound" } };
  if (quick) {
    expect(handlers.onQuickCreateSession).toHaveBeenCalledExactlyOnceWith(request);
    expect(handlers.onOpenDialog).not.toHaveBeenCalled();
  } else {
    expect(handlers.onOpenDialog).toHaveBeenCalledExactlyOnceWith(request);
    expect(handlers.onQuickCreateSession).not.toHaveBeenCalled();
  }
  createShortcut(quick, true);
  expect(quick ? handlers.onQuickCreateSession : handlers.onOpenDialog).toHaveBeenCalledTimes(1);
});

it.each([false, true])("console focus creation shortcut keeps its chosen mode after releasing modifiers (quick: %s)", (quick) => {
  const { handlers } = mount((h) => (
    <ConsoleSessionFocusView handlers={h} console={main} consoleSession={hub1} projects={[web, api]} sessions={sessions} />
  ), sessions);
  hold();
  createShortcut(quick);
  expect(handlers.onOpenDialog).not.toHaveBeenCalled();
  expect(handlers.onQuickCreateSession).not.toHaveBeenCalled();
  act(() => void window.dispatchEvent(new KeyboardEvent("keyup")));
  const item = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).find((el) => el.textContent === "Website");
  expect(item).toBeDefined();
  act(() => item?.click());
  const request = { kind: "new-session", console: main, project: web, binding: bound };
  if (quick) {
    expect(handlers.onQuickCreateSession).toHaveBeenCalledExactlyOnceWith(request);
    expect(handlers.onOpenDialog).not.toHaveBeenCalled();
  } else {
    expect(handlers.onOpenDialog).toHaveBeenCalledExactlyOnceWith(request);
    expect(handlers.onQuickCreateSession).not.toHaveBeenCalled();
  }
});

it("creation shortcuts leave the unavailable controls closed", () => {
  const { handlers } = mount((h) => (
    <ConsoleSessionFocusView handlers={h} console={main} consoleSession={hub1} projects={[web]} sessions={[]} />
  ), [], noAgent);
  createShortcut();
  createShortcut(true);
  expect(document.querySelector('[role="menu"]')).toBeNull();
  expect(handlers.onOpenDialog).not.toHaveBeenCalled();
  expect(handlers.onQuickCreateSession).not.toHaveBeenCalled();
});

it("with the modifier held, a project group's new-session button quick-creates instead of opening the dialog", () => {
  const { container, handlers, unmount } = mount((h) => (
    <ConsoleSessionFocusView handlers={h} console={main} consoleSession={hub1} projects={[web, api]} sessions={sessions} />
  ), sessions);
  hold();
  act(() => container.querySelector<HTMLElement>(`button[aria-label="New session in ${isolate("Website")} with defaults"]`)?.click());
  expect(handlers.onQuickCreateSession).toHaveBeenCalledWith({ kind: "new-session", console: main, project: web, binding: bound });
  expect(handlers.onOpenDialog).not.toHaveBeenCalled();
  unmount();
});

it("with the modifier held, the header's project menu quick-creates for the chosen project", () => {
  const { container, handlers, unmount } = mount((h) => (
    <ConsoleSessionFocusView handlers={h} console={main} consoleSession={hub1} projects={[web, api]} sessions={sessions} />
  ), sessions);
  hold();
  act(() => container.querySelector<HTMLElement>('button[aria-label="New session with defaults"]')?.click());
  const item = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).find((el) => el.textContent === "Website");
  act(() => item?.click());
  expect(handlers.onQuickCreateSession).toHaveBeenCalledWith({ kind: "new-session", console: main, project: web, binding: bound });
  expect(handlers.onOpenDialog).not.toHaveBeenCalled();
  unmount();
});

it("with no agent available, the header's project menu is a disabled \"+\" while the modifier is held", () => {
  const { container, handlers, unmount } = mount((h) => (
    <ConsoleSessionFocusView handlers={h} console={main} consoleSession={hub1} projects={[web, api]} sessions={sessions} />
  ), sessions, noAgent);
  hold();
  expect(container.querySelector('button[aria-label="New session with defaults"]')).toBeNull();
  expect(container.querySelector<HTMLButtonElement>('button[aria-label="New session"]')?.disabled).toBe(true);
  expect(handlers.onOpenDialog).not.toHaveBeenCalled();
  expect(handlers.onQuickCreateSession).not.toHaveBeenCalled();
  unmount();
});

it("a project's focus mode header quick-creates an unbound session while the modifier is held", () => {
  const { container, handlers, unmount } = mount((h) => (
    <ProjectFocusView handlers={h} console={main} project={web} sessions={[]} owners={owners} />
  ));
  hold();
  act(() => container.querySelector<HTMLElement>('button[aria-label="New session with defaults"]')?.click());
  expect(handlers.onQuickCreateSession).toHaveBeenCalledWith({ kind: "new-session", console: main, project: web, binding: { kind: "unbound" } });
  unmount();
});

it("a console session's focus mode offers neither a project's own focus mode nor the project filter", () => {
  const { container, unmount } = mount((h) => (
    <ConsoleSessionFocusView handlers={h} console={main} consoleSession={hub2} projects={[web, api]} sessions={sessions} />
  ), sessions);
  expect(container.querySelector('[aria-label*="Filter"]')).toBeNull();
  unmount();
});

it("a console session's focus mode holds its own card above the list, with no lock or actions in the header", () => {
  const { container, handlers, unmount } = mount((h) => (
    <ConsoleSessionFocusView handlers={h} console={main} consoleSession={{ ...hub1, locked: true }} projects={[web, api]} sessions={sessions} />
  ), sessions);
  const header = container.querySelector<HTMLElement>("[data-focus-exit]")!.closest<HTMLElement>(".groove-b")!;
  expect(header.querySelector('[aria-label^="Actions for session"]')).toBeNull();
  expect(header.querySelector('[aria-label^="Unlock"]')).toBeNull();
  expect(header.querySelector('div[role="button"]')).toBeNull();
  expect(header.textContent).toBe("Main");
  expect(header.querySelector("h2")?.textContent).toBe("Main");

  const card = Array.from(container.querySelectorAll<HTMLElement>("div[role=button]")).find((row) => row.getAttribute("aria-label")?.startsWith(isolate("Hub")))!;
  expect(card.getAttribute("aria-label")).not.toContain("Bound to");
  expect(card.querySelector('[aria-label^="Unlock"]')).not.toBeNull();
  expect(header.querySelector(".session-colour-dot")).not.toBeNull();
  expect(card.querySelector(".session-colour-dot")).toBeNull();
  act(() => card.click());
  expect(handlers.onSelectSession).toHaveBeenCalledWith(expect.objectContaining({ id: hub1.id }));
  unmount();
});

it("a project's focus mode names the project as its heading, with the console's name over it", () => {
  const { container, unmount } = mount((h) => (
    <ProjectFocusView handlers={h} console={main} project={web} sessions={[]} owners={owners} />
  ));
  const header = container.querySelector<HTMLElement>("[data-focus-exit]")!.closest<HTMLElement>(".groove-b")!;
  const heading = header.querySelector("h2")!;
  expect(heading.textContent).toBe("Website");
  expect(header.textContent).toContain("Main");
  expect(heading.textContent).not.toContain("Main");
  unmount();
});

it("a project's View archive in a console session's focus mode previews only that project's sessions in its archive", () => {
  const mine = sessionOf("mine", main.id, web.id, "Bound here", "archived", { bound_to: hub1.id, ended_at: 1 });
  const other = sessionOf("other", main.id, web.id, "Bound to Hub 2", "archived", { bound_to: hub2.id, ended_at: 2 });
  const loose = sessionOf("loose", main.id, web.id, "Unbound", "archived", { ended_at: 3 });
  const elsewhere = sessionOf("elsewhere", main.id, api.id, "Bound here in another project", "archived", { bound_to: hub1.id, ended_at: 4 });
  const coordinator = sessionOf("coordinator", main.id, web.id, "Archived coordinator", "archived", { bound_to: hub1.id, ended_at: 5 });
  const underCoordinator = sessionOf("under-coordinator", main.id, web.id, "Under the archived coordinator", "archived", { bound_to: coordinator.id, ended_at: 6 });
  const stored = [...sessions, mine, other, loose, elsewhere, coordinator, underCoordinator];
  const { container, handlers, unmount } = mount((h) => (
    <ConsoleSessionFocusView handlers={h} console={main} consoleSession={hub1} projects={[web, api]} sessions={stored} />
  ), stored);
  act(() => container.querySelector<HTMLElement>(`button[aria-label="Actions for project ${isolate("Website")}"]`)?.click());
  const archive = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).find((el) => el.textContent === "View archive")!;
  act(() => archive.click());
  const labels = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).map((el) => el.querySelector(partSelector.itemLabel)?.textContent ?? el.textContent);
  expect(labels).toContain(mine.title);
  expect(labels).toContain(coordinator.title);
  for (const left of [other, loose, elsewhere, underCoordinator]) expect(labels).not.toContain(left.title);
  act(() => Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).find((el) => el.textContent === "View all")!.click());
  expect(handlers.onOpenArchive).toHaveBeenCalledWith({ console: main.id, consoleSession: hub1.id });
  unmount();
});

it("the console session's card menu offers neither Pin nor Focus mode, and no pin button", () => {
  const { container, unmount } = mount((h) => (
    <ConsoleSessionFocusView handlers={h} console={main} consoleSession={{ ...hub1, pinned: true }} projects={[web, api]} sessions={sessions} />
  ), sessions);
  expect(container.querySelector('[aria-label^="Unpin"]')).toBeNull();
  act(() => container.querySelector<HTMLElement>(`button[aria-label="Actions for session ${isolate("Hub")}"]`)?.click());
  const items = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).map((el) => el.querySelector(partSelector.itemLabel)?.textContent ?? el.textContent);
  expect(items).toContain("Rename");
  expect(items.some((label) => /^(Pin|Unpin)/.test(label ?? "") || label === "Focus mode")).toBe(false);
  unmount();
});

const chips = (container: HTMLElement) =>
  Array.from(container.querySelectorAll<HTMLElement>('[role=group][aria-label="Switch console session"] button'));

it.each([120, -120])("centres a reordered switch chip at its layout offset %s while it animates", (left) => {
  let pin!: () => void;
  function View({ handlers }: { handlers: SidebarHandlers }) {
    const [current, setCurrent] = useState(hub2);
    pin = () => setCurrent({ ...hub2, pinned: true });
    return <ConsoleSessionFocusView handlers={handlers} console={main} consoleSession={current} projects={[web]} sessions={[hub1, current]} />;
  }
  const { container } = mount((handlers) => <View handlers={handlers} />);
  const strip = container.querySelector<HTMLElement>('[role=group][aria-label="Switch console session"]')!;
  const current = chips(container).find((chip) => chip.getAttribute("aria-current") === "true")!;
  Object.defineProperty(strip, "clientWidth", { configurable: true, value: 200 });
  Object.defineProperties(current, {
    offsetLeft: { configurable: true, value: left },
    offsetWidth: { configurable: true, value: 40 },
  });
  // Its painted rectangle can still be at the position it is sliding away from.
  vi.spyOn(current, "getBoundingClientRect").mockReturnValue({ left: 500, width: 40 } as DOMRect);
  act(pin);
  expect(strip.scrollLeft).toBe(left + 20 - 100);
});

it("a console session's focus mode has a strip of the console's console sessions, the one in focus marked", () => {
  const { container, handlers, unmount } = mount((h) => (
    <ConsoleSessionFocusView handlers={h} console={main} consoleSession={hub1} projects={[web, api]} sessions={sessions} />
  ), sessions);
  // Each chip names its top status: Hub's own bound session is working, but Hub itself is done, which
  // ranks ahead of work; Hub 2 is done too; Hub 3 is archived.
  expect(chips(container).map((chip) => [chip.getAttribute("aria-label"), chip.getAttribute("aria-current")])).toEqual([
    [`${isolate("Hub")}, Done`, "true"],
    [`${isolate("Hub 2")}, Done`, null],
  ]);
  act(() => chips(container)[1].click());
  expect(handlers.onSwitchConsoleSession).toHaveBeenCalledWith(hub2);
  expect(handlers.onSelectSession).not.toHaveBeenCalled();
  unmount();
});

it.each<[string, Parameters<typeof sessionOf>[4], Partial<Session>, string]>([
  ["waiting for the user", "waiting_user", {}, "Waiting for you"],
  ["dormant", "dormant", {}, "Dormant"],
  ["paused", "idle", { paused: true }, "Paused"],
  ["done", "idle", { has_conversation: true }, "Done"],
  ["awaiting instructions", "idle", { has_conversation: false }, "Awaiting instructions"],
  ["working in the background", "idle", { background_tasks: [{ id: "watcher" }] }, "Working in background"],
  ["working", "working", {}, "Working"],
  ["starting", "starting", {}, "Starting"],
  ["switching account", "idle", { switching_account: true }, "Switching account"],
  ["interrupted", "interrupted", {}, "Interrupted"],
])("a switch chip marks a console session that is %s with that status's glyph, and names it", (_case, status, extra, words) => {
  const other = sessionOf("s-other", main.id, undefined, "Other", status, { has_conversation: false, ...extra });
  const stored = [hub1, other];
  const { container, unmount } = mount((h) => (
    <ConsoleSessionFocusView handlers={h} console={main} consoleSession={hub1} projects={[web]} sessions={stored} />
  ), stored);
  const chip = chips(container).find((c) => c.getAttribute("aria-label")?.startsWith(isolate("Other")))!;
  expect(chip.getAttribute("aria-label")).toBe(`${isolate("Other")}, ${words}`);
  // The glyph itself is decorative; the chip's name says the status.
  expect(chip.querySelector("[role=img]")).toBeNull();
  expect(chip.querySelector("[role=presentation] > [aria-hidden=true]")).not.toBeNull();
  unmount();
});

it("a console session's focus mode has no strip when it is the console's only console session", () => {
  const { container, unmount } = mount((h) => (
    <ConsoleSessionFocusView handlers={h} console={main} consoleSession={hub1} projects={[web, api]} sessions={sessions.filter((s) => s.id !== hub2.id)} />
  ), sessions.filter((s) => s.id !== hub2.id));
  expect(container.querySelector('[aria-label="Switch console session"]')).toBeNull();
  unmount();
});

it("a pinned session's pin button unpins it without selecting its card", () => {
  const pinned = sessionOf("web-pinned", main.id, web.id, "Pinned chore", "idle", { pinned: true });
  const { container, handlers, unmount } = mount((h) => (
    <ProjectFocusView handlers={h} console={main} project={web} sessions={[pinned]} owners={owners} />
  ));
  const unpin = container.querySelector<HTMLElement>(`button[aria-label="Unpin ${isolate("Pinned chore")}"]`);
  act(() => unpin?.click());
  expect(handlers.onSetPinned).toHaveBeenCalledWith({ session: pinned }, false);
  expect(handlers.onSelectSession).not.toHaveBeenCalled();
  unmount();
});

it("a project's focus mode nests an unbound session's own sessions under it and leaves a bound coordinator's team to its console session", () => {
  const { container, text, unmount } = mount((h) => (
    <ProjectFocusView handlers={h} console={main} project={web} sessions={withTeams.filter((s) => s.project_id === web.id)} owners={owners} />
  ));
  const cards = Array.from(container.querySelectorAll<HTMLElement>("div[role=button]")).filter((card) =>
    card.className.includes("flex-col"),
  );
  expect(cards.map((card) => [card.getAttribute("aria-label")?.split(" session,")[0], card.parentElement!.className.includes("ms-[17px]")])).toEqual([
    [isolate("Tidy the changelog"), false],
    [isolate("Measure the first paint"), true],
  ]);
  expect(text()).toContain("Sessions (2)");
  // The line and the chip count the bound coordinator and the session under it.
  expect(text()).toContain("4 sessions in this project are under console sessions");
  expect(container.querySelector(`button[aria-label="Enter focus mode for ${isolate("Hub")}, 3 sessions under it"]`)).not.toBeNull();
  unmount();
});

it("a console session's focus mode nests a bound coordinator's own sessions under it", () => {
  const { container, text, unmount } = mount((h) => (
    <ConsoleSessionFocusView handlers={h} console={main} consoleSession={hub1} projects={[web, api]} sessions={withTeams} />
  ), withTeams);
  const cards = Array.from(container.querySelectorAll<HTMLElement>("div[role=button]")).filter((card) =>
    card.className.includes("flex-col"),
  );
  // Both projects have an idle session, so their names break the status tie.
  expect(cards.map((card) => [card.getAttribute("aria-label")?.split(" session,")[0], card.parentElement!.className.includes("ms-[17px]")])).toEqual([
    [isolate("Hub"), false],
    [isolate("Add idempotency keys"), false],
    [isolate("Rework the gallery"), false],
    [isolate("Chase the flaky test"), true],
    [isolate("Fix the layout"), false],
  ]);
  expect(text()).toContain("Sessions (4)");
  unmount();
});

it("project focus uses a clickable empty row beside its archive instead of a second empty heading", () => {
  const { container, handlers, unmount } = mount((h) => (
    <ProjectFocusView handlers={h} console={main} project={web} sessions={inProject(web.id).filter((s) => s.status === "archived")} owners={owners} />
  ));
  expect(Array.from(container.querySelectorAll("h2,h3")).some((heading) => heading.textContent === "No sessions yet")).toBe(false);
  const row = Array.from(container.querySelectorAll("button")).find((button) => button.textContent?.includes("No sessions yet"));
  expect(row).toBeDefined();
  act(() => row?.click());
  expect(handlers.onOpenDialog).toHaveBeenCalledWith({ kind: "new-session", console: main, project: web, binding: { kind: "unbound" } });
  unmount();
});

it.each([false, true])("console focus keeps its empty nested list compact (projects present: %s)", (hasProjects) => {
  const { container, handlers, unmount } = mount((h) => (
    <ConsoleSessionFocusView handlers={h} console={main} consoleSession={hub1} projects={hasProjects ? [web] : []} sessions={[hub1]} />
  ), [hub1]);
  expect(Array.from(container.querySelectorAll("h2,h3")).map((heading) => heading.textContent)).toEqual(["Main", "Sessions (0)"]);
  if (!hasProjects) {
    const row = Array.from(container.querySelectorAll("button")).find((button) => button.textContent?.includes("No projects yet"));
    expect(row).toBeDefined();
    act(() => row?.click());
    expect(handlers.onOpenDialog).toHaveBeenCalledWith({ kind: "new-project", console: main });
  }
  unmount();
});

it("combining project sessions replaces the console summary with cards carrying their root console colours", () => {
  onTestFinished(() => projectFocusIncludeConsoleSessions.set(false));
  const archivedChild = { ...underCoordinator, id: "archived-child", title: "An archived child of the live coordinator", status: "archived" as const };
  const { container, text, handlers } = mount((h) => (
    <ProjectFocusView handlers={h} console={main} project={web} sessions={[...withTeams.filter((s) => s.project_id === web.id), archivedChild]} owners={owners} />
  ));
  const toggle = container.querySelector<HTMLInputElement>('input[role="switch"]')!;
  expect(toggle.checked).toBe(false);
  expect(text()).toContain(archivedChild.title);
  act(() => toggle.click());
  expect(toggle.checked).toBe(true);
  expect(localStorage.getItem(PREFERENCE_KEYS.projectFocusIncludeConsoleSessions)).toBe("true");
  expect(text()).not.toContain("sessions in this project are under console sessions");
  expect(text()).toContain("Sessions (6)");
  const card = (title: string) => Array.from(container.querySelectorAll<HTMLElement>('div[role="button"]')).find((row) => row.getAttribute("aria-label")?.startsWith(isolate(title)))!;
  for (const session of [coordinator, underCoordinator]) {
    expect(card(session.title).querySelector(`[style*="--session-colour-light: ${sessionColourHex("teal", "light")}"]`)).not.toBeNull();
    expect(card(session.title).getAttribute("aria-label")).toContain(isolate(hub1.title));
  }
  expect(card(underCoordinator.title).getAttribute("aria-label")).toContain(isolate(coordinator.title));
  expect(card(underCoordinator.title).parentElement!.className).toContain("ms-[17px]");
  // A nested card bound to a console session names that owner, and the model line comes last.
  expect(card(underCoordinator.title).getAttribute("aria-label")).toMatch(new RegExp(`${isolate(hub1.title)}[^]*, Default model$`));
  // Under a bound coordinator with a console session above it, the card names the coordinator first, then the console
  // session.
  expect(card(underCoordinator.title).getAttribute("aria-label")).toMatch(new RegExp(`, Bound to ${isolate(coordinator.title)}, Bound to ${isolate(hub1.title)}, Default model$`));
  expect(card("Tidy the changelog").querySelector(".session-colour-dot")).toBeNull();
  expect(text()).toContain("An old bound spike");
  // Its coordinator is not archived, so it is listed on its own, as the full archive lists it.
  expect(text()).toContain(archivedChild.title);
  act(() => card(underCoordinator.title).click());
  expect(handlers.onSelectSession).toHaveBeenCalledWith(underCoordinator);
  act(() => toggle.click());
  expect(text()).toContain("4 sessions in this project are under console sessions");
  expect(text()).toContain(archivedChild.title);
  expect(localStorage.getItem(PREFERENCE_KEYS.projectFocusIncludeConsoleSessions)).toBeNull();
});

it.each(["project", "console"] as const)("%s focus previews ten archived parents, counts children and opens the full archive", (view) => {
  const parents = Array.from({ length: 10 }, (_, index) => sessionOf(`root-${index}`, main.id, web.id, `Archived parent ${index}`, "archived", { ended_at: index, bound_to: hub1.id }));
  const child = sessionOf("child", main.id, web.id, "Hidden archived child", "archived", { ended_at: 10, bound_to: parents[9].id });
  const context = [hub1, ...parents, child];
  const { container, text, handlers } = mount((h) => view === "project" ? (
    <ProjectFocusView handlers={h} console={main} project={web} sessions={context.filter((s) => s.project_id === web.id)} owners={owners} />
  ) : (
    <ConsoleSessionFocusView handlers={h} console={main} consoleSession={hub1} projects={[web]} sessions={context} />
  ), context);
  expect(text()).toContain("Archived (11)");
  const rows = Array.from(container.querySelectorAll<HTMLElement>('div[role="button"]'))
    .filter((row) => row.getAttribute("aria-label")?.includes("Archived parent"));
  expect(rows.map((row) => row.textContent?.match(/Archived parent \d/)?.[0])).toEqual(Array.from({ length: 10 }, (_, index) => `Archived parent ${9 - index}`));
  expect(text()).not.toContain(child.title);
  act(() => rows[0].click());
  expect(handlers.onSelectSession).toHaveBeenCalledWith(parents[9]);
  const viewAll = container.querySelector<HTMLElement>('[role="button"][aria-label="View all"]')!;
  act(() => viewAll.click());
  expect(handlers.onOpenArchive).toHaveBeenCalledWith(view === "project" ? { console: main.id, project: web.id } : { console: main.id, consoleSession: hub1.id });
});

it("project focus lists an archived child on its own while its parent is live, as the full archive does", () => {
  const parent = sessionOf("parent", main.id, web.id, "Parent", "idle");
  const child = sessionOf("child", main.id, web.id, "Listed child", "archived", { bound_to: parent.id });
  const { container, text } = mount((h) => (
    <ProjectFocusView handlers={h} console={main} project={web} sessions={[parent, child]} owners={owners} />
  ));
  expect(text()).toContain("Archived (1)");
  expect(text()).toContain(child.title);
  expect(container.querySelector('[role="button"][aria-label="View all"]')).toBeNull();
});

it.each([10, 11])("project focus offers View all for an archive of %s parents exactly when the preview omits one", (count) => {
  const archived = Array.from({ length: count }, (_, index) => sessionOf(`root-${index}`, main.id, web.id, `Parent ${index}`, "archived"));
  const { container } = mount((h) => (
    <ProjectFocusView handlers={h} console={main} project={web} sessions={archived} owners={owners} />
  ));
  expect(container.querySelector('[role="button"][aria-label="View all"]') !== null).toBe(count > 10);
});

it.each(["idle", "archived"] as const)("runs only the hovered text of an %s focus session, leaving its icons and menu still", (status) => {
  stubMarquee();
  const session = sessionOf("hover-session", main.id, web.id, "A long session title", status, { account_id: "work" });
  const { container } = mount((h) => (
    <ProjectFocusView handlers={h} console={main} project={web} sessions={[session]} owners={owners} />
  ));
  const row = Array.from(container.querySelectorAll<HTMLElement>('div[role="button"]'))
    .find((element) => element.getAttribute("aria-label")?.startsWith(isolate(session.title)))!;
  const labels = Array.from(row.querySelectorAll<HTMLElement>(".overflow-hidden.whitespace-nowrap"));
  expect(labels).toHaveLength(status === "idle" ? 2 : 1);
  expectIndependentMarquees(labels, [row, ...row.querySelectorAll("button, svg")]);
});

it("shows an archived preview's archive time instead of its context size", () => {
  const archived = sessionOf("old-window", main.id, web.id, "Old window", "archived", { ended_at: 1000, context: { tokens: 130000, window: 200000, used_percent: 65 } });
  const { container } = mount((h) => <ProjectFocusView handlers={h} console={main} project={web} sessions={[archived]} owners={owners} />);
  const row = Array.from(container.querySelectorAll<HTMLElement>('div[role="button"]')).find((element) => element.getAttribute("aria-label")?.startsWith(isolate(archived.title)))!;
  expect(row.querySelector("time")?.dateTime).toBe(new Date(1000).toISOString());
  expect(row.querySelector("time")?.closest('[role="img"]')?.getAttribute("aria-label")).toContain("Archived");
  expect(row.querySelector(`[data-variant] > ${partSelector.progressCircle}`)).toBeNull();
  expect(row.textContent).not.toContain("130K");
});

it("updates the context size on active cards and omits an unknown archive time", () => {
  let update!: () => void;
  const zeroContext = { tokens: 0 };
  const active = sessionOf("live-context", main.id, web.id, "Live context", "working", { context: zeroContext });
  const archived = sessionOf("old-context", main.id, web.id, "Old context", "archived", { ended_at: null, context: zeroContext });
  function View({ handlers }: { handlers: SidebarHandlers }) {
    const [session, setSession] = useState(active);
    update = () => setSession({ ...active, context: { tokens: 1200 } });
    return <ProjectFocusView handlers={handlers} console={main} project={web} sessions={[session, archived]} owners={owners} />;
  }
  const { container } = mount((handlers) => <View handlers={handlers} />);
  const row = (title: string) => Array.from(container.querySelectorAll<HTMLElement>('div[role="button"]')).find((element) => element.getAttribute("aria-label")?.startsWith(isolate(title)))!;
  const activeDescription = () => document.getElementById(row(active.title).getAttribute("aria-describedby")!);
  expect(activeDescription()?.querySelector('[role="img"]')?.getAttribute("aria-label")).toMatch(/^Created /);
  expect(row(archived.title).querySelector("time")).toBeNull();
  expect(row(archived.title).getAttribute("aria-describedby")).toBeNull();
  act(update);
  expect(activeDescription()?.querySelector('[role="img"]')?.getAttribute("aria-label")).toContain(`Context ${isolate("1,200")} tokens`);
});

it("unlocks a locked card without selecting it or changing its position", () => {
  const locked = sessionOf("web-locked", main.id, web.id, "Protected chore", "idle", { locked: true });
  const { container, handlers } = mount((h) => (
    <ProjectFocusView handlers={h} console={main} project={web} sessions={[locked]} owners={owners} />
  ));
  const button = container.querySelector<HTMLButtonElement>('button[aria-label^="Unlock "]')!;
  expect(button.closest("[data-locked=true]")).not.toBeNull();
  act(() => button.click());
  expect(handlers.onSetLocked).toHaveBeenCalledWith(locked, false);
  expect(handlers.onSelectSession).not.toHaveBeenCalled();
});

/** Opens the first project's actions menu and its Git submenu, and returns the Pull item. */
async function pullItemOf(container: HTMLElement): Promise<HTMLElement> {
  await act(async () => container.querySelector<HTMLElement>('button[aria-label^="Actions for project"]')!.click());
  const git = [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find((item) => item.textContent?.startsWith("Git"))!;
  await act(async () => {
    git.focus();
    git.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
  });
  return [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find((item) => item.textContent?.startsWith("Pull current branch"))!;
}

const focusPlacements = [
  ["a project's focus mode header", (h: SidebarHandlers) => <ProjectFocusView handlers={h} console={main} project={web} sessions={[]} owners={owners} />],
  ["a project group in a console session's focus mode", (h: SidebarHandlers) => <ConsoleSessionFocusView handlers={h} console={main} consoleSession={hub1} projects={[web]} sessions={sessions} />],
] as const;

it.each(focusPlacements.flatMap(([placement, render]) => [
  [placement, { branch: "main", upstream: null }, "No upstream", render],
  [placement, { branch: "abc1234", detached: true, upstream: null }, "Not on a branch", render],
] as const))("disables Pull current branch in %s when the git status is %j, with the reason %s", async (_placement, status, reason, render) => {
  const { container, handlers } = mount(render, sessions, undefined, [gitStatusOf(web.id, status)]);
  const pull = await pullItemOf(container);
  expect(pull.getAttribute("aria-disabled")).toBe("true");
  expect(pull.textContent).toContain(reason);
  await act(async () => pull.click());
  expect(handlers.onPullProjectBranch).not.toHaveBeenCalled();
});

it.each(focusPlacements)("offers Pull current branch in %s when the branch has an upstream", async (_placement, render) => {
  const { container, handlers } = mount(render, sessions, undefined, [gitStatusOf(web.id)]);
  const pull = await pullItemOf(container);
  expect(pull.getAttribute("aria-disabled")).not.toBe("true");
  await act(async () => pull.click());
  expect(handlers.onPullProjectBranch).toHaveBeenCalledExactlyOnceWith(web);
});

// The project menu's Memory item follows the memory setting, wherever the menu is: the focus header's and a console session's
// project heading's.
it.each(focusPlacements.flatMap(([placement, render]) => [[placement, true, render], [placement, false, render]] as const))("in %s the project menu offers Memory only while the memory setting is on (on: %s)", (_placement, on, render) => {
  const { container } = mount(render, sessions, undefined, [], { memory_enabled: on });
  act(() => container.querySelector<HTMLElement>('button[aria-label^="Actions for project"]')!.click());
  const labels = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].map((el) => el.querySelector(partSelector.itemLabel)?.textContent ?? el.textContent);
  expect(labels).toContain("Rename");
  expect(labels.includes("Memory")).toBe(on);
});
