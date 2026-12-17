// @vitest-environment jsdom
import { act, useRef } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, onTestFinished, vi } from "vitest";

import { backdropStyle, coverStyle, MAXIMIZED_LAYER_CLASS, useAreaBox, type AreaBox } from "./areaCover";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const BOX: AreaBox = { left: 100, top: 40, width: 600, height: 500, rtl: false };

it("places the backdrop exactly over the area, whichever way the row runs", () => {
  expect(backdropStyle(BOX)).toEqual({ left: 100, top: 40, width: 600, height: 500 });
  expect(backdropStyle({ ...BOX, rtl: true })).toEqual({ left: 100, top: 40, width: 600, height: 500 });
});

it("insets the card by the edge gap on every side where no column remains beside the area", () => {
  expect(coverStyle(BOX, false)).toEqual({
    top: "calc(40px + var(--peek-gap))",
    height: "calc(500px - 2 * var(--peek-gap))",
    left: "calc(100px + var(--peek-gap))",
    width: "calc(600px - var(--peek-gap) - var(--peek-gap))",
  });
});

it("keeps the card gap, not the edge gap, on the side of a column that remains beside the area", () => {
  expect(coverStyle(BOX, true)).toMatchObject({
    left: "calc(100px + var(--peek-gap))",
    width: "calc(600px - var(--peek-gap) - var(--panel-stack-gap))",
  });
});

it("mirrors which side takes the column's gap when the row runs the other way", () => {
  expect(coverStyle({ ...BOX, rtl: true }, true)).toMatchObject({
    left: "calc(100px + var(--panel-stack-gap))",
    width: "calc(600px - var(--peek-gap) - var(--panel-stack-gap))",
  });
  expect(coverStyle({ ...BOX, rtl: true }, false)).toMatchObject({
    left: "calc(100px + var(--peek-gap))",
  });
});

it("layers a maximized card, the Questions panel's included, over the area and under the pane's handle and the overlays", () => {
  const layer = Number(/z-(\d+)/.exec(MAXIMIZED_LAYER_CLASS)![1]);
  expect(layer).toBeGreaterThan(1);
  expect(layer).toBeLessThan(10);
});

class RecordingObserver {
  static all: RecordingObserver[] = [];
  readonly observed: Element[] = [];
  disconnected = false;
  constructor(readonly callback: ResizeObserverCallback) {
    RecordingObserver.all.push(this);
  }
  observe(element: Element): void {
    this.observed.push(element);
  }
  unobserve(): void {}
  disconnect(): void {
    this.disconnected = true;
  }
}

function setup() {
  RecordingObserver.all = [];
  vi.stubGlobal("ResizeObserver", RecordingObserver);
  const parent = document.createElement("main");
  const element = document.createElement("div");
  parent.append(element);
  document.body.append(parent);
  const geometry = { left: 10, top: 20, width: 300, height: 200 };
  for (const [property, key] of [["offsetLeft", "left"], ["offsetTop", "top"], ["offsetWidth", "width"], ["offsetHeight", "height"]] as const) {
    Object.defineProperty(element, property, { configurable: true, get: () => geometry[key] });
  }
  Object.defineProperty(element, "offsetParent", { configurable: true, get: () => parent });

  const boxes: (AreaBox | undefined)[] = [];
  function Probe({ covered }: { covered: boolean }) {
    const ref = useRef<HTMLElement | null>(element);
    boxes.push(useAreaBox(ref, covered));
    return null;
  }
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const render = (covered: boolean) => act(() => root.render(<Probe covered={covered} />));
  onTestFinished(() => {
    act(() => root.unmount());
    host.remove();
    parent.remove();
    vi.unstubAllGlobals();
  });
  return { render, geometry, parent, element, last: () => boxes.at(-1) };
}

it("measures nothing while nothing covers the area", () => {
  const { render, last } = setup();
  render(false);
  expect(last()).toBeUndefined();
  expect(RecordingObserver.all).toEqual([]);
});

it("measures the area as it is laid out in its row once it is covered, and forgets the box when it is not covered again", () => {
  const { render, last } = setup();
  render(true);
  expect(last()).toEqual({ left: 10, top: 20, width: 300, height: 200, rtl: false });
  render(false);
  expect(last()).toBeUndefined();
});

it("measures again when the area or the row that contains it changes size, and stops watching once it is not covered", () => {
  const { render, geometry, parent, element, last } = setup();
  render(true);
  const [observer] = RecordingObserver.all;
  expect(observer.observed).toEqual(expect.arrayContaining([element, parent]));

  geometry.width = 450;
  geometry.left = 60;
  act(() => observer.callback([], observer as unknown as ResizeObserver));
  expect(last()).toEqual({ left: 60, top: 20, width: 450, height: 200, rtl: false });

  render(false);
  expect(observer.disconnected).toBe(true);
});

it("tells a row that runs from the end", () => {
  const { render, element, last } = setup();
  element.style.direction = "rtl";
  render(true);
  expect(last()?.rtl).toBe(true);
});
