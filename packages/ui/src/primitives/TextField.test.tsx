// @vitest-environment jsdom
import React, { act } from "react";
import { expect, it } from "vitest";

import { Label } from "./Field";
import { mount } from "./testSupport";
import { TextArea, TextField } from "./TextField";

const MASK_CLASS = "[-webkit-text-security:disc]";

function Area({ value = "secret", ...area }: { value?: string } & React.ComponentProps<typeof TextArea>) {
  return (
    <TextField value={value} onChange={() => {}}>
      <Label>Key</Label>
      <TextArea {...area} />
    </TextField>
  );
}

const areaIn = (container: HTMLElement) => container.querySelector("textarea")!;

/** Whether the area lets `type` (a copy, a cut or a drag) through: it does not where the event is default-prevented. */
function allows(area: HTMLTextAreaElement, type: string): boolean {
  const event = new Event(type, { bubbles: true, cancelable: true });
  act(() => void area.dispatchEvent(event));
  return !event.defaultPrevented;
}

it("draws a masked area's characters as dots and keeps what it holds from being copied, cut or dragged out", () => {
  const { container, render } = mount(<Area masked />);
  const area = areaIn(container);
  expect(area.className).toContain(MASK_CLASS);
  for (const type of ["copy", "cut", "dragstart"]) expect(allows(area, type)).toBe(false);
  render(<Area />);
  expect(area.className).not.toContain(MASK_CLASS);
  for (const type of ["copy", "cut", "dragstart"]) expect(allows(area, type)).toBe(true);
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
