// @vitest-environment jsdom
import { act } from "react";
import { expect, it, onTestFinished } from "vitest";

import { format } from "../i18n/catalog";
import { LanguageProvider } from "../i18n/react";
import { mountHost } from "../test/mountHost";
import { testDaemon } from "../test/testDaemon";
import { DEFAULT_TERMINAL_SCROLL_SPEED, terminalScrollSpeed } from "../terminal/terminalScrollSpeed";
import { TerminalScrollSpeedSetting } from "./TerminalScrollSpeedSetting";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function mount(): { container: HTMLElement; slider: HTMLInputElement } {
  onTestFinished(() => terminalScrollSpeed.set(DEFAULT_TERMINAL_SCROLL_SPEED));
  const container = mountHost(
    <LanguageProvider>
      <TerminalScrollSpeedSetting />
    </LanguageProvider>,
    { daemon: testDaemon({ state: { connectionState: "open" } }) },
  );
  return { container, slider: container.querySelector<HTMLInputElement>('input[type="range"]')! };
}

it("shows a slider from 25% to 300% in steps of 25%, at 100% by default", () => {
  const { container, slider } = mount();
  expect(container.querySelector('[data-settings-search-id="terminal-scroll-speed"]')).not.toBeNull();
  expect(slider.min).toBe("0.25");
  expect(slider.max).toBe("3");
  expect(slider.step).toBe("0.25");
  expect(slider.value).toBe("1");
  expect(container.querySelector("output")!.textContent).toBe("100%");
});

it("names the slider by the row's label for assistive technology only, shown once", () => {
  const { container, slider } = mount();
  const row = container.querySelector('[data-settings-search-id="terminal-scroll-speed"]')!;
  const label = [...row.querySelectorAll("label")].find((element) => element.textContent === format("en", "settings.terminalScrollSpeed.label"))!;
  expect(label).toBeDefined();
  expect(label.classList.contains("sr-only")).toBe(true);
  const naming = (slider.getAttribute("aria-labelledby") ?? "").split(" ").map((id) => document.getElementById(id));
  expect(naming).toContain(label);
});

it("follows the preference: the thumb and the percentage", () => {
  const { container, slider } = mount();
  act(() => terminalScrollSpeed.set(2.25));
  expect(slider.value).toBe("2.25");
  expect(container.querySelector("output")!.textContent).toBe("225%");
});

it("sets the preference from the keyboard, a step at a time, held to the range", () => {
  const { container, slider } = mount();
  const press = (key: string) => act(() => void slider.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })));
  press("ArrowRight");
  expect(terminalScrollSpeed.get()).toBe(1.25);
  press("ArrowLeft");
  press("ArrowLeft");
  expect(terminalScrollSpeed.get()).toBe(0.75);
  press("End");
  expect(terminalScrollSpeed.get()).toBe(3);
  press("Home");
  expect(terminalScrollSpeed.get()).toBe(0.25);
  expect(container.querySelector("output")!.textContent).toBe("25%");
});
