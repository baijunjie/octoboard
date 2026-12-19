// @vitest-environment jsdom
import { act } from "react";
import { expect, it, vi } from "vitest";

import { mountHost } from "../../test/mountHost";
import { RevealToggle } from "./RevealToggle";

const toggle = (container: HTMLElement) => container.querySelector<HTMLButtonElement>("button")!;

it("is named for what pressing it does next, and shows whether it is pressed", () => {
  const hidden = mountHost(<RevealToggle shown={false} onShownChange={() => {}} />);
  expect(toggle(hidden).getAttribute("aria-label")).toBe("Show value");
  expect(toggle(hidden).getAttribute("aria-pressed")).toBe("false");
  const shown = mountHost(<RevealToggle shown onShownChange={() => {}} />);
  expect(toggle(shown).getAttribute("aria-label")).toBe("Hide value");
  expect(toggle(shown).getAttribute("aria-pressed")).toBe("true");
});

it("reports the state a press asks for", () => {
  const onShownChange = vi.fn();
  const hidden = mountHost(<RevealToggle shown={false} onShownChange={onShownChange} />);
  act(() => toggle(hidden).click());
  expect(onShownChange).toHaveBeenLastCalledWith(true);
  const shown = mountHost(<RevealToggle shown onShownChange={onShownChange} />);
  act(() => toggle(shown).click());
  expect(onShownChange).toHaveBeenLastCalledWith(false);
});

it("takes no press while disabled", () => {
  const onShownChange = vi.fn();
  const container = mountHost(<RevealToggle shown={false} onShownChange={onShownChange} disabled />);
  expect(toggle(container).disabled).toBe(true);
  act(() => toggle(container).click());
  expect(onShownChange).not.toHaveBeenCalled();
});
