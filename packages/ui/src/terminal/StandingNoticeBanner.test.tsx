// @vitest-environment jsdom
import { act } from "react";
import { describe, expect, it, vi } from "vitest";

import { press } from "../components/alerts/detailsTestSupport";
import { sessionOf, standingNoticeOf } from "../fixtures/builders";
import { isolate } from "../i18n/isolate";
import { dismissStandingNotice, useDaemonStore } from "../store";
import { standingNoticeKey } from "../store/standingNotices";
import { fakeTimers } from "../test/clock";
import { mountHost } from "../test/mountHost";
import { testDaemon } from "../test/testDaemon";
import { StandingNoticeBanner, useShownStandingNotices } from "./StandingNoticeBanner";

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

/** The text without whitespace and the isolation marks around values, which only space and direct it. */
const comparable = (text: string): string => text.replace(/[\s\u2066-\u2069]/g, "");

function mountBanner(notices = [plain, signedOut], onDismiss = vi.fn()) {
  fakeTimers();
  const container = mountHost(<StandingNoticeBanner notices={notices} onDismiss={onDismiss} />, { daemon: testDaemon() });
  const button = (name: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].find((candidate) => candidate.textContent === name || candidate.getAttribute("aria-label") === name);
  const list = () => document.querySelector<HTMLElement>("[role=dialog][aria-label='Notices about this session']");
  const entries = () => [...list()!.querySelectorAll("section")];
  return { container, button, list, entries, onDismiss };
}

describe("the banner", () => {
  it("is a warning bar of the newest notice's summary, hidden from assistive technology, with the warning mark", () => {
    const { container } = mountBanner([plain, hooks]);
    const sentence = [...container.querySelectorAll("span[aria-hidden=true]")].find((candidate) => candidate.textContent?.includes("has not reported"))!;
    expect(sentence.textContent).toContain(`${isolate("Claude Code")} has not reported to the app`);
    expect(sentence.textContent).not.toContain("Reason:");
    expect(container.querySelector("svg[class*=triangle-alert][aria-hidden=true]")).not.toBeNull();
  });

  it("offers Details for one notice and All notices for several, each opening the list", () => {
    const one = mountBanner([plain]);
    // The list says what the bar's sentence does not: the remedy of the failure it nests.
    const bar = one.container.querySelector("span[aria-hidden=true]")!.textContent!;
    expect(bar).not.toContain("Fix or skip the slow step in the shell");
    expect(bar).not.toContain("env -0");
    expect(one.button("Details")).toBeDefined();
    expect(one.button("All notices")).toBeUndefined();
    press(one.button("Details")!);
    expect(one.entries()).toHaveLength(1);
    expect(one.entries()[0]!.textContent).toContain("Fix or skip the slow step in the shell");
  });

  // A notice whose entry has no remedy and no details would list the bar's summary again; a clipped summary is read whole
  // on the bar itself.
  it("offers no Details for a lone notice whose entry has neither a remedy nor details", () => {
    const { button } = mountBanner([hooks]);
    expect(button("Details")).toBeUndefined();
    expect(button("All notices")).toBeUndefined();
    expect(button("Dismiss notice")).toBeDefined();
  });

  it("offers Details for a lone notice that nests a reason a provider words a remedy for, and lists that remedy", () => {
    const { button, entries } = mountBanner([migrating]);
    expect(button("All notices")).toBeUndefined();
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
    expect(bar).toBe("A message from the app is waiting because this session's input box cannot be read. A list or another view may be covering it.");
    press(button("Details")!);
    expect(entries()[0]!.textContent).toContain("Close the list or view, or send or clear what the input box holds, so the message can go in.");
  });

  it.each([
    [saveUnconfirmed, "A message from the app is waiting because Claude Code did not confirm saving the draft in this session's input box.", "Send or clear the draft"],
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
    expect(button("All notices")).toBeUndefined();
    expect(button("Dismiss notice")).toBeDefined();
  });

  it("offers All notices for several notices even when none of them adds anything to its sentence", () => {
    const another = standingNoticeOf("conversation_record_not_found", { agent: "Claude Code" }, "No record.", 8);
    const { button, entries } = mountBanner([hooks, another]);
    expect(button("Details")).toBeUndefined();
    press(button("All notices")!);
    expect(entries()).toHaveLength(2);
  });

  it("offers All notices for several notices of which only the earlier adds something", () => {
    const { button, entries } = mountBanner([migrating, hooks]);
    press(button("All notices")!);
    expect(entries()).toHaveLength(2);
  });

  it("describes the dismiss button by the bar's summary, so a screen reader reaching the bar hears it", () => {
    const { button } = mountBanner([hooks]);
    const describedBy = button("Dismiss notice")!.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    const description = document.getElementById(describedBy!.split(" ")[0]!)!;
    expect(description.textContent).toContain(`${isolate("Claude Code")} has not reported to the app`);
  });

  it("describes the dismiss button by the summary alone where the notice nests a failure with a recovery line", () => {
    const { button } = mountBanner([missing]);
    const description = document.getElementById(button("Dismiss notice")!.getAttribute("aria-describedby")!.split(" ")[0]!)!;
    expect(description.textContent).toContain("installation is missing its native program");
    expect(description.textContent).not.toContain("Reinstall");
  });

  it("lists the notices newest first, the earlier one with the failure it nests as its reason, its own remedy and the details of that failure", () => {
    const { button, list, entries } = mountBanner([plain, signedOut]);
    expect(button("Details")).toBeUndefined();
    press(button("All notices")!);
    expect(list()).not.toBeNull();
    const [newest, earlier] = entries();
    expect(newest!.textContent).toContain("was last read as logged out");
    // The earlier one nests the failure that made the launch plain: its reason in the sentence, its own remedy under it
    // and its details (the command that did not finish) after.
    expect(earlier!.textContent).toContain("Reason: A shell startup file is probably blocked");
    expect(earlier!.textContent).toContain("Fix or skip the slow step in the shell");
    expect(earlier!.querySelector("code")?.textContent).toBe("/bin/zsh -l -i -c 'env -0'");
  });

  // `account_sign_in_unconfirmed` says in its own sentence to log in in the terminal; the remedy its record names for
  // the dialogs that refuse on it (choose another account, or log in) is no step to take in the banner, so the list adds
  // no remedy line under the sentence.
  it("adds no remedy line under the sentence of an account read as logged out, which says what to do itself", () => {
    const { button, entries } = mountBanner([signedOut, hooks]);
    press(button("All notices")!);
    const entry = entries().find((candidate) => candidate.textContent?.includes("was last read as logged out"))!;
    expect(entry.querySelectorAll("p")).toHaveLength(1);
    expect(entry.textContent).not.toContain("Choose another account");
    expect(entry.textContent).not.toContain("To log in, run");
  });

  it("shows the daemon's own text for a code this window has no words for, with no remedy of its own", () => {
    const { button, entries } = mountBanner([hooks, unknown]);
    press(button("All notices")!);
    expect(entries()[0]!.textContent).toBe("A notice this window has no words for.");
  });

  it("dismisses the notice the bar shows, which is the newest, and no other", () => {
    const { button, onDismiss } = mountBanner([plain, hooks]);
    press(button("Dismiss notice")!);
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(onDismiss).toHaveBeenCalledWith(hooks);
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
