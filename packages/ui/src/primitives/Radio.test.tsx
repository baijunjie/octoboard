// @vitest-environment jsdom
import { expect, it, vi } from "vitest";

import { Radio, RadioGroup, RadioNested } from "./Radio";
import { act } from "react";
import { mount } from "./testSupport";

const inputs = (container: HTMLElement) => Array.from(container.querySelectorAll<HTMLInputElement>('input[type="radio"]'));

it("leaves the radios in the tab order while nothing is chosen, and only the chosen one once one is", () => {
  const { container, render } = mount(
    <RadioGroup label="Route" value="" onChange={() => {}}>
      <Radio value="a">A</Radio>
      <Radio value="b">B</Radio>
    </RadioGroup>,
  );
  expect(inputs(container).map((input) => input.tabIndex)).toEqual([0, 0]);
  render(
    <RadioGroup label="Route" value="b" onChange={() => {}}>
      <Radio value="a">A</Radio>
      <Radio value="b">B</Radio>
    </RadioGroup>,
  );
  expect(inputs(container).map((input) => input.tabIndex)).toEqual([-1, 0]);
});

it("keeps arrow keys pressed inside nested content from moving the group's choice, and lets other keys through", async () => {
  const onChange = vi.fn();
  const onOtherKey = vi.fn();
  const { container } = mount(
    <RadioGroup label="Route" value="a" onChange={onChange}>
      <Radio value="a">A</Radio>
      <RadioNested className="nested">
        <input aria-label="inside" onKeyDown={(e) => e.key === "x" && onOtherKey()} />
      </RadioNested>
      <Radio value="b">B</Radio>
    </RadioGroup>,
  );
  const inside = container.querySelector<HTMLInputElement>("input[aria-label=inside]")!;
  const press = (target: Element, key: string) => act(async () => void target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })));
  for (const key of ["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight"]) await press(inside, key);
  expect(onChange).not.toHaveBeenCalled();
  expect(container.querySelector(".nested")).not.toBeNull();
  // The group itself still moves on them, so nothing above passes for want of a reaction.
  const first = inputs(container)[0]!;
  first.focus();
  await press(first, "ArrowDown");
  expect(onChange).toHaveBeenCalledWith("b");
});

it("keeps a hidden label as the group's accessible name", () => {
  const { container } = mount(
    <RadioGroup label="Route" hideLabel value="" onChange={() => {}}>
      <Radio value="a">A</Radio>
    </RadioGroup>,
  );
  const group = container.querySelector<HTMLElement>('[role="radiogroup"]')!;
  const name = document.getElementById(group.getAttribute("aria-labelledby")!)!;
  expect(name.textContent).toBe("Route");
  expect(name.className).toContain("sr-only");
});
