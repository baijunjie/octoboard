// @vitest-environment jsdom
import { act } from "react";
import { beforeEach, expect, it, onTestFinished, vi } from "vitest";

import { mountForTooltip } from "../components/hint/tooltipTestSupport";
import { ToggleButton } from "./ToggleButton";
import { Tooltip } from "./Tooltip";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** The width the stylesheet caps a tooltip at, and the window the tests stand in. */
const CAP = 320;
const WINDOW_WIDTH = 1000;
/** What react-aria keeps free on both sides of the window together. */
const INSETS = 24;

// jsdom lays nothing out: the tooltip's text is an area that gets shorter as the surface gets wider, on a surface no
// taller than the room react-aria found.
let textArea = 0;
let room = 0;
let watching: { target: Element; observer: unknown; fire: () => void }[] = [];

const widthOf = (element: HTMLElement) => parseFloat(element.style.maxWidth) || CAP;
const textHeight = (element: HTMLElement) => Math.ceil(textArea / widthOf(element));

beforeEach(() => {
  watching = [];
  vi.stubGlobal("innerWidth", WINDOW_WIDTH);
  vi.stubGlobal("ResizeObserver", class {
    private readonly callback: (entries: unknown[]) => void;
    constructor(callback: (entries: unknown[]) => void) {
      this.callback = callback;
    }
    observe(target: Element): void {
      watching.push({ target, observer: this, fire: () => this.callback([{ target }]) });
    }
    unobserve(): void {}
    disconnect(): void {
      watching = watching.filter((entry) => entry.observer !== this);
    }
  });
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (this: HTMLElement) {
    return widthOf(this);
  });
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(function (this: HTMLElement) {
    return textHeight(this);
  });
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(function (this: HTMLElement) {
    return Math.min(textHeight(this), room);
  });
  onTestFinished(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
});

/** Opens a tooltip whose text is `lines` px tall at the cap, with `height` px beside its trigger. */
function openWith(lines: number, height: number): HTMLElement {
  textArea = lines * CAP;
  room = height;
  const container = mountForTooltip(<Tooltip content="node server.mjs --port 4000"><ToggleButton label="Server">S</ToggleButton></Tooltip>);
  act(() => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    container.querySelector("button")?.focus();
  });
  const surface = document.querySelector<HTMLElement>('[role="tooltip"]');
  if (!surface) throw new Error("no tooltip open");
  return surface;
}

const overflows = (surface: HTMLElement) => surface.scrollHeight > surface.clientHeight;

it("leaves a tooltip whose text fits at the stylesheet's width", () => {
  const surface = openWith(96, 180);
  expect(overflows(surface)).toBe(false);
  expect(surface.style.maxWidth).toBe("");
  expect(surface.style.width).toBe("");
});

it("widens a tooltip until all its text is on its surface, inside the window", () => {
  const surface = openWith(400, 180);
  expect(overflows(surface)).toBe(false);
  expect(widthOf(surface)).toBeGreaterThan(CAP);
  expect(widthOf(surface)).toBeLessThan(WINDOW_WIDTH - INSETS);
  // Not held to the room right of where the narrower surface stood.
  expect(surface.style.width).toBe("max-content");
});

it("never widens past the window's insets", () => {
  expect(widthOf(openWith(4000, 100))).toBe(WINDOW_WIDTH - INSETS);
});

it("fits the text again when the room beside the trigger changes", () => {
  const surface = openWith(400, 500);
  expect(surface.style.maxWidth).toBe("");
  const resized = () => act(() => watching.filter((entry) => entry.target === surface).forEach((entry) => entry.fire()));

  room = 180;
  expect(overflows(surface)).toBe(true);
  resized();
  expect(overflows(surface)).toBe(false);

  room = 500;
  resized();
  expect(surface.style.maxWidth).toBe("");
});
