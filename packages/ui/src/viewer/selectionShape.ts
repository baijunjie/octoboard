import { codeStartsAt } from "./code/rendererDom";
import { parentAcross } from "./find/findDom";
import { endsFit, type SelectionEnds } from "./textSelection";

/** A box in the window's coordinates. */
interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

function intersect(a: Box, b: Box): Box | undefined {
  const box = { left: Math.max(a.left, b.left), top: Math.max(a.top, b.top), right: Math.min(a.right, b.right), bottom: Math.min(a.bottom, b.bottom) };
  return box.left < box.right && box.top < box.bottom ? box : undefined;
}

interface Point {
  node: Node;
  offset: number;
}

function rangeBetween(start: Point, end: Point): Range {
  const range = start.node.ownerDocument!.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset);
  return range;
}

function hostOf(point: Point): Element | undefined {
  const root = point.node.getRootNode();
  return root instanceof ShadowRoot ? root.host : undefined;
}

/** The position of `element` in its parent, or the one after it. */
function besideElement(element: Element, side: "before" | "after"): Point {
  const parent = element.parentNode!;
  return { node: parent, offset: Array.prototype.indexOf.call(parent.childNodes, element) + (side === "after" ? 1 : 0) };
}

/**
 * The ranges a selection covers, in document order. A `Range` cannot reach across a shadow root, so a selection
 * between a document's own text and a code block, whose code is in one, is a range in each. The ends may come in
 * either order, for a selection made backwards.
 */
function rangesOf(ends: SelectionEnds): Range[] {
  let start: Point = { node: ends.startContainer, offset: ends.startOffset };
  let end: Point = { node: ends.endContainer, offset: ends.endOffset };
  const sameRoot = start.node.getRootNode() === end.node.getRootNode();
  const outer = (point: Point): Point => {
    const host = sameRoot ? undefined : hostOf(point);
    return host ? besideElement(host, "before") : point;
  };
  const from = outer(start);
  const between = rangeBetween(from, outer(end));
  // Setting an end that lies before the start moves the start there too.
  if (between.startContainer !== from.node || between.startOffset !== from.offset) [start, end] = [end, start];
  if (sameRoot) return [rangeBetween(start, end)];
  const startHost = hostOf(start);
  const endHost = hostOf(end);
  const ranges: Range[] = [];
  if (startHost) {
    const root = start.node.getRootNode();
    ranges.push(rangeBetween(start, { node: root, offset: root.childNodes.length }));
  }
  ranges.push(rangeBetween(startHost ? besideElement(startHost, "after") : start, endHost ? besideElement(endHost, "before") : end));
  if (endHost) ranges.push(rangeBetween({ node: end.node.getRootNode(), offset: 0 }, end));
  return ranges;
}

/**
 * The outline of the selected text between `ends` that shows in `region`, as SVG path data in the window's coordinates;
 * empty when none of it shows, or the text is no longer there. One path, so that boxes which overlap are filled once.
 * Each run of text is as tall as its line, as a browser paints a selection, so that the lines of a paragraph join.
 */
export function selectionShape(ends: SelectionEnds, region: Element): string {
  if (!endsFit(ends)) return "";
  const visible = region.getBoundingClientRect();
  // What shows of an element's contents: the region, less what the scrollers between them cut off.
  const clips = new Map<Element, Box | undefined>([[region, visible]]);
  const clipOf = (element: Element): Box | undefined => {
    if (clips.has(element)) return clips.get(element);
    const parent = parentAcross(element);
    let clip = parent ? clipOf(parent) : visible;
    const style = getComputedStyle(element);
    // `overflow` does nothing on an element without a box of its own, as the renderer's columns are in a wrapped split diff.
    const cuts = !["visible", ""].includes(style.overflowX) && style.display !== "contents" && style.display !== "inline";
    if (clip && cuts) clip = intersect(clip, element.getBoundingClientRect());
    const codeStart = codeStartsAt(element);
    if (clip && codeStart !== undefined) clip = intersect(clip, { left: codeStart, top: clip.top, right: clip.right, bottom: clip.bottom });
    clips.set(element, clip);
    return clip;
  };
  const lineHeights = new Map<Element, number>();
  const lineHeightOf = (element: Element): number => {
    const known = lineHeights.get(element);
    if (known !== undefined) return known;
    const style = getComputedStyle(element);
    const parent = parentAcross(element);
    // An inline element sits in its block's lines. `normal` has no length, and leaves the text its own height.
    const height = style.display === "inline" && parent ? lineHeightOf(parent) : Number.parseFloat(style.lineHeight) || 0;
    lineHeights.set(element, height);
    return height;
  };
  const isAway = (element: Element): boolean => {
    const box = element.getBoundingClientRect();
    return box.width > 0 && box.height > 0 && (box.bottom <= visible.top || box.top >= visible.bottom);
  };

  let path = "";
  const add = (text: Text, range: Range): void => {
    const parent = parentAcross(text);
    const clip = parent && clipOf(parent);
    if (!parent || !clip) return;
    const style = getComputedStyle(parent);
    // WebKit has the used value in the prefixed property alone: the standard one says "auto" for text that inherits "none".
    if (style.userSelect === "none" || style.webkitUserSelect === "none") return;
    const run = document.createRange();
    run.setStart(text, text === range.startContainer ? range.startOffset : 0);
    run.setEnd(text, text === range.endContainer ? range.endOffset : text.length);
    for (const rect of run.getClientRects()) {
      const grow = Math.max(0, lineHeightOf(parent) - rect.height) / 2;
      const box = intersect({ left: rect.left, top: rect.top - grow, right: rect.right, bottom: rect.bottom + grow }, clip);
      if (box) path += `M${box.left} ${box.top}H${box.right}V${box.bottom}H${box.left}Z`;
    }
  };

  const addRange = (range: Range): void => {
    const root = range.commonAncestorContainer;
    if (root instanceof Text) {
      add(root, range);
      return;
    }
    // Whatever is scrolled out of view is passed over whole: Select All in a long file selects more text than can be
    // measured as a menu opens. Asked first, as finding whether a node is in the range takes longer the later it comes
    // among its siblings.
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, (node) =>
      (node instanceof Element && isAway(node)) || !range.intersectsNode(node) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node instanceof Text) add(node, range);
      else if (node instanceof Element && node.shadowRoot) addRange(rangeBetween({ node: node.shadowRoot, offset: 0 }, { node: node.shadowRoot, offset: node.shadowRoot.childNodes.length }));
    }
  };
  for (const range of rangesOf(ends)) addRange(range);
  return path;
}
