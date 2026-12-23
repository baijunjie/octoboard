// @vitest-environment jsdom
import { act, createElement } from "react";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { partSelector } from "../../primitives";
import { componentRoot } from "../rootTestSupport";
import { revealInScroller, useRevealedTab } from "./useRevealedTab";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** The strip's edges, as the page reports them. */
const STRIP = { left: 100, right: 400 };

interface Placement {
  /** Where the tab starts and ends, in the page's coordinates. */
  left: number;
  right: number;
  /** The strip's `scroll-padding-left` and `-right`, and the tab's `scroll-margin-left` and `-right`, in pixels. */
  padding?: [number, number];
  margin?: [number, number];
}

/** A strip and a tab laid out as `placement` says, since jsdom lays nothing out. */
function place({ left, right, padding = [0, 0], margin = [0, 0] }: Placement) {
  const scroller = document.createElement("div");
  const tab = document.createElement("div");
  scroller.appendChild(tab);
  Object.defineProperty(scroller, "scrollLeft", { configurable: true, writable: true, value: 0 });
  scroller.getBoundingClientRect = () => new DOMRect(STRIP.left, 0, STRIP.right - STRIP.left, 40);
  tab.getBoundingClientRect = () => new DOMRect(left, 0, right - left, 30);
  const real = window.getComputedStyle.bind(window);
  vi.spyOn(window, "getComputedStyle").mockImplementation((element: Element, pseudo?: string | null) => {
    const style = real(element, pseudo);
    const values: Record<string, string> =
      element === scroller
        ? { scrollPaddingLeft: `${padding[0]}px`, scrollPaddingRight: `${padding[1]}px` }
        : element === tab
          ? { scrollMarginLeft: `${margin[0]}px`, scrollMarginRight: `${margin[1]}px` }
          : {};
    return new Proxy(style, { get: (target, key) => (typeof key === "string" && key in values ? values[key] : Reflect.get(target, key)) });
  });
  return { scroller, tab };
}

afterEach(() => vi.restoreAllMocks());

describe("revealInScroller", () => {
  it.each<[string, Placement, number]>([
    ["leaves a tab in view where it is", { left: 150, right: 250 }, 0],
    ["scrolls back for a tab that starts before the strip", { left: 60, right: 160 }, -40],
    ["scrolls on for a tab that ends after the strip", { left: 350, right: 450 }, 50],
    ["brings the near edge of a tab wider than the strip to the strip's", { left: 50, right: 500 }, -50],
    ["keeps the strip's scroll padding clear", { left: 110, right: 200, padding: [20, 0] }, -10],
    ["keeps its own scroll margin clear", { left: 380, right: 400, margin: [0, 8] }, 8],
  ])("%s", (_, placement, scrolled) => {
    const { scroller, tab } = place(placement);
    revealInScroller(scroller, tab);
    expect(scroller.scrollLeft).toBe(scrolled);
  });
});

describe("useRevealedTab", () => {
  /** A strip with one tab starting 40px before it and one ending 50px after it, a host that selects among them, and
   * the resizes the page would report. */
  function mountStrip() {
    const observers = new Set<{ resized: () => void; targets: Set<Element> }>();
    vi.stubGlobal("ResizeObserver", class {
      targets = new Set<Element>();
      constructor(readonly resized: () => void) {}
      observe(target: Element) { this.targets.add(target); observers.add(this); }
      unobserve(target: Element) { this.targets.delete(target); }
      disconnect() { this.targets.clear(); observers.delete(this); }
    });
    onTestFinished(() => void vi.unstubAllGlobals());

    const scroller = document.body.appendChild(document.createElement("div"));
    onTestFinished(() => scroller.remove());
    scroller.className = partSelector.tabScroller.slice(1);
    Object.defineProperty(scroller, "scrollLeft", { configurable: true, writable: true, value: 0 });
    scroller.getBoundingClientRect = () => new DOMRect(STRIP.left, 0, STRIP.right - STRIP.left, 40);
    const tabAt = (left: number) => {
      const tab = scroller.appendChild(document.createElement("div"));
      tab.getBoundingClientRect = () => new DOMRect(left, 0, 100, 30);
      return tab;
    };

    const { root } = componentRoot();
    function Host({ tab }: { tab: HTMLElement | null }) {
      useRevealedTab(tab);
      return null;
    }
    return {
      scroller,
      before: tabAt(60),
      after: tabAt(350),
      select: (tab: HTMLElement | null) => act(() => root.render(createElement(Host, { tab }))),
      unmount: () => act(() => root.render(null)),
      resize: () => observers.forEach((observer) => observer.targets.has(scroller) && observer.resized()),
      observers,
    };
  }

  it("reveals the tab as it is selected, and leaves the strip alone on a render that selects nothing new", () => {
    const strip = mountStrip();
    strip.select(strip.after);
    expect(strip.scroller.scrollLeft).toBe(50);
    strip.select(strip.before);
    expect(strip.scroller.scrollLeft).toBe(10);
    // A person scrolls the strip elsewhere.
    strip.scroller.scrollLeft = 0;
    strip.select(strip.before);
    expect(strip.scroller.scrollLeft).toBe(0);
  });

  it("reveals the selected tab again whenever the strip is resized, and no tab selected before it", () => {
    const strip = mountStrip();
    strip.select(strip.after);
    strip.scroller.scrollLeft = 0;
    strip.resize();
    expect(strip.scroller.scrollLeft).toBe(50);

    strip.select(strip.before);
    strip.scroller.scrollLeft = 0;
    strip.resize();
    expect(strip.scroller.scrollLeft).toBe(-40);
  });

  it.each(["is unmounted", "has no selected tab"])("stops watching the strip once its user %s", (end) => {
    const strip = mountStrip();
    strip.select(strip.after);
    if (end === "is unmounted") strip.unmount();
    else strip.select(null);
    strip.scroller.scrollLeft = 0;
    strip.resize();
    expect(strip.scroller.scrollLeft).toBe(0);
    expect(strip.observers.size).toBe(0);
  });
});
