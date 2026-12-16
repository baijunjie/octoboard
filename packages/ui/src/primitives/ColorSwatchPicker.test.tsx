// @vitest-environment jsdom
import { expect, it, vi } from "vitest";

import { ColorSwatch, ColorSwatchPicker } from "./ColorSwatchPicker";
import { mount, pressWithMouse } from "./testSupport";

it("names a swatch by its supplied label while reporting the selected colour as lowercase hex", () => {
  const changed = vi.fn();
  const { container } = mount(
    <>
      <span id="palette">Palette</span>
      <ColorSwatchPicker labelledBy="palette" value="#000000" onChange={changed}>
        <ColorSwatch color="#000000" />
        <ColorSwatch color="#AA33EE" label="Orchid" />
      </ColorSwatchPicker>
    </>,
  );
  const list = container.querySelector('[role="listbox"]')!;
  expect(list.getAttribute("aria-labelledby")).toContain("palette");
  const options = list.querySelectorAll<HTMLElement>('[role="option"]');
  expect(options[0].getAttribute("aria-selected")).toBe("true");
  expect(options[0].querySelector('[data-slot="color-swatch-picker-checkmark"]')).not.toBeNull();
  expect(options[0].querySelector('[role="img"]')?.getAttribute("aria-label")).toMatch(/\w/);
  expect(options[1].getAttribute("aria-label")).toBe("Orchid");
  pressWithMouse(options[1]);
  expect(changed).toHaveBeenCalledExactlyOnceWith("#aa33ee");
});
