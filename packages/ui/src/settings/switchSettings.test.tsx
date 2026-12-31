// @vitest-environment jsdom
import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { translatorFor } from "../i18n/catalog";
import { LanguageProvider } from "../i18n/react";
import { DaemonSwitchSetting } from "./DaemonSwitchSetting";
import { AGENT_SWITCHES, APPLICATION_SWITCHES, booleanSetting, type BooleanField } from "../configuration/booleanSettings";
import { errorAlerts } from "../components/alerts/errorAlerts";
import { DEFAULT_SETTINGS } from "../store";
import { mountHost } from "../test/mountHost";
import { testDaemon } from "../test/testDaemon";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const t = translatorFor("en");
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

const switches = [
  { key: "resume_sessions_on_start" },
  { key: "auto_close_idle_shell_terminals" },
  { key: "auto_delete_unresumable_archives" },
  { key: "auto_approve_resume_requests" },
  { key: "auto_approve_branch_claims" },
  { key: "auto_approve_extension_changes" },
  { key: "auto_approve_account_switches" },
  { key: "auto_approve_handoffs" },
  { key: "auto_approve_scheduled_task_changes" },
  { key: "ask_questions_as_choices" },
  { key: "keep_sessions_in_own_project" },
  { key: "auto_approve_session_requests" },
  { key: "auto_select_account" },
  { key: "auto_switch_on_usage_limit" },
  { key: "auto_pull_repositories" },
  { key: "auto_start_quota_windows" },
] as const satisfies readonly { key: BooleanField }[];

function mount(field: BooleanField, on = false) {
  const daemon = testDaemon({ state: { settings: { ...DEFAULT_SETTINGS, [field]: on } }, request });
  const container = mountHost(
    <LanguageProvider>
      <DaemonSwitchSetting field={field} />
    </LanguageProvider>,
    { daemon },
  );
  return { container, daemon, toggle: container.querySelector<HTMLInputElement>("input[type=checkbox]")! };
}

describe.each(switches)("$key", ({ key }) => {
  it.each([
    { name: "off while it is on", on: true },
    { name: "on while it is off", on: false },
  ])("shows the daemon's value and turns the switch $name", async ({ on }) => {
    const { toggle } = mount(key, on);
    expect(toggle.checked).toBe(on);
    await act(async () => {
      toggle.click();
    });
    expect(request).toHaveBeenCalledExactlyOnceWith({ type: "update_settings", [key]: !on });
  });

  it("names the switch by its visible label and offers the help tip only where it has one", () => {
    const { container, toggle } = mount(key);
    const { label, help } = booleanSetting(key);
    const visibleLabel = [...container.querySelectorAll("div")].find((element) =>
      element.children.length === 0 && element.textContent === t(label),
    );
    expect(visibleLabel).toBeDefined();
    expect(toggle.getAttribute("aria-label")).toBe(visibleLabel!.textContent);
    expect([...container.querySelectorAll("button")].map((button) => button.getAttribute("aria-label")))
      .toEqual(help ? [t(help.label)] : []);
  });

  it("shows the description for the latest daemon state", () => {
    const { container, daemon } = mount(key);
    const description = container.querySelector("[data-setting-description]")!;
    const { off, on } = booleanSetting(key).description;
    expect(description.textContent).toBe(t(off));
    act(() => daemon.store.setState((state) => ({ settings: { ...state.settings, [key]: true } })));
    expect(description.textContent).toBe(t(on));
  });

  it("reports a failed change to the user", async () => {
    request.mockImplementation(() => Promise.reject(new Error("daemon refused")) as Promise<never>);
    const { toggle } = mount(key);
    await act(async () => {
      toggle.click();
    });
    expect(raiseError).toHaveBeenCalledOnce();
    expect(raiseError.mock.calls[0][0]).toMatchObject({ title: t("settings.saveFailedTitle") });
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
