// @vitest-environment jsdom
// Loaded first, as `main.tsx` loads it, so a guard that swallows the window's focus events fails this test.
import "../input/focusGuard";
import { act, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { setInteractionModality } from "react-aria";
import { getInteractionModality } from "react-aria/private/interactions/useFocusVisible";
import { afterEach, beforeEach, describe, expect, it, type Mock, onTestFinished, vi } from "vitest";

import type { PlatformAdapter } from "../platform";
import { PlatformProvider } from "../platform/react";
import { DaemonProvider } from "../store";
import { testDaemon } from "../test/testDaemon";
import type { Location } from "./history";
import { type Navigation, useNavigationHistory } from "./useNavigationHistory";
import { BROWSER_HOST, MAC_HOST } from "../test/hosts";
import { fakeTimers } from "../test/clock";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface Harness {
  navigation: Navigation;
  visit: (session: string | undefined, focus?: string) => void;
  shown: () => Location;
  focusTerminal: Mock<() => void>;
  /** A Back button as the title bar renders it: disabled when there is nothing to go back to. */
  backButton: () => HTMLButtonElement;
}

const daemon = () => testDaemon();

let root: Root | undefined;
let container: HTMLElement | undefined;

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = container = undefined;
});

/** The UI as `App` keeps it, reduced to the selected session and the focus mode. `apply` states
 * what the UI does with a location it is told to restore: `settle` can turn it into another one. */
function mount({
  alive = () => true,
  settle = (location) => location,
  platform = { kind: "browser", host: BROWSER_HOST },
  confirm,
}: {
  alive?: (location: Location) => boolean;
  settle?: (location: Location) => Location;
  platform?: PlatformAdapter;
  confirm?: (move: () => void) => void;
} = {}): Harness {
  const harness = { focusTerminal: vi.fn<() => void>() } as unknown as Harness;
  function Host() {
    const [session, setSession] = useState<string>();
    const [focus, setFocus] = useState<string>();
    const location: Location = { workspace: "c-1", session, focus };
    harness.shown = () => location;
    harness.visit = (nextSession, nextFocus) => {
      setSession(nextSession);
      setFocus(nextFocus);
    };
    harness.navigation = useNavigationHistory({
      location,
      ready: true,
      isLive: alive,
      apply: (target) => {
        const settled = settle(target);
        setSession(settled.session);
        setFocus(settled.focus);
      },
      focusTerminal: harness.focusTerminal,
      confirm,
    });
    return (
      <button type="button" data-testid="back" disabled={!harness.navigation.canGoBack} onClick={harness.navigation.back}>
        Back
      </button>
    );
  }
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  act(() => root!.render(<DaemonProvider value={daemon()}><PlatformProvider value={platform}><Host /></PlatformProvider></DaemonProvider>));
  harness.backButton = () => container!.querySelector<HTMLButtonElement>('[data-testid="back"]')!;
  return harness;
}

const visitAll = (harness: Harness, ...sessions: string[]) => {
  for (const session of sessions) act(() => harness.visit(session));
};

describe("useNavigationHistory", () => {
  it("records each visit and moves back and forward without losing the entries ahead", () => {
    const h = mount();
    visitAll(h, "a", "b", "c");
    expect(h.navigation.canGoForward).toBe(false);

    act(() => h.navigation.back());
    expect(h.shown().session).toBe("b");
    act(() => h.navigation.back());
    expect(h.shown().session).toBe("a");
    act(() => h.navigation.back());
    expect(h.shown().session).toBeUndefined();
    expect(h.navigation.canGoBack).toBe(false);
    expect(h.navigation.canGoForward).toBe(true);

    for (const session of ["a", "b", "c"]) {
      act(() => h.navigation.forward());
      expect(h.shown().session).toBe(session);
    }
    expect(h.navigation.canGoForward).toBe(false);
  });

  it("drops what was ahead once something new is visited after going back", () => {
    const h = mount();
    visitAll(h, "a", "b", "c");
    act(() => h.navigation.back());
    visitAll(h, "d");
    expect(h.navigation.canGoForward).toBe(false);
    act(() => h.navigation.back());
    expect(h.shown().session).toBe("b");
  });

  it("takes the place the UI settled at as the entry, instead of adding a visit that wipes Forward", () => {
    // Restoring a focus mode that does not hold the session leaves it, as `App` does.
    const h = mount({ settle: (target) => ({ ...target, focus: target.session === "b" ? undefined : target.focus }) });
    act(() => h.visit("a"));
    act(() => h.visit("b", "project:p-1"));
    visitAll(h, "c");

    act(() => h.navigation.back());
    expect(h.shown()).toEqual({ workspace: "c-1", session: "b", focus: undefined });
    expect(h.navigation.canGoForward).toBe(true);
    act(() => h.navigation.forward());
    expect(h.shown().session).toBe("c");

    // The entry now says what is shown, so going back to it again changes nothing further.
    act(() => h.navigation.back());
    expect(h.navigation.canGoBack).toBe(true);
    expect(h.navigation.canGoForward).toBe(true);
  });

  it("does not let a move that changes nothing mistake the next visit for part of itself", () => {
    // `apply` cannot express going to "a", so the UI stays on "b": the move changes nothing.
    const h = mount({ settle: (target) => (target.session === "a" ? { ...target, session: "b" } : target) });
    visitAll(h, "a", "b");
    act(() => h.navigation.back());
    expect(h.shown().session).toBe("b");
    // The entry now says "b", which is what is shown, so Forward has nowhere visibly different to go.
    expect(h.navigation.canGoForward).toBe(false);

    act(() => h.visit("z"));
    expect(h.navigation.canGoForward).toBe(false);
    act(() => h.navigation.back());
    expect(h.shown().session).toBe("b");
  });

  it("replaces the entry on screen when what it names is gone, rather than adding a visit", () => {
    const gone = new Set<string>();
    const h = mount({ alive: (location) => !location.session || !gone.has(location.session) });
    visitAll(h, "a", "b");

    // The selected session is deleted elsewhere and the UI falls back to nothing selected.
    gone.add("b");
    act(() => h.visit(undefined));
    // Had that been added as a visit, "b" (live again below) would be the entry Back goes to.
    gone.delete("b");
    act(() => h.navigation.back());
    expect(h.shown().session).toBe("a");
  });

  it("hands focus on to the terminal when a move leaves it on nothing", () => {
    const h = mount();
    visitAll(h, "a", "b");
    (document.activeElement as HTMLElement | null)?.blur();
    act(() => h.navigation.back());
    expect(h.focusTerminal).toHaveBeenCalledTimes(1);

    h.backButton().focus();
    act(() => h.navigation.forward());
    expect(h.focusTerminal).toHaveBeenCalledTimes(1);
  });

  it("hands focus on to the terminal when the move disables the button that held it", () => {
    const h = mount();
    visitAll(h, "a");
    h.backButton().focus();
    expect(document.activeElement).toBe(h.backButton());
    // Back to the first entry: nothing is left behind it, so the button is disabled by this move.
    act(() => h.navigation.back());
    expect(h.backButton().disabled).toBe(true);
    expect(h.focusTerminal).toHaveBeenCalledTimes(1);
  });

  describe("the Back and Forward keys", () => {
    const windowChrome = { leftInset: () => 0, subscribe: () => () => {} };
    const macApp = { kind: "tauri", host: MAC_HOST, windowChrome } as const;
    /** ⌘[ (Back) or ⌘] (Forward) on a host whose primary modifier is ⌘, Ctrl with the same key elsewhere. */
    const press = (backward: boolean, platform: PlatformAdapter = macApp) =>
      act(() => void window.dispatchEvent(new KeyboardEvent("keydown", {
        key: backward ? "[" : "]",
        code: backward ? "BracketLeft" : "BracketRight",
        metaKey: platform.host.modifier === "meta",
        ctrlKey: platform.host.modifier === "control",
        bubbles: true,
        cancelable: true,
      })));

    it.each([
      ["a browser", { kind: "browser", host: BROWSER_HOST }],
      ["the desktop app off macOS", { kind: "tauri", host: { ...MAC_HOST, os: "windows", modifier: "control" } }],
    ] as const)("do nothing in %s, which has no Back and Forward keys", (_, platform) => {
      const h = mount({ platform });
      visitAll(h, "a", "b");
      press(true, platform);
      expect(h.shown().session).toBe("b");
    });

    it("go back and forward in the macOS app", () => {
      const h = mount({ platform: macApp });
      visitAll(h, "a", "b");
      press(true);
      expect(h.shown().session).toBe("a");
      press(false);
      expect(h.shown().session).toBe("b");
    });

    it("move as a keyboard interaction, for the focus they hand on to show its ring, and leave the modality alone with nowhere to go", () => {
      const previous = getInteractionModality();
      onTestFinished(() => Reflect.apply(setInteractionModality, undefined, [previous]));
      setInteractionModality("pointer");
      const h = mount({ platform: macApp });
      visitAll(h, "a", "b");
      press(false);
      expect(getInteractionModality()).toBe("pointer");
      press(true);
      expect(getInteractionModality()).toBe("keyboard");
    });

    it.each(['<div role="dialog"></div>', '<div role="menu"></div>'])("do nothing while %s is open", (markup) => {
      const h = mount({ platform: macApp });
      visitAll(h, "a", "b");
      const open = document.body.appendChild(document.createElement("div"));
      open.innerHTML = markup;
      press(true);
      expect(h.shown().session).toBe("b");
      open.remove();
      press(true);
      expect(h.shown().session).toBe("a");
    });
  });
});

describe("confirm", () => {
  it("makes no move and records nothing until the move it was handed is run, and then moves as if it had been made at once", () => {
    const waiting: (() => void)[] = [];
    const h = mount({ confirm: (move) => void waiting.push(move) });
    visitAll(h, "a", "b");
    act(() => h.navigation.back());
    expect(waiting).toHaveLength(1);
    expect(h.shown().session).toBe("b");
    expect(h.navigation.canGoForward).toBe(false);
    act(() => waiting[0]());
    expect(h.shown().session).toBe("a");
    expect(h.navigation.canGoForward).toBe(true);
  });

  it("leaves the history as it was when the move is never run, a declined one", () => {
    const h = mount({ confirm: () => {} });
    visitAll(h, "a", "b");
    act(() => h.navigation.back());
    act(() => h.navigation.forward());
    expect(h.shown().session).toBe("b");
    expect(h.navigation.canGoBack).toBe(true);
    expect(h.navigation.canGoForward).toBe(false);
  });

  it("does not ask for a move that has nowhere to go", () => {
    const confirm = vi.fn();
    const h = mount({ confirm });
    act(() => h.navigation.back());
    act(() => h.navigation.forward());
    expect(confirm).not.toHaveBeenCalled();
  });

  it("runs the move from the history as it stands when it is confirmed", () => {
    const waiting: (() => void)[] = [];
    const h = mount({ confirm: (move) => void waiting.push(move) });
    visitAll(h, "a", "b");
    act(() => h.navigation.back());
    // What was visited meanwhile is a place the move now goes back from.
    act(() => h.visit("c"));
    act(() => waiting[0]());
    expect(h.shown().session).toBe("b");
  });
});

describe("joinPressVisits", () => {
  /** A workspace and a session as separate state, as a press in the previewing sidebar changes them: the
   * workspace on the press, the session on its release. */
  function mountWorkspaces() {
    let navigation!: Navigation;
    let setWorkspace!: (id: string) => void;
    let setSession!: (id: string) => void;
    function Host() {
      const [workspace_, setC] = useState("c-1");
      const [session, setS] = useState<string>("s-1");
      setWorkspace = setC;
      setSession = setS;
      navigation = useNavigationHistory({
        location: { workspace: workspace_, session },
        ready: true,
        isLive: () => true,
        apply: (target) => {
          setC(target.workspace!);
          setS(target.session!);
        },
        focusTerminal: () => {},
      });
      return null;
    }
    container = document.body.appendChild(document.createElement("div"));
    root = createRoot(container);
    act(() => root!.render(<DaemonProvider value={daemon()}><PlatformProvider value={{ kind: "browser", host: BROWSER_HOST }}><Host /></PlatformProvider></DaemonProvider>));
    return { navigation: () => navigation, setWorkspace: (id: string) => act(() => setWorkspace(id)), setSession: (id: string) => act(() => setSession(id)), setSessionNow: (id: string) => setSession(id) };
  }
  const release = (type = "pointerup") => {
    window.dispatchEvent(new MouseEvent(type));
    act(() => void vi.advanceTimersByTime(100));
  };
  beforeEach(() => fakeTimers());

  it("records the workspace change and the selection that follows it before the release as one visit", () => {
    const ui = mountWorkspaces();
    ui.navigation().joinPressVisits();
    ui.setWorkspace("c-2");
    ui.setSession("s-2");
    release();
    act(() => ui.navigation().back());
    // Straight back to where the press began, not to the workspace changed with the old session.
    expect(ui.navigation().canGoBack).toBe(false);
    act(() => ui.navigation().forward());
    expect(ui.navigation().canGoForward).toBe(false);
  });

  it("records a change made by `beforeEnd` in the visit the press made", () => {
    const ui = mountWorkspaces();
    ui.navigation().joinPressVisits(() => flushSync(() => ui.setSessionNow("s-3")));
    ui.setWorkspace("c-2");
    release();
    act(() => ui.navigation().back());
    expect(ui.navigation().canGoBack).toBe(false);
  });

  it("keeps joining when a second press is announced just after the first one's release, and drops the first one's listeners", () => {
    const removed = vi.spyOn(window, "removeEventListener");
    const ui = mountWorkspaces();
    ui.navigation().joinPressVisits();
    window.dispatchEvent(new MouseEvent("pointerup"));
    expect(removed.mock.calls.filter(([type]) => ["pointerup", "pointercancel", "blur"].includes(type))).toHaveLength(3);
    act(() => void vi.advanceTimersByTime(20));
    ui.navigation().joinPressVisits();
    // The first release's reset timer would have fired here, ending the second press's join.
    act(() => void vi.advanceTimersByTime(40));
    ui.setWorkspace("c-2");
    ui.setSession("s-2");
    release();
    act(() => ui.navigation().back());
    expect(ui.navigation().canGoBack).toBe(false);
    removed.mockRestore();
  });

  it.each(["pointerup", "pointercancel", "blur"])("leaves a selection made after the press ended (%s) as a visit of its own", (type) => {
    const ui = mountWorkspaces();
    ui.navigation().joinPressVisits();
    ui.setWorkspace("c-2");
    release(type);
    ui.setSession("s-2");
    act(() => ui.navigation().back());
    expect(ui.navigation().canGoBack).toBe(true);
  });
});
