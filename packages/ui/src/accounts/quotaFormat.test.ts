import { describe, expect, it } from "vitest";

import { isolate } from "../i18n/isolate";
import { LANGUAGES } from "../i18n/languages";
import { messageText, translatorFor, type KeyOf, type Translate } from "../i18n/catalog";
import type { QuotaWindow } from "../protocol";
import type { AccountQuota } from "../protocol";
import { TEST_PROVIDERS } from "../test/testProviders";
import { nextResetCredit, expiryLine, exhaustedQuotaWindow, knownQuotaWindows, orderedQuotaWindows, loginStateOf, primaryQuotaWindow, planLabel, quotaHeadline, quotaNaming, quotaResetsIn, quotaUsedUpDetail, quotaUsedUpShort, quotaWindowLabel, quotaWindowPhrase, remainingPercentAt, remainingTimePercentAt, resetCreditsSummary, twoLayerWindows, usageBarSummary, usageBarWindows } from "./quotaFormat";

const t: Translate = translatorFor("en");
const MINUTE = 60_000;
const NOW = 1_000_000_000;
const named = (agent: "claude" | "codex" | "copilot", windows: QuotaWindow[] = []) => quotaNaming({ agent, windows }, TEST_PROVIDERS);
const claude = named("claude");
const codex = named("codex");

const window = (patch: Partial<QuotaWindow> = {}): QuotaWindow => ({
  kind: "session",
  label: null,
  used_percent: 18,
  resets_at: null,
  window_minutes: null,
  ...patch,
});

it.each([
  [18, 82],
  [17.6, 82],
  [0, 100],
  [100, 0],
  [130, 0],
  [-5, 100],
])("shows %s%% used as %s%% remaining", (used, remaining) => {
  expect(remainingPercentAt(window({ used_percent: used, resets_at: null }), NOW)).toBe(remaining);
});

it("draws a window whose reset has passed as full until a new reading arrives", () => {
  const used = window({ used_percent: 100, resets_at: NOW - 1 });
  expect(remainingPercentAt(used, NOW)).toBe(100);
  expect(remainingPercentAt(used, NOW - 2)).toBe(0);
  expect(remainingPercentAt(window({ used_percent: 40, resets_at: NOW + MINUTE }), NOW)).toBe(60);
  expect(remainingPercentAt(window({ used_percent: 40, resets_at: null }), NOW)).toBe(60);
  expect(quotaHeadline(t, codex, used, NOW)).toBe("5h 100% remaining");
});

describe("remainingTimePercentAt", () => {
  const WEEK_MINUTES = 7 * 24 * 60;
  const DAY = 24 * 60 * MINUTE;

  it("is the share of the window's length left until the reset", () => {
    expect(remainingTimePercentAt(window({ resets_at: NOW + 4 * DAY, window_minutes: WEEK_MINUTES }), NOW)).toBeCloseTo(57.14, 2);
    expect(remainingTimePercentAt(window({ resets_at: NOW + 150 * MINUTE, window_minutes: 300 }), NOW)).toBe(50);
  });

  it("is not rounded", () => {
    expect(remainingTimePercentAt(window({ resets_at: NOW + 100 * MINUTE, window_minutes: 300 }), NOW)).toBeCloseTo(33.3333, 4);
  });

  it("is 100 for a reset further away than the window is long", () => {
    expect(remainingTimePercentAt(window({ resets_at: NOW + 2 * WEEK_MINUTES * MINUTE, window_minutes: WEEK_MINUTES }), NOW)).toBe(100);
  });

  it.each([
    ["the reset is unknown", { resets_at: null, window_minutes: 300 }],
    ["the length is unknown", { resets_at: NOW + MINUTE, window_minutes: null }],
    ["the length is zero", { resets_at: NOW + MINUTE, window_minutes: 0 }],
    ["the length is negative", { resets_at: NOW + MINUTE, window_minutes: -300 }],
    ["the reset has passed", { resets_at: NOW - MINUTE, window_minutes: 300 }],
    ["the reset is this very moment", { resets_at: NOW, window_minutes: 300 }],
  ])("is undefined where %s", (_case, patch) => {
    expect(remainingTimePercentAt(window(patch), NOW)).toBeUndefined();
  });
});

it.each([
  [{ kind: "session" }, "5h"],
  [{ kind: "weekly" }, "Weekly"],
  [{ kind: "weekly_model", label: "Fable" }, `${isolate("Fable")} weekly`],
  [{ kind: "weekly_model", label: null }, "Weekly"],
  [{ kind: "session_model", label: "Gemini Models" }, `${isolate("Gemini Models")} 5h`],
  [{ kind: "session_model", label: null }, "5h"],
  [{ kind: "monthly_model", label: "OpenCode Go" }, `${isolate("OpenCode Go")} monthly`],
  [{ kind: "monthly_model", label: null }, "Monthly"],
  [{ kind: "credit_period", window_minutes: 7 * 24 * 60 }, "Weekly"],
  [{ kind: "credit_period", window_minutes: 30 * 24 * 60 }, "Monthly"],
  [{ kind: "credit_period", window_minutes: null }, "Credits"],
] as const)("names %j as %s", (patch, label) => {
  expect(quotaWindowLabel(t, codex, window(patch))).toBe(label);
});

describe("naming a window as the agent's own interface does", () => {
  const weekly = window({ kind: "weekly" });
  const model = window({ kind: "weekly_model", label: "Fable" });

  it("calls the session window Session for Claude Code and 5h for Codex", () => {
    expect(quotaWindowLabel(t, claude, window())).toBe("Session");
    expect(quotaWindowPhrase(t, claude, window())).toBe("session limit");
    expect(quotaWindowLabel(t, codex, window())).toBe("5h");
    expect(quotaWindowPhrase(t, codex, window())).toBe("5h limit");
  });

  it("names a model's own 5-hour window after the model, as the agent calls its short window", () => {
    const modelFiveHour = window({ kind: "session_model", label: "Gemini Models" });
    expect(quotaWindowLabel(t, claude, modelFiveHour)).toBe(`${isolate("Gemini Models")} session`);
    expect(quotaWindowPhrase(t, claude, modelFiveHour)).toBe(`${isolate("Gemini Models")} session limit`);
    expect(quotaWindowLabel(t, codex, modelFiveHour)).toBe(`${isolate("Gemini Models")} 5h`);
    expect(quotaWindowPhrase(t, codex, modelFiveHour)).toBe(`${isolate("Gemini Models")} 5h limit`);
    expect(quotaWindowPhrase(t, codex, window({ kind: "session_model", label: null }))).toBe("5h limit");
  });

  it("names a 5-hour window that names no model as the agent calls its short window", () => {
    const unnamed = window({ kind: "session_model", label: null });
    expect(quotaWindowLabel(t, claude, unnamed)).toBe("Session");
    expect(quotaWindowPhrase(t, claude, unnamed)).toBe("session limit");
    expect(quotaWindowLabel(t, codex, unnamed)).toBe("5h");
    expect(quotaWindowPhrase(t, codex, unnamed)).toBe("5h limit");
  });

  it("words a model's 5-hour window with the model in every language, as the label, the phrase and the macOS menu line", () => {
    for (const language of LANGUAGES) {
      const words = translatorFor(language);
      for (const key of ["quota.window.sessionModel", "quota.window.fiveHourModel", "quota.windowPhrase.sessionModel", "quota.windowPhrase.fiveHourModel", "statusItem.macos.quota.window.sessionModel"] as const) {
        const sentence = words(key, { model: "MODEL-NAME" });
        expect(sentence, `${language} ${key}`).toContain("MODEL-NAME");
        expect(sentence, `${language} ${key}`).not.toMatch(/\{/);
      }
    }
  });

  it("words a model's monthly window with the model in every language, as the label, the phrase and the macOS menu line", () => {
    for (const language of LANGUAGES) {
      const words = translatorFor(language);
      for (const key of ["quota.window.monthlyModel", "quota.windowPhrase.monthlyModel", "statusItem.macos.quota.window.monthlyModel"] as const) {
        const sentence = words(key, { model: "MODEL-NAME" });
        expect(sentence, `${language} ${key}`).toContain("MODEL-NAME");
        expect(sentence, `${language} ${key}`).not.toMatch(/\{/);
      }
    }
  });

  it("names Copilot's credit period Plan in the meter and in a sentence", () => {
    const credit = window({ kind: "credit_period", window_minutes: 30 * 24 * 60 });
    const copilot = named("copilot", [credit]);
    expect(quotaWindowLabel(t, copilot, credit)).toBe("Plan");
    expect(quotaWindowPhrase(t, copilot, credit)).toBe("plan limit");
  });

  it("names Claude's weekly window for all models only beside a model's own weekly window", () => {
    const both = named("claude", [weekly, model]);
    expect(quotaWindowLabel(t, both, weekly)).toBe(messageText("en", "quota.window.weeklyAll"));
    expect(quotaWindowPhrase(t, both, weekly)).toBe(messageText("en", "quota.windowPhrase.weeklyAll"));
    expect(quotaWindowLabel(t, named("claude", [weekly]), weekly)).toBe("Weekly");
    expect(quotaWindowLabel(t, named("codex", [weekly, model]), weekly)).toBe("Weekly");
  });
});

it("words the headline from the label and the remaining percent", () => {
  expect(quotaHeadline(t, codex, window({ kind: "weekly_model", label: "Fable", used_percent: 0 }), NOW)).toBe(`${isolate("Fable")} weekly 100% remaining`);
});

it.each([
  [30_000, "resets in 1m"],
  [12 * MINUTE, "resets in 12m"],
  [12 * MINUTE + 1, "resets in 13m"],
  [117 * MINUTE, "resets in 1h 57m"],
  [60 * MINUTE, "resets in 1h 0m"],
  [(2 * 24 * 60 + 3 * 60 + 5) * MINUTE, "resets in 2d 3h"],
  [0, "resets now"],
  [-MINUTE, "resets now"],
])("counts down a reset %i ms ahead as %s", (ahead, text) => {
  expect(quotaResetsIn(t, window({ resets_at: NOW + ahead }), NOW)).toBe(text);
});

it("has no countdown for a window that gives no reset time", () => {
  expect(quotaResetsIn(t, window(), NOW)).toBeNull();
});

/** A surface's own wording of a few messages, as the macOS menu has: Title Case. */
const TITLE_CASE: Record<string, string> = {
  "quota.resetsIn": "statusItem.macos.quota.resetsIn",
  "quota.resetsNow": "statusItem.macos.quota.resetsNow",
  "quota.window.weeklyAll": "statusItem.macos.quota.window.weeklyAll",
  "quota.window.weeklyModel": "statusItem.macos.quota.window.weeklyModel",
  "quota.window.sessionModel": "statusItem.macos.quota.window.sessionModel",
};
const macosKeys: KeyOf = (key) => (TITLE_CASE[key] ?? key) as typeof key;

it.each([
  [117 * MINUTE, "Resets in 1h 57m"],
  [(2 * 24 * 60 + 3 * 60 + 5) * MINUTE, "Resets in 2d 3h"],
  [0, "Resets Now"],
  [-MINUTE, "Resets Now"],
])("counts down a reset %i ms ahead as %s with a surface's own wording", (ahead, text) => {
  expect(quotaResetsIn(t, window({ resets_at: NOW + ahead }), NOW, macosKeys)).toBe(text);
});

it("keeps the countdown's shared wording unless another is chosen, and gives no countdown without a reset in either", () => {
  expect(quotaResetsIn(t, window({ resets_at: NOW + 117 * MINUTE }), NOW)).toBe("resets in 1h 57m");
  expect(quotaResetsIn(t, window(), NOW, macosKeys)).toBeNull();
});

describe("naming a window with a surface's own wording", () => {
  const weekly = window({ kind: "weekly" });
  const model = window({ kind: "weekly_model", label: "Fable" });
  const both = named("claude", [weekly, model]);

  it("capitalizes the phrases of several words and leaves a one-word name alone", () => {
    expect(quotaWindowLabel(t, both, weekly, macosKeys)).toBe(messageText("en", "statusItem.macos.quota.window.weeklyAll"));
    expect(quotaWindowLabel(t, both, model, macosKeys)).toBe(`${isolate("Fable")} Weekly`);
    expect(quotaWindowLabel(t, claude, window(), macosKeys)).toBe("Session");
    expect(quotaWindowLabel(t, codex, window(), macosKeys)).toBe("5h");
    expect(quotaWindowLabel(t, codex, weekly, macosKeys)).toBe("Weekly");
    expect(quotaWindowLabel(t, codex, window({ kind: "weekly_model", label: null }), macosKeys)).toBe("Weekly");
    expect(quotaWindowLabel(t, codex, window({ kind: "credit_period", window_minutes: 30 * 24 * 60 }), macosKeys)).toBe("Monthly");
    expect(quotaWindowLabel(t, codex, window({ kind: "credit_period", window_minutes: null }), macosKeys)).toBe("Credits");
    expect(quotaWindowLabel(t, claude, window({ kind: "session_model", label: "Gemini Models" }), macosKeys)).toBe(`${isolate("Gemini Models")} Session`);
    expect(quotaWindowLabel(t, codex, window({ kind: "session_model", label: "Gemini Models" }), macosKeys)).toBe(`${isolate("Gemini Models")} 5h`);
  });

  it("words them in the shared wording unless another is chosen", () => {
    expect(quotaWindowLabel(t, both, weekly)).toBe(messageText("en", "quota.window.weeklyAll"));
    expect(quotaWindowLabel(t, both, model)).toBe(`${isolate("Fable")} weekly`);
  });
});

it.each([
  ["max", "Max"],
  ["plus", "Plus"],
  ["self_serve_business_prolite", "Self Serve Business Prolite"],
  ["SuperGrok", "SuperGrok"],
  ["pro_lite", "Pro Lite"],
  ["team-plan", "Team Plan"],
])("displays the plan %s as %s", (plan, shown) => {
  expect(planLabel("claude", plan)).toBe(shown);
});

it("shows a plan by the name its provider's module gives it", () => {
  expect(planLabel("codex", "self_serve_business_prolite")).toBe("Business Pro Lite");
  expect(planLabel("codex", "constructor")).toBe("Constructor");
});

it.each([
  [["weekly", "session", "credit_period"], "session"],
  [["weekly_model", "weekly", "credit_period"], "weekly"],
  [["credit_period"], "credit_period"],
  [["weekly_model"], undefined],
  [["session_model", "weekly_model"], undefined],
  [[], undefined],
] as const)("chooses one account-wide quota window from %j", (kinds, expected) => {
  expect(primaryQuotaWindow(kinds.map((kind) => window({ kind })))?.kind).toBe(expected);
});

it("orders account-wide windows before models without mutating or reordering model limits", () => {
  const fable = window({ kind: "weekly_model", label: "Fable" });
  const sonnetFiveHour = window({ kind: "session_model", label: "Sonnet" });
  const sonnet = window({ kind: "weekly_model", label: "Sonnet" });
  const credit = window({ kind: "credit_period" });
  const weekly = window({ kind: "weekly" });
  const session = window();
  const source = Object.freeze([fable, credit, sonnetFiveHour, sonnet, weekly, session]);
  expect(orderedQuotaWindows(source)).toEqual([session, weekly, credit, fable, sonnetFiveHour, sonnet]);
  expect(source).toEqual([fable, credit, sonnetFiveHour, sonnet, weekly, session]);
});

it("leaves out a window of a kind it does not know, keeping the rest in order", () => {
  const future = window({ kind: "from_a_newer_daemon", label: "Future" });
  const weekly = window({ kind: "weekly" });
  const session = window();
  expect(orderedQuotaWindows([future, weekly, session])).toEqual([session, weekly]);
  expect(knownQuotaWindows([future, weekly, session])).toEqual([weekly, session]);
  expect(knownQuotaWindows([future])).toEqual([]);
});

const reading = (windows: QuotaWindow[], patch: Partial<AccountQuota> = {}): AccountQuota => ({
  agent: "claude", account: null, fetched_at: NOW, plan: null, windows, unavailable: null, email: null, ...patch,
});

describe("exhaustedQuotaWindow", () => {
  it.each([
    ["a session window used up and resetting later", [window({ used_percent: 100, resets_at: NOW + MINUTE })], true],
    ["a session window used up with no reset time", [window({ used_percent: 100 })], true],
    ["a window used beyond 100%", [window({ used_percent: 130, resets_at: NOW + MINUTE })], true],
    ["a weekly window used up", [window({ kind: "weekly", used_percent: 100 })], true],
    ["a credit pool used up", [window({ kind: "credit_period", used_percent: 100 })], true],
    ["a used-up window whose reset time has passed", [window({ used_percent: 100, resets_at: NOW - 1 })], false],
    ["a used-up window that resets exactly now", [window({ used_percent: 100, resets_at: NOW })], false],
    ["a window with room left", [window({ used_percent: 99.9, resets_at: NOW + MINUTE })], false],
    ["only a model-specific weekly window used up", [window({ kind: "weekly_model", label: "Fable", used_percent: 100 })], false],
    ["only a model's own monthly window used up", [window({ kind: "monthly_model", label: "OpenCode Go", used_percent: 100 })], false],
    ["only a model-specific 5-hour window used up", [window({ kind: "session_model", label: "Gemini Models", used_percent: 100 })], false],
    ["one window used up among several", [window({ used_percent: 20 }), window({ kind: "weekly", used_percent: 100, resets_at: NOW + MINUTE })], true],
    ["no windows", [], false],
    ["only a window of a kind it does not know used up", [window({ kind: "from_a_newer_daemon", used_percent: 100 })], false],
    ["a window of a kind it does not know used up beside a session window with room", [window({ kind: "from_a_newer_daemon", used_percent: 100 }), window({ used_percent: 20 })], false],
  ])("is %s: %s", (_name, windows, expected) => {
    expect(exhaustedQuotaWindow(reading(windows), NOW) !== undefined).toBe(expected);
  });

  it("fails open without a reading", () => {
    expect(exhaustedQuotaWindow(undefined, NOW)).toBeUndefined();
    expect(exhaustedQuotaWindow("loading", NOW)).toBeUndefined();
  });

  it("still applies the windows an unavailable reading kept", () => {
    const unavailable = { code: "quota_timed_out", params: {}, message: "" };
    expect(exhaustedQuotaWindow(reading([window({ used_percent: 100 })], { unavailable }), NOW)).toBeDefined();
  });

  it("names the used-up window that resets last, one without a reset time after the rest", () => {
    const early = window({ used_percent: 100, resets_at: NOW + MINUTE });
    const late = window({ kind: "weekly", used_percent: 100, resets_at: NOW + 60 * MINUTE });
    const open = window({ kind: "credit_period", used_percent: 100 });
    expect(exhaustedQuotaWindow(reading([early, late]), NOW)).toBe(late);
    expect(exhaustedQuotaWindow(reading([late, early]), NOW)).toBe(late);
    expect(exhaustedQuotaWindow(reading([early, open, late]), NOW)).toBe(open);
  });

  it("words the reason in short for a picker, with the countdown when the reset time is known", () => {
    expect(quotaUsedUpShort(t, window({ used_percent: 100, resets_at: NOW + 117 * MINUTE }), NOW)).toEqual({ state: "Limit reached", detail: "resets in 1h 57m" });
    expect(quotaUsedUpShort(t, window({ kind: "weekly", used_percent: 100 }), NOW)).toEqual({ state: "Limit reached" });
  });

  it("words the reason in full for assistive technology", () => {
    expect(quotaUsedUpDetail(t, codex, window({ used_percent: 100, resets_at: NOW + 117 * MINUTE }), NOW)).toBe("Reached 5h limit · resets in 1h 57m");
    expect(quotaUsedUpDetail(t, codex, window({ kind: "weekly", used_percent: 100 }), NOW)).toBe("Reached weekly limit");
  });

  it("names a window inside a sentence in lower case, a credit pool by its period", () => {
    expect(quotaWindowPhrase(t, codex, window({ kind: "credit_period", window_minutes: 7 * 24 * 60 }))).toBe("weekly limit");
    expect(quotaWindowPhrase(t, codex, window({ kind: "credit_period", window_minutes: 30 * 24 * 60 }))).toBe("monthly limit");
    expect(quotaWindowPhrase(t, codex, window({ kind: "credit_period" }))).toBe("credit limit");
  });
});

describe("twoLayerWindows", () => {
  it("pairs the 5-hour window with the account-wide weekly one", () => {
    const session = window();
    const weekly = window({ kind: "weekly" });
    expect(twoLayerWindows([window({ kind: "weekly_model", label: "Fable" }), weekly, session])).toEqual({ session, weekly });
  });

  it("keeps the 5-hour window alone when there is no weekly one, and has no pair without it", () => {
    expect(twoLayerWindows([window()])).toEqual({ session: window(), weekly: undefined });
    expect(twoLayerWindows([window({ kind: "weekly" })])).toBeUndefined();
    expect(twoLayerWindows([window({ kind: "credit_period" })])).toBeUndefined();
  });
});

describe("the compact usage bar", () => {
  const session = window({ kind: "session", used_percent: 30 });
  const weekly = window({ kind: "weekly", used_percent: 60 });

  it("draws the 5-hour window with the weekly one beneath it", () => {
    expect(usageBarWindows(named("codex", [weekly, session]))).toEqual({ main: session, thin: weekly, naming: named("codex", [weekly, session]) });
  });

  it("draws a 5-hour window alone when there is no weekly one", () => {
    expect(usageBarWindows(named("codex", [session]))).toEqual({ main: session, thin: undefined, naming: named("codex", [session]) });
  });

  it("draws the one primary window of an account without a 5-hour one, never a model limit", () => {
    const credits = window({ kind: "credit_period" });
    const windows = [window({ kind: "weekly_model", label: "Fable" }), credits];
    expect(usageBarWindows(named("codex", windows))).toEqual({ main: credits, naming: named("codex", windows) });
    expect(usageBarWindows(named("codex", [window({ kind: "weekly_model", label: "Fable" })]))).toBeUndefined();
  });

  it("states both windows in words, or the one", () => {
    expect(usageBarSummary(t, { main: session, thin: weekly, naming: codex }, NOW)).toBe("5h 70% remaining, Weekly 40% remaining");
    expect(usageBarSummary(t, { main: weekly, naming: codex }, NOW)).toBe("Weekly 40% remaining");
  });
});

describe("resetCreditsSummary", () => {
  const credit = (expiresAt: number | null) => ({ id: "c", title: null, description: null, granted_at: NOW - MINUTE, expires_at: expiresAt });

  it("counts the credits and counts down to the first one's expiry", () => {
    expect(resetCreditsSummary(t, { available_count: 1, credits: [credit(NOW + (6 * 24 * 60 + 3 * 60) * MINUTE)] }, NOW)).toBe("1 usage limit reset available · expires in 6d 3h");
    expect(resetCreditsSummary(t, { available_count: 3, credits: [credit(NOW + 90 * MINUTE), credit(null)] }, NOW)).toBe("3 usage limit resets available · expires in 1h 30m");
  });

  it("says the credit expires now once its time has passed", () => {
    expect(resetCreditsSummary(t, { available_count: 1, credits: [credit(NOW - 1)] }, NOW)).toBe("1 usage limit reset available · expires now");
  });

  it("skips an expired credit for the next one, as the daemon does when it picks the credit to use", () => {
    expect(resetCreditsSummary(t, { available_count: 2, credits: [credit(NOW - 1), credit(NOW + 90 * MINUTE)] }, NOW)).toBe("2 usage limit resets available · expires in 1h 30m");
    expect(nextResetCredit({ available_count: 2, credits: [credit(NOW - 1), credit(null)] }, NOW)?.expires_at).toBeNull();
  });

  it("says no expiry for a credit that has none or when only the count is known", () => {
    expect(resetCreditsSummary(t, { available_count: 1, credits: [credit(null)] }, NOW)).toBe("1 usage limit reset available");
    expect(resetCreditsSummary(t, { available_count: 2, credits: null }, NOW)).toBe("2 usage limit resets available");
  });

  it("starts the expiry with a capital when it stands as a sentence of its own", () => {
    expect(expiryLine(t, NOW + 90 * MINUTE, NOW)).toBe("Expires in 1h 30m");
    expect(expiryLine(t, NOW - 1, NOW)).toBe("Expires now");
  });
});

describe("loginStateOf", () => {
  const reading = (patch: Partial<AccountQuota>): AccountQuota => ({ agent: "claude", account: null, fetched_at: NOW, plan: null, windows: [], unavailable: null, email: null, ...patch });
  const failure = (code: string) => ({ code, params: {}, message: "raw" });
  const future = window({ kind: "from_a_newer_daemon", used_percent: 100 });

  it("knows nothing of a reading still to come or never asked for", () => {
    expect(loginStateOf("loading")).toBeUndefined();
    expect(loginStateOf(undefined)).toBeUndefined();
  });

  it("says logged in for a good reading that holds a window or an email", () => {
    expect(loginStateOf(reading({ email: "dev@example.com" }))).toBe("in");
    expect(loginStateOf(reading({ windows: [window()] }))).toBe("in");
    expect(loginStateOf(reading({ email: "dev@example.com", windows: [future] }))).toBe("in");
  });

  it("says nothing for a reading that holds nothing, which is how a sign-in that cannot be told is served, for any agent", () => {
    for (const agent of ["claude", "opencode", "test_agent"]) {
      expect(loginStateOf(reading({ agent }))).toBeUndefined();
    }
    expect(loginStateOf(reading({ windows: [future] }))).toBeUndefined();
  });

  it("says logged out for the failures that mean the account is not logged in", () => {
    expect(loginStateOf(reading({ unavailable: failure("quota_not_signed_in") }))).toBe("out");
  });

  it("says logged in for a failed read that still holds a window it knows, as the last good reading was one", () => {
    expect(loginStateOf(reading({ unavailable: failure("quota_command_failed"), windows: [window()] }))).toBe("in");
  });

  it("says nothing for a failed read with no window, or with windows of kinds it does not know alone, which show nothing of a login", () => {
    expect(loginStateOf(reading({ unavailable: failure("quota_command_failed") }))).toBeUndefined();
    expect(loginStateOf(reading({ unavailable: failure("quota_command_failed"), windows: [future] }))).toBeUndefined();
    expect(loginStateOf(reading({ unavailable: failure("quota_command_failed"), windows: [future, window()] }))).toBe("in");
  });
});
