// @vitest-environment jsdom
import { act, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, expect, it, onTestFinished, vi } from "vitest";

import { fakeTimers, runOutTimers } from "../../test/clock";
import { settleLazyImport } from "../../test/lazyImport";
import { FIND_REGION, findMatches, hasPlaceholder, selectedReportText } from "../find/findDom";
import { KeptSelection } from "../KeptSelection";
import type { SelectionEnds } from "../textSelection";
import { FencedCode } from "./FencedCode";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const renderer = vi.hoisted(() => ({ drawn: undefined as undefined | (() => void) }));

// The rendering library does not run under jsdom. The stand-in draws its code in a shadow root, as the library does,
// and reports it drawn when the test says so.
vi.mock("../code/renderer", () => ({
  HighlightedFile: ({ text, onDrawn }: { text: string; onDrawn?: () => void }) => {
    renderer.drawn = onDrawn;
    return (
      <div
        data-renderer=""
        ref={(host) => {
          if (host && !host.shadowRoot) host.attachShadow({ mode: "open" }).innerHTML = `<div data-content><div data-line="1">${text}</div></div>`;
        }}
      />
    );
  },
  RenderedDiff: () => null,
  endRendererPool: () => {},
}));

const CODE = "const answer = 42;";

let root: Root;
let region: HTMLElement;
const regionRef = createRef<HTMLElement>() as React.RefObject<HTMLElement | null>;

beforeEach(async () => {
  // jsdom lays nothing out; the selection a menu keeps is drawn only where the text measures as something.
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    disconnect() {}
  });
  vi.spyOn(Range.prototype, "getClientRects").mockImplementation(() => [new DOMRect(10, 20, 40, 10)] as unknown as DOMRectList);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, 0, 300, 200));
  renderer.drawn = undefined;
  document.getSelection()!.removeAllRanges();
  const container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  onTestFinished(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
  render();
  await settleLazyImport();
  region = regionRef.current!;
});

/** The block inside a document, between two paragraphs, with the selection an open menu keeps over it. */
function render(kept?: SelectionEnds) {
  act(() => root.render(
    <>
      <div ref={regionRef as React.RefObject<HTMLDivElement>} {...FIND_REGION}>
        <p>before</p>
        <FencedCode language="ts" text={CODE} theme="light" highlight />
        <p>after</p>
      </div>
      {kept && <KeptSelection ends={kept} region={regionRef} />}
    </>,
  ));
}

const plain = () => region.querySelector("pre");
const highlighted = () => region.querySelector<HTMLElement>("[data-renderer]")!;
const highlightingArrives = () => act(() => renderer.drawn!());
const selectionChanged = () => act(() => void document.dispatchEvent(new Event("selectionchange")));
const selected = () => document.getSelection()!.toString();
const paragraph = () => region.querySelector("p")!.firstChild as Text;

/** Selects "const" in the block's plain text, and returns the ends of it. */
function selectInPlainText(): SelectionEnds {
  const text = plain()!.querySelector("code")!.firstChild as Text;
  document.getSelection()!.setBaseAndExtent(text, 0, text, 5);
  return { startContainer: text, startOffset: 0, endContainer: text, endOffset: 5 };
}

const pointer = (type: "pointerdown" | "pointerup" | "pointercancel" | "dragend", target: Node = document.body) =>
  act(() => void target.dispatchEvent(new Event(type, { bubbles: true })));

/** The plain text alone is on screen and is the text find and a whole-page copy read, all of it there for find. */
function expectWaiting(node: Element) {
  expect(plain()).toBe(node);
  expect(highlighted().closest(".hidden")).not.toBeNull();
  expect(hasPlaceholder([region])).toBe(false);
  expect(findMatches([region], /answer/g, 10).ranges).toHaveLength(1);
  expect(selectedReportText(region).split(CODE)).toHaveLength(2);
}

/** The highlighted code alone is on screen and is the text find and a whole-page copy read. */
function expectDrawn() {
  expect(plain()).toBeNull();
  expect(highlighted().closest(".hidden")).toBeNull();
  expect(hasPlaceholder([region])).toBe(false);
  expect(findMatches([region], /answer/g, 10).ranges).toHaveLength(1);
  expect(selectedReportText(region).split(CODE)).toHaveLength(2);
}

it("is plain text until the highlighting is drawn, then replaces it at once when nothing is selected", () => {
  expect(plain()?.textContent).toBe(CODE);
  highlightingArrives();
  expectDrawn();
});

it("keeps the plain text and the selection in it, and replaces them once the selection has left", () => {
  const node = plain()!;
  const { startContainer } = selectInPlainText();
  highlightingArrives();
  expectWaiting(node);
  expect(document.getSelection()!.anchorNode).toBe(startContainer);
  expect(selected()).toBe("const");

  // Still in the block: a drag going on.
  document.getSelection()!.extend(startContainer, 12);
  selectionChanged();
  expectWaiting(node);

  document.getSelection()!.selectAllChildren(region.querySelector("p")!);
  selectionChanged();
  expectDrawn();
  expect(selected()).toBe("before");
});

it("replaces the plain text at once for a caret in it, leaving the caret's place to the browser", () => {
  const { startContainer } = selectInPlainText();
  document.getSelection()!.collapse(startContainer, 2);
  highlightingArrives();
  expectDrawn();
});

// A drag can start from no selection or a caret, and the highlighted code's other height would move what is pressed.
// WebKit ends a press that drags with `dragend` alone, and one the window loses focus during may never be seen to end.
it.each([
  ["pointerup", "nothing selected"],
  ["pointercancel", "nothing selected"],
  ["dragend", "nothing selected"],
  ["blur", "nothing selected"],
  ["pointerup", "a caret in the plain text"],
] as const)("waits while a pointer is down anywhere, and replaces the plain text after %s ends the press and its click has passed, with %s", (release, chosen) => {
  fakeTimers();
  const node = plain()!;
  if (chosen === "a caret in the plain text") {
    const { startContainer } = selectInPlainText();
    document.getSelection()!.collapse(startContainer, 2);
  }
  // A control that keeps its pointer events to itself, as a pressed button does.
  const control = region.querySelector("p")!;
  for (const type of ["pointerdown", release]) control.addEventListener(type, (event) => event.stopPropagation());
  pointer("pointerdown", control);
  highlightingArrives();
  expectWaiting(node);
  selectionChanged();
  expectWaiting(node);

  // Focus leaving a control of the page is not the window losing it.
  act(() => void control.dispatchEvent(new FocusEvent("blur")));
  runOutTimers();
  expectWaiting(node);

  // The click of this release is dispatched next, and finds the layout it was pressed on.
  if (release === "blur") act(() => void window.dispatchEvent(new Event("blur")));
  else pointer(release, control);
  expectWaiting(node);
  runOutTimers();
  expectDrawn();
});

it("waits for a press that begins after the highlighting arrived, though the selection leaves the plain text during it", () => {
  fakeTimers();
  const node = plain()!;
  selectInPlainText();
  highlightingArrives();
  pointer("pointerdown");
  document.getSelection()!.collapse(paragraph(), 0);
  selectionChanged();
  expectWaiting(node);

  pointer("pointerup");
  runOutTimers();
  expectDrawn();
});

it("goes on waiting after a release that leaves a selection made in the plain text", () => {
  fakeTimers();
  const node = plain()!;
  pointer("pointerdown", node);
  highlightingArrives();
  selectInPlainText();
  selectionChanged();
  pointer("pointerup", node);
  runOutTimers();
  expectWaiting(node);
  expect(selected()).toBe("const");

  document.getSelection()!.collapse(paragraph(), 0);
  selectionChanged();
  expectDrawn();
});

it("waits for the second press of a double click that begins before the first release has settled", () => {
  fakeTimers();
  const node = plain()!;
  pointer("pointerdown");
  highlightingArrives();
  pointer("pointerup");
  pointer("pointerdown");
  runOutTimers();
  expectWaiting(node);

  pointer("pointerup");
  runOutTimers();
  expectDrawn();
});

it("is left as it was by a press released before the highlighting arrives", () => {
  fakeTimers();
  const node = plain()!;
  pointer("pointerdown");
  pointer("pointerup");
  runOutTimers();
  expect(plain()).toBe(node);

  highlightingArrives();
  expectDrawn();
});

it("waits through the text menu, through the selection being put back as it closes", async () => {
  const node = plain()!;
  const ends = selectInPlainText();
  highlightingArrives();
  render(ends);
  expect(selected()).toBe("");
  selectionChanged();
  expectWaiting(node);

  // The menu is opened again before it has gone.
  render({ ...ends });
  await act(async () => {});
  expectWaiting(node);

  document.getSelection()!.setBaseAndExtent(ends.startContainer, 0, ends.endContainer, 5);
  render();
  await act(async () => {});
  expectWaiting(node);

  document.getSelection()!.collapse(paragraph(), 0);
  selectionChanged();
  expectDrawn();
});

it("waits for highlighting that arrives under the menu, and replaces the plain text once it closes with nothing selected", async () => {
  const node = plain()!;
  render(selectInPlainText());
  expect(selected()).toBe("");
  highlightingArrives();
  expectWaiting(node);

  render();
  await act(async () => {});
  expectDrawn();
});
