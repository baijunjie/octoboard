// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { selectionShape } from "./selectionShape";
import type { SelectionEnds } from "./textSelection";

// jsdom lays nothing out. Here a character is 10px wide and 10px tall, a run sits at the `data-top` of the element
// around it, and an element's own box is its `data-box` ("left top right bottom").
beforeEach(() => {
  vi.spyOn(Range.prototype, "getClientRects").mockImplementation(function (this: Range) {
    const top = Number(this.startContainer.parentElement?.closest("[data-top]")?.getAttribute("data-top") ?? 0);
    return [new DOMRect(this.startOffset * 10, top, (this.endOffset - this.startOffset) * 10, 10)] as unknown as DOMRectList;
  });
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const [left = 0, top = 0, right = 0, bottom = 0] = this.getAttribute("data-box")?.split(" ").map(Number) ?? [];
    return new DOMRect(left, top, right - left, bottom - top);
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

function surface(html: string): HTMLElement {
  const region = document.body.appendChild(document.createElement("div"));
  region.setAttribute("data-box", "0 0 200 100");
  region.innerHTML = html;
  return region;
}

/** Puts `html` in a shadow root of the element matched by `selector`, as a code block holds its code. */
function shadow(region: Element, selector: string, html: string): ShadowRoot {
  const root = region.querySelector(selector)!.attachShadow({ mode: "open" });
  root.innerHTML = html;
  return root;
}

const textOf = (root: ParentNode, selector: string) => root.querySelector(selector)!.firstChild as Text;

const ends = (startContainer: Node, startOffset: number, endContainer: Node, endOffset: number): SelectionEnds => ({ startContainer, startOffset, endContainer, endOffset });
const reversed = (e: SelectionEnds) => ends(e.endContainer, e.endOffset, e.startContainer, e.startOffset);

/** The boxes a path of rectangles fills, as [left, top, right, bottom], in top-to-bottom order. */
function boxes(path: string): number[][] {
  const found = [...path.matchAll(/M(\S+) (\S+?)H(\S+?)V(\S+?)H\S+?Z/g)];
  expect(found.map((match) => match[0]).join("")).toBe(path);
  return found.map((match) => match.slice(1).map(Number)).sort((a, b) => a[1]! - b[1]! || a[0]! - b[0]!);
}

it.each(["forward", "backward"])("covers only the selected part of the first and last text of a %s selection", (direction) => {
  const region = surface("<p id=\"a\" data-top=\"0\">abcdef</p><p data-top=\"20\">ghij</p><p id=\"c\" data-top=\"40\">klmnop</p>");
  const forward = ends(textOf(region, "#a"), 2, textOf(region, "#c"), 3);
  expect(boxes(selectionShape(direction === "forward" ? forward : reversed(forward), region))).toEqual([
    [20, 0, 60, 10], [0, 20, 40, 30], [0, 40, 30, 50],
  ]);
});

describe("across a code block's shadow root", () => {
  let region: HTMLElement;
  let code: ShadowRoot;
  beforeEach(() => {
    region = surface("<p id=\"before\" data-top=\"0\">before</p><div id=\"code\"></div><p id=\"after\" data-top=\"60\">after</p>");
    code = shadow(region, "#code", "<div id=\"one\" data-top=\"20\">line one</div><div id=\"two\" data-top=\"30\">line two</div>");
  });

  it.each(["forward", "backward"])("covers both parts of a %s selection from the text into the code", (direction) => {
    const forward = ends(textOf(region, "#before"), 3, textOf(code, "#two"), 4);
    expect(boxes(selectionShape(direction === "forward" ? forward : reversed(forward), region))).toEqual([
      [30, 0, 60, 10], [0, 20, 80, 30], [0, 30, 40, 40],
    ]);
  });

  it.each(["forward", "backward"])("covers both parts of a %s selection from the code into the text", (direction) => {
    const forward = ends(textOf(code, "#one"), 5, textOf(region, "#after"), 2);
    expect(boxes(selectionShape(direction === "forward" ? forward : reversed(forward), region))).toEqual([
      [50, 20, 80, 30], [0, 30, 80, 40], [0, 60, 20, 70],
    ]);
  });

  it("covers a code block lying wholly inside the selection, or inside the whole surface", () => {
    const all = [[0, 0, 60, 10], [0, 20, 80, 30], [0, 30, 80, 40], [0, 60, 50, 70]];
    expect(boxes(selectionShape(ends(textOf(region, "#before"), 0, textOf(region, "#after"), 5), region))).toEqual(all);
    expect(boxes(selectionShape(ends(region, 0, region, region.childNodes.length), region))).toEqual(all);
  });
});

// WebKit computes `user-select` as "auto" for text that inherits "none", which only the prefixed property says.
it.each([
  "user-select: none",
  "user-select: auto; -webkit-user-select: none",
])("leaves out text that cannot be selected, as line numbers styled %s", (style) => {
  const region = surface("<div id=\"code\"></div>");
  const code = shadow(region, "#code", `<div data-top="0"><span style="${style}">12</span><span>code</span></div>`);
  expect(boxes(selectionShape(ends(code, 0, code, code.childNodes.length), region))).toEqual([[0, 0, 40, 10]]);
});

it("cuts the boxes to the region and to a scroller inside it", () => {
  const region = surface(
    "<p data-top=\"95\">abcdefghijklmnopqrstuvwxy</p>"
    + "<div style=\"overflow-x: auto; overflow-y: auto\" data-box=\"0 20 50 40\"><p data-top=\"35\">abcdefgh</p><p data-top=\"45\">hidden</p></div>",
  );
  expect(boxes(selectionShape(ends(region, 0, region, region.childNodes.length), region))).toEqual([
    [0, 35, 50, 40], [0, 95, 200, 100],
  ]);
});

// A wrapped split diff's columns are declared as scrollers but have no box of their own.
it("keeps the content of an element without a box, whatever its overflow says", () => {
  const region = surface("<div data-code style=\"display: contents; overflow-x: scroll; overflow-y: scroll\"><p data-top=\"20\">wrapped</p></div>");
  expect(boxes(selectionShape(ends(region, 0, region, region.childNodes.length), region))).toEqual([[0, 20, 70, 30]]);
});

// The line numbers stay in place over the code as it scrolls sideways. A column that is no scroller of its own is cut
// against the region's box itself, a `DOMRect` whose fields a spread loses.
it.each([
  ["scrolls its code", "overflow-x: auto; overflow-y: auto"],
  ["does not scroll", ""],
])("cuts the code under the line numbers of a column that %s", (_, style) => {
  const region = surface(
    `<div data-code style="${style}" data-box="0 0 200 100"><div data-gutter data-box="0 0 30 100"></div>`
    + "<p data-top=\"0\">abcdefgh</p><p data-top=\"10\">ab</p></div>",
  );
  expect(boxes(selectionShape(ends(region, 0, region, region.childNodes.length), region))).toEqual([[30, 0, 80, 10]]);
});

it("does not measure what is scrolled out of the region", () => {
  const region = surface(
    "<div data-box=\"0 -80 200 -20\"><p data-top=\"-60\">above</p></div>"
    + "<p data-top=\"10\" data-box=\"0 10 200 20\">shown</p>"
    + "<div data-box=\"0 120 200 180\"><p data-top=\"140\">below</p></div>",
  );
  const measure = vi.mocked(Range.prototype.getClientRects);
  const path = selectionShape(ends(region, 0, region, region.childNodes.length), region);
  expect(boxes(path)).toEqual([[0, 10, 50, 20]]);
  expect(measure.mock.contexts.map((range) => (range as Range).toString())).toEqual(["shown"]);
});

it("makes each box as tall as the line of its block, not of an inline element in it", () => {
  const region = surface("<p style=\"display: block; line-height: 30px\" data-top=\"20\">ab<code style=\"display: inline; line-height: 14px\">cd</code></p>");
  expect(boxes(selectionShape(ends(region, 0, region, 1), region))).toEqual([[0, 10, 20, 40], [0, 10, 20, 40]]);
});

it("is empty when none of the selection shows", () => {
  const region = surface("<p data-top=\"300\">far below</p>");
  expect(selectionShape(ends(textOf(region, "p"), 0, textOf(region, "p"), 3), region)).toBe("");
});
