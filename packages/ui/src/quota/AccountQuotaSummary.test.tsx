// @vitest-environment jsdom
import { format } from "../i18n/catalog";
import { act } from "react";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { isolate } from "../i18n/isolate";
import { currentLanguage, setLanguage } from "../i18n/language";
import type { AccountQuota, QuotaWindow } from "../protocol";
import { mountHost } from "../test/mountHost";
import { AccountNameLine, AccountQuotaNotice, AccountQuotaSummary, QuotaPlan } from "./AccountQuotaSummary";
import { fakeTimers } from "../test/clock";
import { partSelector } from "../primitives";
import { TIME_LEFT_TICK_SELECTOR } from "./TimeLeftTick";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const MINUTE = 60_000;
const NOW = Date.UTC(2026, 9, 18, 12, 0, 0);

beforeEach(() => {
  fakeTimers();
  vi.setSystemTime(NOW);
});

const windows: QuotaWindow[] = [
  { kind: "session", label: null, used_percent: 18, resets_at: NOW + 117 * MINUTE, window_minutes: 300 },
  { kind: "weekly", label: null, used_percent: 5, resets_at: NOW + 3 * 24 * 60 * MINUTE, window_minutes: 10_080 },
  { kind: "weekly_model", label: "Fable", used_percent: 0, resets_at: null, window_minutes: 10_080 },
];
const quota = (patch: Partial<AccountQuota> = {}): AccountQuota => ({
  agent: "claude",
  account: null,
  fetched_at: NOW - 5 * MINUTE,
  plan: "max",
  windows,
  unavailable: null,
  email: null, ...patch,
});

function mount(element: React.ReactNode): HTMLElement {
  const previousLanguage = currentLanguage();
  act(() => setLanguage("en"));
  onTestFinished(() => act(() => setLanguage(previousLanguage)));
  return mountHost(element);
}

/** The text with the bidi isolates that wrap the values put into a sentence taken out. */
const plain = (container: HTMLElement) => container.textContent?.replace(/[\u2068\u2069]/g, "");

function press(element: HTMLElement) {
  act(() => {
    for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) {
      element.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0 }));
    }
  });
}

const dialog = () => document.querySelector('[role="dialog"]');

/** The aria-hidden headline rows above and beneath the bars, not the meter's own aria-hidden wrapper of its tick. */
const headlineRows = (container: HTMLElement) =>
  Array.from(container.querySelectorAll<HTMLElement>('[aria-hidden="true"]')).filter((row) => row.querySelector(TIME_LEFT_TICK_SELECTOR) === null);

const headlines = (container: HTMLElement) => headlineRows(container).map((row) => row.textContent);

it.each([
  ["under an account's name, in place of its meters", <AccountQuotaSummary quota="loading" />, "text-xs"],
  ["on its own, as in a table cell", <AccountQuotaNotice quota="loading" />, "text-sm"],
])("sizes the notice %s", (_, element, size) => {
  expect(mount(element).firstElementChild!.classList.contains(size)).toBe(true);
});

it("shows short and general weekly windows before model windows with their remaining bars", () => {
  const reversed = [...windows].reverse();
  const container = mount(<AccountQuotaSummary quota={quota({ windows: reversed })} />);
  expect(reversed).toEqual([windows[2], windows[1], windows[0]]);
  expect(headlines(container)).toEqual([
    "Session 82% remainingresets in 1h 57m",
    "Weekly · all models 95% remainingresets in 3d 0h",
    "Fable weekly 100% remaining",
  ]);
  const meters = Array.from(container.querySelectorAll(partSelector.meter));
  expect(meters.map((meter) => meter.getAttribute("aria-valuenow"))).toEqual(["82", "95", "100"]);
  expect(meters.map((meter) => meter.getAttribute("aria-label"))).toEqual(["Session", "Weekly · all models", `${isolate("Fable")} weekly`]);
  expect(meters[0]!.getAttribute("aria-valuetext")).toBe("82% remaining, resets in 1h 57m");
  expect(meters[2]!.getAttribute("aria-valuetext")).toBe("100% remaining");
  expect(meters.every((meter) => meter.classList.contains("quota-meter--provider"))).toBe(true);
  expect(container.querySelector(partSelector.meterFill)?.getAttribute("style")).toContain("width: 82%");
});

it("keeps every headline to one line, giving way in the model's name, then the countdown, then the window's name, never in the percentage", () => {
  const container = mount(<AccountQuotaSummary quota={quota()} />);
  const rows = headlineRows(container);
  // The shrink factor of a piece, by the class of the box around it, the flex item that gives way: what gives way first
  // has the largest.
  const shrink = (piece: Element) => {
    const box = piece.parentElement!.className;
    return Number(/\bshrink-\[(\d+)\]/.exec(box)?.[1] ?? (box.includes("shrink-0") ? 0 : 1));
  };
  for (const row of rows) {
    // One flex row that keeps its white space, so it never wraps under the countdown.
    expect(row.className).toMatch(/\bflex\b/);
    expect(row.className).toContain("whitespace-pre");
  }
  // The session row: the window's name is a piece that clips and gives way last; the countdown before it.
  const [name, countdown] = Array.from(rows[0]!.querySelectorAll(".overflow-hidden"));
  expect(name!.textContent).toBe("Session");
  expect(countdown!.textContent).toBe("resets in 1h 57m");
  expect(shrink(countdown!)).toBeGreaterThan(shrink(name!));
  // The percentage is the row's own text, in no piece that clips.
  const pieces = Array.from(rows[0]!.querySelectorAll(".overflow-hidden"), (piece) => piece.textContent).join("");
  expect(plain(rows[0]!)).toContain("82% remaining");
  expect(pieces).not.toContain("82%");
  // The model's window: the model's name is a piece of its own that gives way before anything, left to right; the rest
  // of the window's name keeps its white space as written.
  const reference = rows[2]!.querySelector<HTMLElement>("[data-inline-reference]")!;
  const modelBox = reference.parentElement!;
  expect(modelBox.parentElement).not.toBe(null);
  expect(modelBox.className).toContain("overflow-hidden");
  expect(modelBox.getAttribute("dir")).toBe("ltr");
  expect(shrink(modelBox)).toBeGreaterThan(1000);
  expect(reference.className).not.toContain("inline-reference--wrap");
  const rest = Array.from(rows[2]!.querySelectorAll(".overflow-hidden")).filter((piece) => piece !== modelBox && !modelBox.contains(piece));
  expect(rest.map((piece) => piece.textContent)).toEqual([" weekly"]);
  expect(rest[0]!.className).toContain("whitespace-pre");
  expect(plain(rows[2]!)).toBe("Fable weekly 100% remaining");
  // A piece's tooltip hangs off the box around it, so each piece has a box of its own, holding it alone, directly in the
  // row: the tooltip then opens at the piece, not over the whole row or from a wrapper with no box.
  const pieceBoxes: [Element, HTMLElement][] = [[name!, rows[0]!], [countdown!, rows[0]!], [modelBox, rows[2]!], ...rest.map((piece): [Element, HTMLElement] => [piece, rows[2]!])];
  for (const [piece, row] of pieceBoxes) {
    expect(piece.parentElement!.children).toHaveLength(1);
    expect(piece.parentElement!.parentElement).toBe(row);
  }
});

it("draws no meter for a window of a kind this build does not know, and none at all where every window is such", () => {
  const future: QuotaWindow = { kind: "from_a_newer_daemon", label: "Future", used_percent: 100, resets_at: null, window_minutes: null };
  const mixed = mount(<AccountQuotaSummary quota={quota({ windows: [future, ...windows] })} />);
  expect(headlines(mixed)).toHaveLength(3);
  expect(mixed.textContent).not.toContain("Future");
  const only = mount(<AccountQuotaSummary quota={quota({ windows: [future] })} />);
  expect(only.querySelector(partSelector.meter)).toBeNull();
  expect(only.textContent).not.toContain("Future");
});

describe("a reading holding only windows of a kind this build does not know", () => {
  const future: QuotaWindow = { kind: "from_a_newer_daemon", label: "Future", used_percent: 100, resets_at: null, window_minutes: null };
  const unavailable = { code: "quota_command_failed", params: { agent: "Claude Code", detail: "exit 1" }, message: "failed" };

  it("says nothing of when it was read, as there is nothing of it shown, where a reading with known windows does", () => {
    expect(mount(<AccountNameLine name="Work" quota={quota({ windows: [future] })} />).textContent).not.toContain("Updated");
    expect(mount(<AccountNameLine name="Work" quota={quota({ windows: [future, ...windows] })} />).textContent).toContain("Updated 5 minutes ago");
  });

  it("is marked as a failed reading, not as out-of-date windows, when the latest read failed, as it holds no window to show", () => {
    const container = mount(<AccountNameLine name="Work" quota={quota({ windows: [future], unavailable })} />);
    expect(container.textContent).not.toContain("Updated");
    const mark = container.querySelector("button");
    expect(mark?.getAttribute("aria-label")).toBe("Usage unavailable");
    // Where a window it knows is held, the failure is marked out of date instead.
    const stale = mount(<AccountNameLine name="Work" quota={quota({ windows: [future, ...windows], unavailable })} />);
    expect(stale.querySelector("button")?.getAttribute("aria-label")).toBe("Out of date: last read 5 minutes ago");
  });
});

it("counts the reset down as time passes", () => {
  const container = mount(<AccountQuotaSummary quota={quota()} />);
  act(() => vi.advanceTimersByTime(60 * MINUTE));
  expect(headlines(container)[0]).toBe("Session 82% remainingresets in 57m");
});

it("waits for the first reading of an account that has no entry yet", () => {
  const container = mount(<><AccountQuotaSummary quota="loading" /><QuotaPlan quota="loading" /></>);
  expect(container.textContent).toBe("Reading usage…");
  expect(container.querySelector(partSelector.meter)).toBeNull();
});

it("marks an account that was never read as unavailable on its name line and says why in the mark's popover", () => {
  const unavailable = { code: "quota_timed_out", params: { agent: "Claude Code" }, message: "timed out" };
  const reading = quota({ windows: [], unavailable });
  const summary = mount(<AccountQuotaSummary quota={reading} />);
  expect(summary.textContent).toBe("");
  const container = mount(<AccountNameLine name="Work" quota={reading} />);
  const mark = container.querySelector("button")!;
  expect(mark.getAttribute("aria-label")).toBe("Usage unavailable");
  expect(container.textContent).not.toContain("took too long");
  press(mark);
  expect(dialog()?.getAttribute("aria-label")).toBe("Usage unavailable");
  expect(plain(dialog() as HTMLElement)).toContain(format("en", "daemon.quota_timed_out", { agent: "Claude Code" }));
});

it("tells an account that is not signed in, or whose directory is missing, to log in and not that reading failed", () => {
  for (const code of ["quota_not_signed_in", "quota_config_dir_missing"] as const) {
    const unavailable = { code, params: { agent: "Claude Code", dir: "/home/dev/.claude-work" }, message: "raw text" };
    const container = mount(<AccountQuotaSummary quota={quota({ windows: [], unavailable })} />);
    const recovery = container.querySelector("span.block")!;
    expect(recovery.textContent).toBe(format("en", `daemon.${code}.recovery`));
    expect(container.querySelector("span")?.textContent).toBe(format("en", `daemon.${code}.summary`));
    expect(recovery.previousElementSibling?.textContent).toBe(format("en", `daemon.${code}.summary`));
    expect(container.textContent).not.toContain("Usage unavailable");
  }
});

it("sets the binary and its path variable apart as code in a missing-binary failure", () => {
  const unavailable = { code: "quota_binary_not_found", params: { binary: "claude" }, message: "not found" };
  mount(<AccountNameLine name="Work" quota={quota({ windows: [], unavailable })} />);
  press(document.querySelector("button")!);
  expect(Array.from(dialog()!.querySelectorAll("code"), (code) => code.textContent)).toEqual(["claude", "PATH"]);
});

it("ends the account's name line with when a current reading was taken, just now within a minute", () => {
  expect(mount(<AccountNameLine name="Work" quota={quota()} />).textContent).toBe("Work, MaxUpdated 5 minutes ago");
  expect(mount(<AccountNameLine name="Work" quota={quota({ fetched_at: NOW - 10_000 })} />).textContent).toBe("Work, MaxUpdated just now");
  expect(mount(<AccountQuotaSummary quota={quota()} />).textContent).not.toContain("Updated");
});

it("keeps the last good windows, and marks them out of date on the name line with when they were read and why", () => {
  const unavailable = { code: "quota_command_failed", params: { agent: "Claude Code", detail: "exit 1" }, message: "failed" };
  const container = mount(<AccountQuotaSummary quota={quota({ unavailable })} />);
  expect(container.textContent).not.toContain("Out of date");
  expect(container.querySelectorAll(partSelector.meter)).toHaveLength(3);
  const nameLine = mount(<AccountNameLine name="Work" quota={quota({ unavailable })} />);
  // When the last good windows were read stays visible, with the warning mark right after it.
  expect(nameLine.textContent).toContain("Updated 5 minutes ago");
  const mark = nameLine.querySelector("button")!;
  expect(mark.previousElementSibling?.textContent).toBe("Updated 5 minutes ago");
  expect(mark.getAttribute("aria-label")).toBe("Out of date: last read 5 minutes ago");
  expect(mark.querySelector("svg")?.getAttribute("class")).toContain("text-warning-soft-foreground");
  press(mark);
  const summary = Array.from(dialog()!.querySelectorAll("span")).find((node) => node.textContent === "Claude Code could not report its usage.")!;
  expect(summary).toBeDefined();
  // The agent, a product name, is plain text isolated as an element, with no chip.
  expect(summary.querySelector("[data-inline-reference]")).toBeNull();
  const agent = summary.querySelector("bdi")!;
  expect(agent.textContent).toBe("Claude Code");
  expect(agent.getAttribute("dir")).toBe("auto");
  expect(agent.textContent).not.toMatch(/[\u2066-\u2069]/);
  const diagnostic = dialog()!.querySelector("pre")!;
  expect(diagnostic.textContent).toBe("exit 1");
  expect(diagnostic.getAttribute("dir")).toBe("ltr");
  expect(dialog()!.querySelectorAll("pre")).toHaveLength(1);
  expect(summary.contains(diagnostic)).toBe(false);
});

it("puts no failure mark on a current reading or on an account that is not logged in", () => {
  expect(mount(<AccountNameLine name="Work" quota={quota()} />).querySelector("button")).toBeNull();
  const unavailable = { code: "quota_not_signed_in", params: { agent: "Claude Code" }, message: "x" };
  expect(mount(<AccountNameLine name="Work" quota={quota({ windows: [], unavailable })} />).querySelector("button")).toBeNull();
});

it("falls back to the daemon's own wording for a failure code it has no message for", () => {
  const unavailable = { code: "quota_from_the_future", params: {}, message: "Newer daemon wording" };
  mount(<AccountNameLine name="Work" quota={quota({ windows: [], unavailable })} />);
  press(document.querySelector("button")!);
  expect(dialog()!.textContent).toContain("Newer daemon wording");
});

it("shows nothing for an account the daemon has not reported on", () => {
  const container = mount(<><AccountQuotaSummary quota={undefined} /><QuotaPlan quota={undefined} /></>);
  expect(container.textContent).toBe("");
});

it("shows the plan the agent names", () => {
  expect(mount(<QuotaPlan quota={quota({ plan: "max" })} />).textContent).toBe(", Max");
});

it("shows no plan when the agent names none", () => {
  expect(mount(<QuotaPlan quota={quota({ plan: null })} />).textContent).toBe("");
});

it("draws the session and weekly windows as one two-layer meter, each bar keeping its own label", () => {
  const container = mount(<AccountQuotaSummary quota={quota()} />);
  const pairs = container.querySelectorAll(".grid > div");
  expect(pairs).toHaveLength(2);
  expect(Array.from(pairs[0]!.querySelectorAll(partSelector.meter), (meter) => meter.getAttribute("aria-label"))).toEqual(["Session", "Weekly · all models"]);
});

it("keeps a single bar for an account without a 5-hour window", () => {
  const credits: QuotaWindow = { kind: "credit_period", label: null, used_percent: 10, resets_at: null, window_minutes: 10_080 };
  const container = mount(<AccountQuotaSummary quota={quota({ agent: "grok", windows: [credits] })} />);
  expect(container.querySelectorAll(partSelector.meter)).toHaveLength(1);
});
