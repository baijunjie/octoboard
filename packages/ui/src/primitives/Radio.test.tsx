// @vitest-environment jsdom
import { expect, it } from "vitest";

import { Radio, RadioGroup } from "./Radio";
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
