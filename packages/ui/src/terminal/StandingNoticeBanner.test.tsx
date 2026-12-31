// @vitest-environment jsdom
import { format, messageText } from "../i18n/catalog";
import { act } from "react";
import { describe, expect, it, onTestFinished, vi } from "vitest";

import { press } from "../components/alerts/detailsTestSupport";
import { heldMessage, queuedMessage, sessionOf, snapshotState, standingNoticeOf } from "../fixtures/builders";
import { isolate } from "../i18n/isolate";
import { t } from "../i18n/language";
import type { ClientRequestBody, HeldMessage, ItemSource, QueuedMessage, SkippedItem, StandingNotice } from "../protocol";
import { applyDaemonEvent, dismissStandingNotice, useDaemonStore } from "../store";
import { standingNoticeKey } from "../store/standingNotices";
import { fakeTimers, runOutTimers } from "../test/clock";
import { mountHost } from "../test/mountHost";
import { testDaemon } from "../test/testDaemon";
import { StandingNoticeBanner, useSessionWarnings, useShownStandingNotices, useStandingNoticeAnnouncement, type SessionWarning } from "./StandingNoticeBanner";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const shellParams = { shell: "/bin/zsh", command: "env -0", timeout: "10s" };
// A launch that fell back to a plain terminal because its additions could not be prepared: the failure it nests is its
// reason, and carries its own remedy and details.
const plain = standingNoticeOf("launch_enhancements_unavailable", { agent: "Codex", reason_code: "shell_environment_timeout", ...shellParams }, "Could not prepare.", 1);
// An account read as logged out whose provider has no login flow of its own: the remedy is the provider's own way in.
const signedOut = standingNoticeOf("account_sign_in_unconfirmed", { agent: "Test Agent", agent_id: "test_agent", account: "Work", config_dir: "/accounts/work" }, "Maybe signed out.", 2);
const hooks = standingNoticeOf("hooks_not_received", { agent: "Claude Code" }, "No hooks.", 3);
// A launch that fell back to a plain terminal because the agent's own configuration is not migrated yet: the provider
// words a remedy of its own for that reason, which the bar's sentence does not hold.
const migrating = standingNoticeOf("launch_enhancements_unavailable", { agent: "OpenCode", reason_code: "provider.opencode.migration_required" }, "Could not prepare.", 4);
// A launch that fell back because the agent's installation lacks its native program: the reason is a failure with a
// recovery line of its own (to reinstall), which the bar's summary leaves to the list.
const missing = standingNoticeOf("launch_enhancements_unavailable", { agent: "Codex", codex: "Codex", reason_code: "provider.codex.native_program_missing" }, "Could not prepare.", 5);
// A nested-failure notice whose reason code is one the window has no words for, with the `reason` the daemon always sends
// beside it: the entry shows that English text as raw details.
const plainUnreasoned = standingNoticeOf("launch_enhancements_unavailable", { agent: "Codex", reason_code: "provider.codex.from_the_future", reason: "Some English text." }, "Could not prepare.", 6);
// A launch that fell back because of a failure the daemon had no code for: it sends `internal_error`, its English text as
// `detail` and as `reason`, which the entry shows as raw details and the bar leaves out.
const internalError = standingNoticeOf("launch_enhancements_unavailable", { agent: "Codex", reason_code: "internal_error", detail: "the English text of it", reason: "the English text of it" }, "Could not prepare.", 8);
const unknown = standingNoticeOf("provider.claude.from_the_future", {}, "A notice this window has no words for.", 7);
// A message from the app waiting on an input box that cannot be read: what holds it on the bar, what to do in the list.
const waiting = standingNoticeOf("message_waits_on_input", { agent: "Claude Code" }, "A message waits.", 9);
// The draft protection's waiting states: each says on the bar what it waits on, and in the list what happens next.
const saveUnconfirmed = standingNoticeOf("draft_save_unconfirmed", { agent: "Claude Code" }, "A draft save waits.", 10);
const restoreUnconfirmed = standingNoticeOf("draft_restore_unconfirmed", { agent: "Claude Code" }, "A draft restore waits.", 11);
const typingHeld = standingNoticeOf("typing_held", { agent: "Claude Code" }, "Typing waits.", 12);

// A session given items its agent left some of out, one with the agent's own words and one of a kind and a reason
// this window does not know.
const skipped = standingNoticeOf("items_skipped", { agent: "Codex" }, "Left out.", 13, [
  { kind: "skill", name: "lint", reason: "name_taken" },
  { kind: "skill", name: "mute", reason: "not_accepted", detail: "missing field `description`" },
  { kind: "from_the_future", name: "later", reason: "from_the_future" },
]);

// Agents that ask for models their agent has none of: which they are is in the list alone.
const unmatched = standingNoticeOf("agent_models_unmatched", { agent: "Codex", agents: "reviewer (opus), kit:security (sonnet)" }, "No match.", 15);

/** Makes every element measure `scrollHeight` tall in a `clientHeight` box (jsdom has no layout), for the test. */
function fakeOverflow(scrollHeight: number, clientHeight: number): void {
  const sizes = { scrollHeight, clientHeight };
  for (const key of ["scrollHeight", "clientHeight"] as const) {
    const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, key);
    Object.defineProperty(HTMLElement.prototype, key, { configurable: true, get: () => sizes[key] });
    onTestFinished(() => void (original ? Object.defineProperty(HTMLElement.prototype, key, original) : delete (HTMLElement.prototype as unknown as Record<string, unknown>)[key]));
  }
}

/** The text without whitespace and the isolation marks around values, which only space and direct it. */
const comparable = (text: string): string => text.replace(/[\s\u2066-\u2069]/g, "");

/** `notices`, in the order raised, as the banner is given them. */
const warningsOf = (notices: readonly StandingNotice[]) => [...notices].reverse().map((notice): SessionWarning => ({ kind: "notice", key: standingNoticeKey("s", notice), notice }));

function mountBanner(notices = [plain, signedOut], onDismiss = vi.fn()) {
  fakeTimers();
  const banner = (shown: typeof notices) => <StandingNoticeBanner session="s" warnings={warningsOf(shown)} onDismiss={onDismiss} />;
  const container = mountHost(banner(notices), { daemon: testDaemon() });
  const rerender = (shown: typeof notices) => container.render(banner(shown));
  const button = (name: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].find((candidate) => candidate.textContent === name || candidate.getAttribute("aria-label") === name);
  const list = () => document.querySelector<HTMLElement>("[role=dialog][aria-label='Items to note in this session']");
  const entries = () => [...list()!.querySelectorAll("section")];
  return { container, button, list, entries, onDismiss, rerender };
}

describe("the banner", () => {
  it("is a warning bar of a lone notice's summary, hidden from assistive technology, with the warning mark", () => {
    const { container } = mountBanner([hooks]);
    const sentence = [...container.querySelectorAll("span[aria-hidden=true]")].find((candidate) => candidate.textContent?.includes("has not reported"))!;
    expect(sentence.textContent).toContain(`${isolate("Claude Code")} has not reported to the app`);
    expect(sentence.textContent).not.toContain("Reason:");
    expect(container.querySelector("svg[class*=triangle-alert][aria-hidden=true]")).not.toBeNull();
  });

  it("offers Details for one notice, opening the list", () => {
    const one = mountBanner([plain]);
    // The list says what the bar's sentence does not: the remedy of the failure it nests.
    const bar = one.container.querySelector("span[aria-hidden=true]")!.textContent!;
    expect(bar).not.toContain(messageText("en", "daemon.shell_environment_timeout.recovery"));
    expect(bar).not.toContain("env -0");
    expect(one.button("Details")).toBeDefined();
    press(one.button("Details")!);
    expect(one.entries()).toHaveLength(1);
    expect(one.entries()[0]!.textContent).toContain(messageText("en", "daemon.shell_environment_timeout.recovery"));
  });

  it("says only how many several notices are, with All in place of Details, as they come and go", () => {
    const { container, button, rerender } = mountBanner([plain, signedOut]);
    const bar = () => container.querySelector("span[aria-hidden=true]")!.textContent;
    const describedBy = (name: string) => button(name)!.getAttribute("aria-describedby")?.split(" ")
      .map((id) => document.getElementById(id)!.textContent).join(" ");
    expect(bar()).toBe("2 items to note");
    expect(button("Details")).toBeUndefined();
    expect(describedBy("All")).toBe("2 items to note");
    rerender([plain, signedOut, hooks]);
    expect(bar()).toBe("3 items to note");
    rerender([plain]);
    expect(button("All")).toBeUndefined();
    expect(button("Details")!.getAttribute("aria-describedby")).toBeFalsy();
    expect(describedBy("Dismiss")).toBe(bar());
  });

  it("dismisses every notice the bar stands for", () => {
    const { button, onDismiss } = mountBanner([plain, signedOut, hooks]);
    press(button("Dismiss all")!);
    expect(onDismiss.mock.calls).toEqual([[warningsOf([plain, signedOut, hooks])]]);
  });

  it("keeps a way in for focus when the list goes with the notice that needed it", () => {
    const { button, list, rerender } = mountBanner([waiting, unknown]);
    press(button("All")!);
    runOutTimers();
    act(() => list()!.focus());
    rerender([unknown]);
    runOutTimers();
    expect(list()).toBeNull();
    expect(document.activeElement).toBe(button("Dismiss"));
  });

  // A notice whose entry has no remedy and no details would list the bar's summary again; a clipped summary is read whole
  // on the bar itself.
  it("offers no Details for a lone notice whose entry has neither a remedy nor details", () => {
    const { button } = mountBanner([hooks]);
    expect(button("Details")).toBeUndefined();
    expect(button("Dismiss")).toBeDefined();
  });

  it("offers Details for a lone notice that nests a reason a provider words a remedy for, and lists that remedy", () => {
    const { button, entries } = mountBanner([migrating]);
    press(button("Details")!);
    expect(entries()[0]!.textContent).toContain("migrates it itself as this session starts");
  });

  it("shows a notice's summary on the bar, leaving the recovery line of the failure it nests to the list, which Details opens", () => {
    const { container, button, entries } = mountBanner([missing]);
    const bar = container.querySelector("span[aria-hidden=true]")!.textContent!;
    expect(bar).toContain("Reason: ");
    expect(bar).toContain("installation is missing its native program");
    expect(bar).not.toContain("Reinstall");
    press(button("Details")!);
    expect(entries()[0]!.textContent).toContain("Reinstall");
  });

  it("offers Details for a lone notice that nests a failure the window has no words for, whose English text is its raw details", () => {
    const { container, button, entries } = mountBanner([plainUnreasoned]);
    expect(container.querySelector("span[aria-hidden=true]")!.textContent).not.toContain("Some English text.");
    press(button("Details")!);
    expect(entries()[0]!.textContent).toContain("Some English text.");
  });

  it("offers Details for a lone notice that nests a failure the daemon sent without a code, whose English text is its raw details", () => {
    const { container, button, entries } = mountBanner([internalError]);
    expect(container.querySelector("span[aria-hidden=true]")!.textContent).not.toContain("the English text of it");
    press(button("Details")!);
    expect(entries()[0]!.textContent).toContain("the English text of it");
  });

  // The bar is the summary the entry opens with, whatever the notice nests.
  it.each([
    ["a nested failure with words of its own", migrating],
    ["a nested failure with a recovery line", missing],
    ["a nested shell environment that timed out", plain],
    ["a nested failure the catalog has no words for", plainUnreasoned],
    ["a nested failure the daemon sent without a code", internalError],
  ])("says on the bar what the first paragraph of its entry says, for %s", (_name, notice) => {
    const { container, button, entries } = mountBanner([notice]);
    const bar = comparable(container.querySelector("span[aria-hidden=true]")!.textContent!);
    press(button("Details")!);
    expect(bar).not.toBe("");
    expect(comparable(entries()[0]!.querySelector("p")!.textContent!)).toBe(bar);
  });

  it("says on the bar that a message waits on an input box that cannot be read, and under Details what to do", () => {
    const { container, button, entries } = mountBanner([waiting]);
    const bar = container.querySelector("span[aria-hidden=true]")!.textContent!;
    expect(bar).toBe(messageText("en", "daemon.message_waits_on_input.summary"));
    press(button("Details")!);
    expect(entries()[0]!.textContent).toContain(messageText("en", "daemon.message_waits_on_input.recovery"));
  });

  it.each([
    [saveUnconfirmed, "Claude Code may still hold the draft from this session's input box aside, since it did not confirm saving it.", "puts the draft back once a prompt is sent"],
    [restoreUnconfirmed, "Claude Code did not confirm putting the draft back into this session's input box after the app sent its message.", "Check the input box before sending what it holds."],
    [typingHeld, "Some of what was typed into this session while the app wrote a message into it has not reached Claude Code yet.", "If the session shows a dialog, answer it."],
  ] as const)("says on the bar what the draft protection waits on (%#), and under Details what to do and when it goes away", (notice, bar, entry) => {
    const { container, button, entries } = mountBanner([notice]);
    expect(comparable(container.querySelector("span[aria-hidden=true]")!.textContent!)).toBe(comparable(bar));
    press(button("Details")!);
    expect(entries()[0]!.textContent).toContain(entry);
    expect(entries()[0]!.textContent).toMatch(/this notice goes away/i);
  });

  it("offers no Details for a lone notice of a code this window has no words for", () => {
    const { button } = mountBanner([unknown]);
    expect(button("Details")).toBeUndefined();
    expect(button("Dismiss")).toBeDefined();
  });

  it("offers All for several notices even when none of them adds anything to its sentence", () => {
    const another = standingNoticeOf("conversation_record_not_found", { agent: "Claude Code" }, "No record.", 8);
    const { button, entries } = mountBanner([hooks, another]);
    press(button("All")!);
    expect(entries()).toHaveLength(2);
  });

  it("offers All for several notices of which only the earlier adds something", () => {
    const { button, entries } = mountBanner([migrating, hooks]);
    press(button("All")!);
    expect(entries()).toHaveLength(2);
  });

  it("lists what was left out of the session under Details, each with its kind, its reason and the agent's own words", () => {
    const { container, button, entries } = mountBanner([skipped]);
    const bar = container.querySelector("span[aria-hidden=true]")!.textContent!;
    expect(bar).toBe(messageText("en", "daemon.items_skipped"));
    press(button("Details")!);
    const items = [...entries()[0]!.querySelectorAll("li")].map((item) => item.textContent);
    expect(items).toEqual([
      `lint, Skill${isolate("Codex")} or the project already has one with this name.`,
      `mute, Skill${isolate("Codex")} did not accept it.missing field \`description\``,
      "laterIt was left out of this session.",
    ]);
  });

  it("names the block of the agent's own words by the item they are about", () => {
    fakeOverflow(1000, 100);
    const { button, entries } = mountBanner([standingNoticeOf("items_skipped", { agent: "Codex" }, "Left out.", 16, [
      { kind: "skill", name: "one", reason: "not_accepted", detail: "missing field `name`" },
      { kind: "agent", name: "two", reason: "not_accepted", detail: "missing field `description`" },
    ])]);
    press(button("Details")!);
    runOutTimers();
    const names = [...entries()[0]!.querySelectorAll("li [role=region]")].map((region) => document.getElementById(region.getAttribute("aria-labelledby")!)?.textContent);
    expect(names).toEqual(["one, Skill", "two, Agent"]);
  });

  it("says on the bar that some agents run on their starter's model, and under Details which and why", () => {
    const { container, button, entries } = mountBanner([unmatched]);
    expect(container.querySelector("span[aria-hidden=true]")!.textContent).toBe(messageText("en", "daemon.agent_models_unmatched.summary"));
    press(button("Details")!);
    const text = comparable(entries()[0]!.textContent!);
    expect(text).toContain(comparable("Codex has no model matching the one these agents ask for: reviewer (opus), kit:security (sonnet)."));
    expect(text.split(comparable("Some agents run on"))).toHaveLength(2);
  });

  it.each([[1000, true], [100, false]])("scrolls the list, a stop named like the popover only while it overflows (%i tall)", (scrollHeight, overflows) => {
    fakeOverflow(scrollHeight, 100);
    const { button, list } = mountBanner([hooks, signedOut]);
    press(button("All")!);
    runOutTimers();
    const region = list()!.querySelector<HTMLElement>("[role=region]");
    expect(region !== null).toBe(overflows);
    if (!region) return;
    expect(region.getAttribute("aria-label")).toBe(messageText("en", "terminal.standingNotice.list"));
    expect(region.tabIndex).toBe(0);
    expect(region.querySelectorAll("section")).toHaveLength(2);
  });

  it("words each reason the daemon knows beforehand", () => {
    const { button, entries } = mountBanner([standingNoticeOf("items_skipped", { agent: "Codex" }, "Left out.", 14, [
      { kind: "skill", name: "a", reason: "name_repeated" },
      { kind: "skill", name: "b", reason: "turned_off" },
      { kind: "skill", name: "c", reason: "runs_commands" },
      { kind: "skill", name: "d", reason: "own_hooks" },
      { kind: "agent", name: "e", reason: "outside_project" },
      { kind: "command", name: "f", reason: "name_taken" },
      { kind: "command", name: "g", reason: "name_unusable" },
      { kind: "skill", name: "h", reason: "unreadable" },
      { kind: "skill", name: "i", reason: "not_prepared", detail: "No space left on device" },
      { kind: "skill", name: "j", reason: "holds_name_taken", other: "lint" },
      { kind: "agent", name: "k", reason: "no_room" },
      { kind: "agent", name: "l", reason: "not_confirmed" },
    ])]);
    press(button("Details")!);
    const items = [...entries()[0]!.querySelectorAll("li")].map((item) => item.textContent);
    expect(items).toEqual([
      "a, SkillAnother one in this session has the same name, and only one of them can be used.",
      `b, SkillThe configuration of ${isolate("Codex")} turns off this name.`,
      `c, SkillIt runs commands as it loads, which ${isolate("Codex")} does not do.`,
      `d, SkillIt sets hooks of its own, which ${isolate("Codex")} does not run.`,
      "e, AgentIt points outside the project.",
      `f, Command${isolate("Codex")} or the project already has one with this name.`,
      `g, Command${isolate("Codex")} cannot use this name.`,
      "h, SkillIts file is too large, or could not be read as text.",
      `i, SkillThe files ${isolate("Codex")} needs for it could not be created.No space left on device`,
      "j, SkillIt contains the skill lint, whose name is already in use.",
      `k, AgentThe command line that starts ${isolate("Codex")} has no room for it.`,
      `l, Agent${isolate("Codex")} had not loaded it when the session started, so it may be missing.`,
    ]);
  });

  const repeated = "Another one in this session has the same name, and only one of them can be used.";
  const toSwitch = "To use the one left out, turn off the one in use, then restart the session.";
  const notAccepted = "Codex did not accept it.";
  const librarys: ItemSource = { place: "library" };
  const users: ItemSource = { place: "user", agent: "Codex" };
  // A place only a newer daemon knows.
  const elsewhere = { place: "from_the_future", agent: "Codex", plugin: "kit" } as unknown as ItemSource;

  /** What is shown of the one item of a notice under Details, and what is spoken of it after the notice's sentence. */
  function leftOut(item: Partial<SkippedItem>) {
    const notice = standingNoticeOf("items_skipped", { agent: "Codex", kind: "skill", count: "1" }, "Left out.", 18, [
      { kind: "skill", name: "lint", reason: "name_repeated", ...item },
    ]);
    const { button, entries } = mountBanner([notice]);
    press(button("Details")!);
    const Said = () => <p id="said">{useStandingNoticeAnnouncement(notice)}</p>;
    const said = mountHost(<Said />, { daemon: testDaemon() }).querySelector("#said")!.textContent!;
    return { shown: comparable(entries()[0]!.querySelector("li")!.textContent!), said: comparable(said) };
  }
  const sentence = "1 skill was left out of this session.";

  it.each<[string, ItemSource, string]>([
    ["a skill package of the library", librarys, "Octoboard extensions"],
    ["a plugin of the library", { place: "library", plugin: "kit" }, "kit plugin (Octoboard extensions)"],
    ["the user's configuration of an agent", users, "Codex user configuration"],
    ["the project's configuration of an agent", { place: "project", agent: "Claude Code" }, "Claude Code project configuration"],
    ["an agent's own plugin", { place: "user", agent: "Claude Code", plugin: "kit" }, "kit plugin (Claude Code)"],
  ])("says of an item left out that it is from %s", (_name, source, words) => {
    const { shown, said } = leftOut({ reason: "not_accepted", source });
    expect(shown).toBe(comparable(`lint, Skill ${notAccepted} From: ${words}`));
    // Only the reason is spoken of one left out for something other than its name.
    expect(said).toBe(comparable(`${sentence} lint: ${notAccepted}`));
  });

  const kits: ItemSource = { place: "library", plugin: "kit" };

  it.each<[string, ItemSource, ItemSource, string, string, boolean]>([
    ["the library's plugin in use", users, kits, "kit plugin (Octoboard extensions)", "Codex user configuration", true],
    ["both skill packages of the library", librarys, librarys, "Octoboard extensions", "Octoboard extensions", true],
    ["the user's configuration in use", librarys, users, "Codex user configuration", "Octoboard extensions", false],
    ["an agent's own plugin in use", { place: "project", agent: "Codex" }, { place: "user", agent: "Codex", plugin: "kit" }, "kit plugin (Codex)", "Codex project configuration", false],
  ])("says of an item left out for its name where the one in use comes from and where it does, on screen and spoken, and how to switch only from the library's: %s", (_name, source, kept, inUse, leftFrom, switches) => {
    const { shown, said } = leftOut({ source, kept });
    const how = switches ? ` ${toSwitch}` : "";
    expect(shown).toBe(comparable(`lint, Skill ${repeated} In use: ${inUse} Left out: ${leftFrom}${how}`));
    expect(said).toBe(comparable(`${sentence} lint: ${repeated} Source of the one in use: ${inUse}. Source of the one left out: ${leftFrom}.${how}`));
  });

  it.each<[string, ItemSource, string]>([
    ["one configuration", users, "Codex user configuration"],
    ["one plugin of the library", kits, "kit plugin (Octoboard extensions)"],
    ["one plugin of an agent", { place: "user", agent: "Codex", plugin: "kit" }, "kit plugin (Codex)"],
  ])("says once where both come from where an item left out for its name and the one in use are of %s", (_name, source, words) => {
    const { shown, said } = leftOut({ source, kept: { ...source } });
    expect(shown).toBe(comparable(`lint, Skill ${repeated} From: ${words}`));
    expect(said).toBe(comparable(`${sentence} lint: ${repeated}`));
  });

  it.each<[string, Partial<SkippedItem>, string | undefined]>([
    ["no source", {}, undefined],
    ["only where the one in use comes from", { kept: users }, undefined],
    ["a place of its own this window does not know", { source: elsewhere, kept: users }, undefined],
    ["only where it comes from", { source: librarys }, "Octoboard extensions"],
    ["an unknown place for the one in use", { source: librarys, kept: elsewhere }, "Octoboard extensions"],
  ])("says nothing of which is in use of an item left out for its name with %s", (_name, item, from) => {
    const { shown, said } = leftOut(item);
    expect(shown).toBe(comparable(`lint, Skill ${repeated}${from ? ` From: ${from}` : ""}`));
    expect(said).toBe(comparable(`${sentence} lint: ${repeated}`));
  });

  it("says how many items were left out beyond those listed, on screen and spoken", () => {
    const cut = { ...skipped, params: { ...skipped.params, more: "7" } };
    const { button, entries } = mountBanner([cut]);
    press(button("Details")!);
    expect([...entries()[0]!.querySelectorAll("li")].at(-1)!.textContent).toBe("Others left out: 7");
    const Said = () => <p id="said">{useStandingNoticeAnnouncement(cut)}</p>;
    expect(mountHost(<Said />, { daemon: testDaemon() }).querySelector("#said")!.textContent).toMatch(/Others left out: 7$/);
  });

  it("speaks what was left out after the notice's sentence, and nothing more for a notice that left nothing out", () => {
    const said = (notice: typeof skipped) => {
      const Said = () => <p id="said">{useStandingNoticeAnnouncement(notice)}</p>;
      return mountHost(<Said />, { daemon: testDaemon() }).querySelector("#said")!.textContent!;
    };
    expect(said(skipped)).toBe([
      messageText("en", "daemon.items_skipped"),
      format("en", "terminal.standingNotice.skipped.spoken", { name: isolate("lint"), reason: format("en", "terminal.standingNotice.skipped.nameTaken", { agent: isolate("Codex") }) }),
      format("en", "terminal.standingNotice.skipped.spoken", { name: isolate("mute"), reason: format("en", "terminal.standingNotice.skipped.notAccepted", { agent: isolate("Codex") }) }),
      format("en", "terminal.standingNotice.skipped.spoken", { name: isolate("later"), reason: format("en", "terminal.standingNotice.skipped.unknownReason") }),
    ].join(" "));
    expect(said(hooks)).not.toContain("left out");
    // Speech has no Details, so it takes the whole message: which agents, why, and what they run on.
    expect(comparable(said(unmatched))).toBe(comparable(format("en", "daemon.agent_models_unmatched", { agent: "Codex", agents: "reviewer (opus), kit:security (sonnet)" })));
  });

  it("names, both listed and spoken, the item whose name another item that was left out holds", () => {
    const holding = standingNoticeOf("items_skipped", { agent: "Codex" }, "Left out.", 17, [{ kind: "skill", name: "kit", reason: "holds_name_taken", other: "lint" }]);
    const Said = () => <p id="said">{useStandingNoticeAnnouncement(holding)}</p>;
    const said = mountHost(<Said />, { daemon: testDaemon() }).querySelector("#said")!.textContent!;
    expect(said).toContain(format("en", "terminal.standingNotice.skipped.spoken", { name: isolate("kit"), reason: format("en", "terminal.standingNotice.skipped.holdsNameTaken", { other: isolate("lint") }) }));
  });

  it("describes the dismiss button by the bar's summary, so a screen reader reaching the bar hears it", () => {
    const { button } = mountBanner([hooks]);
    const describedBy = button("Dismiss")!.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    const description = document.getElementById(describedBy!.split(" ")[0]!)!;
    expect(description.textContent).toContain(`${isolate("Claude Code")} has not reported to the app`);
  });

  it("describes the dismiss button by the summary alone where the notice nests a failure with a recovery line", () => {
    const { button } = mountBanner([missing]);
    const description = document.getElementById(button("Dismiss")!.getAttribute("aria-describedby")!.split(" ")[0]!)!;
    expect(description.textContent).toContain("installation is missing its native program");
    expect(description.textContent).not.toContain("Reinstall");
  });

  it("lists the notices newest first, the earlier one with the failure it nests as its reason, its own remedy and the details of that failure", () => {
    const { button, list, entries } = mountBanner([plain, signedOut]);
    press(button("All")!);
    expect(list()).not.toBeNull();
    const [newest, earlier] = entries();
    expect(newest!.textContent).toContain("was last read as logged out");
    // The earlier one nests the failure that made the launch plain: its reason in the sentence, its own remedy under it
    // and its details (the command that did not finish) after.
    expect(earlier!.textContent).toContain("Reason: A shell startup file is probably blocked");
    expect(earlier!.textContent).toContain(messageText("en", "daemon.shell_environment_timeout.recovery"));
    expect(earlier!.querySelector("code")?.textContent).toBe("/bin/zsh -l -i -c 'env -0'");
  });

  // `account_sign_in_unconfirmed` says in its own sentence to log in in the terminal; the remedy its record names for
  // the dialogs that refuse on it (choose another account, or log in) is no step to take in the banner, so the list adds
  // no remedy line under the sentence.
  it("adds no remedy line under the sentence of an account read as logged out, which says what to do itself", () => {
    const { button, entries } = mountBanner([signedOut, hooks]);
    press(button("All")!);
    const entry = entries().find((candidate) => candidate.textContent?.includes("was last read as logged out"))!;
    expect(entry.querySelectorAll("p")).toHaveLength(1);
    expect(entry.textContent).not.toContain("Choose another account");
    expect(entry.textContent).not.toContain("To log in, run");
  });

  it("shows the daemon's own text for a code this window has no words for, with no remedy of its own", () => {
    const { button, entries } = mountBanner([hooks, unknown]);
    press(button("All")!);
    expect(entries()[0]!.textContent).toBe("A notice this window has no words for.");
  });
});

describe("the notices a window shows", () => {
  const session = sessionOf("s", "c", undefined, "Work", "working", { standing_notices: [plain, hooks] });
  function Probe({ id }: { id: string }) {
    const shown = useShownStandingNotices(useDaemonStore((state) => state.sessions.get(id)));
    return <output>{shown.map((notice) => notice.code).join(",")}</output>;
  }
  const daemon = testDaemon({ state: { sessions: new Map([["s", session]]) } });

  it("are those of the session's record that this window has not dismissed", () => {
    const container = mountHost(<Probe id="s" />, { daemon });
    expect(container.textContent).toBe("launch_enhancements_unavailable,hooks_not_received");
    act(() => dismissStandingNotice(daemon.store, standingNoticeKey("s", hooks)));
    expect(container.textContent).toBe("launch_enhancements_unavailable");
  });

  it("are none for a session that is gone", () => {
    expect(mountHost(<Probe id="missing" />, { daemon }).textContent).toBe("");
  });

  it("are none for an archived session, whose history covers its terminal", () => {
    const archived = testDaemon({ state: { sessions: new Map([["s", { ...session, status: "archived" as const }]]) } });
    expect(mountHost(<Probe id="s" />, { daemon: archived }).textContent).toBe("");
  });
});

describe("messages waiting on the input box", () => {
  const boss = sessionOf("boss", "c", undefined, "Lead the release", "idle");
  const own = queuedMessage({ id: "q", text: "mine", state: "sending", wait: { reason: "text", place: 0, within_ms: 30_000 } });
  const peer = heldMessage({ id: "l:7", source: { kind: "session", session: "boss" }, text: "Report\n\n  - back", wait: { reason: "behind", place: 1 } });

  function Shown({ onDismiss }: { onDismiss: (keys: string[]) => void }) {
    const warnings = useSessionWarnings(useDaemonStore((state) => state.sessions.get("s")));
    return warnings.length > 0 ? <StandingNoticeBanner session="s" warnings={warnings} onDismiss={(gone) => onDismiss(gone.map(({ key }) => key))} /> : null;
  }
  function mountWaits(queue: QueuedMessage[], held: HeldMessage[], notices: StandingNotice[] = []) {
    fakeTimers();
    const sent: ClientRequestBody[] = [];
    const daemon = testDaemon({
      state: snapshotState({ sessions: [sessionOf("s", "c", undefined, "Work", "idle", { standing_notices: notices }), boss], messageQueues: { s: queue }, heldMessages: { s: held } }),
      request: async (body) => {
        sent.push(body);
        return { type: "ack", id: null };
      },
    });
    const container = mountHost(<Shown onDismiss={(keys) => keys.forEach((key) => dismissStandingNotice(daemon.store, key))} />, { daemon });
    const button = (name: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].find((candidate) => candidate.textContent === name || candidate.getAttribute("aria-label") === name);
    const entry = (id: string) => document.querySelector<HTMLElement>(`[data-waiting="${id}"]`)!;
    const sendNow = (id: string) => [...entry(id).querySelectorAll<HTMLButtonElement>("button")].find((candidate) => candidate.textContent === "Send now");
    const tell = (messages: QueuedMessage[], others: HeldMessage[]) => act(() => {
      applyDaemonEvent(daemon.store, { type: "session_message_queue", session: "s", messages });
      applyDaemonEvent(daemon.store, { type: "session_held_messages", session: "s", messages: others });
    });
    const entries = () => [...document.querySelectorAll<HTMLElement>("[role=dialog] section")];
    const bar = () => container.querySelector("span[aria-hidden=true]")?.textContent;
    return { container, button, entry, entries, sendNow, tell, sent, bar };
  }

  /** Presses with the mouse: `press` carries no pointer type, and reads as a screen reader's. */
  const click = (element: Element) => act(() => {
    for (const type of ["pointerdown", "pointerup"]) {
      element.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: "mouse", pointerId: 1, button: 0, isPrimary: true, width: 1, height: 1, pressure: 0.5 }));
    }
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
  });

  it("are each an entry before the notices, in the order they are written in, and count with them", () => {
    const { bar, button, entries } = mountWaits([{ ...own, wait: { reason: "behind", place: 1 } }], [{ ...peer, wait: { reason: "text", place: 0, within_ms: 1 } }], [hooks]);
    expect(bar()).toBe("3 items to note");
    expect(button("Send now")).toBeUndefined();
    press(button("All")!);
    expect(entries().map((entry) => entry.dataset.waiting)).toEqual(["l:7", "q", undefined]);
  });

  it("alone say so on the bar, with Send now in Details only", () => {
    const { bar, button, sendNow } = mountWaits([own], []);
    expect(bar()).toBe(messageText("en", "queue.wait.announced"));
    expect(button("Send now")).toBeUndefined();
    press(button("Details")!);
    expect(sendNow("q")).toBeDefined();
  });

  it("say who wrote them, what they read, why the first waits and until when, and of one behind only that", () => {
    const { button, entry } = mountWaits([own], [peer]);
    press(button("All")!);
    expect(entry("q").textContent).toContain("Your message");
    expect(entry("q").textContent).toContain("mine");
    expect(entry("q").textContent).toMatch(/still holds text\. Send or clear it\. Otherwise, this message goes in by .*\d/);
    expect(entry("q").textContent).not.toContain("also sends");
    expect(comparable(entry("l:7").textContent!)).toContain(comparable("Sent to this session by Lead the release"));
    expect(entry("l:7").textContent).toContain("Report\n\n  - back");
    expect(entry("l:7").textContent).toContain(messageText("en", "queue.wait.behind"));
    expect(entry("l:7").textContent).toContain(messageText("en", "queue.wait.sendsBefore"));
    expect(entry("l:7").textContent).not.toContain("Send or clear");
  });

  it("are whole, a queue's with its chips where they stand and a command in monospace, and say of one this window cannot read that it cannot", () => {
    const long = `${"word ".repeat(300)}end`;
    const { button, entry } = mountWaits([
      { ...own, segments: [{ kind: "text", text: `${long}\nthen  read ` }, { kind: "file", path: "/notes.md" }] },
      { ...own, id: "c", segments: [{ kind: "text", text: "/compact" }], command: true, wait: { reason: "behind", place: 1 } },
      { ...own, id: "u", segments: [{ kind: "video", path: "/a.mp4" } as never], wait: { reason: "behind", place: 2 } },
    ], []);
    press(button("All")!);
    expect(entry("q").textContent).toContain(`${long}\nthen  read /notes.md`);
    expect(entry("q").querySelector("[data-attachment-chip=file]")).not.toBeNull();
    expect(entry("c").querySelector(".font-mono")!.textContent).toBe("/compact");
    expect(entry("u").textContent).toContain(t("queue.editUnreadable.reason"));
  });

  it("name the app, the user and a session this window does not hold, and no sender of a kind it does not know", () => {
    const from = (id: string, place: number, source: HeldMessage["source"]) => ({ ...peer, id, source, wait: { reason: "behind" as const, place } });
    const { button, entry } = mountWaits([], [
      from("l:1", 0, { kind: "octoboard" }),
      from("l:2", 1, { kind: "user" }),
      from("l:3", 2, { kind: "session", session: "gone" }),
      from("l:4", 3, { kind: "newer" } as unknown as HeldMessage["source"]),
    ]);
    press(button("All")!);
    expect(entry("l:1").textContent).toContain(t("queue.from.app"));
    expect(entry("l:2").textContent).toContain("Your message");
    expect(entry("l:3").textContent).toContain(messageText("en", "queue.from.session"));
    expect(entry("l:4").textContent).toContain("Sender unknown");
    // The first has none before it.
    expect(entry("l:1").textContent).not.toContain("Goes in after");
  });

  it("are sent now by the request of their kind, one behind another included", () => {
    const { button, sendNow, sent } = mountWaits([own], [peer]);
    press(button("All")!);
    press(sendNow("q")!);
    press(sendNow("l:7")!);
    expect(sent).toEqual([{ type: "send_queued_message", session: "s", message: "q" }, { type: "send_waiting_message", session: "s", message: "l:7" }]);
  });

  it("are busy on their way in, and have no Send now for a reason this window does not know", () => {
    const { button, sendNow, sent } = mountWaits([{ ...own, wait: { reason: "sending", place: 0 } }], [{ ...peer, wait: { reason: "newer" as "text", place: 1 } }]);
    press(button("All")!);
    expect(sendNow("q")!.getAttribute("aria-busy")).toBe("true");
    press(sendNow("q")!);
    expect(sent).toEqual([]);
    expect(sendNow("l:7")).toBeUndefined();
  });

  it("take no press on the Send now that moves up as one goes, however long the clicks go on, until they stop", () => {
    const { button, sendNow, tell, sent } = mountWaits([own], [peer]);
    press(button("All")!);
    click(sendNow("q")!);
    tell([], [{ ...peer, wait: { reason: "text", place: 0, within_ms: 1 } }]);
    for (let clicks = 0; clicks < 5; clicks += 1) {
      click(sendNow("l:7")!);
      act(() => void vi.advanceTimersByTime(400));
    }
    expect(sent).toHaveLength(1);
    act(() => void vi.advanceTimersByTime(400));
    click(sendNow("l:7")!);
    expect(sent).toEqual([{ type: "send_queued_message", session: "s", message: "q" }, { type: "send_waiting_message", session: "s", message: "l:7" }]);
  });

  it("take no click on another Send now right after one, before any entry has gone", () => {
    const { button, sendNow, sent } = mountWaits([own], [peer]);
    press(button("All")!);
    click(sendNow("q")!);
    click(sendNow("l:7")!);
    expect(sent).toHaveLength(1);
    act(() => void vi.advanceTimersByTime(600));
    click(sendNow("l:7")!);
    expect(sent).toHaveLength(2);
  });

  it("take every press by the keyboard or a screen reader, right after another and as an entry goes", () => {
    const { button, sendNow, tell, sent } = mountWaits([own], [peer, { ...peer, id: "l:8", wait: { reason: "behind", place: 2 } }]);
    press(button("All")!);
    const enter = (element: HTMLElement) => act(() => {
      element.focus();
      for (const type of ["keydown", "keyup"]) element.dispatchEvent(new KeyboardEvent(type, { key: "Enter", bubbles: true }));
    });
    enter(sendNow("q")!);
    tell([], [{ ...peer, wait: { reason: "text", place: 0, within_ms: 1 } }, { ...peer, id: "l:8" }]);
    enter(sendNow("l:7")!);
    // A screen reader's activation is a click with no pointer.
    act(() => sendNow("l:8")!.click());
    expect(sent.map((request) => (request as { message: string }).message)).toEqual(["q", "l:7", "l:8"]);
  });

  it("keep focus in the list, on no other Send now, as the one that holds it goes", () => {
    const { button, sendNow, tell } = mountWaits([own], [peer, { ...peer, id: "l:8", wait: { reason: "behind", place: 2 } }]);
    press(button("All")!);
    runOutTimers();
    act(() => sendNow("q")!.focus());
    tell([], [{ ...peer, wait: { reason: "text", place: 0, within_ms: 1 } }, { ...peer, id: "l:8" }]);
    runOutTimers();
    expect(document.activeElement).toBe(document.querySelector("[role=dialog]"));
  });

  it("stay dismissed as their time, reason or place changes, and only a message newly held shows the bar again", () => {
    const { button, bar, tell } = mountWaits([own], [peer]);
    press(button("Dismiss all")!);
    expect(bar()).toBeUndefined();
    tell([], [{ ...peer, wait: { reason: "unreadable", place: 0, within_ms: 9_000 } }]);
    expect(bar()).toBeUndefined();
    tell([], [{ ...peer, wait: { reason: "unreadable", place: 0, within_ms: 9_000 } }, { ...peer, id: "l:9" }]);
    expect(bar()).toBe(messageText("en", "queue.wait.announced"));
  });

  it("show again for a queued message sent anew, though not for one held on while no wait is told", () => {
    const { button, bar, tell } = mountWaits([own], []);
    press(button("Dismiss")!);
    const { wait: _wait, ...untold } = own;
    tell([untold], []);
    tell([own], []);
    expect(bar()).toBeUndefined();
    tell([{ ...untold, state: "waiting" }], []);
    tell([own], []);
    expect(bar()).toBe(messageText("en", "queue.wait.announced"));
  });
});
