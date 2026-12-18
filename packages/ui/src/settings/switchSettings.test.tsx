// @vitest-environment jsdom
import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { LanguageProvider } from "../i18n/react";
import { DaemonSwitchSetting } from "./DaemonSwitchSetting";
import { AGENT_SWITCHES, APPLICATION_SWITCHES } from "../configuration/booleanSettings";
import { errorAlerts } from "../components/alerts/errorAlerts";
import { DEFAULT_SETTINGS } from "../store";
import { mountHost } from "../test/mountHost";
import { testDaemon } from "../test/testDaemon";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const request = vi.fn(() => Promise.resolve({}) as Promise<never>);
const raiseError = vi.spyOn(errorAlerts, "report").mockImplementation(() => {});

beforeEach(() => {
  request.mockClear();
  raiseError.mockClear();
  request.mockImplementation(() => Promise.resolve({}) as Promise<never>);
});

it("lists every switch the settings page covers once", () => {
  // Prevent sleep has a row of its own, with the choice of when beside it (`KeepAwakeSetting.test.tsx`).
  expect([...APPLICATION_SWITCHES, ...AGENT_SWITCHES].map(({ field }) => field).filter((field) => field !== "keep_awake").sort()).toEqual(switches.map(({ key }) => key).sort());
});

// What each switch says while it is on; every one says "Once this is on" while it is off, unless it words that itself.
const OFF_TEXT = "Once this is on";
const switches: { key: string; label: string; help?: string; onText: string; offText?: string }[] = [
  { key: "resume_sessions_on_start", label: "Resume sessions on start", onText: "resumes every interrupted session each time it starts, including ones interrupted before it last stopped." },
  { key: "auto_close_idle_shell_terminals", label: "Close idle terminals when closing the panel", onText: "Closing the Terminal panel closes its idle terminals" },
  { key: "auto_delete_unresumable_archives", label: "Automatically delete archived sessions whose conversation is gone", onText: "is deleted automatically" },
  { key: "auto_approve_resume_requests", label: "Automatically approve resume requests", onText: "without asking you first" },
  { key: "auto_approve_branch_claims", label: "Automatically approve branch claims", onText: "without asking you first" },
  { key: "auto_approve_extension_changes", label: "Automatically approve skill, plugin and connector changes", onText: "without asking you first" },
  { key: "auto_approve_account_switches", label: "Automatically approve account switches", onText: "without asking you first" },
  { key: "auto_approve_handoffs", label: "Automatically approve handoffs", onText: "without asking you first" },
  { key: "auto_approve_scheduled_task_changes", label: "Automatically approve scheduled task changes", onText: "without asking you first" },
  {
    key: "ask_questions_as_choices",
    label: "Ask in the Questions panel",
    onText: "New sessions will prefer to offer choices in the Questions panel when you need to make a decision.",
    offText: "When enabled, new sessions will prefer to offer choices in the Questions panel when you need to make a decision.",
  },
  {
    key: "keep_sessions_in_own_project",
    label: "Keep sessions to their own project",
    onText:
      "A project session that edits or commits in another project is stopped and asked to hand the work to a session of that project. Edits are checked in sessions started afterwards.",
    offText: "Once on, a project session that edits or commits in another project is stopped and asked to hand the work to a session of that project.",
  },
  { key: "auto_approve_session_requests", label: "Automatically approve session requests", onText: "without asking you first" },
  { key: "auto_select_account", label: "Automatically select an account", onText: "whose weekly limit resets soonest" },
  { key: "auto_switch_on_usage_limit", label: "Automatically switch accounts at the usage limit", onText: "switched to another account with usage left" },
  { key: "auto_pull_repositories", label: "Automatically pull repositories", help: "About automatic pulling", onText: "Each local branch of a project's repository is pulled" },
  { key: "auto_start_quota_windows", label: "Start usage windows automatically", help: "About starting usage windows automatically",
    // What a kick sends is said in the description, where the user turns it on.
    onText: "one small request is sent on each account, which counts a little toward the account's usage limits.",
  },
];

function mount(field: string, on = false) {
  const container = mountHost(
    <LanguageProvider>
      <DaemonSwitchSetting field={field as never} />
    </LanguageProvider>,
    { daemon: testDaemon({ state: { settings: { ...DEFAULT_SETTINGS, [field]: on } }, request }) },
  );
  return container.querySelector<HTMLInputElement>("input[type=checkbox]")!;
}

describe.each(switches)("$key", ({ key, label, help, onText, offText = OFF_TEXT }) => {
  it.each([
    { name: "off while it is on", on: true },
    { name: "on while it is off", on: false },
  ])("shows the daemon's value and turns the switch $name", async ({ on }) => {
    const toggle = mount(key, on);
    expect(toggle.checked).toBe(on);
    await act(async () => {
      toggle.click();
    });
    expect(request).toHaveBeenCalledExactlyOnceWith({ type: "update_settings", [key]: !on });
  });

  it.each([
    { name: "what is happening now while it is on", on: true, shown: onText, hidden: offText },
    { name: "what turning it on does while it is off", on: false, shown: offText, hidden: undefined },
  ])("describes $name", ({ on, shown, hidden }) => {
    mount(key, on);
    expect(document.body.textContent).toContain(shown);
    if (hidden) expect(document.body.textContent).not.toContain(hidden);
  });

  it("names the switch by its visible label and offers the help tip only where it has one", () => {
    const toggle = mount(key);
    expect(toggle.getAttribute("aria-label")).toBe(label);
    expect(document.body.textContent).toContain(label);
    expect(document.querySelector(`button[aria-label="${help}"]`) !== null).toBe(help !== undefined);
  });

  it("reports a failed change to the user", async () => {
    request.mockImplementation(() => Promise.reject(new Error("daemon refused")) as Promise<never>);
    const toggle = mount(key);
    await act(async () => {
      toggle.click();
    });
    expect(raiseError).toHaveBeenCalledOnce();
    expect(raiseError.mock.calls[0][0]).toMatchObject({ title: "Could not save the setting" });
  });
});

it("bases the write on the version of its own setting in the store, and on no other", async () => {
  const container = mountHost(
    <LanguageProvider>
      <DaemonSwitchSetting field="auto_pull_repositories" />
    </LanguageProvider>,
    { daemon: testDaemon({ state: { settings: { ...DEFAULT_SETTINGS, versions: { auto_pull_repositories: 4, auto_close_idle_shell_terminals: 9 } } }, request }) },
  );
  await act(async () => {
    container.querySelector<HTMLInputElement>("input[type=checkbox]")!.click();
  });
  expect(request).toHaveBeenCalledExactlyOnceWith({ type: "update_settings", auto_pull_repositories: true, base_versions: { auto_pull_repositories: 4 } });
});

it("sends no second write of a switch before the store shows the first, then bases the next on the new version", async () => {
  const replies: (() => void)[] = [];
  request.mockImplementation(() => new Promise<never>((resolve) => replies.push(() => resolve({} as never))));
  const daemon = testDaemon({ state: { settings: { ...DEFAULT_SETTINGS, auto_pull_repositories: false, versions: { auto_pull_repositories: 1 } } }, request });
  const container = mountHost(<LanguageProvider><DaemonSwitchSetting field="auto_pull_repositories" /></LanguageProvider>, { daemon });
  const toggle = container.querySelector<HTMLInputElement>("input[type=checkbox]")!;
  await act(async () => toggle.click());
  // The switch still shows the store's value, so a second press asks for the same change, on the version about to be replaced.
  await act(async () => toggle.click());
  expect(request).toHaveBeenCalledTimes(1);
  expect(request).toHaveBeenCalledWith({ type: "update_settings", auto_pull_repositories: true, base_versions: { auto_pull_repositories: 1 } });
  await act(async () => replies.splice(0).forEach((reply) => reply()));
  // Answered, but the broadcast has not arrived: still nothing to base a write on.
  await act(async () => toggle.click());
  expect(request).toHaveBeenCalledTimes(1);
  act(() => daemon.store.setState({ settings: { ...daemon.store.getState().settings, auto_pull_repositories: true, versions: { auto_pull_repositories: 2 } } }));
  await act(async () => toggle.click());
  expect(request).toHaveBeenLastCalledWith({ type: "update_settings", auto_pull_repositories: false, base_versions: { auto_pull_repositories: 2 } });
});

it("frees a switch whose write failed", async () => {
  request.mockImplementationOnce(() => Promise.reject(new Error("refused")));
  const daemon = testDaemon({ state: { settings: { ...DEFAULT_SETTINGS, auto_pull_repositories: false, versions: { auto_pull_repositories: 1 } } }, request });
  const container = mountHost(<LanguageProvider><DaemonSwitchSetting field="auto_pull_repositories" /></LanguageProvider>, { daemon });
  const toggle = container.querySelector<HTMLInputElement>("input[type=checkbox]")!;
  await act(async () => toggle.click());
  await act(async () => toggle.click());
  expect(request).toHaveBeenCalledTimes(2);
});
