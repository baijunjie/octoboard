// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

import { revealInScroller } from "./shellTerminalTabs";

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
