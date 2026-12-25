// @vitest-environment jsdom
import { act, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { holdsSelectionEnd } from "./heldSelection";
import { KeptSelection } from "./KeptSelection";
import type { SelectionEnds } from "./textSelection";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// jsdom lays nothing out: the text is where `textAt` says, and the outline's own origin, which a transformed ancestor
// (a dialog) moves off the window's, where `originAt` says.
let textAt: DOMRect[];
let originAt: DOMRect;
/** What each live observer watches, with what it calls. */
let observers: Map<() => void, Set<Element>>;

let region: HTMLElement;
let text: Text;
let ends: SelectionEnds;
let root: Root;
let container: HTMLElement;
const regionRef = createRef<HTMLElement>() as React.RefObject<HTMLElement | null>;

beforeEach(() => {
  textAt = [new DOMRect(10, 20, 40, 10)];
  originAt = new DOMRect(100, 50, 1, 1);
  observers = new Map();
  vi.stubGlobal("ResizeObserver", class {
    private readonly watched = new Set<Element>();
    constructor(private readonly callback: () => void) { observers.set(callback, this.watched); }
    observe(element: Element) { this.watched.add(element); }
    disconnect() { observers.delete(this.callback); }
  });
  vi.spyOn(Range.prototype, "getClientRects").mockImplementation(() => textAt as unknown as DOMRectList);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    return this instanceof SVGSVGElement ? originAt : new DOMRect(0, 0, 300, 200);
  });
  region = document.body.appendChild(document.createElement("div"));
  // The wrapper is as around a rendered document: without a box, so what is in it is what can be watched.
  region.innerHTML = "<p>kept text</p><div style=\"display: contents\"><img alt=\"\"></div>";
  regionRef.current = region;
  text = region.querySelector("p")!.firstChild as Text;
  ends = { startContainer: text, startOffset: 0, endContainer: text, endOffset: 9 };
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const render = () => act(() => root.render(<KeptSelection ends={ends} region={regionRef} />));
const selectNatively = () => document.getSelection()!.selectAllChildren(region);
const nativeSelection = () => document.getSelection()!.toString();
const drawn = () => container.querySelector("[data-kept-selection]");
const path = () => container.querySelector("path")!;

const RESIZED = {
  "the surface": () => region,
  "the surface's content": () => region.firstElementChild!,
  "an image in a wrapper without a box": () => region.querySelector("img")!,
  "the window": () => null,
};
function resize(what: keyof typeof RESIZED) {
  act(() => {
    const element = RESIZED[what]();
    if (!element) window.dispatchEvent(new Event("resize"));
    else for (const [callback, watched] of observers) if (watched.has(element)) callback();
  });
}

it("draws the text where it is, moved back by the offset of its own origin, and clears the native selection", () => {
  selectNatively();
  render();
  expect(drawn()?.getAttribute("aria-hidden")).toBe("true");
  expect(path().getAttribute("d")).toBe("M10 20H50V30H10Z");
  expect(path().getAttribute("transform")).toBe("translate(-100 -50)");
  expect(nativeSelection()).toBe("");
});

it("counts the text between its ends as selected, for what it cleared, until it is gone", () => {
  render();
  expect(holdsSelectionEnd(region)).toBe(true);
  act(() => root.render(null));
  expect(holdsSelectionEnd(region)).toBe(false);
});

// The native selection may have been put back by then, just before the outline leaves the page.
it.each(Object.keys(RESIZED) as (keyof typeof RESIZED)[])("draws at the text's new place after a resize of %s, leaving the native selection", (what) => {
  render();
  textAt = [new DOMRect(30, 60, 40, 10)];
  originAt = new DOMRect(80, 40, 1, 1);
  selectNatively();
  resize(what);
  expect(path().getAttribute("d")).toBe("M30 60H70V70H30Z");
  expect(path().getAttribute("transform")).toBe("translate(-80 -40)");
  expect(nativeSelection()).toBe("kept text");
});

it("measures and clears again for new ends, not for a render with the same ones", () => {
  render();
  textAt = [new DOMRect(10, 80, 40, 10)];
  selectNatively();
  render();
  expect(path().getAttribute("d")).toBe("M10 20H50V30H10Z");
  expect(nativeSelection()).toBe("kept text");
  ends = { ...ends };
  render();
  expect(path().getAttribute("d")).toBe("M10 80H50V90H10Z");
  expect(nativeSelection()).toBe("");
});

it.each([
  ["no longer holds the kept offsets", () => { text.data = "cut"; }],
  ["measures as nothing", () => { textAt = []; }],
])("stops drawing once the text %s, and leaves the native selection alone for new ends over it", (_, change) => {
  render();
  change();
  resize("the window");
  expect(drawn()).toBeNull();
  expect(path().getAttribute("d")).toBe("");
  selectNatively();
  const selected = nativeSelection();
  ends = { ...ends };
  render();
  expect(drawn()).toBeNull();
  expect(nativeSelection()).toBe(selected);
  expect(selected).not.toBe("");
});
