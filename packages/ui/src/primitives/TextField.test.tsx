// @vitest-environment jsdom
import React, { act } from "react";
import { expect, it } from "vitest";

import { Label } from "./Field";
import { mount } from "./testSupport";
import { TextArea, TextField } from "./TextField";

function Area({ value = "secret", ...area }: { value?: string } & React.ComponentProps<typeof TextArea>) {
  return (
    <TextField value={value} onChange={() => {}}>
      <Label>Key</Label>
      <TextArea {...area} />
    </TextField>
  );
}

const areaIn = (container: HTMLElement) => container.querySelector("textarea")!;

/** Whether the area lets `event` (a copy, a cut, a drag or a native `beforeinput`) through: it does not where the event
 * is default-prevented. */
function allows(area: HTMLTextAreaElement, event: Event): boolean {
  act(() => void area.dispatchEvent(event));
  return !event.defaultPrevented;
}

const gesture = (area: HTMLTextAreaElement, type: string) => allows(area, new Event(type, { bubbles: true, cancelable: true }));
const typed = (area: HTMLTextAreaElement, inputType: string) => allows(area, new InputEvent("beforeinput", { inputType, cancelable: true, bubbles: true }));

it("keeps what a masked area holds from being copied, cut or dragged out, without drawing it any other way", () => {
  const { container, render } = mount(<Area masked />);
  const area = areaIn(container);
  for (const type of ["copy", "cut", "dragstart"]) expect(gesture(area, type)).toBe(false);
  expect(area.value).toBe("secret");
  render(<Area />);
  for (const type of ["copy", "cut", "dragstart"]) expect(gesture(area, type)).toBe(true);
});

it("refuses a masked area's undo, redo and yank, which would put mask characters back, and any other edit it lets through", () => {
  const { container, render } = mount(<Area masked />);
  const area = areaIn(container);
  for (const inputType of ["historyUndo", "historyRedo", "insertFromYank"]) expect(typed(area, inputType)).toBe(false);
  for (const inputType of ["insertText", "deleteContentBackward", "insertFromPaste"]) expect(typed(area, inputType)).toBe(true);
  render(<Area />);
  for (const inputType of ["historyUndo", "historyRedo", "insertFromYank", "insertText"]) expect(typed(area, inputType)).toBe(true);
  // Masking again refuses them again.
  render(<Area masked />);
  expect(typed(area, "historyUndo")).toBe(false);
});

it("refuses the undo, redo and yank of a noHistory area whether or not it is masked, and lets other edits through", () => {
  const area = areaIn(mount(<Area noHistory />).container);
  for (const inputType of ["historyUndo", "historyRedo", "insertFromYank"]) expect(typed(area, inputType)).toBe(false);
  for (const inputType of ["insertText", "deleteContentBackward", "insertFromPaste"]) expect(typed(area, inputType)).toBe(true);
  // It does not by itself keep what it holds from being copied.
  expect(gesture(area, "copy")).toBe(true);
});

it("asks the browser for no assistance with a masked area, as for a noAssist one, and for none with a plain one", () => {
  const masked = areaIn(mount(<Area masked />).container);
  const assisted = areaIn(mount(<Area noAssist />).container);
  const plain = areaIn(mount(<Area />).container);
  for (const area of [masked, assisted]) {
    expect(area.getAttribute("spellcheck")).toBe("false");
    expect(area.getAttribute("autocomplete")).toBe("off");
    expect(area.getAttribute("autocorrect")).toBe("off");
    expect(area.getAttribute("autocapitalize")).toBe("off");
  }
  expect(plain.hasAttribute("autocomplete")).toBe(false);
  expect(plain.hasAttribute("autocorrect")).toBe(false);
  expect(plain.getAttribute("spellcheck")).not.toBe("false");
});
