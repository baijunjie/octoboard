// @vitest-environment jsdom
import { expect, it } from "vitest";

import { mount } from "../../primitives/testSupport";
import { IconToggle } from "./IconToggle";

it("is the ghost icon of a row, 24px, with no selected fill", () => {
  const { container } = mount(
    <IconToggle label="Include ignored files" isSelected={false} onChange={() => {}}>
      <svg aria-hidden="true" />
    </IconToggle>,
  );
  const classes = container.querySelector("button")!.classList;
  expect(classes).toContain("toggle-button--ghost");
  expect(classes).toContain("icon-toggle");
  expect(classes).toContain("row-icon-control");
});
