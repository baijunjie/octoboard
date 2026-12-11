// @vitest-environment jsdom

import { afterEach, expect, it, onTestFinished, vi } from "vitest";

import { fakeTimers, runOutTimers } from "../../test/clock";
import { fadeMask } from "./fadeMask";
import { FADE_SIZE } from "./scrollFade";
import { watchScrollRowFade } from "./scrollRowFade";

const ROW_HEIGHT = FADE_SIZE + 8;
const VIEWPORT_HEIGHT = 3 * ROW_HEIGHT;
const TOP = 12;
const LEFT = 10;
const ROW_WIDTH = 100;
const SCROLLER_WIDTH = 200;
const FILLS = ["rgb(10, 20, 30)", "rgb(40, 50, 60)"];

const realRect = Element.prototype.getBoundingClientRect;
const resizeCallbacks: (() => void)[] = [];

class ManualResizeObserver {
  constructor(callback: () => void) {
    resizeCallbacks.push(callback);
  }
  observe = vi.fn();
  disconnect = vi.fn();
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  resizeCallbacks.length = 0;
});

interface LayoutOptions {
  columnCount?: number;
  viewportHeight?: number;
  rowHeights?: number[];
  /** Puts the content in a shadow root, with the columns in it. */
  shadow?: boolean;
}

/** A scroller holding a content element of `columnCount` columns, each with `rowCount` rows of `ROW_HEIGHT`, laid out as
 * a browser would: row `n` of every column starts `n` rows below the top of the scroller's viewport, less its scroll. */
function layout(rowCount: number, { columnCount = 2, viewportHeight = VIEWPORT_HEIGHT, rowHeights, shadow = false }: LayoutOptions = {}) {
  const scroller = document.createElement("div");
  const content = document.createElement("div");
  const mount: ParentNode = shadow ? content.attachShadow({ mode: "open" }) : content;
  const heights = rowHeights ?? Array.from({ length: rowCount }, () => ROW_HEIGHT);
  const tops = heights.map((_, index) => heights.slice(0, index).reduce((sum, height) => sum + height, 0));
  const columns = Array.from({ length: columnCount }, (_, index) => {
    const column = document.createElement("div");
    column.style.overflowX = "visible";
    column.dataset.column = String(index);
    return column;
  });
  const rows = columns.map((column, columnIndex) =>
    heights.map((height, index) => {
      const row = document.createElement("div");
      row.style.backgroundColor = FILLS[columnIndex % FILLS.length];
      row.getBoundingClientRect = () => new DOMRect(LEFT, TOP + tops[index] - scroller.scrollTop, ROW_WIDTH, height);
      column.append(row);
      return row;
    }),
  );
  content.style.overflowX = "visible";
  mount.append(...columns);
  scroller.style.overflowX = "auto";
  scroller.append(content);
  Object.defineProperties(scroller, {
    clientHeight: { value: viewportHeight, configurable: true },
    clientWidth: { value: SCROLLER_WIDTH, configurable: true },
    scrollHeight: { value: tops[tops.length - 1] + heights[heights.length - 1], configurable: true },
  });
  scroller.getBoundingClientRect = () => new DOMRect(LEFT, TOP, SCROLLER_WIDTH, viewportHeight);
  return {
    scroller,
    content,
    columns,
    rows,
    scrollTo(top: number) {
      scroller.scrollTop = top;
      scroller.dispatchEvent(new Event("scroll"));
    },
  };
}

type Layout = ReturnType<typeof layout>;

/** Starts the watcher. The layer sits where a sticky layer at the scroller's top left does. */
function watch({ scroller, content, columns }: Layout, options?: Parameters<typeof watchScrollRowFade>[3]) {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    return this.hasAttribute("data-scroll-row-fade") ? new DOMRect(LEFT, TOP, SCROLLER_WIDTH, 0) : realRect.call(this);
  });
  fakeTimers();
  const stop = watchScrollRowFade(scroller, content, columns, options);
  onTestFinished(stop);
  const layer = scroller.firstElementChild as HTMLElement;
  return {
    layer,
    stop,
    /** The bands showing now, in layer order. */
    bands: () => Array.from(layer.children).filter((band): band is HTMLElement => band instanceof HTMLElement && band.style.display !== "none"),
  };
}

function px(value: string): number {
  return Number.parseFloat(value);
}

/** Where a band is, relative to the layer. */
function boxOf(band: HTMLElement) {
  return { left: px(band.style.left), top: px(band.style.top), width: px(band.style.width), height: px(band.style.height) };
}

function maskOf(start: number, end: number, offset: number, viewportHeight = VIEWPORT_HEIGHT): string {
  return `${fadeMask("bottom", start, end, "edge")} 0 ${offset}px / 100% ${viewportHeight}px no-repeat`;
}

it("puts one inert, pinned layer first in the scroller and takes it out on teardown", () => {
  const built = layout(5);
  const { layer, stop } = watch(built);
  expect(built.scroller.firstElementChild).toBe(layer);
  expect(built.scroller.querySelectorAll("[data-scroll-row-fade]")).toHaveLength(1);
  expect(layer.getAttribute("aria-hidden")).toBe("true");
  expect(layer.style.position).toBe("sticky");
  expect(layer.style.top).toBe("0px");
  expect(layer.style.height).toBe("0px");
  expect(layer.style.pointerEvents).toBe("none");

  stop();
  expect(layer.isConnected).toBe(false);
  expect(built.scroller.querySelector("[data-scroll-row-fade]")).toBeNull();
});

it("takes the layer out on teardown even with a scroll frame pending, and stops listening", () => {
  const built = layout(5);
  const { layer, stop } = watch(built);
  built.scrollTo(ROW_HEIGHT);
  stop();
  runOutTimers();
  expect(layer.isConnected).toBe(false);
  expect(built.scroller.querySelector("[data-scroll-row-fade]")).toBeNull();
  expect(vi.getTimerCount()).toBe(0);

  built.scrollTo(2 * ROW_HEIGHT);
  built.scroller.dispatchEvent(new Event("focusin"));
  built.scroller.dispatchEvent(new Event("focusout"));
  expect(vi.getTimerCount()).toBe(0);
});

it("writes no style onto the rows", () => {
  const built = layout(5);
  watch(built);
  built.scrollTo(ROW_HEIGHT);
  runOutTimers();
  for (const column of built.rows) {
    for (const row of column) {
      expect(row.getAttribute("style")).toBe(`background-color: ${row.style.backgroundColor};`);
    }
  }
});

it("bands only the rows under the bottom fade at the top of the scroll, in each column", () => {
  const built = layout(5);
  const { bands } = watch(built);
  const shown = bands();
  expect(shown).toHaveLength(2);
  expect(shown.map((band) => band.style.backgroundColor)).toEqual(FILLS);
  for (const band of shown) {
    expect(boxOf(band)).toEqual({ left: 0, top: 2 * ROW_HEIGHT, width: ROW_WIDTH, height: ROW_HEIGHT });
  }
});

it("bands the rows under both fades once scrolled away from both ends, and only the top one at the end", () => {
  const built = layout(5);
  const { bands } = watch(built);

  built.scrollTo(ROW_HEIGHT);
  runOutTimers();
  expect(bands().map((band) => boxOf(band).top)).toEqual([0, 2 * ROW_HEIGHT, 0, 2 * ROW_HEIGHT]);
  expect(bands().map((band) => band.style.backgroundColor)).toEqual([FILLS[0], FILLS[0], FILLS[1], FILLS[1]]);

  built.scrollTo(2 * ROW_HEIGHT);
  runOutTimers();
  expect(bands().map((band) => boxOf(band).top)).toEqual([0, 0]);
});

it("masks each band with its slice of one viewport-sized gradient", () => {
  const built = layout(5);
  const { bands } = watch(built);
  built.scrollTo(ROW_HEIGHT);
  runOutTimers();
  const [top, bottom] = bands();
  // The viewport starts at TOP; the first band's row starts at TOP (scrolled to a row's top), the second two rows below.
  for (const [band, offset] of [[top, 0], [bottom, -2 * ROW_HEIGHT]] as const) {
    expect(band.style.getPropertyValue("mask")).toBe(maskOf(FADE_SIZE, FADE_SIZE, offset));
    expect(band.style.getPropertyValue("-webkit-mask")).toBe(maskOf(FADE_SIZE, FADE_SIZE, offset));
  }
});

it("masks a band that starts above the viewport with the part of the gradient it lies over, at the fade it has room for", () => {
  const built = layout(5, { columnCount: 1 });
  const { bands } = watch(built);
  // Scrolled 10px past a row's top: the row at the top starts 10px above the viewport, and 22px of content is left below it.
  built.scrollTo(ROW_HEIGHT + 10);
  runOutTimers();
  const [band] = bands();
  expect(boxOf(band)).toMatchObject({ top: -10, height: ROW_HEIGHT });
  expect(band.style.getPropertyValue("mask")).toBe(maskOf(FADE_SIZE, 22, 10));
});

it("does not band any row when the content fits", () => {
  const built = layout(3);
  const { bands } = watch(built);
  expect(bands()).toEqual([]);
  built.scrollTo(0);
  runOutTimers();
  expect(bands()).toEqual([]);
});

it("caps the fade at half the viewport height", () => {
  // In a 40px viewport the bottom fade is 20px, not 24px. The first row ends 18px down: it reaches into a 24px fade,
  // which starts at 16px, but not into a 20px one, which starts at 20px.
  const built = layout(5, { columnCount: 1, viewportHeight: 40, rowHeights: [18, 32, 32, 32, 32] });
  const { bands } = watch(built);
  const [band, ...rest] = bands();
  expect(rest).toEqual([]);
  expect(boxOf(band).top).toBe(18);
  expect(band.style.getPropertyValue("mask")).toBe(maskOf(0, 20, TOP - (TOP + 18), 40));
});

it("gives a row with a fill of its own that fill, and ignores what lies behind it", () => {
  const built = layout(5, { columnCount: 1 });
  built.columns[0].style.backgroundColor = "rgb(7, 8, 9)";
  built.content.style.backgroundColor = "rgb(1, 1, 1)";
  expect(watch(built).bands().map((band) => band.style.backgroundColor)).toEqual([FILLS[0]]);
});

it("gives a row with no fill of its own no band, even with a fill behind it", () => {
  const built = layout(5, { columnCount: 1 });
  built.rows[0][2].style.backgroundColor = "transparent";
  built.columns[0].style.backgroundColor = "rgb(7, 8, 9)";
  built.content.style.backgroundColor = "rgb(1, 1, 1)";
  expect(watch(built).bands()).toEqual([]);
  expect(watch(built, { fadesWhole: () => false }).bands()).toEqual([]);
});

it("takes the colour of the nearest fill behind a row that fades as a whole, not its own", () => {
  const built = layout(5, { columnCount: 1 });
  built.columns[0].style.backgroundColor = "rgb(7, 8, 9)";
  built.content.style.backgroundColor = "rgb(1, 1, 1)";
  built.rows[0][2].dataset.separator = "";
  const { bands } = watch(built, { fadesWhole: (row) => row.hasAttribute("data-separator") });
  expect(bands().map((band) => band.style.backgroundColor)).toEqual(["rgb(7, 8, 9)"]);
});

it("takes a transparent row that fades as a whole past its transparent column to a fill further out", () => {
  const built = layout(5, { columnCount: 1 });
  built.rows[0][2].style.backgroundColor = "transparent";
  built.content.style.backgroundColor = "rgb(1, 1, 1)";
  expect(watch(built, { fadesWhole: () => true }).bands().map((band) => band.style.backgroundColor)).toEqual(["rgb(1, 1, 1)"]);
});

it("reaches past a shadow root to its host for the fill behind a row that fades as a whole", () => {
  const built = layout(5, { columnCount: 1, shadow: true });
  built.content.style.backgroundColor = "rgb(1, 2, 3)";
  expect(watch(built, { fadesWhole: () => true }).bands().map((band) => band.style.backgroundColor)).toEqual(["rgb(1, 2, 3)"]);
});

it("gives a row that fades as a whole no band where nothing lies behind it", () => {
  const built = layout(5, { columnCount: 1 });
  built.rows[0][2].dataset.separator = "";
  const { bands } = watch(built, { fadesWhole: (row) => row.hasAttribute("data-separator") });
  expect(bands()).toEqual([]);
});

it("keeps a row's own colour when it is not one that fades as a whole", () => {
  const built = layout(5, { columnCount: 1 });
  built.columns[0].style.backgroundColor = "rgb(7, 8, 9)";
  const { bands } = watch(built, { fadesWhole: () => false });
  expect(bands().map((band) => band.style.backgroundColor)).toEqual([FILLS[0]]);
});

/** Puts the scroller in the document, so that focus can land in it. */
function attach(built: Layout): void {
  document.body.append(built.scroller);
  onTestFinished(() => built.scroller.remove());
}

function focusIn(row: HTMLElement): HTMLElement {
  const control = row.appendChild(document.createElement("button"));
  control.focus();
  expect(row.matches(":focus-within")).toBe(true);
  return control;
}

it("leaves a row holding focus unbanded, whether it fades as a whole or not", () => {
  const built = layout(5, { columnCount: 1 });
  attach(built);
  focusIn(built.rows[0][2]);

  expect(watch(built).bands()).toEqual([]);
  expect(watch(built, { fadesWhole: () => true }).bands()).toEqual([]);
  // The same rows with nothing focused are banded.
  expect(watch(layout(5, { columnCount: 1 })).bands()).toHaveLength(1);
});

it("leaves the rows level with a focused row unbanded in every column, and only those", () => {
  const built = layout(5);
  attach(built);
  // Scrolled so that rows 1 (top edge) and 3 (bottom edge) fade in both columns.
  built.scroller.scrollTop = ROW_HEIGHT;
  focusIn(built.rows[0][3]);
  const { bands } = watch(built);
  // The focused row spares the row level with it in the other column too, and the rows at the other edge stay banded.
  expect(bands().map((band) => [band.style.backgroundColor, boxOf(band).top])).toEqual([
    [FILLS[0], 0],
    [FILLS[1], 0],
  ]);
});

it("spares a row in another column only where it overlaps the focused row, not where it merely touches it", () => {
  const built = layout(5);
  attach(built);
  // The second column's rows sit 10px lower: its second row (54 to 86) touches its third (86 to 118) at 86, which the
  // first column's third row (76 to 108) overlaps.
  built.rows[1].forEach((row, index) => {
    row.getBoundingClientRect = () => new DOMRect(LEFT, TOP + index * ROW_HEIGHT + 10 - built.scroller.scrollTop, ROW_WIDTH, ROW_HEIGHT);
  });
  focusIn(built.rows[1][2]);
  const bands = watch(built).bands();
  expect(bands.map((band) => [band.style.backgroundColor, boxOf(band).top])).toEqual([[FILLS[1], ROW_HEIGHT + 10]]);
});

it("bands and unbands rows as focus moves in and out after the watch has started", () => {
  const built = layout(5);
  attach(built);
  const { bands } = watch(built);
  expect(bands()).toHaveLength(2);

  const control = focusIn(built.rows[0][2]);
  control.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
  runOutTimers();
  expect(bands()).toEqual([]);

  control.blur();
  control.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
  runOutTimers();
  expect(bands()).toHaveLength(2);
});

it("measures again when focus moves inside the content's shadow root, whose focus events leave it", () => {
  const built = layout(5, { columnCount: 1, shadow: true });
  const { bands } = watch(built);
  expect(bands()).toHaveLength(1);
  const control = built.rows[0][2].appendChild(document.createElement("button"));

  built.scroller.scrollTop = ROW_HEIGHT;
  control.dispatchEvent(new FocusEvent("focusin", { bubbles: true, composed: true }));
  expect(vi.getTimerCount()).toBe(1);
  runOutTimers();
  expect(bands()).toHaveLength(2);

  built.scroller.scrollTop = 0;
  control.dispatchEvent(new FocusEvent("focusout", { bubbles: true, composed: true }));
  expect(vi.getTimerCount()).toBe(1);
  runOutTimers();
  expect(bands()).toHaveLength(1);
});

it("leaves a row with no height unbanded", () => {
  const built = layout(5, { columnCount: 1, rowHeights: [ROW_HEIGHT, ROW_HEIGHT, 0, ROW_HEIGHT, ROW_HEIGHT] });
  const { bands } = watch(built);
  // The bottom fade starts 24px above the viewport bottom: only the row reaching into it has a band, not the empty one.
  expect(bands().map((band) => boxOf(band).height)).toEqual([ROW_HEIGHT]);
});

it("narrows a band to what an ancestor of its column that clips sideways shows", () => {
  const built = layout(5, { columnCount: 1 });
  built.content.style.overflowX = "auto";
  built.content.getBoundingClientRect = () => new DOMRect(LEFT + 30, TOP, 50, VIEWPORT_HEIGHT);
  const [band] = watch(built).bands();
  expect(boxOf(band)).toMatchObject({ left: 30, width: 50 });
});

it("narrows a band to what its column shows when the column clips sideways itself", () => {
  const built = layout(5, { columnCount: 1 });
  built.columns[0].style.overflowX = "auto";
  built.columns[0].getBoundingClientRect = () => new DOMRect(LEFT + 30, TOP, 50, VIEWPORT_HEIGHT);
  const [band] = watch(built).bands();
  expect(boxOf(band)).toMatchObject({ left: 30, width: 50 });
});

it("narrows a band by an ancestor above the column inside a shadow root", () => {
  const built = layout(5, { columnCount: 1, shadow: true });
  built.content.style.overflowX = "hidden";
  built.content.getBoundingClientRect = () => new DOMRect(LEFT, TOP, 60, VIEWPORT_HEIGHT);
  const [band] = watch(built).bands();
  expect(boxOf(band)).toMatchObject({ left: 0, width: 60 });
});

it("lets bands show under an ancestor with no box of its own, whatever its overflow and rect", () => {
  const built = layout(5, { columnCount: 1 });
  built.content.style.overflowX = "hidden";
  built.content.style.display = "contents";
  built.content.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0);
  built.columns[0].style.overflowX = "auto";
  built.columns[0].style.display = "contents";
  built.columns[0].getBoundingClientRect = () => new DOMRect(0, 0, 0, 0);
  const [band] = watch(built).bands();
  expect(boxOf(band)).toMatchObject({ left: 0, width: ROW_WIDTH });
});

it("leaves a row with nothing visible after clipping unbanded", () => {
  const built = layout(5, { columnCount: 1 });
  built.content.style.overflowX = "hidden";
  built.content.getBoundingClientRect = () => new DOMRect(LEFT + 150, TOP, 0, VIEWPORT_HEIGHT);
  expect(watch(built).bands()).toEqual([]);
});

it("narrows a band to the scroller's own box", () => {
  const built = layout(5, { columnCount: 1 });
  built.rows[0][2].getBoundingClientRect = () => new DOMRect(LEFT - 20, TOP + 2 * ROW_HEIGHT, SCROLLER_WIDTH + 40, ROW_HEIGHT);
  const [band] = watch(built).bands();
  expect(boxOf(band)).toMatchObject({ left: 0, width: SCROLLER_WIDTH });
});

it("paints the bands of a later column after those of an earlier one", () => {
  const built = layout(5);
  const { bands } = watch(built);
  expect(bands().map((band) => band.style.backgroundColor)).toEqual([FILLS[0], FILLS[1]]);
  const reversed = layout(5);
  const second = watch({ ...reversed, columns: [...reversed.columns].reverse() });
  expect(second.bands().map((band) => band.style.backgroundColor)).toEqual([FILLS[1], FILLS[0]]);
});

it("starts a band at the right edge of a later column that covers its left end, like a sticky gutter over the code", () => {
  // The first column is the code, the second the gutter pinned over its left 40px.
  const built = layout(5);
  built.columns[1].getBoundingClientRect = () => new DOMRect(LEFT, TOP, 40, VIEWPORT_HEIGHT);
  const [code, gutter] = watch(built).bands();
  expect(code.style.backgroundColor).toBe(FILLS[0]);
  expect(boxOf(code)).toEqual({ left: 40, top: 2 * ROW_HEIGHT, width: ROW_WIDTH - 40, height: ROW_HEIGHT });
  expect(gutter.style.backgroundColor).toBe(FILLS[1]);
  expect(boxOf(gutter)).toEqual({ left: 0, top: 2 * ROW_HEIGHT, width: ROW_WIDTH, height: ROW_HEIGHT });
});

it("ends a band at the left edge of a later column that covers its right end", () => {
  const built = layout(5);
  built.columns[1].getBoundingClientRect = () => new DOMRect(LEFT + 70, TOP, SCROLLER_WIDTH - 70, VIEWPORT_HEIGHT);
  const [code, gutter] = watch(built).bands();
  expect(boxOf(code)).toMatchObject({ left: 0, width: 70 });
  expect(boxOf(gutter)).toMatchObject({ left: 0, width: ROW_WIDTH });
});

it("leaves a band alone where a later column overlaps neither of its ends or is elsewhere", () => {
  const built = layout(5);
  built.columns[1].getBoundingClientRect = () => new DOMRect(LEFT + 30, TOP, 40, VIEWPORT_HEIGHT);
  expect(boxOf(watch(built).bands()[0])).toMatchObject({ left: 0, width: ROW_WIDTH });

  const apart = layout(5);
  apart.columns[1].getBoundingClientRect = () => new DOMRect(LEFT + 150, TOP, 40, VIEWPORT_HEIGHT);
  expect(boxOf(watch(apart).bands()[0])).toMatchObject({ left: 0, width: ROW_WIDTH });
});

it("covers an earlier column by a later one even where the later one has no rows at the edges", () => {
  const built = layout(5);
  built.columns[1].replaceChildren();
  built.columns[1].getBoundingClientRect = () => new DOMRect(LEFT, TOP, 40, VIEWPORT_HEIGHT);
  const [code, ...rest] = watch(built).bands();
  expect(rest).toEqual([]);
  expect(boxOf(code)).toMatchObject({ left: 40, width: ROW_WIDTH - 40 });
});

it("covers an earlier column only by the part of a later one that shows through its own clipping", () => {
  const built = layout(5);
  // The later column is pushed aside inside a box that clips it: its own box reaches into the code column, but nothing of
  // it shows there.
  const clipping = document.createElement("div");
  clipping.style.overflowX = "hidden";
  clipping.getBoundingClientRect = () => new DOMRect(LEFT + 80, TOP, 20, VIEWPORT_HEIGHT);
  built.content.append(clipping);
  clipping.append(built.columns[1]);
  built.columns[1].getBoundingClientRect = () => new DOMRect(LEFT, TOP, 40, VIEWPORT_HEIGHT);
  const [code] = watch(built).bands();
  expect(code.style.backgroundColor).toBe(FILLS[0]);
  expect(boxOf(code)).toMatchObject({ left: 0, width: ROW_WIDTH });
});

it("covers an earlier column by what shows of a later one after its own clip, not the whole of its box", () => {
  const built = layout(5);
  built.columns[1].style.overflowX = "hidden";
  built.columns[1].getBoundingClientRect = () => new DOMRect(LEFT, TOP, 40, VIEWPORT_HEIGHT);
  // The column's own clip is its box, so all of it shows.
  expect(boxOf(watch(built).bands()[0])).toMatchObject({ left: 40, width: ROW_WIDTH - 40 });

  const narrowed = layout(5);
  const clipping = document.createElement("div");
  clipping.style.overflowX = "hidden";
  clipping.getBoundingClientRect = () => new DOMRect(LEFT + 20, TOP, 100, VIEWPORT_HEIGHT);
  narrowed.content.append(clipping);
  clipping.append(narrowed.columns[1]);
  narrowed.columns[1].getBoundingClientRect = () => new DOMRect(LEFT, TOP, 40, VIEWPORT_HEIGHT);
  // Only 20 to 40 of it shows, which touches neither end of the code column's span.
  expect(boxOf(watch(narrowed).bands()[0])).toMatchObject({ left: 0, width: ROW_WIDTH });
});

it("does not let an earlier column cover a later one", () => {
  const built = layout(5);
  built.columns[0].getBoundingClientRect = () => new DOMRect(LEFT, TOP, 40, VIEWPORT_HEIGHT);
  const [first, second] = watch(built).bands();
  expect(boxOf(first)).toMatchObject({ left: 0, width: ROW_WIDTH });
  expect(boxOf(second)).toMatchObject({ left: 0, width: ROW_WIDTH });
});

it("reuses its bands across frames and hides those it does not use", () => {
  const built = layout(5);
  const { layer, bands } = watch(built);
  const first = bands();
  expect(first).toHaveLength(2);

  built.scrollTo(ROW_HEIGHT);
  runOutTimers();
  expect(bands()).toHaveLength(4);
  expect(Array.from(layer.children)).toHaveLength(4);
  for (const band of first) expect(layer.contains(band)).toBe(true);

  built.scrollTo(0);
  runOutTimers();
  expect(bands()).toHaveLength(2);
  expect(Array.from(layer.children)).toHaveLength(4);
  expect(Array.from(layer.children).filter((band) => (band as HTMLElement).style.display === "none")).toHaveLength(2);
  expect(first.every((band) => layer.contains(band))).toBe(true);
});

it("measures once for a burst of scrolls, on the next frame", () => {
  const built = layout(5);
  const { bands } = watch(built);
  built.scroller.scrollTop = ROW_HEIGHT;
  for (let count = 0; count < 5; count += 1) built.scroller.dispatchEvent(new Event("scroll"));
  expect(vi.getTimerCount()).toBe(1);
  expect(bands()).toHaveLength(2);
  runOutTimers();
  expect(bands()).toHaveLength(4);
});

it("measures again when a column inside the content's shadow root scrolls", () => {
  const built = layout(5, { columnCount: 1, shadow: true });
  const { bands } = watch(built);
  expect(bands()).toHaveLength(1);
  built.scroller.scrollTop = ROW_HEIGHT;
  built.columns[0].dispatchEvent(new Event("scroll"));
  runOutTimers();
  expect(bands()).toHaveLength(2);
});

it("measures again when the scroller or its content is resized", () => {
  vi.stubGlobal("ResizeObserver", ManualResizeObserver);
  const built = layout(5);
  const { bands } = watch(built);
  expect(resizeCallbacks).toHaveLength(1);
  expect(bands()).toHaveLength(2);

  Object.defineProperty(built.scroller, "scrollHeight", { value: 3 * ROW_HEIGHT });
  resizeCallbacks[0]();
  runOutTimers();
  expect(bands()).toEqual([]);
});
