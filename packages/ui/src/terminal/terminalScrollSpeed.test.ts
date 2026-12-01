// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";

import {
  clampTerminalScrollSpeed,
  DEFAULT_TERMINAL_SCROLL_SPEED,
  MAX_TERMINAL_SCROLL_SPEED,
  MIN_TERMINAL_SCROLL_SPEED,
  parseTerminalScrollSpeed,
  TERMINAL_SCROLL_SPEED_STEP,
  terminalScrollSpeed,
} from "./terminalScrollSpeed";

afterEach(() => terminalScrollSpeed.set(DEFAULT_TERMINAL_SCROLL_SPEED));

it("offers 25% to 300% in steps of 25%, starting at 100%", () => {
  expect(MIN_TERMINAL_SCROLL_SPEED).toBe(0.25);
  expect(MAX_TERMINAL_SCROLL_SPEED).toBe(3);
  expect(TERMINAL_SCROLL_SPEED_STEP).toBe(0.25);
  expect(DEFAULT_TERMINAL_SCROLL_SPEED).toBe(1);
  expect(terminalScrollSpeed.get()).toBe(1);
});

it.each([
  [0.1, MIN_TERMINAL_SCROLL_SPEED],
  [0, MIN_TERMINAL_SCROLL_SPEED],
  [-2, MIN_TERMINAL_SCROLL_SPEED],
  [10, MAX_TERMINAL_SCROLL_SPEED],
  [1.1, 1],
  [1.2, 1.25],
  [2.9, 3],
  [0.5, 0.5],
  [Number.NaN, DEFAULT_TERMINAL_SCROLL_SPEED],
  [Number.POSITIVE_INFINITY, DEFAULT_TERMINAL_SCROLL_SPEED],
  [Number.NEGATIVE_INFINITY, DEFAULT_TERMINAL_SCROLL_SPEED],
])("holds %s to the range and the steps as %s", (speed, expected) => {
  expect(clampTerminalScrollSpeed(speed)).toBe(expected);
});

it.each([
  ["2", 2],
  ["1.6", 1.5],
  ["0", MIN_TERMINAL_SCROLL_SPEED],
  ["99", MAX_TERMINAL_SCROLL_SPEED],
  [null, DEFAULT_TERMINAL_SCROLL_SPEED],
  ["", DEFAULT_TERMINAL_SCROLL_SPEED],
  ["   ", DEFAULT_TERMINAL_SCROLL_SPEED],
  ["fast", DEFAULT_TERMINAL_SCROLL_SPEED],
])("reads the stored %j as %s", (raw, expected) => {
  expect(parseTerminalScrollSpeed(raw)).toBe(expected);
});

it("stores a speed other than the default under its key and nothing for the default", () => {
  terminalScrollSpeed.set(2.5);
  expect(terminalScrollSpeed.get()).toBe(2.5);
  expect(localStorage.getItem("octoboard.terminalScrollSpeed")).toBe("2.5");
  terminalScrollSpeed.set(DEFAULT_TERMINAL_SCROLL_SPEED);
  expect(localStorage.getItem("octoboard.terminalScrollSpeed")).toBeNull();
});
