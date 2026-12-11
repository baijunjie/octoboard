import { FADE_SIZE } from "./scrollFade";
import { fadeMask } from "./fadeMask";

/** A layout-ordered column lets us seek to the edge without measuring every row on scroll. */
function edgeRows(column: Element, from: number, to: number, rows: Set<HTMLElement>): void {
  const children = column.children;
  let low = 0;
  let high = children.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (children[middle].getBoundingClientRect().bottom <= from) low = middle + 1;
    else high = middle;
  }
  for (let index = low; index < children.length; index += 1) {
    const row = children[index];
    const { top, height } = row.getBoundingClientRect();
    if (top >= to) break;
    if (height && row instanceof HTMLElement) rows.add(row);
  }
}

/** The element above `element` in the flat tree, stepping out of a shadow root to its host. */
function parentOf(element: Element): Element | null {
  if (element.parentElement) return element.parentElement;
  const root = element.getRootNode();
  return root instanceof ShadowRoot ? root.host : null;
}

function isTransparent(color: string): boolean {
  return color === "" || color === "transparent" || /^rgba\(.*,\s*0\)$/.test(color);
}

/** `element`'s own background colour, unless it paints none. */
function ownFill(element: Element): string | undefined {
  const color = getComputedStyle(element).backgroundColor;
  return isTransparent(color) ? undefined : color;
}

/** The colour painted behind `element`: the nearest background below it. */
function fillBehind(element: Element): string | undefined {
  for (let at = parentOf(element); at; at = parentOf(at)) {
    const color = ownFill(at);
    if (color) return color;
  }
  return undefined;
}

interface Span {
  left: number;
  right: number;
}

/** The part of the viewport `column` can be seen in: the scroller's, narrowed by the column and
 * every element between it and the scroller that clips its overflow sideways, such as a code
 * column that scrolls on its own. An element that draws no box of its own (`display: contents`)
 * keeps its computed overflow but clips nothing. */
function clipOf(column: Element, scroller: HTMLElement, viewport: Span): Span {
  let { left, right } = viewport;
  for (let at: Element | null = column; at && at !== scroller; at = parentOf(at)) {
    const style = getComputedStyle(at);
    if (style.overflowX === "visible" || style.display === "contents") continue;
    const box = at.getBoundingClientRect();
    left = Math.max(left, box.left);
    right = Math.min(right, box.right);
  }
  return { left, right };
}

/** `span` less the parts `covers` paints over at either of its ends. */
function uncovered(span: Span, covers: readonly Span[]): Span {
  let { left, right } = span;
  for (const cover of covers) {
    if (cover.left <= left && left < cover.right) left = cover.right;
    if (cover.left < right && right <= cover.right) right = cover.left;
  }
  return { left, right };
}

export interface ScrollRowFadeOptions {
  /** A row that fades as a whole, into what lies behind it, rather than only its content fading
   * into its own fill. */
  fadesWhole?: (row: Element) => boolean;
}

interface Band {
  left: number;
  right: number;
  top: number;
  height: number;
  fill: string;
}

/**
 * Fades the content of the rows at the scroller's top and bottom edges into each row's own fill,
 * so a row's background keeps its colour up to the edge where the whole-scroller fade would wash
 * it out. A row that paints no fill of its own is left alone, and one that fades whole takes the
 * fill behind it. Each edge row is covered by a band of that fill, masked by its slice of one
 * viewport-sized gradient that is opaque at the edges.
 *
 * The bands live in a layer of their own rather than on the rows: the set of edge rows changes on
 * every frame of a scroll, and in WebKit giving a row of the code renderer's grid a positioned or
 * masked box, or taking one away, held each frame for about half a second, where a dozen bands
 * beside the grid cost nothing measurable. The layer is the scroller's first child, so that,
 * sticky with no height, it sits at the top of the viewport without moving the content; it paints
 * above the content by its `z-index`.
 *
 * `columns` are the elements whose children are the rows, side by side and aligned, in paint
 * order: a column that comes after another and overlaps it (a sticky gutter over the code that
 * scrolls past it) covers it, so the earlier column's bands stop at its edge. While a row holds
 * focus, the rows level with it in every column do not fade, so nothing of a focused control,
 * which may reach across from one column into the next, lies under the fade.
 */
export function watchScrollRowFade(
  scroller: HTMLElement,
  content: HTMLElement,
  columns: Iterable<Element>,
  { fadesWhole }: ScrollRowFadeOptions = {},
): () => void {
  const layer = document.createElement("div");
  layer.setAttribute("aria-hidden", "true");
  layer.dataset.scrollRowFade = "";
  Object.assign(layer.style, { position: "sticky", top: "0", left: "0", height: "0", zIndex: "1", pointerEvents: "none" });
  scroller.prepend(layer);
  const elements: HTMLDivElement[] = [];
  let frame: number | undefined;
  const measure = () => {
    frame = undefined;
    const height = scroller.clientHeight;
    const start = Math.min(FADE_SIZE, height / 2, Math.max(0, scroller.scrollTop));
    const end = Math.min(FADE_SIZE, height / 2, Math.max(0, scroller.scrollHeight - height - scroller.scrollTop));
    const origin = layer.getBoundingClientRect();
    const box = scroller.getBoundingClientRect();
    const top = box.top + scroller.clientTop;
    const bottom = top + height;
    const viewport = { left: box.left + scroller.clientLeft, right: box.left + scroller.clientLeft + scroller.clientWidth };
    // Everything is read before any band is written, so the frame lays out once.
    const measured = [...columns].map((column) => {
      const rows = new Set<HTMLElement>();
      if (start) edgeRows(column, top, top + start, rows);
      if (end) edgeRows(column, bottom - end, bottom, rows);
      const clip = clipOf(column, scroller, viewport);
      const box = column.getBoundingClientRect();
      // What of the column shows, which is all it can cover of the columns before it.
      const shown = { left: Math.max(box.left, clip.left), right: Math.min(box.right, clip.right) };
      return { clip, shown, rows: [...rows].map((row) => ({ row, rect: row.getBoundingClientRect() })) };
    });
    const focused = measured.flatMap(({ rows }) => rows.filter(({ row }) => row.matches(":focus-within")).map(({ rect }) => rect));
    const bands: Band[] = [];
    measured.forEach(({ clip, rows }, index) => {
      if (rows.length === 0) return;
      const covers = measured.slice(index + 1).map(({ shown }) => shown).filter((shown) => shown.left < shown.right);
      for (const { row, rect } of rows) {
        if (focused.some((other) => other.top < rect.bottom && rect.top < other.bottom)) continue;
        const fill = fadesWhole?.(row) ? fillBehind(row) : ownFill(row);
        const span = uncovered({ left: Math.max(rect.left, clip.left), right: Math.min(rect.right, clip.right) }, covers);
        if (fill && span.left < span.right) bands.push({ ...span, top: rect.top, height: rect.height, fill });
      }
    });
    bands.forEach((band, index) => {
      let element = elements[index];
      if (!element) {
        element = document.createElement("div");
        element.style.position = "absolute";
        layer.append(element);
        elements.push(element);
      }
      const bandMask = `${fadeMask("bottom", start, end, "edge")} 0 ${top - band.top}px / 100% ${height}px no-repeat`;
      Object.assign(element.style, {
        display: "",
        left: `${band.left - origin.left}px`,
        top: `${band.top - origin.top}px`,
        width: `${band.right - band.left}px`,
        height: `${band.height}px`,
        backgroundColor: band.fill,
        mask: bandMask,
        webkitMask: bandMask,
      });
    });
    for (let index = bands.length; index < elements.length; index += 1) elements[index].style.display = "none";
  };
  const schedule = () => {
    if (frame === undefined) frame = requestAnimationFrame(measure);
  };
  const resize = new ResizeObserver(schedule);
  resize.observe(scroller);
  resize.observe(content);
  // Focus moving in or out of a row changes which rows fade; focus events cross a shadow root, so
  // the scroller hears them. A column that scrolls sideways on its own moves its rows' visible
  // part; a scroll event does not leave a shadow root, so it is heard on the root.
  const listeners: [EventTarget, string][] = [
    [scroller, "scroll"],
    [scroller, "focusin"],
    [scroller, "focusout"],
    ...(content.shadowRoot ? [[content.shadowRoot, "scroll"] as [EventTarget, string]] : []),
  ];
  for (const [target, type] of listeners) target.addEventListener(type, schedule, { passive: true, capture: true });
  measure();
  return () => {
    resize.disconnect();
    for (const [target, type] of listeners) target.removeEventListener(type, schedule, { capture: true });
    if (frame !== undefined) cancelAnimationFrame(frame);
    layer.remove();
  };
}
