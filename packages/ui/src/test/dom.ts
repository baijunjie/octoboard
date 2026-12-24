// Queries and input helpers over the document, shared by the component tests.
import { act } from "react";

import { partSelector, segmentSelector } from "../primitives";
import { typeInEditor } from "./composerEditor";

export const buttons = () => Array.from(document.body.querySelectorAll<HTMLButtonElement>("button"));
export const optionElements = () => Array.from(document.body.querySelectorAll<HTMLElement>('[role="option"]'));
export const click = (el: Element | null | undefined) => act(async () => (el as HTMLElement | undefined)?.click());

/** Sets `el`'s value the way the platform does, so React sees the input event, and fires it. */
export function type(el: HTMLInputElement | HTMLTextAreaElement | HTMLElement, value: string) {
  // The composer's editor takes its text through CodeMirror, not a value.
  if (!(el instanceof HTMLInputElement) && !(el instanceof HTMLTextAreaElement)) return typeInEditor(el, value);
  act(() => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

/** Types `text` into `input` one character at a time the way a keyboard does: a key press, a cancelable
 * `beforeinput` (which react-aria's autocomplete reads to start highlighting the first match), the change of the
 * value, and the key release. Call it inside `act`. */
export function typeInto(input: HTMLInputElement, text: string): void {
  for (const char of text) {
    input.dispatchEvent(new KeyboardEvent("keydown", { key: char, bubbles: true, cancelable: true }));
    const accepted = input.dispatchEvent(new InputEvent("beforeinput", { data: char, inputType: "insertText", bubbles: true, cancelable: true }));
    if (accepted) {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, input.value + char);
      input.dispatchEvent(new InputEvent("input", { data: char, inputType: "insertText", bubbles: true }));
    }
    input.dispatchEvent(new KeyboardEvent("keyup", { key: char, bubbles: true, cancelable: true }));
  }
}

/** The input under `scope` that the label `label` names. */
export const inputLabelled = (label: string, scope: ParentNode = document.body) =>
  Array.from(scope.querySelectorAll<HTMLInputElement>("input")).find((el) => el.labels?.[0]?.textContent === label)!;

/** The text `element`'s `aria-labelledby` names it by. */
export const labelledName = (element: Element) =>
  (element.getAttribute("aria-labelledby") ?? "").split(/\s+/).map((id) => document.getElementById(id)?.textContent ?? "").join(" ");

/** The text of `element` that is drawn and takes room: without what is for assistive technology alone, and without what
 * is inert, such as a corner badge. */
export function visibleText(element: Element): string {
  const copy = element.cloneNode(true) as Element;
  copy.querySelectorAll(".sr-only, [inert]").forEach((hidden) => hidden.remove());
  return copy.textContent ?? "";
}

/** `text` without the bidi isolates a name substituted into a sentence carries (see `isolate`). */
export const withoutIsolates = (text: string | null | undefined) => text?.replace(/[\u2068\u2069]/g, "");

/** The picker trigger named `name`, by its own label or by the element it is labelled by, with a substituted name's
 * bidi isolates left out. */
export const pickerNamed = (name: string) => buttons().find((button) =>
  withoutIsolates(button.getAttribute("aria-label")) === name ||
  button.getAttribute("aria-labelledby")?.split(" ").some((id) => withoutIsolates(document.getElementById(id)?.textContent) === name),
)!;

/** The segment of a date or time field under `scope` that holds `part` (`hour`, `minute`, `dayPeriod`, `year`...). */
export const segmentOf = (scope: ParentNode, part: string) => scope.querySelector<HTMLElement>(segmentSelector(part))!;

/** Types `text` into a date or time segment the way the platform does: focus on it, then one cancelable `beforeinput`
 * per character, which is what react-aria's segment takes digits from. */
export function typeSegment(segment: HTMLElement, text: string): void {
  act(() => segment.focus());
  for (const char of text) {
    act(() => void segment.dispatchEvent(new InputEvent("beforeinput", { data: char, inputType: "insertText", bubbles: true, cancelable: true })));
  }
}

/** Clears a date or time segment with Backspace, as a keyboard does: each press takes off its last digit, until the
 * segment shows its placeholder (one more press would move to the segment before it). */
export function clearSegment(segment: HTMLElement): void {
  act(() => segment.focus());
  for (let presses = 0; presses < 4 && !segment.matches(partSelector.blankSegment); presses += 1) {
    act(() => void segment.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", bubbles: true, cancelable: true })));
  }
}
