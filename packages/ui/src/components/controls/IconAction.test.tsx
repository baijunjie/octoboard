// @vitest-environment jsdom
import { RefreshCw } from "lucide-react";
import { createRef } from "react";
import { expect, it, vi } from "vitest";

import { click } from "../../test/dom";
import { mountHost } from "../../test/mountHost";
import { IconAction } from "./IconAction";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const icon = (button: HTMLElement) => button.querySelector("svg")!.getAttribute("class")!;

it("is a button named by its label that runs onPress when pressed", async () => {
  const onPress = vi.fn();
  const container = mountHost(<IconAction label="Refresh all" icon={RefreshCw} onPress={onPress} />);
  const button = container.querySelector<HTMLButtonElement>('button[aria-label="Refresh all"]')!;
  expect(button).not.toBeNull();
  await click(button);
  expect(onPress).toHaveBeenCalledOnce();
});

it("turns its icon while spinning, and holds it still otherwise", () => {
  const still = mountHost(<IconAction label="Refresh" icon={RefreshCw} onPress={() => {}} />);
  expect(icon(still.querySelector("button")!)).not.toContain("animate-spin-slow");
  const turning = mountHost(<IconAction label="Refresh" icon={RefreshCw} spinning onPress={() => {}} />);
  expect(icon(turning.querySelector("button")!)).toContain("animate-spin-slow");
});

it("keeps its name and still takes a press while spinning", async () => {
  const onPress = vi.fn();
  const container = mountHost(<IconAction label="Refresh docs" tooltip="Refresh" icon={RefreshCw} spinning onPress={onPress} />);
  const button = container.querySelector<HTMLButtonElement>("button")!;
  expect(button.getAttribute("aria-label")).toBe("Refresh docs");
  await click(button);
  expect(onPress).toHaveBeenCalledOnce();
});

it("hands its button to the ref it is given", () => {
  const buttonRef = createRef<HTMLButtonElement>();
  const container = mountHost(<IconAction label="Refresh" icon={RefreshCw} buttonRef={buttonRef} onPress={() => {}} />);
  expect(buttonRef.current).toBe(container.querySelector("button"));
});
