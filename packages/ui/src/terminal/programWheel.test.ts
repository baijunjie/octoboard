// @vitest-environment jsdom
import type { Terminal } from "@xterm/xterm";
import { beforeEach, describe, expect, it } from "vitest";

import { installProgramWheel, WheelLines, type WheelMotion } from "./programWheel";

const PIXEL = WheelEvent.DOM_DELTA_PIXEL;
const LINE = WheelEvent.DOM_DELTA_LINE;
const PAGE = WheelEvent.DOM_DELTA_PAGE;

const motion = (deltaY: number, deltaMode: number = PIXEL): WheelMotion => ({ deltaY, deltaMode });

describe("WheelLines", () => {
  const CELL = 20;
  const ROWS = 24;
  let lines: WheelLines;
  beforeEach(() => {
    lines = new WheelLines();
  });

  it.each([
    ["a pixel delta counts one line per line height", motion(60, PIXEL), 3],
    ["a line delta counts one line per line", motion(4, LINE), 4],
    ["a page delta counts a screenful", motion(2, PAGE), 2 * ROWS],
    ["a delta upward is negative", motion(-60, PIXEL), -3],
  ])("%s", (_name, wheel, expected) => {
    expect(lines.take(wheel, CELL, ROWS, 1)).toBe(expected);
  });

  it("scales by the speed", () => {
    expect(lines.take(motion(60), CELL, ROWS, 2)).toBe(6);
    expect(lines.take(motion(60), CELL, ROWS, 0.5)).toBe(1);
  });

  it("carries the fraction of a line over to the next event", () => {
    expect(lines.take(motion(5), CELL, ROWS, 1)).toBe(0);
    expect(lines.take(motion(5), CELL, ROWS, 1)).toBe(0);
    expect(lines.take(motion(5), CELL, ROWS, 1)).toBe(0);
    expect(lines.take(motion(5), CELL, ROWS, 1)).toBe(1);
    expect(lines.take(motion(10), CELL, ROWS, 1)).toBe(0);
    expect(lines.take(motion(10), CELL, ROWS, 1)).toBe(1);
  });

  it("drops the fraction left from before when the wheel turns the other way", () => {
    expect(lines.take(motion(15), CELL, ROWS, 1)).toBe(0);
    // Were the three quarters of a line kept, a line and a half up would come to none yet...
    expect(lines.take(motion(-30), CELL, ROWS, 1)).toBe(-1);
    // ...and the half line left now is the only one carried, so another half makes the next line.
    expect(lines.take(motion(-10), CELL, ROWS, 1)).toBe(-1);
  });

  it("sends at most 100 lines for one event, either way", () => {
    expect(lines.take(motion(5000, LINE), CELL, ROWS, 1)).toBe(100);
    expect(new WheelLines().take(motion(-5000, LINE), CELL, ROWS, 1)).toBe(-100);
    expect(new WheelLines().take(motion(100, PAGE), CELL, ROWS, 3)).toBe(100);
  });
});

describe("installProgramWheel", () => {
  const ROW_HEIGHT = 20;

  interface FakeTerm {
    rows: number;
    modes: { mouseTrackingMode: string };
    buffer: { active: { type: string } };
    element: HTMLElement | undefined;
    attachCustomWheelEventHandler(handler: (event: WheelEvent) => boolean): void;
    handler?: (event: WheelEvent) => boolean;
  }

  /** What xterm's viewport sees: every wheel event on the terminal's element, which the handler is asked about first, and
   * whether it let each one through. */
  let seen: { event: WheelEvent; letThrough: boolean }[];
  let element: HTMLElement;
  let target: HTMLElement;
  let screen: HTMLElement;
  let term: FakeTerm;
  let speed: number;

  function install(): void {
    installProgramWheel(term as unknown as Terminal, () => speed);
  }

  beforeEach(() => {
    speed = 1;
    seen = [];
    element = document.createElement("div");
    screen = element.appendChild(document.createElement("div"));
    screen.className = "xterm-screen";
    target = screen.appendChild(document.createElement("canvas"));
    screen.getBoundingClientRect = () => ({ height: ROW_HEIGHT * 24 }) as DOMRect;
    term = {
      rows: 24,
      modes: { mouseTrackingMode: "none" },
      buffer: { active: { type: "normal" } },
      element,
      attachCustomWheelEventHandler(handler) {
        this.handler = handler;
      },
    };
    element.addEventListener("wheel", (event) => {
      // The entry goes in first: the handler dispatches the lines while it answers.
      const entry = { event, letThrough: true };
      seen.push(entry);
      entry.letThrough = term.handler!(event);
    });
  });

  /** A wheel turned over `target`, a trackpad's pixels unless said otherwise; the events that reached the terminal's
   * element include the lines the handler added. */
  function wheel(init: WheelEventInit = {}): WheelEvent {
    const event = new WheelEvent("wheel", { deltaY: 40, deltaMode: PIXEL, bubbles: true, cancelable: true, ...init });
    target.dispatchEvent(event);
    return event;
  }
  const lineEvents = () => seen.map(({ event }) => event).filter((event) => event.deltaMode === LINE);

  it.each(["vt200", "drag", "any"])("takes the wheel under %s mouse tracking: one line event for each line moved, the original held back", (mode) => {
    term.modes.mouseTrackingMode = mode;
    install();
    const original = wheel({ deltaY: 60 });
    expect(original.defaultPrevented).toBe(true);
    expect(seen[0].event).toBe(original);
    expect(seen[0].letThrough).toBe(false);
    expect(lineEvents()).toHaveLength(3);
    // The lines the handler added are the ones xterm is to encode.
    for (const { letThrough } of seen.slice(1)) expect(letThrough).toBe(true);
    expect(seen).toHaveLength(4);
  });

  it.each(["none", "x10"])("leaves the wheel to xterm under %s mouse tracking on the normal screen", (mode) => {
    term.modes.mouseTrackingMode = mode;
    install();
    const original = wheel();
    expect(original.defaultPrevented).toBe(false);
    expect(seen).toHaveLength(1);
    expect(seen[0].letThrough).toBe(true);
  });

  it.each(["none", "x10"])("takes the wheel on the alternate screen under %s mouse tracking, as arrow keys are sent there", (mode) => {
    term.modes.mouseTrackingMode = mode;
    term.buffer.active.type = "alternate";
    install();
    const original = wheel({ deltaY: 40 });
    expect(original.defaultPrevented).toBe(true);
    expect(seen[0].letThrough).toBe(false);
    expect(lineEvents()).toHaveLength(2);
  });

  it("sends the lines the way the wheel turned", () => {
    term.buffer.active.type = "alternate";
    install();
    wheel({ deltaY: 40 });
    wheel({ deltaY: -60 });
    expect(lineEvents().map((event) => event.deltaY)).toEqual([1, 1, -1, -1, -1]);
  });

  it("dispatches each line on the original's target, at its point, bubbling and cancelable", () => {
    term.buffer.active.type = "alternate";
    install();
    wheel({ deltaY: 40, clientX: 11, clientY: 22, screenX: 33, screenY: 44 });
    const [first, second] = lineEvents();
    for (const event of [first, second]) {
      expect(event.type).toBe("wheel");
      expect(event.target).toBe(target);
      expect(event.deltaMode).toBe(LINE);
      expect(Math.abs(event.deltaY)).toBe(1);
      expect([event.clientX, event.clientY, event.screenX, event.screenY]).toEqual([11, 22, 33, 44]);
      expect(event.bubbles).toBe(true);
      expect(event.cancelable).toBe(true);
    }
  });

  it("copies the modifier keys of the original onto each line, for xterm to encode in the report", () => {
    term.buffer.active.type = "alternate";
    install();
    wheel({ deltaY: 40, ctrlKey: true, altKey: true, metaKey: true });
    expect(lineEvents()).toHaveLength(2);
    for (const event of lineEvents()) expect([event.ctrlKey, event.altKey, event.metaKey, event.shiftKey]).toEqual([true, true, true, false]);
    seen.length = 0;
    wheel({ deltaY: 40 });
    for (const event of lineEvents()) expect([event.ctrlKey, event.altKey, event.metaKey]).toEqual([false, false, false]);
  });

  it("holds the original back even when it moved less than a line, sending the line once the pieces add up to it", () => {
    term.buffer.active.type = "alternate";
    install();
    const first = wheel({ deltaY: 8 });
    expect(first.defaultPrevented).toBe(true);
    expect(seen[0].letThrough).toBe(false);
    expect(lineEvents()).toHaveLength(0);
    wheel({ deltaY: 8 });
    wheel({ deltaY: 8 });
    expect(lineEvents()).toHaveLength(1);
  });

  it("scales the lines by the speed as it stands for each event", () => {
    term.buffer.active.type = "alternate";
    install();
    speed = 3;
    wheel({ deltaY: 40 });
    expect(lineEvents()).toHaveLength(6);
    seen.length = 0;
    speed = 0.5;
    wheel({ deltaY: 40 });
    expect(lineEvents()).toHaveLength(1);
  });

  it("leaves a wheel with no vertical motion to xterm", () => {
    term.buffer.active.type = "alternate";
    install();
    const original = wheel({ deltaY: 0, deltaX: 40 });
    expect(original.defaultPrevented).toBe(false);
    expect(seen).toHaveLength(1);
    expect(seen[0].letThrough).toBe(true);
  });

  it("leaves a wheel turned with Shift held to xterm", () => {
    term.buffer.active.type = "alternate";
    install();
    const original = wheel({ shiftKey: true });
    expect(original.defaultPrevented).toBe(false);
    expect(seen).toHaveLength(1);
    expect(seen[0].letThrough).toBe(true);
  });

  it.each([
    ["has no height yet", () => { screen.getBoundingClientRect = () => ({ height: 0 }) as DOMRect; }],
    ["has no rows", () => { term.rows = 0; }],
    ["is not opened", () => { term.element = undefined; }],
  ])("leaves the wheel to xterm while the terminal %s", (_name, layOut) => {
    term.buffer.active.type = "alternate";
    install();
    layOut();
    const original = wheel();
    expect(original.defaultPrevented).toBe(false);
    expect(seen).toHaveLength(1);
    expect(seen[0].letThrough).toBe(true);
  });
});
