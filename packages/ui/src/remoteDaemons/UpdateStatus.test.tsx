// @vitest-environment jsdom
import { format } from "../i18n/catalog";
import { act } from "react";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";

import { AFTER_FOCUS_MOVE_DELAY_MS, FIRST_WRITE_DELAY_MS } from "../components/announce/StatusAnnouncer";

import { setLanguage } from "../i18n/language";
import { LanguageProvider } from "../i18n/react";
import { fakeTimers } from "../test/clock";
import { labelledName } from "../test/dom";
import { mountHost } from "../test/mountHost";
import { UpdateStatus } from "./UpdateStatus";

beforeEach(() => setLanguage("en"));
afterEach(() => setLanguage("en"));

it("formats the measured percent for the current language and labels the bar with the translated stage", () => {
  setLanguage("de");
  const host = mountHost(<LanguageProvider><UpdateStatus progress={{ phase: "downloading", downloaded: 2, total: 5 }} /></LanguageProvider>);
  const bar = host.querySelector('[role="progressbar"]')!;
  expect(labelledName(bar)).toBe("Der Hintergrunddienst lädt ein Update herunter…");
  expect(bar.getAttribute("aria-valuenow")).toBe("40");
  const shown = Intl.NumberFormat("de", { style: "percent" }).format(0.4);
  expect(bar.getAttribute("aria-valuetext")).toBe(shown);
  expect(bar.textContent).toBe(shown);
});

it.each([undefined, 0])("uses an indeterminate bar when the total is %s", (total) => {
  const host = mountHost(<LanguageProvider><UpdateStatus progress={{ phase: "downloading", downloaded: 128, total }} /></LanguageProvider>);
  const bar = host.querySelector('[role="progressbar"]')!;
  expect(labelledName(bar)).toBe(format("en", "settings.updates.version.remote.downloading"));
  expect(bar.hasAttribute("aria-valuenow")).toBe(false);
  expect(bar.textContent).toBe("");
});

it("shows that the update is waiting for the daemon to restart and announces it when the user returns", () => {
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
  onTestFinished(() => focus.mockRestore());
  fakeTimers();
  const host = mountHost(<LanguageProvider><UpdateStatus progress={{ phase: "restarting" }} /></LanguageProvider>);
  const bar = host.querySelector('[role="progressbar"]')!;
  const status = host.querySelector('[role="status"]')!;

  expect(labelledName(bar)).toBe(format("en", "remoteDaemons.update.progress.restarting"));
  expect(bar.hasAttribute("aria-valuenow")).toBe(false);
  act(() => vi.advanceTimersByTime(FIRST_WRITE_DELAY_MS));
  act(() => vi.advanceTimersByTime(AFTER_FOCUS_MOVE_DELAY_MS));
  expect(status.textContent).toBe("");

  act(() => {
    focus.mockReturnValue(true);
    window.dispatchEvent(new Event("focus"));
  });
  expect(status.textContent).toBe("");
  act(() => vi.advanceTimersByTime(AFTER_FOCUS_MOVE_DELAY_MS));
  expect(status.textContent).toBe(format("en", "remoteDaemons.update.progress.restarting"));
});
