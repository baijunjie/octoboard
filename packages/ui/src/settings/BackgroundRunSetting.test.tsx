// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { format } from "../i18n/catalog";
import { LanguageProvider } from "../i18n/react";
import { runInBackground } from "../lifecycle/runInBackground";
import { showMenuBarIcon } from "../lifecycle/showMenuBarIcon";
import { connectShellSettings } from "../lifecycle/shellSettings";
import type { PlatformAdapter } from "../platform";
import { mountHost } from "../test/mountHost";
import { PREFERENCE_KEYS } from "../preferences/preferenceKeys";
import { GeneralSection } from "./GeneralSection";
import { BROWSER_HOST } from "../test/hosts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The rows beside it read the daemon's settings, which this test has no use for.
vi.mock("./DaemonSwitchSetting", () => ({ DaemonSwitchSetting: () => null }));

function mount(platform: PlatformAdapter) {
  return mountHost(
    <LanguageProvider>
      <GeneralSection />
    </LanguageProvider>,
    { platform },
  );
}

beforeEach(() => {
  // The preference is a module-wide singleton that outlives a test, so put the in-memory value back
  // to the default; clearing storage alone would leave it as the last test set it.
  runInBackground.set(false);
  localStorage.clear();
});

// Leave nothing behind for a later file, should vitest ever run files without isolation: a
// module-level read there would pick up what the last test stored.
afterEach(() => {
  connectShellSettings({});
  localStorage.clear();
});

it("has no row without the capability", () => {
  const container = mount({ kind: "browser", host: BROWSER_HOST });
  // The row beside it, the message composer, shows on every platform, so only this setting's own row is looked for.
  expect(container.querySelector('input[aria-label="Keep running in the background when the window is closed"]')).toBeNull();
  expect(container.querySelector('[data-settings-search-id="run-in-background"]')).toBeNull();
});

it("pushes the choice to the shell when the switch is toggled", async () => {
  const set = vi.fn(() => Promise.resolve());
  connectShellSettings({ runInBackground: set });
  const container = mount({ kind: "tauri", host: BROWSER_HOST, backgroundRun: { set } });
  await act(async () => {});
  const toggle = container.querySelector<HTMLInputElement>('input[aria-label="Keep running in the background when the window is closed"]')!;
  expect(toggle.checked).toBe(false);
  expect(set).not.toHaveBeenCalled();
  await act(async () => {
    toggle.click();
  });
  expect(toggle.checked).toBe(true);
  expect(set).toHaveBeenCalledExactlyOnceWith(true);
  // The shell keeps the choice, so nothing is stored by the page.
  expect(localStorage.getItem(PREFERENCE_KEYS.runInBackground)).toBeNull();
});

it("names the menu bar icon as the way back only while it is shown", async () => {
  const container = mount({ kind: "tauri", host: BROWSER_HOST, backgroundRun: { set: async () => {} }, statusItem: { setMenu: async () => {}, setVisible: async () => {}, onSessionChosen: () => () => {}, onOpened: () => () => {} } });
  await act(async () => {
    showMenuBarIcon.set(true);
  });
  expect(container.textContent).toContain(format("en", "settings.background.description.off"));
  await act(async () => {
    showMenuBarIcon.set(false);
  });
  expect(container.textContent).not.toContain(format("en", "settings.background.description.off"));
  expect(container.textContent).toContain(format("en", "settings.background.description.offIconHidden"));
  showMenuBarIcon.set(true);
});
