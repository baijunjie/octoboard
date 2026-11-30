// @vitest-environment jsdom
import { act } from "react";
import { expect, it, onTestFinished, vi } from "vitest";

import type { NotificationCapability, PlatformAdapter } from "../platform";
import type { Event, Settings } from "../protocol";
import { DEFAULT_SETTINGS } from "../store";
import { errorAlerts } from "../components/alerts/errorAlerts";
import { NotificationsSection } from "./NotificationsSection";
import { SettingsFocusContext } from "./useSectionRefocus";
import type { HostFacts } from "../platform/host";
import { BROWSER_HOST, MAC_HOST, WINDOWS_HOST } from "../test/hosts";
import { mountHost } from "../test/mountHost";
import { testDaemon } from "../test/testDaemon";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** Mounts the section over a platform with `notifications`, the daemon's settings starting from `settings`. */
async function mount(notifications: NotificationCapability, host: HostFacts = BROWSER_HOST, settings: Partial<Settings> = {}) {
  const platform: PlatformAdapter = { kind: "tauri", host, notifications };
  const request = vi.fn(async (): Promise<Event> => ({ type: "ack", id: null }));
  const daemon = testDaemon({ state: { settings: { ...DEFAULT_SETTINGS, ...settings } }, request });
  const container = mountHost(<NotificationsSection />, { platform, daemon });
  await act(async () => {});
  const buttons = () => [...container.querySelectorAll("button")].map((button) => button.textContent);
  return { container, buttons, request };
}

const base = {
  ensurePermission: vi.fn(() => Promise.resolve(true)),
  notify: vi.fn(() => Promise.resolve()),
} satisfies NotificationCapability;

it("explains that the system manages the notifications and opens its settings on press, in the macOS app", async () => {
  const openSystemSettings = vi.fn(() => Promise.resolve());
  const { container, buttons } = await mount({ ...base, openSystemSettings }, MAC_HOST);
  expect(container.textContent).toContain("there is no separate in-app switch");
  expect(buttons()).toEqual(["Open System Settings"]);
  await act(async () => {
    container.querySelector("button")!.click();
  });
  expect(openSystemSettings).toHaveBeenCalledTimes(1);
});

it("explains that the system manages the notifications and opens its settings on press, in the Windows app", async () => {
  const openSystemSettings = vi.fn(() => Promise.resolve());
  const { container, buttons } = await mount({ ...base, openSystemSettings }, WINDOWS_HOST);
  expect(container.textContent).toContain("there is no separate in-app switch");
  expect(buttons()).toHaveLength(1);
  await act(async () => {
    container.querySelector("button")!.click();
  });
  expect(openSystemSettings).toHaveBeenCalledTimes(1);
});

it("says only that notifications are allowed where the system keeps no pane for them and the platform asks nothing", async () => {
  const { container, buttons } = await mount({ ...base }, { ...WINDOWS_HOST, notificationSettings: "none" });
  expect(container.textContent).toContain("Allowed.");
  expect(container.textContent).not.toContain("manages these notifications");
  expect(buttons()).toEqual([]);
});

it("offers no link to the system's settings where the capability cannot open them", async () => {
  const { buttons } = await mount({ ...base });
  expect(buttons()).toEqual([]);
});

it("offers no link to the system's settings where the page asks for the permission itself", async () => {
  const { buttons } = await mount({
    ...base,
    openSystemSettings: vi.fn(() => Promise.resolve()),
    permissionPrompt: { status: () => "undecided", request: () => Promise.resolve() },
  });
  expect(buttons()).toEqual(["Enable"]);
});

it("raises an error alert when the system's settings did not open", async () => {
  const cause = "the system did not open the pane";
  const { container } = await mount({ ...base, openSystemSettings: vi.fn(() => Promise.reject(cause)) }, MAC_HOST);
  await act(async () => {
    container.querySelector("button")!.click();
  });
  const [raised] = errorAlerts.getSnapshot();
  expect(raised.title).toBe("Could not open System Settings");
  expect(raised.message).toContain("Open it yourself and choose Notifications.");
  expect(raised.error).toMatchObject({ recovery: "none", cause });
});

it("shows the Sessions group and the Scheduled tasks group, each switch at the daemon's value: a waiting session's and a failed run's on by default", async () => {
  const { container } = await mount({ ...base });
  const groups = [...container.querySelectorAll("section")];
  expect(groups).toHaveLength(2);
  expect(groups[0]!.textContent).toContain("Sessions");
  expect(groups[1]!.textContent).toContain("Scheduled tasks");
  const switches = [...container.querySelectorAll<HTMLInputElement>("section input[type=checkbox]")].map((toggle) => [toggle.getAttribute("aria-label"), toggle.checked]);
  expect(switches).toEqual([
    ["Notify when a session is waiting for you", true],
    ["Notify when a scheduled task run fails", true],
    ["Notify when a script's condition is not met", false],
    ["Notify when a run starts a session", false],
  ]);
});

it.each([
  { label: "Notify when a session is waiting for you", field: "notify_session_waiting", value: false },
  { label: "Notify when a scheduled task run fails", field: "notify_scheduled_task_failed", value: false },
  { label: "Notify when a script's condition is not met", field: "notify_scheduled_task_condition_not_met", value: true },
  { label: "Notify when a run starts a session", field: "notify_scheduled_task_started", value: true },
])("writes the daemon's setting when the switch $label is pressed", async ({ label, field, value }) => {
  const { container, request } = await mount({ ...base });
  await act(async () => {
    container.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!.click();
  });
  expect(request).toHaveBeenCalledExactlyOnceWith({ type: "update_settings", [field]: value });
});

it("shows the switches where the platform has no notifications at all, since the daemon holds them for every window", async () => {
  const daemon = testDaemon({ state: { settings: DEFAULT_SETTINGS } });
  const container = mountHost(<NotificationsSection />, { platform: { kind: "browser", host: BROWSER_HOST }, daemon });
  expect(container.textContent).toContain("Notifications are not available here.");
  expect(container.querySelectorAll("input[type=checkbox]")).toHaveLength(4);
});

/** The section with a stand-in for the settings dialog's selected section entry, which the context hands out. */
function mountWithSectionEntry() {
  const sectionEntry = document.body.appendChild(document.createElement("button"));
  onTestFinished(() => sectionEntry.remove());
  const daemon = testDaemon({ state: { settings: DEFAULT_SETTINGS } });
  const container = mountHost(
    <SettingsFocusContext.Provider value={() => sectionEntry}>
      <NotificationsSection />
    </SettingsFocusContext.Provider>,
    { platform: { kind: "tauri", host: BROWSER_HOST, notifications: { ...base } }, daemon },
  );
  return { container, daemon, sectionEntry, toggle: (label: string) => container.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`) };
}

it("hands focus on a switch to the section entry when the daemon's settings arrive without it, its group staying", async () => {
  const { daemon, sectionEntry, toggle } = mountWithSectionEntry();
  act(() => toggle("Notify when a run starts a session")!.focus());
  await act(async () => daemon.store.setState({ unsentSettings: ["notify_scheduled_task_started"] }));
  expect(toggle("Notify when a run starts a session")).toBeNull();
  expect(toggle("Notify when a scheduled task run fails")).not.toBeNull();
  expect(document.activeElement).toBe(sectionEntry);
});

it("hands focus in a group to the section entry when the daemon's settings arrive without any of its switches", async () => {
  const { container, daemon, sectionEntry, toggle } = mountWithSectionEntry();
  act(() => toggle("Notify when a session is waiting for you")!.focus());
  await act(async () => daemon.store.setState({ unsentSettings: ["notify_session_waiting"] }));
  expect(container.textContent).not.toContain("Sessions");
  expect(document.activeElement).toBe(sectionEntry);
});
