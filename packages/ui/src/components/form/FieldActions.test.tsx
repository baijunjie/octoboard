// @vitest-environment jsdom
import { Folder } from "lucide-react";
import { expect, it, vi } from "vitest";

import { click } from "../../test/dom";
import { mount } from "../../primitives/testSupport";
import { FieldActions } from "./FieldActions";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("offers each action as a button that runs its own press", async () => {
  const folder = vi.fn();
  const zip = vi.fn();
  const { container } = mount(<FieldActions actions={[{ key: "folder", label: "Choose a folder", onPress: folder }, { key: "zip", label: "Choose a zip file", onPress: zip }]} />);
  const buttons = [...container.querySelectorAll("button")];
  expect(buttons.map((button) => button.textContent)).toEqual(["Choose a folder", "Choose a zip file"]);
  await click(buttons[1]);
  expect(zip).toHaveBeenCalledTimes(1);
  expect(folder).not.toHaveBeenCalled();
});

it("holds a pending action busy and does not run it", async () => {
  const onPress = vi.fn();
  const { container } = mount(<FieldActions actions={[{ key: "folder", label: "Choose a folder", pending: true, onPress }]} />);
  const button = container.querySelector("button")!;
  expect(button.getAttribute("aria-busy")).toBe("true");
  await click(button);
  expect(onPress).not.toHaveBeenCalled();
});

it("draws each action as a small secondary button with its icon before the label", () => {
  const { container } = mount(<FieldActions actions={[{ key: "folder", label: "Choose a folder", icon: Folder, onPress: vi.fn() }]} />);
  const button = container.querySelector("button")!;
  expect(button.querySelector("svg")).not.toBeNull();
  expect(button.textContent).toBe("Choose a folder");
  expect(button.className).not.toMatch(/ghost/);
});
