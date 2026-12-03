// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";

import { claimHandedFocus, isInView, keepMenuFocusToRestore, offerHandedFocus, takeHandedFocus, takeMenuFocusToRestore } from "./menuFocus";

afterEach(() => {
  document.body.replaceChildren();
  takeMenuFocusToRestore();
  takeHandedFocus();
});

/** jsdom lays nothing out, so every rect is zero: `rect` stands in for where `element` is drawn. */
function place(element: Element, rect: { top: number; left: number; width: number; height: number }) {
  const { top, left, width, height } = rect;
  vi.spyOn(element, "getBoundingClientRect").mockReturnValue({ top, left, width, height, bottom: top + height, right: left + width, x: left, y: top, toJSON: () => ({}) });
}

function stage() {
  vi.stubGlobal("innerWidth", 800);
  vi.stubGlobal("innerHeight", 600);
  const scroller = document.body.appendChild(document.createElement("div"));
  const element = scroller.appendChild(document.createElement("button"));
  return { scroller, element };
}

it("is in view for an element drawn inside the window", () => {
  const { element } = stage();
  place(element, { top: 100, left: 100, width: 80, height: 24 });
  expect(isInView(element)).toBe(true);
});

it("is not in view for an element with no size, which is not drawn", () => {
  const { element } = stage();
  place(element, { top: 100, left: 100, width: 0, height: 0 });
  expect(isInView(element)).toBe(false);
});

it.each([
  ["above the window", { top: -50, left: 100, width: 80, height: 24 }],
  ["below the window", { top: 700, left: 100, width: 80, height: 24 }],
  ["left of the window", { top: 100, left: -200, width: 80, height: 24 }],
  ["right of the window", { top: 100, left: 900, width: 80, height: 24 }],
])("is not in view for an element %s", (_, rect) => {
  const { element } = stage();
  place(element, rect);
  expect(isInView(element)).toBe(false);
});

it("is in view where the element is partly inside the window", () => {
  const { element } = stage();
  place(element, { top: -10, left: 100, width: 80, height: 24 });
  expect(isInView(element)).toBe(true);
});

it("is not in view where an element that clips it (a scroller) has scrolled it out, though it is inside the window", () => {
  const { scroller, element } = stage();
  scroller.style.overflowY = "auto";
  place(scroller, { top: 0, left: 0, width: 300, height: 200 });
  place(element, { top: 300, left: 10, width: 80, height: 24 });
  expect(isInView(element)).toBe(false);
  place(element, { top: 50, left: 10, width: 80, height: 24 });
  expect(isInView(element)).toBe(true);
});

it("ignores an ancestor that clips nothing, whatever its own rect", () => {
  const { scroller, element } = stage();
  place(scroller, { top: 0, left: 0, width: 10, height: 10 });
  place(element, { top: 300, left: 300, width: 80, height: 24 });
  expect(isInView(element)).toBe(true);
});

it("hands out the element a menu could not give focus back to once", () => {
  const element = document.createElement("button");
  expect(takeMenuFocusToRestore()).toBeNull();
  keepMenuFocusToRestore(element);
  expect(takeMenuFocusToRestore()).toBe(element);
  expect(takeMenuFocusToRestore()).toBeNull();
});

it("claims an element on offer once, and only the one offered", () => {
  const offered = document.createElement("button");
  const other = document.createElement("button");
  offerHandedFocus(offered);
  expect(claimHandedFocus(other)).toBe(false);
  expect(claimHandedFocus(offered)).toBe(true);
  expect(claimHandedFocus(offered)).toBe(false);
  offerHandedFocus(offered);
  expect(takeHandedFocus()).toBe(offered);
  expect(takeHandedFocus()).toBeNull();
});
