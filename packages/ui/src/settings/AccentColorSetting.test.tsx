// @vitest-environment jsdom
import { act } from "react";
import { expect, it, onTestFinished, vi } from "vitest";

import { accentColor } from "../preferences/accentColor";
import { PREFERENCE_KEYS } from "../preferences/preferenceKeys";
import { ThemeProvider, themeChoice } from "../preferences/theme";
import { mountHost } from "../test/mountHost";
import { AccentColorSetting } from "./AccentColorSetting";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function mount() {
  vi.stubGlobal("matchMedia", (media: string) => ({ media, matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
  onTestFinished(() => {
    accentColor.set("blue");
    themeChoice.set("system");
    document.documentElement.style.removeProperty("--accent-preset");
    vi.unstubAllGlobals();
  });
  const container = mountHost(<ThemeProvider><AccentColorSetting /></ThemeProvider>);
  const list = container.querySelector<HTMLElement>('[role="listbox"]')!;
  const options = () => Array.from(container.querySelectorAll<HTMLElement>('[role="option"]'));
  const selected = () => options().filter((item) => item.getAttribute("aria-selected") === "true").map((item) => item.getAttribute("aria-label"));
  return { list, options, selected };
}

it("shows all six named swatches inline with blue selected, and saves black immediately", () => {
  const { list, options, selected } = mount();
  expect(document.getElementById(list.getAttribute("aria-labelledby")!)?.textContent).toBe("Accent colour");
  expect(options().map((option) => option.getAttribute("aria-label"))).toEqual(["Red", "Orange", "Green", "Blue", "Purple", "Black"]);
  expect(selected()).toEqual(["Blue"]);
  act(() => options()[5].click());
  expect(selected()).toEqual(["Black"]);
  expect(document.documentElement.dataset.accent).toBe("black");
  expect(localStorage.getItem(PREFERENCE_KEYS.accentColor)).toBe("black");
  const fills = () => options().map((option) => option.querySelector<HTMLElement>('[role="img"]')!.style.backgroundColor);
  const light = fills();
  expect(new Set(light).size).toBe(6);
  expect(light).not.toContain("");
  act(() => themeChoice.set("dark"));
  expect(document.documentElement.dataset.theme).toBe("dark");
  expect(fills()).toEqual(light);
  expect(selected()).toEqual(["Black"]);
});

it("moves focus with an arrow and applies the focused preset on Enter", () => {
  const { options, selected } = mount();
  const blue = options()[3];
  const purple = options()[4];
  const key = (target: HTMLElement, name: string) => act(() => void target.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true })));
  act(() => blue.focus());
  key(blue, "ArrowRight");
  expect(document.activeElement).toBe(purple);
  expect(selected()).toEqual(["Blue"]);
  key(purple, "Enter");
  expect(selected()).toEqual(["Purple"]);
  expect(localStorage.getItem(PREFERENCE_KEYS.accentColor)).toBe("purple");
});
