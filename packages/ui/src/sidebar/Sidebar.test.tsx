// @vitest-environment jsdom
import { messageText } from "../i18n/catalog";
import React, { act, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, onTestFinished, vi } from "vitest";

import { partSelector } from "../primitives";
import { ChromeButton } from "../shell/ChromeButton";
import { Rail } from "../shell/Rail";
import { workspaceOf, projectOf, sessionOf } from "../fixtures/builders";
import { isolate } from "../i18n/isolate";
import { PANE_ID } from "../layout/paneOverlay";
import type { PanePeek } from "../layout/usePaneToggles";
import type { Agent, AgentAvailability, Session } from "../protocol";
import { DEFAULT_SESSION_ORDER } from "../sessions/order";
import { sessionOrderPreference } from "../store";
import { TestHost } from "../test/TestHost";
import { testDaemon } from "../test/testDaemon";
import { Sidebar } from "./Sidebar";
import type { FocusTarget, SidebarHandlers } from "./types";
import { TEST_AGENTS } from "../test/testProviders";
import { FAKE_FRAME_MS, fakeTimers, runOutTimers } from "../test/clock";
import { closeOpenTooltip, enter, openTooltip } from "../components/hint/tooltipTestSupport";
import { IS_MAC } from "../test/hosts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Reduced motion keeps the view's slide animation, which jsdom has no `animate` for, from playing.
window.matchMedia = ((query: string) => ({ matches: true, media: query })) as unknown as typeof window.matchMedia;

const main = workspaceOf("c-1", "Main");
const web = projectOf("p-web", main.id, "Website");
const hub1 = sessionOf("s-hub-1", main.id, undefined, "Hub", "idle", { colour: "teal" });
const hub2 = sessionOf("s-hub-2", main.id, undefined, "Hub 2", "idle", { colour: "pink" });
const sessions = [hub1, hub2, sessionOf("web-bound", main.id, web.id, "Fix the layout", "idle", { bound_to: hub1.id })];
// A bound coordinator (bound to a hub session, with sessions of its own), its two sessions and an
// unbound session beside it, to read the project list's three levels off.
const coordinator = sessionOf("web-coordinator", main.id, web.id, "Rework the gallery", "idle", { bound_to: hub1.id });
const team = [
  sessionOf("web-team-1", main.id, web.id, "Chase the flaky test", "idle", { bound_to: coordinator.id }),
  sessionOf("web-team-2", main.id, web.id, "Measure the first paint", "working", { bound_to: coordinator.id }),
];
const unbound = sessionOf("web-unbound", main.id, web.id, "Tidy the changelog", "interrupted");
const sidebarWidth = { width: 280, preferredWidth: 280, min: 280, max: 480, setWidth: () => {}, persist: () => {}, reset: () => {} };

beforeEach(() => {
  // Registered first, so it runs after the unmounts that `mountSidebar` registers.
  fakeTimers();
  // jsdom loads no stylesheet, so the token the floating card's pointer watch reads is declared here.
  document.documentElement.style.setProperty("--peek-gap", "8px");
});

/** The sidebar's props, and the sessions the stand-in daemon holds, which the sidebar reads from its store. */
type SidebarTestProps = Partial<ComponentProps<typeof Sidebar>> & { sessions?: Session[] };

const sessionMap = (list: Session[]) => new Map(list.map((session) => [session.id, session]));

function isExpanded(container: HTMLElement, projectId: string): boolean {
  return container.querySelector(`[data-list-motion="${projectId}"] [aria-expanded="true"]`) !== null;
}

function projectOrder(container: HTMLElement): (string | null)[] {
  return Array.from(container.querySelectorAll("[data-list-motion]"), (node) => node.getAttribute("data-list-motion"));
}

function toggleProject(container: HTMLElement, projectId: string): void {
  act(() => container.querySelector<HTMLElement>(`[data-list-motion="${projectId}"] [aria-expanded]`)!.click());
}

/** Mounts the sidebar over a stand-in daemon, `beside` next to it; `render` mounts it again with
 * other props. */
function mountSidebar(initial: SidebarTestProps, beside?: React.ReactNode) {
  const daemon = testDaemon({ state: { sessions: sessionMap(sessions) } });
  const handlers = { onFocus: vi.fn(), onOpenDialog: vi.fn(), onQuickCreateSession: vi.fn(), onOpenArchive: vi.fn(), onSelectSession: vi.fn(), onSwitchHubSession: vi.fn() } as unknown as SidebarHandlers;
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  onTestFinished(() => {
    // A tooltip left open would leave react-aria's warm-up set with no cooldown armed.
    closeOpenTooltip();
    // A held modifier outlives the sidebar, so a test that leaves it down must not carry it on.
    act(() => void window.dispatchEvent(new Event("blur")));
    act(() => root.unmount());
    container.remove();
  });
  const render = ({ sessions: held, ...props }: SidebarTestProps) =>
    act(() => {
      if (held) daemon.store.setState({ sessions: sessionMap(held) });
      root.render(
        <TestHost daemon={daemon}>
          {beside}
          <Sidebar {...handlers} projects={[web]} shownWorkspace={main} open sidebarWidth={sidebarWidth} {...props} />
        </TestHost>,
      );
    });
  render(initial);
  return { container, root, render, daemon, handlers };
}

it("announces a project filter's empty result once, clears it when matches return, and leaves focus in the field", async () => {
  const { container, root, render } = mountSidebar({});
  const mountedStatus = container.querySelector('[role="status"]');
  expect(mountedStatus?.textContent).toBe("");
  act(() => void container.querySelector<HTMLButtonElement>('button[aria-label="Filter projects"]')!.click());
  const input = document.querySelector<HTMLInputElement>('input[aria-label="Project name contains"]')!;
  expect(input).not.toBeNull();
  act(() => input.focus());
  const type = (value: string) => act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  runOutTimers();
  type("missing");
  expect(container.textContent).toContain(messageText("en", "sidebar.filter.noMatch"));
  const status = container.querySelector('[role="status"]');
  expect(status).not.toBeNull();
  expect(status).toBe(mountedStatus);
  expect(status!.closest('[aria-hidden="true"]')).toBeNull();
  expect(status!.textContent).toBe(messageText("en", "sidebar.filter.noMatch"));
  expect(document.activeElement).toBe(input);
  const visible = Array.from(container.querySelectorAll("span"))
    .find((node) => node.textContent === "No matching projects")!;
  expect(visible.parentElement!.getAttribute("aria-hidden")).toBe("true");

  const updates: MutationRecord[] = [];
  const observer = new MutationObserver((records) => updates.push(...records));
  observer.observe(status!, { childList: true, characterData: true, subtree: true });
  onTestFinished(() => observer.disconnect());
  type("missing again");
  render({});
  await act(async () => {});
  expect(container.querySelector('[role="status"]')).toBe(status);
  expect(updates).toHaveLength(0);

  type("Website");
  expect(status!.textContent).toBe("");
  type("missing");
  expect(status!.textContent).toBe(messageText("en", "sidebar.filter.noMatch"));
  type("");
  expect(status!.textContent).toBe("");
  expect(document.activeElement).toBe(input);
  render({ projects: [] });
  expect(status!.textContent).toBe("");
  act(() => root.unmount());
  await act(async () => void await vi.runAllTimersAsync());
  expect(vi.getTimerCount()).toBe(0);
});

/** Mounts the sidebar in `first`'s focus mode with focus on the control `pick` finds, then moves it
 * to `next`'s, as pressing that control does; returns what holds focus once the handoff has run,
 * and whether the control that held it is still in the document. */
async function focusAfterMove(first: FocusTarget, pick: (nav: HTMLElement) => HTMLElement | null, next: FocusTarget, destination: string): Promise<{ active: Element | null; pickedConnected: boolean }> {
  const { container, root, render } = mountSidebar({ focus: first });
  const picked = pick(container.querySelector("nav")!);
  act(() => picked?.focus());
  render({ focus: next });
  // Focus fell to the body with the control that held it, as in a browser.
  (document.activeElement as HTMLElement | null)?.blur();
  await act(async () => {
    await vi.waitFor(() => expect(document.activeElement?.matches(destination)).toBe(true));
  });
  const active = document.activeElement;
  const pickedConnected = picked?.isConnected ?? false;
  act(() => root.unmount());
  return { active, pickedConnected };
}

it("hands lost focus to the new current chip when one hub session's focus mode gives way to another's", async () => {
  const { active, pickedConnected } = await focusAfterMove(
    { hubSession: hub1 },
    (nav) => nav.querySelector<HTMLElement>("[role=group] button:not([data-switch-current])"),
    { hubSession: hub2 },
    "[data-switch-current]",
  );
  expect(active?.getAttribute("aria-label")).toBe(`${isolate("Hub 2")}, Done`);
  expect(active?.hasAttribute("data-switch-current")).toBe(true);
  // The focus mode is keyed, so the chip that was pressed is replaced rather than reused.
  expect(pickedConnected).toBe(false);
});

it("goes to the way out of focus mode when a project's focus mode gives way to a hub session's", async () => {
  const { active } = await focusAfterMove(
    { project: web },
    (nav) => nav.querySelector<HTMLElement>("button[aria-label^='Enter focus mode for']"),
    { hubSession: hub1 },
    "[data-focus-exit]",
  );
  expect(active?.hasAttribute("data-focus-exit")).toBe(true);
});

it.each([
  [true, 1],
  [false, 0],
])("reports a press inside the sidebar while it is hidden-docked, and only then (peeking: %s)", (peeking, calls) => {
  const onPeekPress = vi.fn();
  const { container, root } = mountSidebar({
    open: false,
    peek: peeking ? { active: false, keep: vi.fn(), leave: vi.fn() } : undefined,
    onPeekPress,
  });
  act(() => void container.querySelector("nav button")!.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true })));
  expect(onPeekPress).toHaveBeenCalledTimes(calls);
  act(() => root.unmount());
});

it("keeps the docked column while hidden, and uses the inset card only while a peek is up", () => {
  const hidden = mountSidebar({ open: false, peek: { active: false, keep: vi.fn(), leave: vi.fn() } });
  const hiddenClass = hidden.container.querySelector("nav")!.className;
  expect(hiddenClass.split(" ")).not.toContain("sidebar-docked:rounded-xl");
  expect(hiddenClass.split(" ")).not.toContain("sidebar-docked:start-[calc(var(--rail-width)+var(--peek-gap))]");
  act(() => hidden.root.unmount());

  const peeking = mountSidebar({ open: false, peek: { active: true, keep: vi.fn(), leave: vi.fn() } });
  const peekClass = peeking.container.querySelector("nav")!.className;
  expect(peekClass.split(" ")).toContain("sidebar-docked:rounded-xl");
  expect(peekClass.split(" ")).toContain("sidebar-docked:start-[calc(var(--rail-width)+var(--peek-gap))]");
  act(() => peeking.root.unmount());
});

it("positions a new hover card without motion, then enables its enter and leave transitions", () => {
  const originalMatchMedia = window.matchMedia;
  window.matchMedia = ((query: string) => ({ matches: false, media: query })) as unknown as typeof window.matchMedia;
  onTestFinished(() => { window.matchMedia = originalMatchMedia; });
  const peek = { active: false, keep: vi.fn(), leave: vi.fn() };
  const { container, render } = mountSidebar({ open: false, peek });
  render({ open: false, peek: { ...peek, active: true } });
  const nav = container.querySelector("nav")!;
  expect(nav.classList.contains("sidebar-docked:transition-none")).toBe(true);
  expect(nav.classList.contains("sidebar-docked:invisible")).toBe(true);
  // Fake timers run animation frames at 16ms intervals. The first paints the offscreen card;
  // the next applies the destination with its transition enabled.
  act(() => void vi.advanceTimersByTime(FAKE_FRAME_MS));
  expect(nav.classList.contains("sidebar-docked:invisible")).toBe(true);
  act(() => void vi.advanceTimersByTime(FAKE_FRAME_MS));
  expect(nav.classList.contains("sidebar-docked:transition-none")).toBe(false);
  expect(nav.classList.contains("sidebar-docked:invisible")).toBe(false);
  render({ open: false, peek });
  expect(nav.classList.contains("sidebar-docked:transition-none")).toBe(false);
  expect(nav.classList.contains("sidebar-docked:invisible")).toBe(true);
});

it("shows the workspace it is given, and a hover alone commits nothing", () => {
  const other = workspaceOf("c-2", "Other");
  const onPeekPress = vi.fn();
  const { container, root } = mountSidebar({
    shownWorkspace: other,
    open: false,
    peek: { active: true, keep: vi.fn(), leave: vi.fn() },
    onPeekPress,
  });
  expect(container.querySelector("nav")!.textContent).toContain("Other");
  act(() => void container.querySelector("nav")!.dispatchEvent(new MouseEvent("pointerover", { bubbles: true })));
  expect(onPeekPress).not.toHaveBeenCalled();
  act(() => root.unmount());
});

it("lists a project session's own sessions under it, and the binding badge only for a hub session's owner", () => {
  const { container, root } = mountSidebar({ sessions: [hub1, hub2, coordinator, ...team, unbound] });
  const rows = Array.from(container.querySelectorAll<HTMLElement>("[data-sessions] div[role=button]"));
  // The bound coordinator, which has work delegated to its team, is ranked against the unbound session as
  // ever (delegated before interrupted) and its own sessions follow it, ranked among themselves (done
  // before working).
  expect(rows.map((row) => row.getAttribute("aria-label"))).toEqual([
    `${isolate("Rework the gallery")} session, ${isolate(`${isolate("Claude Code")} (${isolate("Default")})`)}, Child sessions working, Bound to ${isolate("Hub")}, Default model`,
    `${isolate("Chase the flaky test")} session, ${isolate(`${isolate("Claude Code")} (${isolate("Default")})`)}, Done, Bound to ${isolate("Rework the gallery")}, Default model`,
    `${isolate("Measure the first paint")} session, ${isolate(`${isolate("Claude Code")} (${isolate("Default")})`)}, Working, Bound to ${isolate("Rework the gallery")}, Default model`,
    `${isolate("Tidy the changelog")} session, ${isolate(`${isolate("Claude Code")} (${isolate("Default")})`)}, Interrupted, Default model`,
  ]);
  const badges = rows.map((row) => row.querySelector(".session-colour-dot") !== null);
  expect(badges).toEqual([true, false, false, false]);
  // The two sessions of the team are inset under their owner, the other rows are not.
  expect(rows.map((row) => row.parentElement!.className.includes("ms-[17px]"))).toEqual([false, true, true, false]);
  act(() => root.unmount());
});

it("lists a session of a kind it does not know with no project among the workspace's sessions, with no hub session's colour badge", () => {
  const odd = { ...sessionOf("s-odd", main.id, undefined, "Odd hub", "idle", { colour: "teal" }), kind: "from_a_newer_daemon" };
  const { container } = mountSidebar({ sessions: [hub1, odd, unbound] });
  const heading = Array.from(container.querySelectorAll("h3, h2")).find((node) => node.textContent?.startsWith("Hub sessions"));
  expect(heading?.textContent).toBe("Hub sessions (2)");
  const rowOf = (title: string) => Array.from(container.querySelectorAll<HTMLElement>("div[role=button]")).find((row) => row.getAttribute("aria-label")?.includes(title));
  // Listed among the workspace's sessions, not among the project's.
  expect(rowOf("Odd hub")).toBeDefined();
  expect(rowOf("Odd hub")!.closest("[data-sessions]")).toBeNull();
  expect(rowOf("Tidy the changelog")!.closest("[data-sessions]")).not.toBeNull();
  // The colour badge is a hub session's own.
  expect(rowOf("Odd hub")!.querySelector(".session-colour-dot")).toBeNull();
  expect(rowOf("Hub")!.querySelector(".session-colour-dot")).not.toBeNull();
});

it("names a row whose process cannot be reached Reconnecting, ranked by the status it stores", () => {
  const pending = sessionOf("web-pending", main.id, web.id, "Watch the build", "working", { holder_link: "pending" });
  const { container, root } = mountSidebar({ sessions: [unbound, pending] });
  const rows = Array.from(container.querySelectorAll<HTMLElement>("[data-sessions] div[role=button]"));
  expect(rows.map((row) => row.getAttribute("aria-label"))).toEqual([
    `${isolate("Watch the build")} session, ${isolate(`${isolate("Claude Code")} (${isolate("Default")})`)}, Reconnecting, Default model`,
    `${isolate("Tidy the changelog")} session, ${isolate(`${isolate("Claude Code")} (${isolate("Default")})`)}, Interrupted, Default model`,
  ]);
  const spinner = rows[0].querySelector(partSelector.spinner)!;
  expect(spinner.classList.contains("text-app-muted")).toBe(true);
  expect(spinner.closest("[aria-hidden=true]")).not.toBeNull();
  expect(rows[0].innerHTML).not.toMatch(/animate-spin|tint-warning-fg/);
  act(() => root.unmount());
});

/** The floating sidebar card in a 1440x800 window with a 48px rail and an 8px gap: x 56..336 and
 * y 48..792, with the real toggle and the real rail beside it. `Sidebar` is what arms the pointer
 * watch, and the toggle's and the avatars' attributes are what it matches on. */
function mountPeeking() {
  let slideAway: ReturnType<typeof setTimeout> | undefined;
  const hide = vi.fn();
  const peek = {
    active: true,
    keep: vi.fn(() => clearTimeout(slideAway)),
    leave: vi.fn(() => {
      clearTimeout(slideAway);
      slideAway = setTimeout(() => hide(), SLIDE_AWAY_MS);
    }),
  } satisfies Pick<PanePeek, "active" | "keep" | "leave">;
  // `Rail` reads the platform for its notifications bell, which a browser without the capability omits.
  const beside = (
    <>
      <ChromeButton label="Toggle" onPress={() => {}} controls={PANE_ID.sidebar}>
        <svg />
      </ChromeButton>
      <Rail
        workspaces={[main]}
        currentWorkspaceId={main.id}
        onSelectWorkspace={vi.fn()}
        onWorkspaceEnter={vi.fn()}
        onWorkspaceLeave={vi.fn()}
        hoverOpensSidebar
        remoteDevicesShown={false}
        onOpenRemoteDevices={() => {}}
        onOpenScheduledTasks={() => {}}
        onOpenDialog={vi.fn()}
        onSelectSession={vi.fn()}
        onOpenArchive={vi.fn()}
        waitingCount={0}
        onNextWaiting={vi.fn()}
        onOpenProcesses={() => true}
        onOpenSettings={vi.fn()}
        onOpenSettingsAt={vi.fn()}
        focusTerminal={vi.fn()}
        onDemand={false}
        away={false}
      />
    </>
  );
  const { container } = mountSidebar({ open: false, peek }, beside);
  const pane = container.querySelector<HTMLElement>("[data-pane=sidebar]")!;
  Object.defineProperties(pane, { offsetLeft: { value: 56 }, offsetWidth: { value: 280 }, offsetTop: { value: 48 }, offsetHeight: { value: 744 } });
  pane.getBoundingClientRect = () => ({ top: 48, bottom: 792, left: 56, right: 336 }) as DOMRect;
  const pointer = (type: string, init: MouseEventInit = {}) => {
    const event = new MouseEvent(type, { bubbles: true, ...init });
    Object.defineProperty(event, "pointerType", { value: "mouse" });
    return event;
  };
  const on = (element: Element, clientX: number, clientY: number) =>
    act(() => void element.dispatchEvent(pointer("pointermove", { clientX, clientY })));
  return {
    peek,
    hide,
    leavePane: () => act(() => void pane.dispatchEvent(pointer("pointerout"))),
    avatar: () => container.querySelector("[data-region=rail] button[aria-label*=Main]")!,
    onToggle: (x: number, y: number) => on(container.querySelector("[data-pane-toggle] svg")!, x, y),
    onAvatar: (x: number, y: number) => on(container.querySelector("[data-region=rail] button[aria-label*=Main] span")!, x, y),
    onContent: (x: number, y: number) => on(document.body, x, y),
  };
}
const SLIDE_AWAY_MS = 200;
const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

it("watches the pointer while its card floats, and lets the card go once the pointer is off it", () => {
  const { peek, hide, onContent } = mountPeeking();
  onContent(400, 300);
  expect(peek.leave).toHaveBeenCalledTimes(1);
  wait(SLIDE_AWAY_MS);
  expect(hide).toHaveBeenCalledTimes(1);
});

it("keeps the card when the pointer goes from its toggle down through the gap above it", () => {
  const { peek, hide, onToggle, onContent } = mountPeeking();
  onToggle(100, 20);
  onToggle(101, 22);
  // The toggle sits in the top bar, which is outside the card, yet the pointer on it is not leaving.
  expect(peek.leave).not.toHaveBeenCalled();
  // The bar's lower edge is the card's top less the gap: the pointer is still over the bar (outside)
  // for a move, then in the gap, which cancels the slide-away the bar's move armed.
  onContent(120, 38);
  onContent(120, 44);
  runOutTimers();
  expect(hide).not.toHaveBeenCalled();
});

it("keeps the card when the pointer moves 3px from it into the gap above it", () => {
  const { hide, leavePane, onContent } = mountPeeking();
  onContent(120, 51);
  leavePane();
  onContent(120, 48 - 3);
  runOutTimers();
  expect(hide).not.toHaveBeenCalled();
});

it("keeps the card while the pointer rests on a workspace's avatar on the rail, and lets it go off it", () => {
  const { peek, hide, onAvatar, onContent } = mountPeeking();
  onAvatar(24, 100);
  onAvatar(25, 101);
  runOutTimers();
  expect(peek.leave).not.toHaveBeenCalled();
  expect(hide).not.toHaveBeenCalled();
  onContent(24, 300);
  wait(SLIDE_AWAY_MS);
  expect(hide).toHaveBeenCalledTimes(1);
});

it("lets the card go once the pointer is off the card, its gap, its toggle and the avatars", () => {
  const { peek, hide, onToggle, onContent } = mountPeeking();
  onToggle(100, 20);
  expect(peek.leave).not.toHaveBeenCalled();
  onContent(400, 20);
  expect(peek.leave).toHaveBeenCalledTimes(1);
  wait(SLIDE_AWAY_MS);
  expect(hide).toHaveBeenCalledTimes(1);
});


it("updates a session's visible and accessible name as the daemon title changes", () => {
  const session = { ...sessions[2], terminal_title: "Explain the gallery" };
  const { container, render } = mountSidebar({ sessions: [hub1, session] });
  const row = () => container.querySelector<HTMLElement>(`[data-list-motion="${session.id}"] [role="button"]`)!;
  const first = `${isolate("Explain the gallery")}｜${isolate(session.title)}`;
  expect(row().textContent).toContain(first);
  expect(row().getAttribute("aria-label")).toContain(isolate(first));
  render({ sessions: [hub1, { ...session, terminal_title: "Compare layouts" }] });
  const changed = `${isolate("Compare layouts")}｜${isolate(session.title)}`;
  expect(row().textContent).toContain(changed);
  expect(row().getAttribute("aria-label")).toContain(isolate(changed));
  render({ sessions: [hub1, { ...session, terminal_title: undefined }] });
  expect(row().textContent).toContain(session.title);
  expect(row().textContent).not.toContain("｜");
});


it("uses the card entry alone for a new workspace, then animates switches while the card is visible", () => {
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => setTimeout(() => callback(0), FAKE_FRAME_MS));
  vi.stubGlobal("cancelAnimationFrame", clearTimeout);
  const originalAnimate = HTMLElement.prototype.animate;
  const animate = vi.fn();
  HTMLElement.prototype.animate = animate;
  onTestFinished(() => {
    if (originalAnimate) HTMLElement.prototype.animate = originalAnimate;
    else Reflect.deleteProperty(HTMLElement.prototype, "animate");
    vi.unstubAllGlobals();
  });
  const peek = { active: false, keep: vi.fn(), leave: vi.fn() };
  const other = workspaceOf("c-2", "Other");
  const { render } = mountSidebar({ peek, projects: [], sessions: [] });
  render({ shownWorkspace: other, peek: { ...peek, active: true }, projects: [], sessions: [] });
  expect(animate).not.toHaveBeenCalled();
  act(() => void vi.advanceTimersByTime(FAKE_FRAME_MS));
  act(() => void vi.advanceTimersByTime(FAKE_FRAME_MS));
  render({ shownWorkspace: main, peek: { ...peek, active: true }, projects: [], sessions: [] });
  expect(animate).toHaveBeenCalledOnce();
  expect(animate).toHaveBeenCalledWith(
    [{ transform: "translateY(6px)", opacity: 0 }, {}],
    { duration: 240, easing: "cubic-bezier(0.2, 0, 0, 1)" },
  );
});


it("switches focused hub sessions immediately and fades up when switching workspaces", () => {
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  const originalAnimate = HTMLElement.prototype.animate;
  const animate = vi.fn();
  HTMLElement.prototype.animate = animate;
  onTestFinished(() => {
    if (originalAnimate) HTMLElement.prototype.animate = originalAnimate;
    else Reflect.deleteProperty(HTMLElement.prototype, "animate");
    vi.unstubAllGlobals();
  });

  const other = workspaceOf("c-2", "Other");
  const { container, render } = mountSidebar({ focus: { hubSession: hub1 } });
  const currentName = () => container.querySelector('[aria-current="true"]')?.getAttribute("aria-label");
  const expectEntryFrom = (transform: string) => {
    expect(animate).toHaveBeenCalledExactlyOnceWith([{ transform, opacity: 0 }, {}], expect.anything());
    animate.mockClear();
  };
  expect(currentName()).toBe(`${isolate("Hub")}, Done`);

  const focus = { hubSession: hub2 };
  render({ focus });
  expect(currentName()).toBe(`${isolate("Hub 2")}, Done`);
  expect(animate).not.toHaveBeenCalled();

  render({ focus, page: { label: "Remote devices", content: <div /> } });
  expect(container.querySelector("nav")?.getAttribute("aria-label")).toBe("Remote devices");
  expectEntryFrom("translateX(calc(-1 * var(--view-shift)))");
  render({ focus });
  expect(currentName()).toBe(`${isolate("Hub 2")}, Done`);
  expectEntryFrom("translateX(var(--view-shift))");

  render({ shownWorkspace: other, projects: [] });
  expectEntryFrom("translateY(6px)");
});


it("cuts a running view-switch animation short when reduced motion is requested", () => {
  const preference = new EventTarget() as MediaQueryList;
  Object.defineProperty(preference, "matches", { value: false, writable: true });
  vi.stubGlobal("matchMedia", () => preference);
  const originalAnimate = HTMLElement.prototype.animate;
  const cancel = vi.fn();
  const animate = vi.fn(() => ({ cancel }));
  HTMLElement.prototype.animate = animate as unknown as typeof HTMLElement.prototype.animate;
  onTestFinished(() => {
    if (originalAnimate) HTMLElement.prototype.animate = originalAnimate;
    else Reflect.deleteProperty(HTMLElement.prototype, "animate");
    vi.unstubAllGlobals();
  });
  const other = workspaceOf("c-2", "Other");
  const { render } = mountSidebar({ projects: [], sessions: [] });
  render({ shownWorkspace: other, projects: [], sessions: [] });
  expect(animate).toHaveBeenCalledOnce();
  expect(cancel).not.toHaveBeenCalled();
  act(() => {
    Object.defineProperty(preference, "matches", { value: true });
    preference.dispatchEvent(new Event("change"));
  });
  expect(cancel).toHaveBeenCalledOnce();
  render({ shownWorkspace: main, projects: [], sessions: [] });
  expect(animate).toHaveBeenCalledOnce();
});


it("orders project groups by their sessions' priority and follows status changes from the daemon", () => {
  onTestFinished(() => {
    act(() => vi.runOnlyPendingTimers());
    expect(vi.getTimerCount()).toBe(0);
  });
  const alpha = projectOf("p-alpha", main.id, "Alpha");
  const beta = projectOf("p-beta", main.id, "Beta");
  const a = sessionOf("s-alpha", main.id, alpha.id, "Alpha task", "working");
  const b = sessionOf("s-beta", main.id, beta.id, "Beta task", "idle");
  const { container, daemon } = mountSidebar({ projects: [alpha, beta], sessions: [a, b] });
  const order = () => Array.from(container.querySelectorAll<HTMLElement>("[data-list-motion]"))
    .map((row) => row.dataset.listMotion).filter((id) => id === alpha.id || id === beta.id);
  expect(order()).toEqual([beta.id, alpha.id]);

  const background = { ...b, background_tasks: [{ id: "watch" }] };
  act(() => daemon.store.setState({ sessions: sessionMap([a, background]) }));
  expect(order()).toEqual([beta.id, alpha.id]);

  const idle = { ...a, status: "idle" as const };
  act(() => daemon.store.setState({ sessions: sessionMap([idle, background]) }));
  expect(order()).toEqual([alpha.id, beta.id]);

  act(() => daemon.store.setState({ sessions: sessionMap([idle, { ...b, status: "waiting_user" }]) }));
  expect(order()).toEqual([beta.id, alpha.id]);
});

it("expands only projects with unarchived sessions and keeps interrupted projects undimmed", () => {
  onTestFinished(() => {
    act(() => vi.runOnlyPendingTimers());
    expect(vi.getTimerCount()).toBe(0);
  });
  const stopped = projectOf("p-stopped", main.id, "Stopped");
  const archived = projectOf("p-archived", main.id, "Archived", { pinned: true });
  const empty = projectOf("p-empty", main.id, "Empty");
  const { container } = mountSidebar({
    projects: [archived, empty, stopped, web],
    sessions: [
      sessionOf("s-stopped", main.id, stopped.id, "Stopped task", "interrupted"),
      sessionOf("s-archived", main.id, archived.id, "Old task", "archived"),
      ...sessions,
    ],
  });
  const press = (label: string) => act(() => container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!.click());
  expect([web, stopped, archived, empty].map((project) => isExpanded(container, project.id))).toEqual([true, true, false, false]);
  press("Collapse all projects");
  press("Expand projects with unarchived sessions");
  const groups = Array.from(container.querySelectorAll<HTMLElement>("[data-list-motion]")).filter((row) =>
    [stopped.id, archived.id, empty.id, web.id].includes(row.dataset.listMotion!),
  );
  expect(groups.map((row) => row.dataset.listMotion)).toEqual([web.id, stopped.id, archived.id, empty.id]);
  expect(groups.map((row) => row.hasAttribute("data-inactive"))).toEqual([false, false, true, true]);
  expect(groups.map((row) => row.querySelector('[aria-expanded="true"]') !== null)).toEqual([true, true, false, false]);
});


it("shows existing rows immediately when switching workspaces and animates additions within the workspace", () => {
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  const originalAnimate = HTMLElement.prototype.animate;
  const animate = vi.fn();
  HTMLElement.prototype.animate = animate;
  onTestFinished(() => {
    if (originalAnimate) HTMLElement.prototype.animate = originalAnimate;
    else Reflect.deleteProperty(HTMLElement.prototype, "animate");
    vi.unstubAllGlobals();
  });
  const other = workspaceOf("c-2", "Other");
  const app = projectOf("p-app", other.id, "App");
  const otherHub = sessionOf("s-other", other.id, undefined, "Other hub", "idle");
  const projects = [web, app];
  const held = [...sessions, otherHub];
  const { render } = mountSidebar({ projects, sessions: held });
  const presenceCalls = () => animate.mock.calls.filter(([frames]) => "opacity" in frames[0] && "transform" in frames[0] && frames[0].transform.includes("translateX"));
  expect(presenceCalls()).toHaveLength(0);
  render({ shownWorkspace: other, projects, sessions: held });
  expect(presenceCalls()).toHaveLength(0);
  render({ shownWorkspace: main, projects, sessions: held });
  expect(presenceCalls()).toHaveLength(0);

  const added = projectOf("p-added", main.id, "Added");
  const addedHub = sessionOf("s-added", main.id, undefined, "Added hub", "idle");
  animate.mockClear();
  render({ projects: [...projects, added], sessions: [...held, addedHub] });
  expect(presenceCalls()).toHaveLength(2);
  expect(animate.mock.contexts.map((element) => (element as HTMLElement).dataset.listMotion)).toEqual(expect.arrayContaining([added.id, addedHub.id]));
});


it("animates project contents when folded, making departing controls inert and clearing rapid reversals", () => {
  const preference = new EventTarget() as MediaQueryList;
  Object.defineProperty(preference, "matches", { value: false, writable: true });
  vi.stubGlobal("matchMedia", () => preference);
  const originalHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight")!;
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
    configurable: true,
    get(this: HTMLElement) { return this.classList.contains("flow-root") && this.firstElementChild?.hasAttribute("data-sessions") ? 100 : 0; },
  });
  const originalAnimate = HTMLElement.prototype.animate;
  const animate = vi.fn((_frames: Keyframe[], _options: KeyframeAnimationOptions) => ({ cancel: vi.fn(), onfinish: null as (() => void) | null }));
  HTMLElement.prototype.animate = animate as unknown as typeof HTMLElement.prototype.animate;
  onTestFinished(() => {
    if (originalAnimate) HTMLElement.prototype.animate = originalAnimate;
    else Reflect.deleteProperty(HTMLElement.prototype, "animate");
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", originalHeight);
    vi.unstubAllGlobals();
  });
  const { container } = mountSidebar({ sessions });
  const group = container.querySelector<HTMLElement>(`[data-list-motion="${web.id}"]`)!;
  expect(group.querySelector("[data-sessions]")).not.toBeNull();
  expect(animate).not.toHaveBeenCalled();
  const bodyList = group.querySelector<HTMLElement>("[data-sessions]")!.parentElement!;
  const presenceCalls = () => animate.mock.calls.filter(([frames]) => frames[0].opacity !== undefined);
  toggleProject(container, web.id);
  expect(bodyList.style.overflowY).toBe("clip");
  expect(animate.mock.calls.some(([frames]) => frames[0].height === "100px" && frames[1].height === "0px")).toBe(true);
  expect(group.querySelector('[data-list-motion="web-bound"]')).toBeNull();
  const ghost = group.querySelector<HTMLElement>("[data-list-motion-ghost]")!;
  expect(ghost).not.toBeNull();
  expect(ghost.hasAttribute("inert")).toBe(true);
  expect(ghost.getAttribute("aria-hidden")).toBe("true");
  expect(ghost.textContent).toContain("Fix the layout");
  expect(presenceCalls()[0]).toEqual([
    [{ opacity: 1, transform: "none" }, { opacity: 0, transform: "translateY(-8px)" }],
    { duration: 300, easing: "cubic-bezier(0.4, 0, 0.2, 1)" },
  ]);
  toggleProject(container, web.id);
  expect(group.querySelector("[data-list-motion-ghost]")).toBeNull();
  expect(group.querySelector('[data-list-motion="web-bound"]')).not.toBeNull();
  expect(presenceCalls()[1][0]).toEqual([{ opacity: 0, transform: "translateY(-8px)" }, { opacity: 1, transform: "none" }]);
  toggleProject(container, web.id);
  act(() => animate.mock.results.filter((_, index) => animate.mock.calls[index][0][0].opacity === 1).at(-1)?.value.onfinish?.());
  expect(group.querySelector("[data-list-motion-ghost]")).toBeNull();
  toggleProject(container, web.id);
  toggleProject(container, web.id);
  expect(group.querySelector("[data-list-motion-ghost]")).not.toBeNull();
  act(() => {
    Object.defineProperty(preference, "matches", { value: true });
    preference.dispatchEvent(new Event("change"));
  });
  expect(group.querySelector("[data-list-motion-ghost]")).toBeNull();
  const count = animate.mock.calls.length;
  toggleProject(container, web.id);
  toggleProject(container, web.id);
  expect(animate).toHaveBeenCalledTimes(count);
});


it("keeps a manual fold across session updates that leave the project's activity unchanged, and across workspace switches", () => {
  const other = workspaceOf("c-2", "Other");
  const added = projectOf("p-added", other.id, "Added");
  const { container, render } = mountSidebar({ projects: [], sessions: [] });
  const projects = [web, added];
  const held = [sessionOf("s-added", other.id, added.id, "Added task", "interrupted"), ...sessions];
  render({ projects, sessions: held });
  expect(isExpanded(container, web.id)).toBe(true);
  toggleProject(container, web.id);
  const second = sessionOf("web-second", main.id, web.id, "Second task", "idle");
  render({ projects, sessions: [...held, second] });
  expect(isExpanded(container, web.id)).toBe(false);
  render({ projects, sessions: [...held, { ...second, status: "archived" }] });
  expect(isExpanded(container, web.id)).toBe(false);
  render({ projects, sessions: held, shownWorkspace: other });
  expect(isExpanded(container, added.id)).toBe(true);
  render({ projects, sessions: held, shownWorkspace: main });
  expect(isExpanded(container, web.id)).toBe(false);
});

it("expands a collapsed project on its first unarchived session and collapses it when the last one goes", () => {
  const empty = projectOf("p-empty", main.id, "Empty");
  const { container, render } = mountSidebar({ projects: [], sessions: [] });
  const projects = [web, empty];
  render({ projects, sessions });
  expect(isExpanded(container, empty.id)).toBe(false);
  const task = sessionOf("s-empty", main.id, empty.id, "New task", "idle");
  render({ projects, sessions: [...sessions, task] });
  expect(isExpanded(container, empty.id)).toBe(true);
  render({ projects, sessions: [...sessions, { ...task, status: "archived" }] });
  expect(isExpanded(container, empty.id)).toBe(false);
  render({ projects, sessions: [...sessions, task] });
  expect(isExpanded(container, empty.id)).toBe(true);
  render({ projects, sessions });
  expect(isExpanded(container, empty.id)).toBe(false);
});

it("follows a project's sessions while a hub session's focus mode replaces the list", () => {
  const { container, render } = mountSidebar({ projects: [], sessions: [] });
  const projects = [web];
  render({ projects, sessions });
  toggleProject(container, web.id);
  expect(isExpanded(container, web.id)).toBe(false);
  // Inside focus mode, its last session is archived and a new one is opened: the project went
  // inactive and back, so it comes back expanded although it was collapsed by hand.
  const archived = sessions.map((session) => (session.project_id === web.id ? { ...session, status: "archived" as const } : session));
  const bound = sessionOf("web-new", main.id, web.id, "New task", "idle", { bound_to: hub1.id });
  render({ projects, sessions, focus: { hubSession: hub1 } });
  render({ projects, sessions: archived, focus: { hubSession: hub1 } });
  render({ projects, sessions: [...archived, bound], focus: { hubSession: hub1 } });
  render({ projects, sessions: [...archived, bound], focus: undefined });
  expect(isExpanded(container, web.id)).toBe(true);
});

it("says no agent is installed in the workspace's sessions with a neutral glyph, not a warning one", () => {
  const { container, daemon } = mountSidebar({});
  const none = new Map<Agent, AgentAvailability>(TEST_AGENTS.map((agent) => [agent as Agent, { agent, availability: "unavailable", default_account_dir: null } as AgentAvailability]));
  act(() => daemon.store.setState({ agentAvailability: none }));
  const row = [...container.querySelectorAll(partSelector.emptyState)].find((node) => node.textContent?.includes("No agent found on"))!;
  expect(row).toBeDefined();
  expect(row.querySelector("svg")?.classList.contains("lucide-bot-off")).toBe(true);
  expect(row.querySelector("svg.lucide-triangle-alert")).toBeNull();
  expect(row.closest("button")).toBeNull();
});


it.each(["list", "focus"] as const)("%s project emptiness explains unavailable agents and restores creation when one is added", (view) => {
  const { container, daemon, render, handlers } = mountSidebar({ sessions: [hub1] });
  if (view === "list") toggleProject(container, web.id);
  else render({ sessions: [hub1], focus: { project: web } });
  const rows = () => [...container.querySelectorAll<HTMLElement>(partSelector.emptyState)];
  const assertBlocked = (message: string, icon: string) => {
    const blocked = rows().filter((row) => row.textContent?.includes(message));
    expect(blocked).toHaveLength(view === "list" ? 2 : 1);
    for (const row of blocked) {
      expect(row.querySelector(`svg.lucide-${icon}`)).not.toBeNull();
      expect(row.closest("button")).toBeNull();
    }
    expect(container.textContent).not.toContain(messageText("en", "sidebar.noSessions"));
    expect(container.querySelector<HTMLButtonElement>('button[aria-label="New session"]')?.disabled).toBe(true);
  };
  const availability = (available: boolean) => new Map<Agent, AgentAvailability>(TEST_AGENTS.map((agent) => [agent, { agent, availability: available ? "available" : "unavailable", default_account_dir: null }]));
  act(() => daemon.store.setState({ agentAvailability: availability(false) }));
  assertBlocked("No agent found on", "bot-off");
  act(() => daemon.store.setState((state) => ({ agentAvailability: availability(true), settings: { ...state.settings, added_agents: [] } })));
  assertBlocked("No agent added", "bot");
  act(() => daemon.store.setState((state) => ({ settings: { ...state.settings, added_agents: [TEST_AGENTS[0]] } })));
  const row = rows().find((row) => row.textContent?.includes("No sessions yet"));
  expect(row).toBeDefined();
  act(() => row!.querySelector<HTMLButtonElement>("button")!.click());
  expect(handlers.onOpenDialog).toHaveBeenCalledWith({ kind: "new-session", workspace: main, project: web, binding: { kind: view === "list" ? "choose" : "unbound" } });
});

it("orders the inactive projects by when an archived session of each ended last, with Recently used chosen", () => {
  onTestFinished(() => sessionOrderPreference.set(DEFAULT_SESSION_ORDER));
  const alpha = projectOf("p-alpha", main.id, "Alpha");
  const beta = projectOf("p-beta", main.id, "Beta");
  const archived = [
    sessionOf("alpha-archived", main.id, alpha.id, "Older", "archived", { started_at: 1_000, ended_at: 2_000 }),
    sessionOf("beta-archived", main.id, beta.id, "Newer", "archived", { started_at: 500, ended_at: 3_000 }),
  ];
  const { container } = mountSidebar({ projects: [alpha, beta], sessions: archived });
  expect(projectOrder(container)).toEqual(["p-alpha", "p-beta"]);
  act(() => sessionOrderPreference.set({ ...DEFAULT_SESSION_ORDER, inactiveProjects: "used" }));
  expect(projectOrder(container)).toEqual(["p-beta", "p-alpha"]);
});

const createKey = (init: { shift?: boolean } = {}): KeyboardEvent => {
  const event = new KeyboardEvent("keydown", {
    key: "n", code: "KeyN", ...(IS_MAC ? { metaKey: true } : { ctrlKey: true }),
    shiftKey: init.shift ?? false, cancelable: true, bubbles: true,
  });
  act(() => void window.dispatchEvent(event));
  // The modifier is let go again, which would otherwise leave every "+" in its quick form.
  act(() => void window.dispatchEvent(new KeyboardEvent("keyup")));
  return event;
};

const workspaceTarget = { kind: "new-hub-session", workspace: main };

it("creates a hub session in the shown workspace from the creation shortcuts outside focus mode, once per press", () => {
  const { handlers } = mountSidebar({ sessions: [hub1] });
  expect(createKey().defaultPrevented).toBe(true);
  expect(handlers.onOpenDialog).toHaveBeenCalledExactlyOnceWith(workspaceTarget);
  expect(handlers.onQuickCreateSession).not.toHaveBeenCalled();
  expect(createKey({ shift: true }).defaultPrevented).toBe(true);
  expect(handlers.onQuickCreateSession).toHaveBeenCalledExactlyOnceWith(workspaceTarget);
  expect(handlers.onOpenDialog).toHaveBeenCalledTimes(1);
});

it("targets the workspace the sidebar shows when it switches", () => {
  const other = workspaceOf("c-2", "Other");
  const { handlers, render } = mountSidebar({});
  render({ shownWorkspace: other });
  createKey();
  expect(handlers.onOpenDialog).toHaveBeenCalledExactlyOnceWith({ kind: "new-hub-session", workspace: other });
});

it("creates in a project from the creation shortcuts in its focus mode alone, with no workspace header registering a second time", () => {
  const { container, handlers } = mountSidebar({ focus: { project: web } });
  expect(container.querySelector('button[aria-label="New hub session"]')).toBeNull();
  createKey();
  expect(handlers.onOpenDialog).toHaveBeenCalledExactlyOnceWith({ kind: "new-session", workspace: main, project: web, binding: { kind: "unbound" } });
  createKey({ shift: true });
  expect(handlers.onQuickCreateSession).toHaveBeenCalledExactlyOnceWith({ kind: "new-session", workspace: main, project: web, binding: { kind: "unbound" } });
});

it("hands the creation shortcuts to a hub session's focus mode, not to the workspace header", () => {
  const { container, handlers } = mountSidebar({ sessions: [hub1], focus: { hubSession: hub1 } });
  expect(container.querySelector('button[aria-label="New hub session"]')).toBeNull();
  expect(document.querySelector('[role="menu"]')).toBeNull();
  createKey();
  // The focus header's project menu answered the press: it is the only registration.
  expect(document.querySelector('[role="menu"]')).not.toBeNull();
  expect(handlers.onOpenDialog).not.toHaveBeenCalled();
  expect(handlers.onQuickCreateSession).not.toHaveBeenCalled();
});

it("gives the shortcut back to the workspace header once focus mode is left, and takes it away when it is entered", () => {
  const { handlers, render } = mountSidebar({ sessions: [hub1], focus: { project: web } });
  render({ sessions: [hub1], focus: undefined });
  createKey();
  expect(handlers.onOpenDialog).toHaveBeenCalledExactlyOnceWith(workspaceTarget);
  render({ sessions: [hub1], focus: { project: web } });
  createKey();
  expect(handlers.onOpenDialog).toHaveBeenCalledTimes(2);
  expect(handlers.onOpenDialog).toHaveBeenLastCalledWith(expect.objectContaining({ kind: "new-session", project: web }));
});

it.each([false, true])("shows the creation shortcut in the workspace header's tooltip (modifier held: %s)", (held) => {
  const { container } = mountSidebar({});
  // The hover is put on the plain button first: the helper's pointer carries no modifier, which would let the hold go.
  enter(container.querySelector('button[aria-label="New hub session"]')!);
  runOutTimers();
  if (held) act(() => void window.dispatchEvent(new KeyboardEvent("keydown", IS_MAC ? { metaKey: true } : { ctrlKey: true })));
  const tooltip = openTooltip();
  // The label alone: "New hub session" is also a prefix of the quick label.
  expect(tooltip?.firstElementChild?.firstElementChild?.textContent).toBe(held ? messageText("en", "sidebar.hubSessions.newQuick") : messageText("en", "sidebar.hubSessions.new"));
  const keys = tooltip?.querySelector("kbd")?.getAttribute("aria-label") ?? "";
  expect(keys.endsWith("+N")).toBe(true);
  expect(keys.includes("Shift")).toBe(held);
});

it("shows no creation shortcut in a project row's \"+\" tooltip", () => {
  const { container } = mountSidebar({ sessions: [hub1] });
  const plus = container.querySelector<HTMLElement>('button[aria-label="New session"]');
  expect(plus).not.toBeNull();
  enter(plus!);
  runOutTimers();
  const tooltip = openTooltip();
  expect(tooltip?.textContent).toBe("New session");
  expect(tooltip?.querySelector("kbd")).toBeNull();
});

// The workspace header's menu and a project row's follow the memory setting, which the sidebar reads from the store.
it.each([
  { menu: "workspace", trigger: 'button[aria-label^="Actions for workspace"]', sibling: "Workspace settings", on: true },
  { menu: "workspace", trigger: 'button[aria-label^="Actions for workspace"]', sibling: "Workspace settings", on: false },
  { menu: "project", trigger: 'button[aria-label^="Actions for project"]', sibling: "Project settings", on: true },
  { menu: "project", trigger: 'button[aria-label^="Actions for project"]', sibling: "Project settings", on: false },
])("offers Memory in the $menu menu only while the memory setting is on (on: $on)", ({ trigger, sibling, on }) => {
  const { container, daemon } = mountSidebar({});
  act(() => daemon.store.setState((state) => ({ settings: { ...state.settings, memory_enabled: on } })));
  act(() => container.querySelector<HTMLElement>(trigger)!.click());
  const labels = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].map((el) => el.querySelector(partSelector.itemLabel)?.textContent ?? el.textContent);
  expect(labels).toContain(sibling);
  expect(labels.includes("Memory")).toBe(on);
});
