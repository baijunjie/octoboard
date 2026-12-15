// @vitest-environment jsdom
import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { TICK_MS } from "../format/useNow";
import type { QuotaWindow } from "../protocol";
import { fakeTimers } from "../test/clock";
import { mountHost } from "../test/mountHost";
import { QuotaMeter, QuotaMeterPair } from "./QuotaMeter";
import { partSelector } from "../primitives";
import { TIME_LEFT_TICK_SELECTOR } from "./TimeLeftTick";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const MINUTE = 60_000;
const NOW = Date.UTC(2026, 9, 18, 12, 0, 0);
const naming = { windowNaming: undefined, windows: [] };

beforeEach(() => {
  fakeTimers();
  vi.setSystemTime(NOW);
});

const window = (patch: Partial<QuotaWindow> = {}): QuotaWindow => ({
  kind: "session",
  label: null,
  used_percent: 18,
  resets_at: NOW + 150 * MINUTE,
  window_minutes: 300,
  ...patch,
});
const weekly = (patch: Partial<QuotaWindow> = {}): QuotaWindow => window({ kind: "weekly", used_percent: 5, resets_at: NOW + 4 * 24 * 60 * MINUTE, window_minutes: 10_080, ...patch });

const meters = (container: HTMLElement) => Array.from(container.querySelectorAll<HTMLElement>(partSelector.meter));
const tickOf = (meter: HTMLElement) => meter.querySelector<HTMLElement>(TIME_LEFT_TICK_SELECTOR);
/** The percentage each bar's tick stands at (the `P% - 1px` of its position), or null for a bar with none. */
const tickStarts = (container: HTMLElement) => meters(container).map((meter) => {
  const tick = tickOf(meter);
  return tick ? /([\d.]+)% - 1px/.exec(tick.getAttribute("style")!)![1]! + "%" : null;
});

describe("QuotaMeter", () => {
  it("marks how much of the window's time is left, on the scale of the bar's remaining quota", () => {
    const container = mountHost(<QuotaMeter agent="claude" naming={naming} window={window()} />);
    const [bar] = meters(container);
    expect(bar!.getAttribute("aria-valuenow")).toBe("82");
    expect(tickStarts(container)).toEqual(["50%"]);
  });

  it("moves the mark as the clock advances", () => {
    const container = mountHost(<QuotaMeter agent="claude" naming={naming} window={window()} />);
    act(() => void vi.advanceTimersByTime(TICK_MS * 2));
    // 149 of 300 minutes left.
    expect(parseFloat(tickStarts(container)[0]!)).toBeCloseTo((149 / 300) * 100, 3);
  });

  it("draws no mark where the window's length is unknown", () => {
    const container = mountHost(<QuotaMeter agent="claude" naming={naming} window={window({ window_minutes: null })} />);
    expect(meters(container)).toHaveLength(1);
    expect(tickStarts(container)).toEqual([null]);
  });

  it("keeps the mark on a window that is used up", () => {
    const container = mountHost(<QuotaMeter agent="claude" naming={naming} window={window({ used_percent: 100 })} usedUp />);
    expect(tickStarts(container)).toEqual(["50%"]);
  });
});

describe("QuotaMeterPair", () => {
  it("marks each of the two bars with its own window's time left", () => {
    const container = mountHost(<QuotaMeterPair agent="claude" naming={naming} session={window()} weekly={weekly()} />);
    expect(meters(container)).toHaveLength(2);
    const [session, thin] = tickStarts(container);
    expect(session).toBe("50%");
    expect(parseFloat(thin!)).toBeCloseTo((4 / 7) * 100, 3);
  });

  it("draws a mark only on the bar whose window has a known length and a reset still to come", () => {
    const container = mountHost(<QuotaMeterPair agent="claude" naming={naming} session={window()} weekly={weekly({ resets_at: NOW - MINUTE })} />);
    expect(tickStarts(container)).toEqual(["50%", null]);
  });
});
