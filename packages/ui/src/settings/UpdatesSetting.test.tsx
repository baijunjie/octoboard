// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";

import { format, messageText } from "../i18n/catalog";
import { isolate } from "../i18n/isolate";
import { press } from "../components/alerts/detailsTestSupport";
import { FIRST_WRITE_DELAY_MS } from "../components/announce/StatusAnnouncer";
import { accessibleName } from "../components/dialog/dialogTestSupport";
import { LanguageProvider } from "../i18n/react";
import type { AvailableUpdate, PlatformAdapter, UpdaterCapability } from "../platform";
import { PlatformProvider } from "../platform/react";
import { UpdaterError } from "../platform/updaterError";
import { PREFERENCE_KEYS } from "../preferences/preferenceKeys";
import { updateChannel } from "../updates/updateChannel";
import type { UpdateStore } from "../updates/updateStore";
import { UpdatesProvider, useUpdates } from "../updates/UpdatesProvider";
import { UpdatesSetting } from "./UpdatesSetting";
import { BROWSER_HOST, MAC_HOST, WINDOWS_HOST } from "../test/hosts";
import { fakeTimers } from "../test/clock";
import { partSelector } from "../primitives";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeEach(() => updateChannel.set("beta"));
afterEach(() => localStorage.clear());

/** Mounts the provider with the setting shown from the start, or, with `opened: false`, without it until `open()`: the
 * update state belongs to the provider and is there before Settings is. */
function mount(platform: PlatformAdapter, { opened = true }: { opened?: boolean } = {}) {
  let store: UpdateStore | undefined;
  const Capture = () => {
    store = useUpdates()?.store;
    return null;
  };
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  onTestFinished(() => {
    act(() => root.unmount());
    container.remove();
  });
  const render = (withSetting: boolean) =>
    act(() =>
      root.render(
        <PlatformProvider value={platform}>
          <LanguageProvider>
            <UpdatesProvider>
              <Capture />
              {withSetting && <UpdatesSetting />}
            </UpdatesProvider>
          </LanguageProvider>
        </PlatformProvider>,
      ),
    );
  render(opened);
  return { container, store: () => store!, open: () => render(true), close: () => render(false) };
}

const FOUND: AvailableUpdate = { version: "0.2.0" };

const updaterOf = (check: UpdaterCapability["check"], install: UpdaterCapability["install"] = async () => {}, version = "0.1.0"): UpdaterCapability => ({
  currentVersion: async () => version,
  check,
  install,
});

const textOf = (element: Element) => (element.textContent ?? "").replace(/[⁦-⁩]/g, "");
const button = (container: HTMLElement, name: string) => Array.from(container.querySelectorAll("button")).find((candidate) => candidate.textContent === name);

/** What the setting's status region says, once it has had its first write delay (`StatusAnnouncer`). Needs
 * `fakeTimers()`, called before the setting mounts. */
async function spoken(container: HTMLElement): Promise<string> {
  await act(async () => vi.advanceTimersByTime(FIRST_WRITE_DELAY_MS));
  return textOf(container.querySelector("[role=status]")!);
}

/** The Version row's description: the sentence, and under it the line this section keeps for the last check or the
 * download's progress. */
const versionDescription = (container: HTMLElement) => container.querySelector<HTMLElement>("[data-settings-search-id='updates.version'] [data-setting-description]")!;
/** The second line under the Version row's sentence. */
const secondLine = (container: HTMLElement) => versionDescription(container).children[1] as HTMLElement | undefined;
const progressBar = (container: HTMLElement) => container.querySelector<HTMLElement>("[role=progressbar]");

const failedMark = (container: HTMLElement) => container.querySelector<HTMLElement>("button[aria-label='Last update check']");

it("shows a check that did not finish as a warning mark before the button, its popover holding the sentences, not as an alert under the row", async () => {
  const check = vi.fn(async () => { throw new Error("offline"); });
  const { container } = mount({ kind: "tauri", host: BROWSER_HOST, updater: updaterOf(check) });
  await act(async () => void button(container, "Check for updates")!.click());
  expect(container.querySelector(partSelector.alert)).toBeNull();
  const mark = failedMark(container)!;
  expect(mark).not.toBeNull();
  // Before the Check for updates button, in the row's control area.
  expect(mark.compareDocumentPosition(button(container, "Check for updates")!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  press(mark);
  const popover = document.querySelector("[data-status-mark-popover]")!;
  expect(textOf(popover)).toContain(messageText("en", "settings.updates.checkFailed.title"));
  expect(textOf(popover)).toContain(messageText("en", "settings.updates.checkFailed.description"));
  expect(textOf(popover)).toContain(format("en", "settings.updates.checkFailed.remedy", { check: messageText("en", "settings.updates.check") }));
  // No retry button of its own (the buttons react-aria adds for dismissing are unnamed).
  expect([...popover.querySelectorAll("button")].filter((b) => b.textContent !== "")).toHaveLength(0);
  // The row's own sentence does not carry the failure.
  expect(textOf(versionDescription(container).children[0]!)).toBe(format("en", "settings.updates.version.idle", { version: "0.1.0" }));
});

it("hands focus to the Check for updates button when the mark that holds it goes as a check starts, and leaves other focus alone", async () => {
  let fail = true;
  let finish: () => void = () => {};
  const check = vi.fn(() => (fail ? Promise.reject(new Error("offline")) : new Promise<undefined>((resolve) => (finish = () => resolve(undefined)))));
  const { container, store } = mount({ kind: "tauri", host: BROWSER_HOST, updater: updaterOf(check) });
  await act(async () => void button(container, "Check for updates")!.click());
  fail = false;
  act(() => failedMark(container)!.focus());
  await act(async () => void store().check("automatic"));
  expect(failedMark(container)).toBeNull();
  expect(document.activeElement).toBe(button(container, "Check for updates"));
  await act(async () => finish());
  // Focus that was elsewhere stays there.
  fail = true;
  await act(async () => store().check("automatic"));
  const outside = document.body.appendChild(document.createElement("button"));
  onTestFinished(() => outside.remove());
  act(() => outside.focus());
  fail = false;
  await act(async () => void store().check("automatic"));
  expect(failedMark(container)).toBeNull();
  expect(document.activeElement).toBe(outside);
  await act(async () => finish());
});

it("leaves a check pressed here to the error alert dialog: the mark appears without being spoken", async () => {
  fakeTimers();
  const { container } = mount({ kind: "tauri", host: BROWSER_HOST, updater: updaterOf(async () => { throw new Error("offline"); }) });
  await act(async () => void button(container, "Check for updates")!.click());
  expect(failedMark(container)).not.toBeNull();
  expect(await spoken(container)).toBe("");
  expect(container.querySelector("[role=alert]")).toBeNull();
});

it("speaks an automatic check that does not finish, though an earlier check was pressed here", async () => {
  fakeTimers();
  let fail = false;
  const { container, store } = mount({ kind: "tauri", host: BROWSER_HOST, updater: updaterOf(async () => { if (fail) throw new Error("offline"); return undefined; }) });
  await act(async () => void button(container, "Check for updates")!.click());
  expect(failedMark(container)).toBeNull();
  fail = true;
  await act(async () => store().check("automatic"));
  expect(failedMark(container)).not.toBeNull();
  expect(await spoken(container)).toBe(messageText("en", "settings.updates.checkFailed.title"));
});

it("has no update rows without the capability", () => {
  const container = mount({ kind: "browser", host: BROWSER_HOST }).container;
  expect(textOf(container)).not.toContain("Update channel");
});

it("checks the chosen channel on request, saying how it ended", async () => {
  const check = vi.fn(async () => undefined);
  const { container } = mount({ kind: "tauri", host: BROWSER_HOST, updater: updaterOf(check) });
  await act(async () => {});
  expect(textOf(container)).toContain(format("en", "settings.updates.version.idle", { version: "0.1.0" }));
  await act(async () => button(container, "Check for updates")!.click());
  expect(check).toHaveBeenCalledExactlyOnceWith("beta");
  expect(textOf(container)).toContain(format("en", "settings.updates.version.upToDate", { version: "0.1.0" }));
});

it("offers the download alongside another check once a newer version is found", async () => {
  const { container } = mount({ kind: "tauri", host: BROWSER_HOST, updater: updaterOf(async () => FOUND) });
  await act(async () => {});
  await act(async () => button(container, "Check for updates")!.click());
  expect(textOf(container)).toContain(format("en", "settings.updates.version.available", { available: "0.2.0", version: "0.1.0" }));
  expect(button(container, "Update")).toBeDefined();
  expect(button(container, "Check for updates")).toBeDefined();
});

it("downloads from Settings, then offers the restart, which asks the window's exit flow", async () => {
  let finish: () => void = () => {};
  const install = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
  const { container, store } = mount({ kind: "tauri", host: BROWSER_HOST, updater: updaterOf(async () => FOUND, install) });
  await act(async () => {});
  await act(async () => button(container, "Check for updates")!.click());
  await act(async () => button(container, "Update")!.click());
  expect(install).toHaveBeenCalledOnce();
  expect(textOf(container)).toContain(format("en", "settings.updates.version.downloading", { available: "0.2.0" }));
  await act(async () => finish());
  expect(textOf(container)).toContain(format("en", "settings.updates.version.installed", { installed: "0.2.0" }));
  const restart = vi.fn();
  store().onRestartRequested(restart);
  await act(async () => button(container, "Restart now")!.click());
  expect(restart).toHaveBeenCalledOnce();
});

it("holds Restart now pending from the press until the window's exit flow has answered", async () => {
  const { container, store } = mount({ kind: "tauri", host: BROWSER_HOST, updater: updaterOf(async () => FOUND, async () => {}) });
  await act(async () => {});
  await act(async () => button(container, "Check for updates")!.click());
  await act(async () => button(container, "Update")!.click());
  let answer: () => void = () => {};
  store().onRestartRequested(() => new Promise<void>((resolve) => (answer = resolve)));
  await act(async () => button(container, "Restart now")!.click());
  expect(button(container, "Restart now")!.getAttribute("aria-busy")).toBe("true");
  await act(async () => answer());
  expect(button(container, "Restart now")!.hasAttribute("aria-busy")).toBe(false);
});

it("keeps the install button enabled while a check runs, so focus on it is not dropped", async () => {
  let settle: (found: AvailableUpdate | undefined) => void = () => {};
  const check = vi.fn<UpdaterCapability["check"]>().mockResolvedValueOnce(FOUND).mockImplementation(() => new Promise((resolve) => (settle = resolve)));
  const { container, store } = mount({ kind: "tauri", host: BROWSER_HOST, updater: updaterOf(check) });
  await act(async () => {});
  await act(async () => store().check("automatic"));
  act(() => void store().check("automatic"));
  const install = button(container, "Update")!;
  expect(install.disabled).toBe(false);
  expect(install.getAttribute("aria-disabled")).toBe("true");
  await act(async () => settle(FOUND));
});

it("speaks the result of a check pressed here", async () => {
  fakeTimers();
  const { container } = mount({ kind: "tauri", host: BROWSER_HOST, updater: updaterOf(async () => FOUND) });
  expect(await spoken(container)).toBe("");
  await act(async () => button(container, "Check for updates")!.click());
  expect(await spoken(container)).toContain(format("en", "settings.updates.version.available", { available: "0.2.0", version: "0.1.0" }));
});

it("says nothing of an update found before Settings opened, until the user acts on it", async () => {
  fakeTimers();
  let finish: () => void = () => {};
  const install = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
  const { container, store, open } = mount({ kind: "tauri", host: BROWSER_HOST, updater: updaterOf(async () => FOUND, install) }, { opened: false });
  await act(async () => {});
  await act(async () => store().check("automatic"));
  open();
  expect(await spoken(container)).toBe("");
  await act(async () => button(container, "Update")!.click());
  expect(await spoken(container)).toContain(format("en", "settings.updates.version.downloading", { available: "0.2.0" }));
  await act(async () => finish());
  expect(await spoken(container)).toContain(format("en", "settings.updates.version.installed", { installed: "0.2.0" }));
});

it("speaks the result of a check that starts while Settings is open, an automatic one included", async () => {
  fakeTimers();
  const { container, store } = mount({ kind: "tauri", host: BROWSER_HOST, updater: updaterOf(async () => undefined) });
  await act(async () => {});
  expect(await spoken(container)).toBe("");
  await act(async () => store().check("automatic"));
  expect(await spoken(container)).toContain(format("en", "settings.updates.version.upToDate", { version: "0.1.0" }));
});

it("keeps the channel the user picks and looks again on the new one", async () => {
  const check = vi.fn(async () => undefined);
  const { container, store } = mount({ kind: "tauri", host: BROWSER_HOST, updater: updaterOf(check) });
  await act(async () => {});
  expect(updateChannel.get()).toBe("beta");
  expect(check).not.toHaveBeenCalled();
  await act(async () => void store().setChannel("stable"));
  expect(localStorage.getItem(PREFERENCE_KEYS.updateChannel)).toBe("stable");
  expect(container.textContent).toContain("Stable");
  expect(check).toHaveBeenCalledExactlyOnceWith("stable");
});

/** The channel the Update channel row shows as chosen. */
const shownChannel = (container: HTMLElement) => container.querySelector("select")?.value;

it.each([
  ["0.1.0-beta.3", "beta"],
  ["0.1.0", "stable"],
])("shows the default channel of build %s while nothing is chosen, without saving it or looking again", async (version, expected) => {
  updateChannel.set(undefined);
  const check = vi.fn(async () => undefined);
  const { container } = mount({ kind: "tauri", host: BROWSER_HOST, updater: updaterOf(check, undefined, version) });
  await act(async () => {});
  expect(shownChannel(container)).toBe(expected);
  expect(localStorage.getItem(PREFERENCE_KEYS.updateChannel)).toBeNull();
  expect(check).not.toHaveBeenCalled();
});

it("looks on a channel picked before the running version is known", async () => {
  updateChannel.set(undefined);
  const check = vi.fn(async () => undefined);
  const { store } = mount({ kind: "tauri", host: BROWSER_HOST, updater: { currentVersion: () => new Promise<string>(() => {}), check, install: async () => {} } });
  await act(async () => {});
  await act(async () => void store().setChannel("beta"));
  expect(check).toHaveBeenCalledExactlyOnceWith("beta");
});

it("checks the running build's default channel while nothing is chosen", async () => {
  updateChannel.set(undefined);
  const check = vi.fn(async () => undefined);
  const { store } = mount({ kind: "tauri", host: BROWSER_HOST, updater: updaterOf(check, undefined, "0.1.0-beta.3") });
  await act(async () => {});
  await act(async () => store().check("manual"));
  expect(check).toHaveBeenCalledExactlyOnceWith("beta");
});

it("keeps Stable chosen on a beta build", async () => {
  updateChannel.set("stable");
  const check = vi.fn(async () => undefined);
  const { container, store } = mount({ kind: "tauri", host: BROWSER_HOST, updater: updaterOf(check, undefined, "0.1.0-beta.3") });
  await act(async () => {});
  expect(shownChannel(container)).toBe("stable");
  await act(async () => store().check("manual"));
  expect(check).toHaveBeenCalledExactlyOnceWith("stable");
});

it("keeps the focused check button after finding an update and lets it find a newer one before installing", async () => {
  let settle: (found: AvailableUpdate) => void = () => {};
  const checkForUpdate = vi.fn<UpdaterCapability["check"]>()
    .mockResolvedValueOnce(FOUND)
    .mockImplementationOnce(() => new Promise((resolve) => (settle = resolve)))
    // The look right before the download finds the same release.
    .mockResolvedValueOnce({ version: "0.3.0" });
  const installUpdate = vi.fn(async () => {});
  const { container } = mount({ kind: "tauri", host: MAC_HOST, updater: updaterOf(checkForUpdate, installUpdate) });
  await act(async () => {});
  const check = button(container, "Check for updates")!;
  act(() => check.focus());
  await act(async () => check.click());
  const install = button(container, "Update")!;
  expect(install).toBeDefined();
  expect(notesLink(container)?.href).toBe(releaseOf(FOUND.version));
  expect(button(container, "Check for updates")).toBe(check);
  expect(document.activeElement).toBe(check);

  act(() => check.click());
  expect(check.getAttribute("aria-busy")).toBe("true");
  expect(install.getAttribute("aria-disabled")).toBe("true");
  act(() => install.click());
  expect(installUpdate).not.toHaveBeenCalled();

  const newer = { version: "0.3.0" };
  await act(async () => settle(newer));
  expect(checkForUpdate).toHaveBeenCalledTimes(2);
  expect(textOf(container)).toContain(format("en", "settings.updates.version.available", { available: "0.3.0", version: "0.1.0" }));
  expect(notesLink(container)?.href).toBe(releaseOf(newer.version));
  expect(document.activeElement).toBe(check);
  expect(check.hasAttribute("aria-busy")).toBe(false);
  expect(install.hasAttribute("aria-disabled")).toBe(false);

  await act(async () => install.click());
  expect(installUpdate).toHaveBeenCalledOnce();
  expect(textOf(container)).toContain(format("en", "settings.updates.version.installed", { installed: "0.3.0" }));
  expect(button(container, "Check for updates")).toBeUndefined();
  expect(document.activeElement).toBe(button(container, "Restart now"));
});

it("speaks an install that finishes while Settings is open, though the notice started it before", async () => {
  fakeTimers();
  let finish: () => void = () => {};
  const install = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
  const { container, store, open } = mount({ kind: "tauri", host: BROWSER_HOST, updater: updaterOf(async () => FOUND, install) }, { opened: false });
  await act(async () => {});
  await act(async () => store().check("automatic"));
  act(() => void store().install());
  // Let the look right before the download end, so what it sets is not taken for a change made while Settings is open.
  await act(async () => {});
  open();
  expect(await spoken(container)).toBe("");
  await act(async () => finish());
  expect(await spoken(container)).toContain(format("en", "settings.updates.version.installed", { installed: "0.2.0" }));
});

it("speaks the result of a check that was already running when Settings opened", async () => {
  fakeTimers();
  let settle: (found: AvailableUpdate | undefined) => void = () => {};
  const { container, store, open } = mount({ kind: "tauri", host: BROWSER_HOST, updater: updaterOf(() => new Promise((resolve) => (settle = resolve))) }, { opened: false });
  await act(async () => {});
  act(() => void store().check("automatic"));
  open();
  await act(async () => settle(undefined));
  expect(await spoken(container)).toContain(format("en", "settings.updates.version.upToDate", { version: "0.1.0" }));
});

const notesLink = (container: HTMLElement) =>
  Array.from(container.querySelectorAll<HTMLAnchorElement>("a[data-external-link]")).find((candidate) => candidate.textContent === "What is new");
const releaseOf = (version: string) => `https://github.com/baijunjie/octoboard/releases/tag/desktop-v${version}`;

it("links What is new to the GitHub release of the version the row is about, before the warning mark and the button", async () => {
  let finish: () => void = () => {};
  const check = vi.fn<UpdaterCapability["check"]>().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(FOUND);
  const { container } = mount({ kind: "tauri", host: BROWSER_HOST, updater: updaterOf(check, () => new Promise<void>((resolve) => (finish = resolve))) });
  await act(async () => {});
  expect(notesLink(container)!.href).toBe(releaseOf("0.1.0"));
  await act(async () => button(container, "Check for updates")!.click());
  const mark = failedMark(container)!;
  expect(notesLink(container)!.compareDocumentPosition(mark) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(mark.compareDocumentPosition(button(container, "Check for updates")!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  await act(async () => button(container, "Check for updates")!.click());
  expect(notesLink(container)!.href).toBe(releaseOf("0.2.0"));
  await act(async () => button(container, "Update")!.click());
  expect(notesLink(container)!.href).toBe(releaseOf("0.2.0"));
  await act(async () => finish());
  expect(textOf(container)).toContain(format("en", "settings.updates.version.installed", { installed: "0.2.0" }));
  expect(notesLink(container)!.href).toBe(releaseOf("0.2.0"));
});

it("leaves What is new out while the running version is not known", async () => {
  const { container } = mount({ kind: "tauri", host: BROWSER_HOST, updater: { ...updaterOf(async () => undefined), currentVersion: () => new Promise<string>(() => {}) } });
  await act(async () => {});
  expect(notesLink(container)).toBeUndefined();
});

it("leaves What is new out for an installed update whose version is not known, rather than pointing at the running one", async () => {
  const { container } = mount({ kind: "tauri", host: BROWSER_HOST, updater: updaterOf(async () => { throw new UpdaterError("installed"); }) });
  await act(async () => {});
  await act(async () => button(container, "Check for updates")!.click());
  expect(textOf(container)).toContain(messageText("en", "settings.updates.version.installedUnknown"));
  expect(notesLink(container)).toBeUndefined();
});

it("moves focus held on What is new to the row's action when an installed update of no known version takes the link away", async () => {
  const { container, store } = mount({ kind: "tauri", host: BROWSER_HOST, updater: updaterOf(async () => { throw new UpdaterError("installed"); }) });
  await act(async () => {});
  act(() => notesLink(container)!.focus());
  await act(async () => void store().check("automatic"));
  expect(notesLink(container)).toBeUndefined();
  expect(document.activeElement).toBe(button(container, "Restart now"));
});

it("leaves focus to the dialog when the whole row goes while What is new holds it", async () => {
  const { container, close } = mount({ kind: "tauri", host: BROWSER_HOST, updater: updaterOf(async () => undefined) });
  await act(async () => {});
  act(() => notesLink(container)!.focus());
  const check = button(container, "Check for updates")!;
  const focus = vi.spyOn(check, "focus");
  await act(async () => close());
  expect(focus).not.toHaveBeenCalled();
});

it.each([
  ["installer", WINDOWS_HOST, "Version 0.2.0 is downloaded. It is installed when the app quits or restarts.", "An update is downloaded. It is installed when the app quits or restarts."],
  ["in-place", MAC_HOST, format("en", "settings.updates.version.installed", { installed: "0.2.0" }), "An update is installed. It takes effect after the app restarts."],
])("words a finished download as the %s updater leaves it, with and without a known version", async (_updater, host, known, unknown) => {
  const found = mount({ kind: "tauri", host, updater: updaterOf(async () => FOUND) });
  await act(async () => {});
  await act(async () => button(found.container, "Check for updates")!.click());
  await act(async () => button(found.container, "Update")!.click());
  expect(textOf(found.container)).toContain(known);
  const blind = mount({ kind: "tauri", host, updater: updaterOf(async () => { throw new UpdaterError("installed"); }) });
  await act(async () => {});
  await act(async () => button(blind.container, "Check for updates")!.click());
  expect(textOf(blind.container)).toContain(unknown);
});

it("keeps a second line under the Version row's sentence before any check has ended, empty, so the row does not grow when one does", async () => {
  fakeTimers();
  const { container } = mount({ kind: "tauri", host: BROWSER_HOST, updater: updaterOf(async () => undefined) });
  await act(async () => {});
  expect(versionDescription(container).children).toHaveLength(2);
  expect(textOf(versionDescription(container).children[0]!)).toBe(format("en", "settings.updates.version.idle", { version: "0.1.0" }));
  expect(textOf(secondLine(container)!)).toBe("");
  await act(async () => button(container, "Check for updates")!.click());
  expect(versionDescription(container).children).toHaveLength(2);
  expect(textOf(secondLine(container)!)).toBe(messageText("en", "settings.updates.lastCheckNow"));
});

it("keeps the time of the last check on the second line while the next check runs", async () => {
  fakeTimers();
  let settle: (found: AvailableUpdate | undefined) => void = () => {};
  const check = vi.fn<UpdaterCapability["check"]>().mockResolvedValueOnce(undefined).mockImplementation(() => new Promise((resolve) => (settle = resolve)));
  const { container, store } = mount({ kind: "tauri", host: BROWSER_HOST, updater: updaterOf(check) });
  await act(async () => {});
  await act(async () => store().check("automatic"));
  expect(textOf(secondLine(container)!)).toBe(messageText("en", "settings.updates.lastCheckNow"));
  act(() => void store().check("automatic"));
  expect(store().getState().phase).toBe("checking");
  expect(versionDescription(container).children).toHaveLength(2);
  expect(textOf(secondLine(container)!)).toBe(messageText("en", "settings.updates.lastCheckNow"));
  await act(async () => settle(undefined));
  expect(textOf(secondLine(container)!)).toBe(messageText("en", "settings.updates.lastCheckNow"));
});

it("keeps the time of the last check on the second line after a check that did not finish, beside the warning mark", async () => {
  fakeTimers();
  const { container } = mount({ kind: "tauri", host: BROWSER_HOST, updater: updaterOf(async () => { throw new Error("offline"); }) });
  await act(async () => {});
  await act(async () => button(container, "Check for updates")!.click());
  expect(failedMark(container)).not.toBeNull();
  expect(versionDescription(container).children).toHaveLength(2);
  expect(textOf(secondLine(container)!)).toBe(messageText("en", "settings.updates.lastCheckNow"));
});

it("shows a download's progress bar in place of the last check's line, named by the row's sentence, with its percentage", async () => {
  fakeTimers();
  let progress: (value: { downloaded: number; total?: number }) => void = () => {};
  const install = vi.fn((onProgress: typeof progress) => new Promise<void>(() => { progress = onProgress; }));
  const { container } = mount({ kind: "tauri", host: BROWSER_HOST, updater: updaterOf(async () => FOUND, install) });
  await act(async () => {});
  await act(async () => button(container, "Check for updates")!.click());
  expect(textOf(secondLine(container)!)).toBe(messageText("en", "settings.updates.lastCheckNow"));
  await act(async () => button(container, "Update")!.click());
  act(() => progress({ downloaded: 25, total: 100 }));
  const bar = progressBar(container)!;
  expect(bar).not.toBeNull();
  expect(accessibleName(bar)).toBe(format("en", "settings.updates.version.downloading", { available: isolate("0.2.0") }));
  // The sentence stays the description's first line, as in every phase, and the bar is its second.
  expect(textOf(versionDescription(container).children[0]!)).toBe(format("en", "settings.updates.version.downloading", { available: "0.2.0" }));
  expect(versionDescription(container).children[1]!.contains(bar)).toBe(true);
  expect(bar.getAttribute("aria-valuenow")).toBe("25");
  expect(bar.getAttribute("aria-valuetext")).toBe("25%");
  expect(textOf(versionDescription(container))).toContain("25%");
  expect(textOf(versionDescription(container))).not.toContain(messageText("en", "settings.updates.lastCheckNow"));
  act(() => progress({ downloaded: 150, total: 100 }));
  expect(progressBar(container)!.getAttribute("aria-valuetext")).toBe("100%");
});

it("shows an indeterminate progress bar without a percentage while the download's size is not known", async () => {
  fakeTimers();
  const { container } = mount({ kind: "tauri", host: BROWSER_HOST, updater: updaterOf(async () => FOUND, () => new Promise<void>(() => {})) });
  await act(async () => {});
  await act(async () => button(container, "Check for updates")!.click());
  await act(async () => button(container, "Update")!.click());
  const bar = progressBar(container)!;
  expect(bar).not.toBeNull();
  expect(accessibleName(bar)).toBe(format("en", "settings.updates.version.downloading", { available: isolate("0.2.0") }));
  expect(bar.hasAttribute("aria-valuenow")).toBe(false);
  expect(textOf(versionDescription(container))).not.toContain("%");
  expect(textOf(versionDescription(container))).not.toContain(messageText("en", "settings.updates.lastCheckNow"));
});

it("takes the progress bar away when the download ends, and puts the last check's line back", async () => {
  fakeTimers();
  let finish: () => void = () => {};
  const { container } = mount({ kind: "tauri", host: BROWSER_HOST, updater: updaterOf(async () => FOUND, () => new Promise<void>((resolve) => (finish = resolve))) });
  await act(async () => {});
  await act(async () => button(container, "Check for updates")!.click());
  await act(async () => button(container, "Update")!.click());
  expect(progressBar(container)).not.toBeNull();
  await act(async () => finish());
  expect(progressBar(container)).toBeNull();
  expect(textOf(versionDescription(container).children[0]!)).toBe(format("en", "settings.updates.version.installed", { installed: "0.2.0" }));
  expect(textOf(secondLine(container)!)).toBe(messageText("en", "settings.updates.lastCheckNow"));
});

it("shows no progress bar outside a download", async () => {
  const { container } = mount({ kind: "tauri", host: BROWSER_HOST, updater: updaterOf(async () => FOUND) });
  await act(async () => {});
  expect(progressBar(container)).toBeNull();
  await act(async () => button(container, "Check for updates")!.click());
  expect(progressBar(container)).toBeNull();
});
