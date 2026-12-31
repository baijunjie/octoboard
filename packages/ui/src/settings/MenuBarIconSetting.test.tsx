// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { messageText } from "../i18n/catalog";

import { LanguageProvider } from "../i18n/react";
import { runInBackground } from "../lifecycle/runInBackground";
import { showMenuBarIcon } from "../lifecycle/showMenuBarIcon";
import { connectShellSettings } from "../lifecycle/shellSettings";
import type { PlatformAdapter, StatusItemCapability } from "../platform";
import { PREFERENCE_KEYS } from "../preferences/preferenceKeys";
import { BROWSER_HOST } from "../test/hosts";
import { mountHost } from "../test/mountHost";
import { GeneralSection } from "./GeneralSection";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The rows beside it read the daemon's settings, which this test has no use for.
vi.mock("./DaemonSwitchSetting", () => ({ DaemonSwitchSetting: () => null }));

function statusItem(setVisible: StatusItemCapability["setVisible"]): StatusItemCapability {
  return { setMenu: async () => {}, setVisible, onSessionChosen: () => () => {}, onOpened: () => () => {} };
}

function mount(platform: PlatformAdapter) {
  return mountHost(
    <LanguageProvider>
      <GeneralSection />
    </LanguageProvider>,
    { platform },
  );
}

beforeEach(() => {
  // The preferences are module-wide singletons that outlive a test, so put the in-memory values back to their defaults.
  showMenuBarIcon.set(true);
  runInBackground.set(false);
  localStorage.clear();
});

afterEach(() => {
  connectShellSettings({});
  localStorage.clear();
});

it("has no row without the capability", () => {
  const container = mount({ kind: "browser", host: BROWSER_HOST });
  expect(container.querySelector('[data-settings-search-id="menu-bar-icon"]')).toBeNull();
});

it("pushes the choice to the shell when the switch is toggled", async () => {
  const setVisible = vi.fn(() => Promise.resolve());
  connectShellSettings({ showMenuBarIcon: setVisible });
  const container = mount({ kind: "tauri", host: BROWSER_HOST, statusItem: statusItem(setVisible) });
  await act(async () => {});
  const toggle = container.querySelector<HTMLInputElement>('[data-settings-search-id="menu-bar-icon"] input[type=checkbox]')!;
  expect(toggle.checked).toBe(true);
  expect(setVisible).not.toHaveBeenCalled();
  await act(async () => {
    toggle.click();
  });
  expect(toggle.checked).toBe(false);
  expect(setVisible).toHaveBeenCalledExactlyOnceWith(false);
  // The shell keeps the choice, so nothing is stored by the page.
  expect(localStorage.getItem(PREFERENCE_KEYS.showMenuBarIcon)).toBeNull();
});

it("says how the window comes back only while the icon is hidden and the app keeps running in the background", async () => {
  const container = mount({ kind: "tauri", host: BROWSER_HOST, statusItem: statusItem(async () => {}) });
  const hint = messageText("en", "settings.menuBarIcon.description.offInBackground");
  await act(async () => {
    showMenuBarIcon.set(false);
  });
  expect(container.textContent).not.toContain(hint);
  await act(async () => {
    runInBackground.set(true);
  });
  expect(container.textContent).toContain(hint);
  await act(async () => {
    showMenuBarIcon.set(true);
  });
  expect(container.textContent).not.toContain(hint);
});
