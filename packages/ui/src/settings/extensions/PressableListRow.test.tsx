// @vitest-environment jsdom
import { expect, it, vi } from "vitest";

import { click } from "../../test/dom";
import { mountHost } from "../../test/mountHost";
import { Switch } from "../../primitives";
import { ListGroup } from "./ListGroup";
import { PressableListRow } from "./PressableListRow";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function mount() {
  const onPress = vi.fn();
  const onToggle = vi.fn();
  const onMenu = vi.fn();
  const container = mountHost(
    <ListGroup title="Imported" count={1} motionKey="imported">
      <PressableListRow
        motionKey="row"
        label="Files of code-review"
        name="code-review"
        badges={<span data-testid="badge">Disabled</span>}
        below={<span data-testid="below">Reviews the diff.</span>}
        onPress={onPress}
      >
        <button type="button" aria-label="More actions" onClick={onMenu} />
        <Switch label="Enable code-review" selected onSelectedChange={onToggle} />
      </PressableListRow>
    </ListGroup>,
  );
  return { container, onPress, onToggle, onMenu };
}

const text = (id: string) => document.body.querySelector<HTMLElement>(`[data-testid="${id}"]`);

it("names the row by its name, with its badges and the line below it, in a list named by the group heading", () => {
  const { container } = mount();
  const list = container.querySelector('[role="list"]')!;
  expect(list.getAttribute("aria-labelledby")).toBe(container.querySelector("h3")!.id);
  expect(list.querySelectorAll('[role="listitem"]')).toHaveLength(1);
  const opener = container.querySelector<HTMLElement>('[aria-label="Files of code-review"]')!;
  expect(opener.textContent).toBe("code-review");
  expect(text("badge")!.textContent).toBe("Disabled");
  expect(text("below")!.textContent).toBe("Reviews the diff.");
});

it("opens when its name is pressed", async () => {
  const { container, onPress } = mount();
  await click(container.querySelector('[aria-label="Files of code-review"]'));
  expect(onPress).toHaveBeenCalledTimes(1);
});

it("opens when the text under the name, or its badge, is clicked, the way a clipped description is", async () => {
  const { onPress } = mount();
  await click(text("below"));
  expect(onPress).toHaveBeenCalledTimes(1);
  await click(text("badge"));
  expect(onPress).toHaveBeenCalledTimes(2);
});

it("does not open when the menu button or the switch is pressed, which act on their own", async () => {
  const { container, onPress, onToggle, onMenu } = mount();
  await click(container.querySelector('[aria-label="More actions"]'));
  expect(onMenu).toHaveBeenCalledTimes(1);
  const toggle = container.querySelector<HTMLInputElement>('input[role="switch"]')!;
  await click(toggle);
  expect(onToggle).toHaveBeenCalledWith(false);
  await click(toggle.closest("label"));
  expect(onPress).not.toHaveBeenCalled();
});

it("does not open from a click a control has already handled", async () => {
  const { onPress } = mount();
  const below = text("below")!;
  below.addEventListener("click", (event) => event.preventDefault());
  await click(below);
  expect(onPress).not.toHaveBeenCalled();
});
