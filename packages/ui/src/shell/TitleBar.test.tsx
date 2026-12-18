// @vitest-environment jsdom
import { Folder, MessageCircleQuestionMark } from "lucide-react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { setInteractionModality } from "react-aria";
import { getInteractionModality } from "react-aria/private/interactions/useFocusVisible";
import { expect, it, onTestFinished, vi } from "vitest";

import { sessionOf } from "../fixtures/builders";
import { currentLanguage, setLanguage } from "../i18n/language";
import type { PlatformAdapter } from "../platform";
import { PlatformProvider } from "../platform/react";
import { BareTitleBar, TitleBar } from "./TitleBar";
import { withoutIsolates } from "../test/dom";
import { BROWSER_HOST, MAC_HOST, WINDOWS_HOST } from "../test/hosts";
import { TestHost } from "../test/TestHost";
import { testDaemon } from "../test/testDaemon";
import { tap, press as pressMark } from "../components/hint/tooltipTestSupport";
import { framesAsTimers, settleFrames, trackMountRefocus } from "../components/dialog/dialogTestSupport";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const toggle = (open: boolean, onPress: () => void) => ({
  kind: "files",
  label: open ? "Hide files panel" : "Show files panel",
  Icon: Folder,
  open,
  regionId: open ? "panel-files" : undefined,
  onPress,
  onHoverChange: () => {},
});

function mount(props: Partial<React.ComponentProps<typeof TitleBar>>, platform: PlatformAdapter = { kind: "browser", host: BROWSER_HOST }) {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const render = (next: Partial<React.ComponentProps<typeof TitleBar>>) => act(() =>
    root.render(
      <PlatformProvider value={platform}>
        <TitleBar
          sidebarShown
          hasSidebar
          sidebarSpan={280}
          sidebarEasing={false}
          onToggleSidebar={() => {}}
          onSidebarToggleEnter={() => {}}
          onSidebarToggleLeave={() => {}}
          asideSpan={420}
          canGoBack={false}
          canGoForward={false}
          onBack={() => {}}
          onForward={() => {}}
          focusTerminal={() => {}}
          {...next}
        />
      </PlatformProvider>,
    ),
  );
  render(props);
  onTestFinished(() => {
    act(() => root.unmount());
    container.remove();
  });
  return { container, render };
}

function mountBare() {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  act(() => root.render(<PlatformProvider value={{ kind: "browser", host: BROWSER_HOST }}><BareTitleBar /></PlatformProvider>));
  onTestFinished(() => {
    act(() => root.unmount());
    container.remove();
  });
  return { container };
}

it("has a toggle per panel kind and none of its own for the pane, labelled with what it does and carrying its expanded state", () => {
  const onPress = vi.fn();
  const { container } = mount({ panelToggles: [toggle(true, onPress)] });
  const buttons = Array.from(container.querySelectorAll<HTMLButtonElement>(".title-bar-end button"));
  expect(buttons.map((button) => button.getAttribute("aria-label"))).toEqual(["Hide files panel"]);
  expect(buttons[0].getAttribute("aria-expanded")).toBe("true");
  act(() => void buttons[0].click());
  expect(onPress).toHaveBeenCalledOnce();
  expect(buttons[0].getAttribute("aria-controls")).toBe("panel-files");
  // Counted as part of the floating pane, so the pointer resting on it keeps the pane up.
  expect(buttons[0].getAttribute("data-pane-toggle")).toBe("aside-pane");
});

it("says a closed panel's toggle shows it, and has no toggles while nothing owns the pane", () => {
  const closed = mount({ panelToggles: [toggle(false, () => {})] });
  const button = closed.container.querySelector(".title-bar-end button")!;
  expect(button.getAttribute("aria-label")).toBe("Show files panel");
  expect(button.getAttribute("aria-expanded")).toBe("false");
  expect(button.hasAttribute("aria-controls")).toBe(false);
  const none = mount({});
  expect(none.container.querySelectorAll(".title-bar-end button")).toHaveLength(0);
});

it("hands focus to the terminal, with the focus ring, when the toggle that holds it goes away", () => {
  const focusTerminal = vi.fn();
  const onPress = vi.fn();
  const { container, render } = mount({ panelToggles: [toggle(false, onPress)], focusTerminal });
  act(() => container.querySelector<HTMLElement>(".title-bar-end button")!.focus());
  act(() => {
    // The last input was a key, whose ring the handoff follows; this also replaces an earlier touch press in
    // lastInput's state.
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    setInteractionModality("pointer");
  });
  render({ panelToggles: [], focusTerminal });
  expect(focusTerminal).toHaveBeenCalledOnce();
  expect(getInteractionModality()).toBe("keyboard");
});

it("leaves focus alone when a toggle goes away while focus is elsewhere", () => {
  const focusTerminal = vi.fn();
  const { render } = mount({ panelToggles: [toggle(false, () => {})], focusTerminal });
  render({ panelToggles: [], focusTerminal });
  expect(focusTerminal).not.toHaveBeenCalled();
});

const questions = (open: boolean, waiting: boolean, onPress: () => void = () => {}) => ({
  kind: "questions",
  label: open ? "Hide questions panel" : waiting ? "Show questions panel (waiting for your answer)" : "Show questions panel",
  Icon: MessageCircleQuestionMark,
  waiting,
  open,
  regionId: open ? "panel-questions" : undefined,
  onPress,
  onHoverChange: () => {},
});
const questionsButton = (container: HTMLElement) => container.querySelector<HTMLButtonElement>("#panel-toggle-questions");

it("has the Questions toggle immediately left of the dock or float toggle, carrying its expanded state", () => {
  const onPress = vi.fn();
  const { container } = mount({ onToggleAsideDocked: () => {}, asidePinned: true, panelToggles: [questions(true, false, onPress), toggle(false, () => {})] });
  const labels = Array.from(container.querySelectorAll(".title-bar-end button")).map((b) => b.getAttribute("aria-label"));
  expect(labels).toEqual(["Hide questions panel", "Float panels", "Show files panel"]);
  const button = questionsButton(container)!;
  expect(button.getAttribute("aria-expanded")).toBe("true");
  expect(button.getAttribute("aria-controls")).toBe("panel-questions");
  act(() => void button.click());
  expect(onPress).toHaveBeenCalledOnce();
});

it("marks a closed Questions toggle that questions wait behind with a warning-coloured dot, and names that in its label", () => {
  const { container, render } = mount({ panelToggles: [questions(false, true)] });
  const button = questionsButton(container)!;
  expect(button.getAttribute("aria-label")).toBe("Show questions panel (waiting for your answer)");
  expect(button.getAttribute("aria-expanded")).toBe("false");
  expect(button.hasAttribute("aria-controls")).toBe(false);
  const dot = button.parentElement!.querySelector(".badge--warning")!;
  expect(dot.getAttribute("aria-hidden")).toBe("true");
  expect(dot.classList.contains("badge--top-right")).toBe(true);
  expect(dot.textContent).toBe("");
  expect(dot.querySelector("svg")).toBeNull();
  render({ panelToggles: [questions(true, false)] });
  expect(questionsButton(container)!.parentElement!.querySelector(".badge--warning")).toBeNull();
});

it("puts the Questions toggle's dot on the other top corner under right-to-left, with no hand drawn", () => {
  const before = currentLanguage();
  setLanguage("ar");
  onTestFinished(() => setLanguage(before));
  const { container } = mount({ panelToggles: [questions(false, true)] });
  const dot = questionsButton(container)!.parentElement!.querySelector(".badge--warning")!;
  expect(dot.classList.contains("badge--top-left")).toBe(true);
  expect(dot.classList.contains("badge--top-right")).toBe(false);
  expect(dot.querySelector("svg")).toBeNull();
});

it("hands focus to the terminal when the Questions toggle that holds it goes away", () => {
  const focusTerminal = vi.fn();
  const { container, render } = mount({ panelToggles: [questions(true, false), toggle(false, () => {})], focusTerminal });
  act(() => questionsButton(container)!.focus());
  render({ panelToggles: [toggle(false, () => {})], focusTerminal });
  expect(focusTerminal).toHaveBeenCalledOnce();
  expect(questionsButton(container)).toBeNull();
});

const RECOVERED = "Recovered terminal display";
const BODY = "The display was rebuilt after a connection interruption. Earlier output and parts of the screen may be missing.";
const recoveredMark = (container: HTMLElement) => container.querySelector<HTMLButtonElement>(`button[aria-label="${RECOVERED}"]`);
const dialog = () => document.querySelector('[role="dialog"]');

function mountWithSession(session: ReturnType<typeof sessionOf>, focusTerminal: () => void = () => {}) {
  const daemon = testDaemon({});
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const render = (next: typeof session) => act(() => root.render(
    <TestHost daemon={daemon}>
      <TitleBar sidebarShown hasSidebar sidebarSpan={280} sidebarEasing={false} onToggleSidebar={() => {}} onSidebarToggleEnter={() => {}} onSidebarToggleLeave={() => {}} asideSpan={420} canGoBack={false} canGoForward={false} onBack={() => {}} onForward={() => {}} focusTerminal={focusTerminal} selectedSession={next} />
    </TestHost>,
  ));
  render(session);
  onTestFinished(() => {
    act(() => root.unmount());
    container.remove();
  });
  return { container, render };
}

it("draws no note beside the title while the display is exact or the flag is absent", () => {
  const absent = mountWithSession(sessionOf("s", "c", undefined, "Work", "working"));
  expect(recoveredMark(absent.container)).toBeNull();
  const off = mountWithSession(sessionOf("s", "c", undefined, "Work", "working", { screen_inexact: false }));
  expect(recoveredMark(off.container)).toBeNull();
});

it("names a session whose process cannot be reached Reconnecting in its status slot, whatever its stored status", () => {
  const session = sessionOf("s", "c", undefined, "Work", "working", { holder_link: "pending" });
  const { container, render } = mountWithSession(session);
  const names = () => Array.from(container.querySelectorAll("[aria-label]"), (element) => element.getAttribute("aria-label"));
  expect(names()).toContain("Reconnecting");
  render({ ...session, holder_link: undefined });
  expect(names()).not.toContain("Reconnecting");
  expect(names()).toContain("Working");
});

it("draws the note right after the title and before the status icon, and keeps it across a redraw while the flag is true", () => {
  const session = sessionOf("s", "c", undefined, "Work", "working", { screen_inexact: true });
  const { container, render } = mountWithSession(session);
  const mark = recoveredMark(container)!;
  expect(mark.querySelector("svg.lucide-info")).not.toBeNull();
  const title = Array.from(container.querySelectorAll("span")).find((span) => span.textContent === "Work")!;
  expect(title.compareDocumentPosition(mark) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  const icon = container.querySelector("[data-status-mark]")!.parentElement!.lastElementChild!;
  expect(icon).not.toBe(mark);
  render({ ...session, status: "idle" });
  render({ ...session, status: "working" });
  expect(recoveredMark(container)).toBe(mark);
  render({ ...session, screen_inexact: false });
  expect(recoveredMark(container)).toBeNull();
});

it("opens the explanation from the keyboard and from a touch", () => {
  const { container } = mountWithSession(sessionOf("s", "c", undefined, "Work", "working", { screen_inexact: true }));
  const mark = recoveredMark(container)!;
  act(() => mark.focus());
  tap(mark, "Enter");
  expect(dialog()?.getAttribute("aria-label")).toBe(RECOVERED);
  expect(dialog()?.textContent).toBe(BODY);
  act(() => void dialog()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  expect(dialog()).toBeNull();
  pressMark(mark, "touch");
  expect(dialog()?.textContent).toBe(BODY);
});

it("words the note in the interface language, with the mark in the title's own flow under right-to-left", () => {
  const before = currentLanguage();
  setLanguage("ar");
  onTestFinished(() => setLanguage(before));
  const { container } = mountWithSession(sessionOf("s", "c", undefined, "Work", "working", { screen_inexact: true }));
  const mark = container.querySelector<HTMLButtonElement>("button[data-status-mark]")!;
  expect(mark.getAttribute("aria-label")).toBe("تمت استعادة عرض الوحدة الطرفية");
  // Placed by order in the flow, not by a physical offset, so it follows the title to the right side.
  expect(mark.className).not.toMatch(/(^|\s)(ml|mr|left|right|pl|pr)-/);
});

it("hands focus to the terminal at once, with the focus ring, when the note goes while only its mark holds focus", () => {
  framesAsTimers();
  const session = sessionOf("s", "c", undefined, "Work", "working", { screen_inexact: true });
  const landing = document.body.appendChild(document.createElement("textarea"));
  onTestFinished(() => landing.remove());
  const focusTerminal = vi.fn(() => landing.focus());
  const { container, render } = mountWithSession(session, focusTerminal);
  act(() => recoveredMark(container)!.focus());
  // A key just before, whose ring the handoff follows and which an earlier touch in the file would otherwise outlast.
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
  act(() => setInteractionModality("pointer"));
  render({ ...session, screen_inexact: false });
  // No frame has passed: the handoff is in the commit that removed the mark.
  expect(focusTerminal).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(landing);
  expect(getInteractionModality()).toBe("keyboard");
});

async function openExplanation(container: HTMLElement) {
  act(() => recoveredMark(container)!.focus());
  tap(recoveredMark(container)!, "Enter");
  expect(dialog()).not.toBeNull();
  const mountSettled = trackMountRefocus();
  await settleFrames();
  await mountSettled();
  act(() => (dialog() as HTMLElement).focus());
}

it("hands focus to the terminal from the open explanation only after its own restore, without losing the landing", async () => {
  framesAsTimers();
  const session = sessionOf("s", "c", undefined, "Work", "working", { screen_inexact: true });
  const landing = document.body.appendChild(document.createElement("textarea"));
  onTestFinished(() => landing.remove());
  const focusTerminal = vi.fn(() => landing.focus());
  const { container, render } = mountWithSession(session, focusTerminal);
  await openExplanation(container);
  render({ ...session, screen_inexact: false });
  expect(focusTerminal).not.toHaveBeenCalled();
  await settleFrames();
  expect(document.activeElement).toBe(landing);
  expect(focusTerminal).toHaveBeenCalledOnce();
  expect(getInteractionModality()).toBe("keyboard");
});

it("does not take focus back if another control claimed it while the open explanation was removed", async () => {
  framesAsTimers();
  const session = sessionOf("s", "c", undefined, "Work", "working", { screen_inexact: true });
  const focusTerminal = vi.fn();
  const { container, render } = mountWithSession(session, focusTerminal);
  const outside = document.body.appendChild(document.createElement("button"));
  onTestFinished(() => outside.remove());
  await openExplanation(container);
  render({ ...session, screen_inexact: false });
  act(() => outside.focus());
  await settleFrames();
  expect(document.activeElement).toBe(outside);
  expect(focusTerminal).not.toHaveBeenCalled();
});

it("leaves focus alone when the note goes while focus is elsewhere", () => {
  const session = sessionOf("s", "c", undefined, "Work", "working", { screen_inexact: true });
  const focusTerminal = vi.fn();
  const { container, render } = mountWithSession(session, focusTerminal);
  const outside = document.body.appendChild(document.createElement("button"));
  onTestFinished(() => outside.remove());
  outside.focus();
  expect(container.contains(outside)).toBe(false);
  render({ ...session, screen_inexact: false });
  expect(focusTerminal).not.toHaveBeenCalled();
});

/** The window of a daemon elsewhere, as the desktop shell opens it. */
function inRemoteWindow(name = "Build box") {
  vi.stubGlobal("__TAURI_INTERNALS__", {});
  window.history.replaceState({}, "", `/?daemon=me%40host&remote=${encodeURIComponent(name)}`);
  onTestFinished(() => {
    window.history.replaceState({}, "", "/");
    vi.unstubAllGlobals();
  });
}

const remoteDaemons: NonNullable<PlatformAdapter["remoteDaemons"]> = {
  list: async () => [],
  status: async () => [],
  onChanged: () => () => {},
  save: async (entry) => ({ entry: { ...entry, id: entry.id ?? "new", deviceKey: { declined: false, file: null, mark: null } }, keyRemoval: { line: { result: "not_installed" as const }, privateKeyLeft: null } }),
  remove: async () => ({ line: { result: "not_installed" as const }, privateKeyLeft: null }),
  setDeviceKey: async () => ({ line: { result: "not_installed" as const }, privateKeyLeft: null }),
  connect: async () => ({ outcome: "opened" }),
  disconnect: async () => {},
  leftBehind: async () => [],
  onLaunchNotice: () => () => {},
  onPageRequested: () => () => {},
  onHandedOver: () => () => {},
  showMainWindow: async () => {},
  showUpdates: async () => {},
};

it("names the daemon in a window opened on a daemon elsewhere, for the eye and for a screen reader, in the bar with a session and in the bare one", () => {
  inRemoteWindow();
  const { container } = mount({});
  expect(container.textContent).toContain("Build box");
  expect(withoutIsolates(container.querySelector(".sr-only")!.textContent)).toBe("Daemon on Build box");
  expect(container.querySelector("[aria-hidden=true] [dir=auto]")!.textContent).toBe("Build box");

  const { container: bare } = mountBare();
  expect(bare.textContent).toContain("Build box");
  expect(withoutIsolates(bare.querySelector(".sr-only")!.textContent)).toBe("Daemon on Build box");
});

it.each([
  { hasSidebar: true, last: "sidebar toggle" },
  { hasSidebar: false, last: "forward button" },
])("puts the daemon name in the start segment after its last button ($last), not in the breadcrumb area", ({ hasSidebar }) => {
  inRemoteWindow();
  const { container } = mount({ hasSidebar, viewTrail: ["Settings"] });
  const start = container.querySelector(".title-bar-start")!;
  const chip = start.querySelector(".sr-only")!.parentElement!;
  expect(withoutIsolates(chip.textContent)).toContain("Build box");
  // Nothing follows the chip's wrapper in the segment's row: the chip is at its end.
  expect(chip.parentElement!.nextElementSibling).toBeNull();
  const buttons = Array.from(start.querySelectorAll("button"));
  expect(buttons).toHaveLength(hasSidebar ? 3 : 2);
  for (const button of buttons) {
    expect(button.compareDocumentPosition(chip) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  }
  // The breadcrumb area holds its trail alone: the only name of the daemon in the bar is the one in the start segment.
  const middle = start.nextElementSibling!;
  expect(middle.textContent).toContain("Settings");
  expect(middle.textContent).not.toContain("Build box");
  expect(middle.querySelector(".sr-only")).toBeNull();
  expect(container.querySelectorAll(".sr-only")).toHaveLength(1);
});

// Proxy for "may shrink to the sidebar's width": the chip's wrapper has a zero width (`w-0`), so the chip stays out of the
// segment's min-content. Without it the wrapper keeps the chip's whole width.
it.each([
  { state: "over a settled docked sidebar", sidebarSpan: 280, sidebarEasing: false, shrinks: true },
  { state: "while the column eases", sidebarSpan: 280, sidebarEasing: true, shrinks: false },
  { state: "with no docked sidebar", sidebarSpan: 0, sidebarEasing: false, shrinks: false },
])("lets the daemon name shrink to the room only $state: $shrinks", ({ sidebarSpan, sidebarEasing, shrinks }) => {
  inRemoteWindow();
  const { container } = mount({ sidebarSpan, sidebarEasing });
  const wrapper = container.querySelector(".title-bar-start .sr-only")!.parentElement!.parentElement!;
  expect(wrapper.classList.contains("w-0")).toBe(shrinks);
});

it("puts no fixed cap on the width of the daemon name, in the bar or in the bare one", () => {
  inRemoteWindow();
  const { container } = mount({});
  const chips = [container.querySelector(".title-bar-start .sr-only")!.parentElement!, mountBare().container.querySelector(".sr-only")!.parentElement!];
  for (const chip of chips) {
    expect(chip.outerHTML).not.toMatch(/\bmax-w-/);
  }
});

it("names no daemon in the local daemon's window", () => {
  const { container } = mount({});
  expect(container.querySelector(".sr-only")).toBeNull();
  expect(container.textContent).not.toContain("Daemon on");
});

it("has no Remote menu button on any platform: the Windows bar's Remote items live in the window's system menu", () => {
  const windows = mount({}, { kind: "tauri", host: WINDOWS_HOST, remoteDaemons });
  expect(windows.container.querySelector("button[aria-label=Remote]")).toBeNull();
  expect(Array.from(windows.container.querySelectorAll("button")).map((button) => button.getAttribute("aria-label"))).not.toContain("Remote");
  // The first button of the bar is the navigation's, not a menu.
  expect(windows.container.querySelector("button")!.getAttribute("aria-label")).toBe("Back");
  expect(windows.container.querySelector("button[aria-haspopup]")).toBeNull();

  const mac = mount({}, { kind: "tauri", host: MAC_HOST, remoteDaemons });
  expect(mac.container.querySelector("button[aria-label=Remote]")).toBeNull();
  const browser = mount({});
  expect(browser.container.querySelector("button[aria-label=Remote]")).toBeNull();
  const noShell = mount({}, { kind: "tauri", host: WINDOWS_HOST });
  expect(noShell.container.querySelector("button[aria-label=Remote]")).toBeNull();
});

it.each([
  ["the sessions", false, true, false, "Hide sessions"],
  ["the sessions", false, false, false, "Show sessions"],
  ["the sessions", false, true, true, "Show sessions"],
  ["the remote devices", true, true, false, "Hide remote devices"],
  ["the remote devices", true, false, false, "Show remote devices"],
  ["the remote devices", true, true, true, "Show remote devices"],
])("names the sidebar's toggle for %s while it lists them", (_, devicesShown, sidebarShown, sidebarRevealOnly, label) => {
  const { container } = mount({ devicesShown, sidebarShown, sidebarRevealOnly });
  const names = Array.from(container.querySelectorAll("button")).map((button) => button.getAttribute("aria-label"));
  expect(names).toContain(label);
  expect(names.filter((name) => /^(Hide|Show) (sessions|remote devices)$/.test(name ?? ""))).toEqual([label]);
});

it("keeps the Questions toggle where the panel toggles start when there is no dock or float toggle", () => {
  const { container } = mount({ panelToggles: [questions(true, false), toggle(false, () => {})] });
  const labels = Array.from(container.querySelectorAll(".title-bar-end button")).map((b) => b.getAttribute("aria-label"));
  expect(labels).toEqual(["Hide questions panel", "Show files panel"]);
});
