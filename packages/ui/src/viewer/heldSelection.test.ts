// @vitest-environment jsdom
import { beforeEach, expect, it, onTestFinished, vi } from "vitest";

import { afterQueuedWork } from "../test/clock";
import { holdSelection, holdsSelectionEnd, watchSelection } from "./heldSelection";
import type { SelectionEnds } from "./textSelection";

let block: HTMLElement;
let inside: Text;
let before: Text;
let after: Text;

beforeEach(() => {
  document.body.innerHTML = "<p>before</p><pre>inside</pre><p>after</p>";
  [before, inside, after] = [...document.body.children].map((child) => child.firstChild as Text);
  block = document.querySelector("pre")!;
  document.getSelection()!.removeAllRanges();
});

const select = (from: Text, fromOffset: number, to: Text, toOffset: number) => document.getSelection()!.setBaseAndExtent(from, fromOffset, to, toOffset);
const between = (from: Node, fromOffset: number, to: Node, toOffset: number): SelectionEnds => ({ startContainer: from, startOffset: fromOffset, endContainer: to, endOffset: toOffset });
const hold = (ends: SelectionEnds) => {
  const release = holdSelection(ends);
  onTestFinished(release);
  return release;
};

it.each([
  ["both ends in it", () => select(inside, 0, inside, 3), true],
  ["only its start in it", () => select(inside, 3, after, 2), true],
  ["only its end in it", () => select(before, 1, inside, 3), true],
  ["a backward drag out of it", () => select(inside, 3, before, 1), true],
  ["nothing selected", () => {}, false],
  ["a caret in it", () => select(inside, 2, inside, 2), false],
  ["a selection elsewhere", () => select(before, 0, before, 3), false],
  ["a selection across the whole of it", () => select(before, 1, after, 2), false],
])("tells whether a selection starts or ends in an element: %s", (_, choose, expected) => {
  choose();
  expect(holdsSelectionEnd(block)).toBe(expected);
});

// WebKit, with one end in a shadow root (another block's code): `anchorNode` and `focusNode` report a caret, while the
// composed range has the other end here, and the one in the shadow root retargeted to the host's parent.
it("reads the composed range where the browser has one", () => {
  const selection = document.getSelection()!;
  select(after, 0, after, 0);
  Object.assign(selection, { getComposedRanges: () => [between(inside, 2, document.body, 3)] });
  onTestFinished(() => void Reflect.deleteProperty(selection, "getComposedRanges"));
  expect(holdsSelectionEnd(block)).toBe(true);
});

it("counts held ends as selected until their release, a held caret never", () => {
  hold(between(inside, 2, inside, 2));
  expect(holdsSelectionEnd(block)).toBe(false);
  const release = hold(between(before, 0, inside, 2));
  expect(holdsSelectionEnd(block)).toBe(true);
  release();
  expect(holdsSelectionEnd(block)).toBe(false);
});

it("tells a watcher of a selection change and of a release, after the next ends are held, until unwatched", async () => {
  // jsdom reports the earlier selections later; those reports are let through first.
  await afterQueuedWork();
  const answers: boolean[] = [];
  const onChange = vi.fn(() => void answers.push(holdsSelectionEnd(block)));
  const unwatch = watchSelection(document, onChange);
  onTestFinished(unwatch);
  document.dispatchEvent(new Event("selectionchange"));
  expect(answers).toEqual([false]);

  const release = hold(between(inside, 0, inside, 2));
  release();
  // As a reopened menu does in one commit: the text is never seen as unselected in between.
  const next = hold(between(inside, 0, inside, 4));
  await afterQueuedWork();
  expect(answers).toEqual([false, true]);

  unwatch();
  next();
  document.dispatchEvent(new Event("selectionchange"));
  await afterQueuedWork();
  expect(onChange).toHaveBeenCalledTimes(2);
});
