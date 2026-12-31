// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { act, type ComponentProps } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { appConfig } from "../appConfig";
import { MODAL_CLOSE_SETTLE_MS } from "../components/focus/modalFocus";
import { press, tap } from "../components/hint/tooltipTestSupport";
import { CodedError } from "../errors/codedError";
import { looseRequestSender, type RequestHandler } from "../requests";
import { ErrorAlerts } from "../shell/ErrorAlerts";
import { SettingsFocusContext } from "./useSectionRefocus";
import { errorAlerts } from "../components/alerts/errorAlerts";
import { createFixtureDaemon } from "../fixtures/fixtureDaemon";
import examples from "../../../../contracts/direct/v1/management.json";
import { MACOS_MACHINE, remoteAccessOf } from "../fixtures/builders";
import { fakeTimers } from "../test/clock";
import { AFTER_FOCUS_MOVE_DELAY_MS } from "../components/announce/StatusAnnouncer";
import { acknowledgeAllAlerts } from "../test/alertQueue";
import { messageText, translatorFor } from "../i18n/catalog";
import { LanguageProvider } from "../i18n/react";
import { partSelector } from "../primitives";
import type { PlatformAdapter } from "../platform";
import type { AccessVia, DirectDevice, Event, HostInfo, RemoteAccess } from "../protocol";
import { BROWSER_HOST, MAC_HOST, WINDOWS_HOST } from "../test/hosts";
import { daemonError } from "../test/daemonError";
import { click, withoutIsolates } from "../test/dom";
import { mountHost } from "../test/mountHost";
import { testDaemon } from "../test/testDaemon";
import { hasBrowserPort } from "./accessState";
import { remoteAccessOffered } from "./remoteAccessOffered";
import { OFFICIAL_ORIGIN } from "./directManager";
import { DirectPairingNotice } from "./DirectPairingNotice";
import { applyDaemonEvent } from "../store";
import { RemoteAccessSection } from "./RemoteAccessSection";
import { SettingsSearchProvider } from "./settingsSearchFilter";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** Acknowledges what is sent, and gives the connection details asked for the host's own line. */
const acknowledge = async (body: unknown): Promise<Event> => {
  const asked = body as { type: string; host?: string };
  return asked.type === "connection_details" ? { type: "connection_details", id: null, connection: { text: `octoboard+ssh://me@${asked.host}:22`, qr: ["1"] } } : { type: "ack", id: null };
};
const request = vi.fn(acknowledge);
const loginStatus = vi.fn(async (): Promise<boolean | undefined> => false);
const openLoginSettings = vi.fn(async () => {});
const openLink = vi.fn(async (_url: string) => {});
beforeEach(() => {
  acknowledgeAllAlerts();
  request.mockReset().mockImplementation(acknowledge);
  loginStatus.mockReset().mockResolvedValue(false);
  openLoginSettings.mockClear();
  openLink.mockClear();
  target.mockReset().mockResolvedValue({ host: "10.1.2.3", port: 22 });
});

/** Makes the page an ordinary one again. */
function leaveRemoteWindow() {
  vi.unstubAllGlobals();
  window.history.replaceState({}, "", "/");
}
afterEach(leaveRemoteWindow);

/** Makes the page a remote device's window, as the desktop shell opens one (`windowKind`). */
function inRemoteWindow() {
  vi.stubGlobal("__TAURI_INTERNALS__", {});
  window.history.replaceState({}, "", "/?remote=server&daemon=me%40server");
}

const DESKTOP: PlatformAdapter = {
  kind: "tauri",
  host: MAC_HOST,
  remoteLogin: { status: () => loginStatus(), openSystemSettings: () => openLoginSettings() },
  links: { open: openLink },
};
const target = vi.fn(async () => ({ host: "10.1.2.3", port: 22 }));
/** A remote daemon's window: no Remote Login, the SSH connection its daemon is reached over. */
const REMOTE: PlatformAdapter = {
  kind: "tauri",
  host: MAC_HOST,
  links: { open: openLink },
  remoteConnection: { retryNow: async () => {}, onUp: () => () => {}, target: () => target() },
};
const BROWSER: PlatformAdapter = { kind: "browser", host: BROWSER_HOST };
const WINDOWS: PlatformAdapter = { ...DESKTOP, host: WINDOWS_HOST };

const SERVING = remoteAccessOf({
  allowed: true,
  state: "serving",
  address: "http://127.0.0.1:3369/?key=abc",
  forward_command: "ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:3369:/Users/me/.octoboard/browser.sock me@<server>",
});

const DETAILS = "octoboard+ssh://me@my-mac.local:22?fingerprint=SHA256%3Aabc&octoboardd=%2FApplications%2FOctoboard.app&name=my-mac";
const WITH_DETAILS = { ...SERVING, connection: { text: DETAILS, qr: ["1010", "0101", "1010", "0101"] } };

/** Browser access alone, where the daemon serves the browser at a loopback port of its own (Windows, macOS). */
const BROWSER_SERVING = remoteAccessOf({
  browser_allowed: true,
  browser_state: "serving",
  browser_port: 3369,
  address: "http://127.0.0.1:3369/?key=abc",
  forward_command: "ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:3369:127.0.0.1:3369 me@<server>",
});
const BROWSER_OFF = remoteAccessOf({ browser_port: 3369 });
/** Remote access serving the socket (macOS) and the browser port taken by another program. */
const PORT_TAKEN = remoteAccessOf({
  allowed: true,
  state: "serving",
  address: "http://127.0.0.1:3369/?key=abc",
  forward_command: "ssh -N -L 127.0.0.1:3369:/Users/me/.octoboard/browser.sock me@<server>",
  browser_allowed: true,
  browser_state: "failed",
  browser_port: 3369,
  browser_failure: { reason: "port_in_use", detail: "listening on 127.0.0.1:3369: address in use" },
});

async function mount(
  remoteAccess: RemoteAccess & { direct?: boolean },
  platform: PlatformAdapter = DESKTOP,
  matches?: ComponentProps<typeof SettingsSearchProvider>["matches"],
  initialTab?: "direct" | "ssh",
  directHost?: HostInfo,
) {
  if (platform.remoteConnection) inRemoteWindow();
  else leaveRemoteWindow();
  const daemon = "direct" in remoteAccess ? createFixtureDaemon({
    state: { connectionState: "open", remoteAccess, host: {
      ...MACOS_MACHINE.host,
      ...(platform === DESKTOP ? { access_via: "local" as const } : {}),
      direct_access: true,
      ...directHost,
    } },
    direct: { enabled: !!remoteAccess.direct, devices: [], client: { ...examples.pending.result.client, code: "000123" } },
    ...(directHost?.external_mcp && { externalMcp: { enabled: false, configuredPort: null, tokens: [] } }),
  }) : testDaemon({ request, state: { connectionState: "open", remoteAccess, ...(directHost && { host: directHost }) } });
  let container!: HTMLElement;
  await act(async () => {
    container = mountHost(<LanguageProvider><SettingsSearchProvider matches={matches}><RemoteAccessSection initialTab={initialTab} /></SettingsSearchProvider></LanguageProvider>, { platform, daemon });
  });
  return { container, daemon };
}

const tabNamed = (container: HTMLElement, name: string) =>
  Array.from(container.querySelectorAll<HTMLElement>('[role="tab"]')).find((tab) => tab.textContent?.trim() === name)!;
const switchIn = (container: HTMLElement, searchId: string) => container.querySelector<HTMLInputElement>(`[data-settings-search-id='${searchId}'] input[type=checkbox]`)!;
const switchOf = (container: HTMLElement) => switchIn(container, "remote-access.allow");
const browserSwitch = (container: HTMLElement) => switchIn(container, "remote-access.browser-allow");
const dialog = () => document.body.querySelector("[role=alertdialog]");
const permissionCopy = translatorFor("en");
const permissionParagraphs = (confirmation: Element) =>
  [...confirmation.querySelectorAll(`:is(${partSelector.dialogBody}) p`)].map((paragraph) => paragraph.textContent);
const buttonNamed = (root: ParentNode, name: string) =>
  Array.from(root.querySelectorAll<HTMLButtonElement>("button")).find((button) => button.textContent?.trim() === name);
const rowsOf = (container: HTMLElement) =>
  Array.from(container.querySelectorAll("[data-settings-search-id]")).map((row) => row.getAttribute("data-settings-search-id"));
const textField = () => document.body.querySelector<HTMLInputElement>("[role=dialog] input")!;
const chipsOf = (root: ParentNode) => [...root.querySelectorAll("[data-inline-reference]")].map((chip) => chip.textContent);
const tabLabels = (container: HTMLElement) => [...container.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent?.trim());
const sectionIntro = (container: HTMLElement) => {
  const tabs = container.querySelector('[role="tablist"]')!;
  return [...container.querySelectorAll("p")].filter((paragraph) =>
    tabs.compareDocumentPosition(paragraph) & Node.DOCUMENT_POSITION_PRECEDING).map((paragraph) => paragraph.textContent);
};
const groupsOf = (container: HTMLElement) =>
  [...container.querySelectorAll<HTMLElement>("[data-settings-search-group]")].map((group) => [group.dataset.settingsSearchGroup, [...group.querySelectorAll("[data-settings-search-id]")].map((row) => row.getAttribute("data-settings-search-id"))]);

async function typeInto(input: HTMLInputElement, value: string) {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

/** What the first alert raised says, its title and its words together. */
const alertWords = () => {
  const [alert] = errorAlerts.getSnapshot();
  return alert ? `${alert.title} ${(alert.error as Error).message}` : "";
};

it("is offered in a local desktop window when an older daemon offers remote access", () => {
  expect(remoteAccessOffered(DESKTOP, remoteAccessOf())).toBe(true);
  expect(remoteAccessOffered(DESKTOP, null)).toBe(false);
  expect(remoteAccessOffered(BROWSER, remoteAccessOf())).toBe(false);
});

it("tells a daemon that serves the browser at a port of its own from one that does not", () => {
  expect(hasBrowserPort(BROWSER_OFF)).toBe(true);
  expect(hasBrowserPort(remoteAccessOf())).toBe(false);
  expect(hasBrowserPort(null)).toBe(false);
});

it("is offered for older daemons in a desktop remote window without the local Remote Login capability", () => {
  expect(remoteAccessOffered(REMOTE, remoteAccessOf())).toBe(false);
  expect(remoteAccessOffered({ ...DESKTOP, remoteLogin: undefined }, remoteAccessOf())).toBe(false);
  inRemoteWindow();
  expect(remoteAccessOffered(REMOTE, remoteAccessOf())).toBe(true);
  expect(remoteAccessOffered(REMOTE, null)).toBe(false);
});

it("asks before turning remote access on, and sends nothing when the confirmation is cancelled", async () => {
  const { container } = await mount(remoteAccessOf());
  await act(async () => switchOf(container).click());
  expect(request).not.toHaveBeenCalled();
  const confirmation = dialog()!;
  expect(permissionParagraphs(confirmation).slice(0, 2)).toEqual([
    permissionCopy("settings.remoteAccess.confirm.access"),
    permissionCopy("settings.remoteAccess.confirm.keyApp"),
  ]);
  expect(buttonNamed(confirmation, permissionCopy("settings.remoteAccess.confirm.confirm"))).toBeDefined();
  expect(confirmation.textContent).toContain(messageText("en", "settings.remoteAccess.confirm.access"));
  expect(confirmation.textContent).toContain("The key lasts until you rotate it");
  expect(dialog()?.textContent).not.toMatch(/browser|bookmarks/i);
  expect(dialog()?.textContent).toContain("SSH login");
  await act(async () => buttonNamed(dialog()!, "Cancel")!.click());
  expect(request).not.toHaveBeenCalled();
});

it("warns in the confirmation that SSH reachable from outside the local network should take keys only", async () => {
  const { container } = await mount(remoteAccessOf());
  await act(async () => switchOf(container).click());
  expect(dialog()?.textContent).toContain(messageText("en", "settings.remoteAccess.confirm.password"));
  expect(dialog()?.querySelector("a")).toBeNull();
});

it("links the guides for connecting from another network and for turning off password sign-in beside the connection details", async () => {
  const { container } = await mount(WITH_DETAILS);
  const hrefOf = (name: string) => [...container.querySelectorAll("a")].find((anchor) => anchor.textContent?.includes(name))?.getAttribute("href");
  expect(hrefOf("Connecting from another network")).toBe("https://octoboard.dev/docs/remote-connections/#from-another-network");
  expect(hrefOf("How to turn off password sign-in")).toBe("https://octoboard.dev/docs/remote-connections/#turn-off-password-sign-in");
  expect(container.textContent).toContain(messageText("en", "settings.remoteAccess.password.description"));
});

it("leaves the browser port out of the confirmation, where the daemon has one too", async () => {
  for (const platform of [WINDOWS, DESKTOP]) {
    const { container } = await mount(BROWSER_OFF, platform);
    await act(async () => switchOf(container).click());
    expect(dialog()?.textContent).toContain("SSH login");
    expect(dialog()?.textContent).not.toContain("browser port");
    await act(async () => buttonNamed(dialog()!, "Cancel")!.click());
    container.remove();
  }
});

it("turns remote access on once confirmed", async () => {
  const { container } = await mount(remoteAccessOf());
  await act(async () => switchOf(container).click());
  await act(async () => buttonNamed(dialog()!, "Allow")!.click());
  expect(request).toHaveBeenCalledWith({ type: "set_remote_access", allowed: true });
});

it("turns remote access off without asking", async () => {
  const { container } = await mount(SERVING);
  await act(async () => switchOf(container).click());
  expect(dialog()).toBeNull();
  expect(request).toHaveBeenCalledWith({ type: "set_remote_access", allowed: false });
});

it("puts the SSH server first, then the switch, then the connection details and Rotate key while remote access serves", async () => {
  const { container } = await mount(WITH_DETAILS);
  expect(container.querySelector('[role="tab"]')).toBeNull();
  expect(rowsOf(container)).toEqual(["remote-access.remote-login", "remote-access.password", "remote-access.allow", "remote-access.connection", "remote-access.rotate"]);
});

it("leads with a sentence about another device's app that does not mention the browser", async () => {
  const { container } = await mount(WITH_DETAILS);
  const lead = [...container.querySelectorAll("p")].find((paragraph) => paragraph.textContent?.startsWith("Use this computer’s app"))!;
  expect(lead.textContent).toContain(messageText("en", "settings.remoteAccess.leadApp"));
  expect(lead.textContent).not.toMatch(/browser/i);
});

it("holds nothing about the browser's own groups, rows or steps where the daemon has no browser port", async () => {
  const { container } = await mount(WITH_DETAILS);
  expect(groupsOf(container).map(([key]) => key)).toEqual(["settings.remoteAccess.group.login", "settings.remoteAccess.group.app", "settings.remoteAccess.group.sshKey"]);
  expect(container.textContent).not.toContain("Step 1");
  expect(container.textContent).not.toContain("Browser port");
  expect(container.textContent).not.toContain("Allow browser access");
  expect(container.textContent).not.toContain("Browser access is off");
});

it("shows the connection details as text and a QR code", async () => {
  const { container } = await mount(WITH_DETAILS);
  expect(container.textContent).toContain("Connection details");
  expect(container.textContent).toContain("Add remote device");
  expect(container.textContent).toContain(DETAILS);
  const qr = container.querySelector("svg[role=img]")!;
  expect(qr.getAttribute("aria-label")).toBe("QR code of the connection details");
  expect(qr.querySelectorAll("path")).toHaveLength(1);
});

it("shows the connection details as the single line another device pastes, with no key in it", async () => {
  const { container } = await mount(WITH_DETAILS);
  const shown = [...container.querySelectorAll("pre")].map((pre) => pre.textContent);
  expect(shown).toContain(DETAILS);
  expect(DETAILS).not.toContain("key=");
  expect(DETAILS).not.toMatch(/\s/);
});

it("shows no connection details when the daemon gives none, or while off", async () => {
  expect((await mount(SERVING)).container.querySelector("svg[role=img]")).toBeNull();
  const off = await mount(remoteAccessOf());
  expect(off.container.textContent).not.toContain("Connection details");
  expect(off.container.querySelector("svg[role=img]")).toBeNull();
  expect(rowsOf(off.container)).toEqual(["remote-access.remote-login", "remote-access.allow"]);
});

it("names the device action, SSH tab and fill button in order as references", async () => {
  const { container } = await mount(WITH_DETAILS);
  const description = container.querySelector("[data-settings-search-id='remote-access.connection'] [data-setting-description]");
  expect(chipsOf(description!)).toEqual(["Add remote device", "SSH", messageText("en", "remoteDaemons.form.details.fill")]);
});

it("offers the connection details and no more when a search finds only them", async () => {
  const found = { ids: new Set(["remote-access.connection" as const]), groups: new Set<never>() };
  const { container } = await mount(WITH_DETAILS, DESKTOP, found);
  const hidden = [...container.querySelectorAll("[data-settings-search-id][hidden]")].map((row) => row.getAttribute("data-settings-search-id"));
  expect(hidden).toEqual(["remote-access.remote-login", "remote-access.password", "remote-access.allow", "remote-access.rotate"]);
});

it("offers Rotate key while either way in serves, and not while nothing does", async () => {
  for (const serving of [SERVING, BROWSER_SERVING]) {
    const { container } = await mount(serving);
    expect(buttonNamed(container, "Rotate key")).toBeDefined();
    container.remove();
  }
  expect(buttonNamed((await mount(BROWSER_OFF)).container, "Rotate key")).toBeUndefined();
});

it("words Rotate key as shared with browser access where there is a browser port and for other devices' apps alone where there is none, and rotates once confirmed", async () => {
  const appOnly = await mount(SERVING);
  expect(appOnly.container.textContent).toContain(messageText("en", "settings.remoteAccess.rotate.descriptionApp"));
  expect(appOnly.container.textContent).not.toMatch(/browser/i);
  await act(async () => buttonNamed(appOnly.container, "Rotate key")!.click());
  expect(dialog()?.textContent).toContain(messageText("en", "settings.remoteAccess.rotate.confirmMessageApp"));
  expect(dialog()?.textContent).not.toMatch(/browser/i);
  await act(async () => buttonNamed(dialog()!, "Cancel")!.click());
  appOnly.container.remove();

  const { container } = await mount(BROWSER_SERVING);
  expect(container.textContent).toContain(messageText("en", "settings.remoteAccess.rotate.descriptionShared"));
  await act(async () => buttonNamed(container, "Rotate key")!.click());
  expect(request).not.toHaveBeenCalled();
  expect(dialog()?.textContent).toContain(messageText("en", "settings.remoteAccess.rotate.confirmMessageShared"));
  await act(async () => buttonNamed(dialog()!, "Rotate")!.click());
  expect(request).toHaveBeenCalledWith({ type: "rotate_owner_key" });
});

it("says why the key could not be rotated, and keeps the confirmation", async () => {
  const { container } = await mount(SERVING);
  await act(async () => buttonNamed(container, "Rotate key")!.click());
  request.mockRejectedValueOnce(new Error("refused"));
  await act(async () => buttonNamed(dialog()!, "Rotate")!.click());
  await act(async () => {});
  expect(alertWords()).toContain("Could not rotate the key");
  expect(dialog()).not.toBeNull();
});

it("says why the Windows named pipe could not be opened", async () => {
  const { container } = await mount(remoteAccessOf({ allowed: true, state: "failed", failure: { reason: "pipe_failed", detail: "Access is denied" } }), WINDOWS);
  expect(container.textContent).toContain("could not open the named pipe");
  expect(switchOf(container)).toHaveProperty("checked", true);
  expect(container.querySelector('[data-settings-search-id="remote-access.allow"] [data-setting-description]')).toBeNull();
  expect(container.textContent).not.toMatch(/browser/i);
  expect(buttonNamed(container, "Rotate key")).toBeUndefined();
});

it("words a key failure and a socket failure for another device's app, not a browser", async () => {
  for (const reason of ["socket_failed", "owner_key_failed"]) {
    const { container } = await mount(remoteAccessOf({ allowed: true, state: "failed", failure: { reason, detail: "d" } }));
    expect(container.textContent).toContain("another device’s app");
    expect(container.textContent).not.toMatch(/a browser/i);
    container.remove();
  }
});

it("says why remote access is not served, beside the daemon's own words", async () => {
  const { container } = await mount(
    remoteAccessOf({ allowed: true, state: "failed", failure: { reason: "not_private", detail: "/Users/me/.octoboard is not private" } }),
  );
  expect(container.textContent).toContain("App access over SSH is on, but apps cannot connect");
  expect(container.textContent).toContain(messageText("en", "settings.remoteAccess.failed.notPrivateApp"));
  expect(container.textContent).toContain("another device’s app connects through");
  expect(container.textContent).not.toMatch(/browser/i);
  // The daemon's own words are behind the alert's Details button.
  await act(async () => buttonNamed(container, "Details")!.click());
  expect(document.body.textContent).toContain("/Users/me/.octoboard is not private");
});

it("shows only the daemon's own words for a failure reason this build does not know", async () => {
  const { container } = await mount(
    remoteAccessOf({ allowed: true, state: "failed", failure: { reason: "from_a_newer_daemon", detail: "the socket could not be served for a new reason" } }),
  );
  expect(container.textContent).toContain("App access over SSH is on, but apps cannot connect");
  for (const known of ["is not private to your account", "could not open the named pipe"]) expect(container.textContent).not.toContain(known);
  await act(async () => buttonNamed(container, "Details")!.click());
  expect(document.body.textContent).toContain("the socket could not be served for a new reason");
});

it.each([
  ["macOS", DESKTOP, "Open System Settings"],
  ["Windows", WINDOWS, "Open Settings"],
] as const)("keeps the settings shortcut when the SSH server is on in %s", async (_os, platform, buttonLabel) => {
  loginStatus.mockResolvedValue(true);
  const { container } = await mount(BROWSER_OFF, platform);
  const row = container.querySelector("[data-settings-search-id='remote-access.remote-login']")!;
  expect(row.textContent).toContain("On");
  await click(buttonNamed(row, buttonLabel));
  expect(openLoginSettings).toHaveBeenCalledOnce();
});

it("shows Remote Login off with the way to System Settings, worded for another device's app only", async () => {
  loginStatus.mockResolvedValue(false);
  const off = await mount(SERVING);
  const offRow = off.container.querySelector("[data-settings-search-id='remote-access.remote-login']")!;
  expect(offRow.textContent).toMatch(/^Remote Login\s*Off\..*go to General > Sharing, then turn on Remote Login\./s);
  expect(offRow.textContent).toContain(messageText("en", "settings.remoteAccess.sshApp"));
  expect(offRow.textContent).not.toMatch(/browser/i);
  expect(offRow.textContent).not.toContain("macOS");
  await act(async () => buttonNamed(off.container, "Open System Settings")!.click());
  expect(openLoginSettings).toHaveBeenCalled();
});

it("words the SSH server row for the app alone without a browser port, and for the app and a browser with one", async () => {
  loginStatus.mockResolvedValue(true);
  const app = await mount(SERVING);
  const appRow = app.container.querySelector("[data-settings-search-id='remote-access.remote-login']")!;
  expect(appRow.textContent).toContain(messageText("en", "settings.remoteAccess.sshApp"));
  expect(appRow.textContent).not.toMatch(/browser/i);
  app.container.remove();
  const both = await mount(BROWSER_OFF);
  const bothRow = both.container.querySelector("[data-settings-search-id='remote-access.remote-login']")!;
  expect(bothRow.textContent).toContain(messageText("en", "settings.remoteAccess.sshBoth"));
});

it("names OpenSSH Server on Windows, with the way to Settings while it is not running", async () => {
  loginStatus.mockResolvedValue(false);
  const { container } = await mount(remoteAccessOf({ ...SERVING, browser_port: 3369 }), WINDOWS);
  expect(container.textContent).toContain("OpenSSH Server");
  expect(container.textContent).toContain("add OpenSSH Server under System > Optional features");
  expect(container.textContent).toContain(messageText("en", "settings.remoteAccess.sshBoth"));
  expect(container.textContent).not.toContain("Remote Login");
  await act(async () => buttonNamed(container, "Open Settings")!.click());
  expect(openLoginSettings).toHaveBeenCalled();
});

it("sets the system's names and the steps to them as chips in a path, on macOS and on Windows", async () => {
  loginStatus.mockResolvedValue(false);
  const mac = await mount(SERVING);
  const macPath = mac.container.querySelector("[data-inline-path]")!;
  expect([...macPath.querySelectorAll("[data-inline-reference]")].map((chip) => chip.textContent)).toEqual(["General", "Sharing"]);
  expect(macPath.textContent).toBe("General > Sharing");
  expect(chipsOf(mac.container)).toEqual(expect.arrayContaining(["Remote Login"]));

  const windows = await mount(remoteAccessOf({ ...SERVING, browser_port: 3369 }), WINDOWS);
  const windowsPath = windows.container.querySelector("[data-inline-path]")!;
  expect(windowsPath.textContent).toBe("System > Optional features");
  expect(chipsOf(windows.container)).toEqual(expect.arrayContaining(["System", "Optional features", "OpenSSH Server", "OpenSSH SSH Server", "Services"]));
});

it("raises the failed opening of the settings as an alert whose steps are chips in a path", async () => {
  loginStatus.mockResolvedValue(false);
  openLoginSettings.mockRejectedValueOnce(new Error("no"));
  const { container } = await mount(SERVING);
  await act(async () => buttonNamed(container, "Open System Settings")!.click());
  const [alert] = errorAlerts.getSnapshot();
  // The error's own message stays text; the alert's body takes the path as chips.
  expect(alert!.message).toContain("go to General > Sharing > Remote Login");
  const body = mountHost(<LanguageProvider>{alert!.content}</LanguageProvider>, { platform: DESKTOP, daemon: testDaemon({ request }) });
  expect(body.querySelector("[data-inline-path]")?.textContent).toBe("General > Sharing > Remote Login");
  expect(body.querySelectorAll("[data-inline-path] [data-inline-reference]")).toHaveLength(3);
});

it("says it could not tell whether the SSH server is on, and still offers the way to the settings", async () => {
  loginStatus.mockResolvedValue(undefined);
  const { container } = await mount(SERVING);
  expect(container.textContent).toContain("could not tell whether it is on");
  expect(buttonNamed(container, "Open System Settings")).toBeDefined();
});

it("raises an alert, and keeps showing the daemon's own state, when turning remote access off fails", async () => {
  request.mockRejectedValueOnce(new Error("refused"));
  const { container } = await mount(SERVING);
  await act(async () => switchOf(container).click());
  await act(async () => {});
  expect(alertWords()).toContain("Could not change app access over SSH");
  expect(switchOf(container).checked).toBe(true);
});

it("stays on the confirmation and says why when the daemon refuses turning remote access on", async () => {
  request.mockRejectedValueOnce(new Error("refused"));
  const { container } = await mount(remoteAccessOf());
  await act(async () => switchOf(container).click());
  await act(async () => buttonNamed(dialog()!, "Allow")!.click());
  await act(async () => {});
  expect(dialog()).not.toBeNull();
  expect(alertWords()).toContain("Could not change app access over SSH");
  expect(switchOf(container).checked).toBe(false);
});

it("copies the connection details exactly as shown", async () => {
  const writeText = vi.fn(async (_text: string) => {});
  const { container } = await mount(WITH_DETAILS, { ...DESKTOP, clipboard: { writeText } });
  await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Copy connection details"]')!.click());
  expect(writeText).toHaveBeenLastCalledWith(DETAILS);
});

it("says which copy failed when the clipboard refuses it", async () => {
  const writeText = vi.fn(async (_text: string) => Promise.reject(new Error("denied")));
  Object.assign(document, { execCommand: vi.fn(() => false) });
  const { container } = await mount(WITH_DETAILS, { ...DESKTOP, clipboard: { writeText } });
  await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Copy connection details"]')!.click());
  await act(async () => {});
  expect(alertWords()).toContain("Could not copy the connection details");
});

it("renders nothing while the daemon has said nothing of remote access", async () => {
  const daemon = testDaemon({ request, state: { connectionState: "open", remoteAccess: null } });
  let container!: HTMLElement;
  await act(async () => {
    container = mountHost(<LanguageProvider><RemoteAccessSection /></LanguageProvider>, { platform: DESKTOP, daemon });
  });
  expect(container.querySelector("input[type=checkbox]")).toBeNull();
});

it("draws the QR code from the rows the daemon sent", async () => {
  const { container } = await mount({ ...WITH_DETAILS, connection: { text: DETAILS, qr: ["11", "10"] } });
  const svg = container.querySelector("svg[role=img]")!;
  // Two modules and a quiet zone of four on each side.
  expect(svg.getAttribute("viewBox")).toBe("0 0 10 10");
});

it("groups SSH login, app, browser and key without tabs when direct is unavailable", async () => {
  const { container } = await mount(BROWSER_SERVING, WINDOWS);
  expect(tabLabels(container)).toEqual([]);
  expect(groupsOf(container)).toEqual([
    ["settings.remoteAccess.group.login", ["remote-access.remote-login"]],
    ["settings.remoteAccess.group.app", ["remote-access.allow"]],
    ["settings.remoteAccess.group.browsers", ["remote-access.browser-allow", "remote-access.browser-port", "remote-access.browser-local", "remote-access.browser-forward"]],
    ["settings.remoteAccess.group.key", ["remote-access.rotate"]],
  ]);
  expect([...container.querySelectorAll("[data-settings-search-group] h3[id]")].map((heading) => heading.textContent)).toEqual(["SSH sign-in", "App", "Browser", "Browser and SSH access key"]);
});

it("puts the password warning with SSH login even when the browser port is closed", async () => {
  const { container } = await mount({ ...BROWSER_OFF, allowed: true, state: "serving", connection: { text: DETAILS, qr: ["1"] } });
  expect(groupsOf(container)[0]).toEqual(["settings.remoteAccess.group.login", ["remote-access.remote-login", "remote-access.password"]]);
  expect(groupsOf(container)[1]).toEqual(["settings.remoteAccess.group.app", ["remote-access.allow", "remote-access.connection"]]);
});

it("shows no tabs when a search finds only the SSH server", async () => {
  const found = { ids: new Set(["remote-access.remote-login" as const]), groups: new Set<never>() };
  const { container } = await mount(BROWSER_SERVING, WINDOWS, found);
  expect(container.querySelector('[role="tab"]')).toBeNull();
});

it("omits browser instructions when the browser switch is off", async () => {
  const { container } = await mount(BROWSER_OFF);
  expect(groupsOf(container)[2]).toEqual(["settings.remoteAccess.group.browsers", ["remote-access.browser-allow", "remote-access.browser-port"]]);
  expect(container.textContent).not.toContain("Step 1");
});

it("asks before turning browser access on, naming the cost of the browser port, on Windows and macOS", async () => {
  for (const platform of [WINDOWS, DESKTOP]) {
    const { container } = await mount(BROWSER_OFF, platform);
    await act(async () => browserSwitch(container).click());
    expect(request).not.toHaveBeenCalled();
    const confirmation = dialog()!;
    expect(confirmation.textContent).toContain(messageText("en", "settings.remoteAccess.browserAccess.confirmTitle"));
    expect(permissionParagraphs(confirmation).slice(0, 2)).toEqual([
      permissionCopy("settings.remoteAccess.confirm.access"),
      permissionCopy("settings.remoteAccess.confirm.key"),
    ]);
    expect(buttonNamed(confirmation, permissionCopy("settings.remoteAccess.confirm.confirm"))).toBeDefined();
    expect(confirmation.textContent).toContain(messageText("en", "settings.remoteAccess.confirm.access"));
    expect(confirmation.textContent).toContain("The key lasts until you rotate it");
    expect(dialog()?.textContent).toContain(messageText("en", "settings.remoteAccess.confirm.port"));
    expect(dialog()?.textContent).toContain(messageText("en", "settings.remoteAccess.confirm.portKey"));
    expect(dialog()?.textContent).toContain(messageText("en", "settings.remoteAccess.confirm.key"));
    expect(dialog()?.textContent).not.toContain("SSH login");
    await act(async () => buttonNamed(dialog()!, "Cancel")!.click());
    expect(request).not.toHaveBeenCalled();
    container.remove();
  }
});

it("turns browser access on once confirmed, and off without asking, apart from remote access", async () => {
  const off = await mount(BROWSER_OFF);
  await act(async () => browserSwitch(off.container).click());
  await act(async () => buttonNamed(dialog()!, "Allow")!.click());
  expect(request).toHaveBeenCalledWith({ type: "set_browser_access", allowed: true });
  off.container.remove();
  request.mockClear();
  const on = await mount(BROWSER_SERVING);
  expect(browserSwitch(on.container).checked).toBe(true);
  await act(async () => browserSwitch(on.container).click());
  expect(dialog()).toBeNull();
  expect(request).toHaveBeenCalledWith({ type: "set_browser_access", allowed: false });
  expect(request).not.toHaveBeenCalledWith(expect.objectContaining({ type: "set_remote_access" }));
});

it("raises an alert when turning browser access off fails, and keeps the daemon's own state", async () => {
  request.mockRejectedValueOnce(new Error("refused"));
  const { container } = await mount(BROWSER_SERVING);
  await act(async () => browserSwitch(container).click());
  await act(async () => {});
  expect(alertWords()).toContain("Could not change browser access");
  expect(browserSwitch(container).checked).toBe(true);
});

it("groups both forwarding steps in a single row and explains the cost of a port change", async () => {
  const { container } = await mount(BROWSER_SERVING, WINDOWS);
  const steps = container.querySelector("[data-settings-search-id='remote-access.browser-forward']")!;
  expect(steps.textContent).toContain("Step 1.");
  expect(steps.textContent).toContain("Step 2.");
  expect(container.textContent).toContain(messageText("en", "settings.remoteAccess.portChange"));
});

it("opens the local address in the default browser, copies it, and has Step 2 point at it", async () => {
  const writeText = vi.fn(async (_text: string) => {});
  const { container } = await mount({ ...BROWSER_SERVING, address: "http://127.0.0.1:4000/?key=abc", browser_port: 4000 }, { ...DESKTOP, clipboard: { writeText } });
  const local = container.querySelector("[data-settings-search-id='remote-access.browser-local']")!;
  expect(local.textContent).toContain("http://127.0.0.1:4000/?key=abc");
  expect(local.querySelector("[aria-label='Copy local address']")).not.toBeNull();
  // Opening sits in the address field, beside the copy button.
  const open = local.querySelector<HTMLButtonElement>("button[aria-label='Open in browser']")!;
  expect(open.closest("pre, div")?.parentElement?.contains(local.querySelector("[aria-label='Copy local address']"))).toBe(true);
  await act(async () => open.click());
  expect(openLink).toHaveBeenCalledWith("http://127.0.0.1:4000/?key=abc");
  await act(async () => local.querySelector<HTMLButtonElement>("[aria-label='Copy local address']")!.click());
  expect(writeText).toHaveBeenLastCalledWith("http://127.0.0.1:4000/?key=abc");
  const step2 = container.querySelector("[data-settings-search-id='remote-access.browser-forward']")!;
  expect(step2.textContent).toContain(messageText("en", "settings.remoteAccess.stepTwo"));

  expect(step2.textContent).not.toContain("http://127.0.0.1");
});

it("opens the local address once for a press made while the opening is out, and says the address when the browser could not be opened", async () => {
  let finish: () => void = () => {};
  openLink.mockImplementationOnce(() => new Promise<void>((resolve) => (finish = resolve)));
  const { container } = await mount(BROWSER_SERVING);
  const open = () => container.querySelector<HTMLButtonElement>("button[aria-label='Open in browser']")!;
  await act(async () => open().click());
  await act(async () => open().click());
  expect(openLink).toHaveBeenCalledTimes(1);
  await act(async () => finish());
  openLink.mockRejectedValueOnce(new Error("no browser"));
  await act(async () => open().click());
  const [alert] = errorAlerts.getSnapshot();
  expect(alert?.title).toBe("Could not open the link");
});

it("offers no local address, forward or step 2 where the port is not open, not even the socket's forward", async () => {
  const { container } = await mount(PORT_TAKEN);
  expect(rowsOf(container)).toEqual(["remote-access.remote-login", "remote-access.allow", "remote-access.browser-allow", "remote-access.browser-failed", "remote-access.browser-port", "remote-access.rotate"]);
  expect(container.textContent).not.toContain("browser.sock");
  expect(container.textContent).not.toContain("Browser access is off");
  expect(container.textContent).not.toContain("Browser address");
  expect(buttonNamed(container, "Change port")).toBeDefined();
});

it("says that the port could not be opened, beside the daemon's own words", async () => {
  const { container } = await mount(PORT_TAKEN);
  expect(container.textContent).toContain("Browser access is on, but the browser port is not open");
  expect(container.textContent).toContain("The browser port is already in use");
  expect(browserSwitch(container)).toHaveProperty("checked", true);
  expect(container.querySelector('[data-settings-search-id="remote-access.browser-allow"] [data-setting-description]')).toBeNull();
  expect(container.textContent).not.toContain("App access over SSH is on, but apps cannot connect");
  await act(async () => buttonNamed(container, "Details")!.click());
  expect(document.body.textContent).toContain("listening on 127.0.0.1:3369: address in use");
});

it("words a browser port that is the daemon's own port", async () => {
  const { container } = await mount(remoteAccessOf({ browser_port: 3369, browser_allowed: true, browser_state: "failed", browser_failure: { reason: "port_is_daemons", detail: "both are 3369" } }));
  expect(container.textContent).toContain(messageText("en", "settings.remoteAccess.failed.portIsDaemons"));
});

it("rules the failure alert with the flat hairline the rows round it take, never the groove", async () => {
  const { container } = await mount(remoteAccessOf({ allowed: true, state: "failed", failure: { reason: "pipe_failed", detail: "Access is denied" } }), WINDOWS);
  const ruled = [...container.querySelectorAll<HTMLElement>(".hairline-b")].filter((node) => node.textContent!.includes("could not open the named pipe"));
  expect(ruled.length).toBeGreaterThan(0);
  expect(ruled.at(-1)!.className).not.toContain("groove");
});

it("rules the top-level tabs with a hairline when both panels are available", async () => {
  const { container } = await mount({ ...BROWSER_SERVING, direct: true });
  expect(container.querySelectorAll('[role="tablist"]')).toHaveLength(1);
  expect(container.querySelector('[role="tablist"]')?.parentElement?.closest("[class*='h-10']")?.classList.contains("hairline-b")).toBe(true);
});

it("keeps the access introduction above the tabs and their individual introductions inside the selected panel", async () => {
  const { container } = await mount(
    { ...BROWSER_SERVING, direct: true }, DESKTOP, undefined, undefined,
    { ...MACOS_MACHINE.host, access_via: "local", external_mcp: true },
  );
  expect(tabLabels(container)).toEqual(["Direct connection", "Browser and SSH", "MCP"]);
  const header = [`Choose how other devices and apps can access this computer. Quitting ${appConfig.name} on this computer disconnects all clients.`];
  const panelIntros = new Set<string>();
  for (const label of ["Direct connection", "Browser and SSH", "MCP", "Direct connection"]) {
    const tab = tabNamed(container, label);
    await click(tab);
    expect(tab.getAttribute("aria-selected")).toBe("true");
    expect(sectionIntro(container)).toEqual(header);
    const panel = container.querySelector('[role="tabpanel"]');
    const intro = panel?.querySelector("p")?.textContent;
    expect(intro).toBeTruthy();
    expect(panel?.textContent).not.toMatch(/quit/i);
    expect(container.textContent?.match(/disconnects all clients\./g)).toHaveLength(1);
    panelIntros.add(intro!);
    if (label === "MCP") {
      expect(intro).toContain("Streamable HTTP");
    } else {
      expect(container.textContent).not.toContain("Streamable HTTP");
    }
  }
  expect(panelIntros.size).toBe(3);
});

it("words a key failure for a browser", async () => {
  const { container } = await mount(remoteAccessOf({ browser_port: 3369, browser_allowed: true, browser_state: "failed", browser_failure: { reason: "owner_key_failed", detail: "d" } }));
  expect(container.textContent).toContain(messageText("en", "settings.remoteAccess.failed.ownerKeyFailed"));
});

it("keeps browser access off, without forwarding steps, when only remote access serves, on Windows or macOS", async () => {
  const windows = await mount(remoteAccessOf({ allowed: true, state: "serving", browser_port: 3369 }), WINDOWS);
  expect(rowsOf(windows.container)).toEqual(["remote-access.remote-login", "remote-access.allow", "remote-access.browser-allow", "remote-access.browser-port", "remote-access.rotate"]);
  expect(browserSwitch(windows.container).checked).toBe(false);

});

it("changes the browser port once a port is typed and saved, refusing what is no port", async () => {
  const { container } = await mount(BROWSER_SERVING, WINDOWS);
  await act(async () => buttonNamed(container, "Change port")!.click());
  expect(textField().value).toBe("3369");
  for (const wrong of ["0", "65536", "33a", ""]) {
    await typeInto(textField(), wrong);
    await act(async () => buttonNamed(document.body, "Save")!.click());
    expect(document.body.textContent, wrong).toContain(messageText("en", "settings.remoteAccess.port.invalid"));
  }
  expect(request).not.toHaveBeenCalled();
  await typeInto(textField(), " 4000 ");
  await act(async () => buttonNamed(document.body, "Save")!.click());
  expect(request).toHaveBeenCalledWith({ type: "set_remote_access_port", port: 4000 });
  expect(document.body.querySelector("[role=dialog]")).toBeNull();
});

it("keeps the port dialog open and says why when the daemon refuses the port", async () => {
  const { container } = await mount(BROWSER_SERVING, WINDOWS);
  await act(async () => buttonNamed(container, "Change port")!.click());
  request.mockRejectedValueOnce(new Error("refused"));
  await typeInto(textField(), "4000");
  await act(async () => buttonNamed(document.body, "Save")!.click());
  await act(async () => {});
  expect(alertWords()).toContain("Could not change the browser port");
  expect(document.body.querySelector("[role=dialog]")).not.toBeNull();
});

it("sends nothing for the port when the dialog is cancelled", async () => {
  const { container } = await mount(BROWSER_SERVING, WINDOWS);
  await act(async () => buttonNamed(container, "Change port")!.click());
  await typeInto(textField(), "4000");
  await act(async () => buttonNamed(document.body, "Cancel")!.click());
  expect(request).not.toHaveBeenCalled();
});

it.each(["remote-access.browser-allow", "remote-access.browser-port", "remote-access.browser-local", "remote-access.browser-forward", "remote-access.rotate"] as const)(
  "shows only the row a search found: %s",
  async (id) => {
    const found = { ids: new Set([id]), groups: new Set<never>() };
    const { container } = await mount(BROWSER_SERVING, WINDOWS, found);
    const shown = [...container.querySelectorAll("[data-settings-search-id]:not([hidden])")].map((row) => row.getAttribute("data-settings-search-id"));
    expect(shown).toEqual([id]);
  },
);

const withClipboard = (writeText: (text: string) => Promise<void>): PlatformAdapter => ({ ...DESKTOP, clipboard: { writeText } });
const copyButton = (container: HTMLElement, name: string) => container.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!;

const WITH_ADDRESSES = { ...BROWSER_SERVING, server_addresses: ["my-mac.local", "192.168.1.20", "fd00::20"] };
const tokenOf = (container: HTMLElement) => container.querySelector<HTMLButtonElement>('button[aria-label^="Address: "]');
const menuItems = () => Array.from(document.body.querySelectorAll<HTMLElement>('[role="menuitemradio"]'));
const commandWith = (address: string) => BROWSER_SERVING.forward_command?.replace("<server>", address);

it("shows the forward command with its placeholder as the token where the daemon lists no address, whose menu only enters one, and copies it", async () => {
  const writeText = vi.fn(async (_text: string) => {});
  const { container } = await mount(BROWSER_SERVING, withClipboard(writeText));
  expect(tokenOf(container)?.textContent).toBe("<server>");
  expect(container.textContent).toContain("Press <server> to enter the address of the computer the command connects to.");
  expect(container.textContent).not.toContain("Select the address to change it.");
  expect(container.textContent).toContain(BROWSER_SERVING.forward_command);
  await act(async () => copyButton(container, "Copy forward command").click());
  expect(writeText).toHaveBeenLastCalledWith(BROWSER_SERVING.forward_command);
  await click(tokenOf(container));
  expect(menuItems().map((item) => item.textContent)).toEqual(["Enter the address yourself"]);
});

it("treats a daemon that sends no list of addresses as one that lists none", async () => {
  const { server_addresses: _omitted, ...older } = BROWSER_SERVING;
  const { container } = await mount(older as RemoteAccess);
  expect(tokenOf(container)?.textContent).toBe("<server>");
  expect(container.textContent).toContain(BROWSER_SERVING.forward_command);
});

it("puts the computer's name, the first address listed, in the command as a token that names itself, and copies it", async () => {
  const writeText = vi.fn(async (_text: string) => {});
  const { container } = await mount(WITH_ADDRESSES, withClipboard(writeText));
  expect(tokenOf(container)?.textContent).toBe("my-mac.local");
  expect(withoutIsolates(tokenOf(container)?.getAttribute("aria-label"))).toBe("Address: my-mac.local, change");
  expect(container.textContent).toContain(commandWith("my-mac.local"));
  expect(container.textContent).toContain("Select the address to change it.");
  await act(async () => copyButton(container, "Copy forward command").click());
  expect(writeText).toHaveBeenLastCalledWith(commandWith("my-mac.local"));
});

it("opens a menu of the addresses and a last item to enter it yourself, and shows and copies the command with the one chosen", async () => {
  const writeText = vi.fn(async (_text: string) => {});
  const { container } = await mount(WITH_ADDRESSES, withClipboard(writeText));
  await click(tokenOf(container));
  expect(menuItems().map((item) => item.textContent)).toEqual(["my-mac.local", "192.168.1.20", "fd00::20", "Enter the address yourself"]);
  expect(menuItems()[0].getAttribute("aria-checked")).toBe("true");
  await click(menuItems().find((item) => item.textContent === "fd00::20"));
  expect(tokenOf(container)?.textContent).toBe("fd00::20");
  expect(container.textContent).toContain(commandWith("fd00::20"));
  await act(async () => copyButton(container, "Copy forward command").click());
  expect(writeText).toHaveBeenLastCalledWith(commandWith("fd00::20"));
});

/** Opens the address dialog from the forward command's token. */
async function enterForwardAddress(container: HTMLElement) {
  await click(tokenOf(container));
  await click(menuItems().find((item) => item.textContent === "Enter the address yourself"));
}
const saveDialog = () => act(async () => buttonNamed(document.body, "Save")!.click());

it("asks for an address in a dialog from the last item, and puts it in the command and its copy once saved, the last item checked", async () => {
  const writeText = vi.fn(async (_text: string) => {});
  const { container } = await mount(WITH_ADDRESSES, withClipboard(writeText));
  await enterForwardAddress(container);
  expect(textField().value).toBe("my-mac.local");
  await typeInto(textField(), "  box.example.com ");
  // Typed but not saved: the command is as it was.
  expect(tokenOf(container)?.textContent).toBe("my-mac.local");
  await saveDialog();
  expect(document.body.querySelector("[role=dialog]")).toBeNull();
  expect(tokenOf(container)?.textContent).toBe("box.example.com");
  expect(container.textContent).toContain(commandWith("box.example.com"));
  await act(async () => copyButton(container, "Copy forward command").click());
  expect(writeText).toHaveBeenLastCalledWith(commandWith("box.example.com"));
  await click(tokenOf(container));
  expect(menuItems().map((item) => item.getAttribute("aria-checked"))).toEqual(["false", "false", "false", "true"]);
  // Choosing a listed address takes the typed one back.
  await click(menuItems().find((item) => item.textContent === "192.168.1.20"));
  expect(tokenOf(container)?.textContent).toBe("192.168.1.20");
});

it("refuses a blank address and one over 253 characters under the field, and leaves the command alone when the dialog is cancelled", async () => {
  const { container } = await mount(WITH_ADDRESSES);
  await enterForwardAddress(container);
  for (const wrong of ["   ", "a".repeat(254)]) {
    await typeInto(textField(), wrong);
    await saveDialog();
    expect(document.body.textContent, wrong).toContain("Enter a host name or an address of up to 253 characters.");
    expect(document.body.querySelector("[role=dialog]")).not.toBeNull();
  }
  await typeInto(textField(), "a".repeat(253));
  await saveDialog();
  expect(document.body.querySelector("[role=dialog]")).toBeNull();
  await enterForwardAddress(container);
  await typeInto(textField(), "other.example.com");
  await act(async () => buttonNamed(document.body, "Cancel")!.click());
  expect(tokenOf(container)?.textContent).toBe("a".repeat(253));
});

it("refuses a space or a character a shell reads as its own under the field, since the command is run as typed", async () => {
  const { container } = await mount(WITH_ADDRESSES);
  await enterForwardAddress(container);
  for (const wrong of ["my mac", "box;reboot", "$(id)", "a|b", "box.example.com'", "a&b", "a\\b", "box>x"]) {
    await typeInto(textField(), wrong);
    await saveDialog();
    expect(document.body.textContent, wrong).toContain("Use only letters, numbers and the characters . - _ : %.");
    expect(document.body.querySelector("[role=dialog]")).not.toBeNull();
  }
  await typeInto(textField(), "my_box-1.example.com");
  await saveDialog();
  expect(document.body.querySelector("[role=dialog]")).toBeNull();
  expect(tokenOf(container)?.textContent).toBe("my_box-1.example.com");
});

it("takes the brackets off an IPv6 address typed in the dialog, so that the command carries it bare", async () => {
  const { container } = await mount(WITH_ADDRESSES);
  await enterForwardAddress(container);
  await typeInto(textField(), " [fd00::99] ");
  await saveDialog();
  expect(tokenOf(container)?.textContent).toBe("fd00::99");
  expect(container.textContent).toContain(commandWith("fd00::99"));
});

it("starts the dialog empty where the command still has its placeholder", async () => {
  const { container } = await mount(BROWSER_SERVING);
  await enterForwardAddress(container);
  expect(textField().value).toBe("");
});

it("opens its menu from the keyboard on the token", async () => {
  const { container } = await mount(WITH_ADDRESSES);
  await act(async () => {
    tokenOf(container)!.focus();
    tokenOf(container)!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    tokenOf(container)!.dispatchEvent(new KeyboardEvent("keyup", { key: "ArrowDown", bubbles: true, cancelable: true }));
  });
  expect(menuItems()).toHaveLength(4);
});

it("falls back to the first address when the one chosen is no longer listed", async () => {
  const { container, daemon } = await mount(WITH_ADDRESSES);
  await click(tokenOf(container));
  await click(menuItems().find((item) => item.textContent === "192.168.1.20"));
  await act(async () => {
    daemon.store.setState({ remoteAccess: { ...WITH_ADDRESSES, server_addresses: ["my-mac.local"] } });
  });
  expect(tokenOf(container)?.textContent).toBe("my-mac.local");
});

it("keeps an address typed when the daemon's list changes, and marks the last item as the one chosen", async () => {
  const { container, daemon } = await mount(WITH_ADDRESSES);
  await enterForwardAddress(container);
  await typeInto(textField(), "box.example.com");
  await saveDialog();
  await act(async () => {
    daemon.store.setState({ remoteAccess: { ...WITH_ADDRESSES, server_addresses: ["other.local", "10.0.0.5"] } });
  });
  expect(tokenOf(container)?.textContent).toBe("box.example.com");
  await click(tokenOf(container));
  expect(menuItems().map((item) => item.textContent)).toEqual(["other.local", "10.0.0.5", "Enter the address yourself"]);
  expect(menuItems().map((item) => item.getAttribute("aria-checked"))).toEqual(["false", "false", "true"]);
});

it("keeps the address chosen while the list grows", async () => {
  const { container, daemon } = await mount(WITH_ADDRESSES);
  await click(tokenOf(container));
  await click(menuItems().find((item) => item.textContent === "192.168.1.20"));
  await act(async () => {
    daemon.store.setState({ remoteAccess: { ...WITH_ADDRESSES, server_addresses: [...WITH_ADDRESSES.server_addresses, "10.0.0.5"] } });
  });
  expect(tokenOf(container)?.textContent).toBe("192.168.1.20");
});

it("shows a command with no placeholder in it as it is, whatever addresses are listed", async () => {
  const plain = "ssh -N -L 127.0.0.1:3369:127.0.0.1:3369 me@host.example";
  const { container } = await mount({ ...WITH_ADDRESSES, forward_command: plain });
  expect(tokenOf(container)).toBeNull();
  expect(container.textContent).toContain(plain);
});

const PHONE_DETAILS = { text: "octoboard+ssh://me@10.1.2.3:2200?fingerprint=SHA256%3Aabc&name=my-mac", qr: ["11", "01"] };
/** A daemon whose app and browser port both serve, as a remote window shows it. */
const BOTH_SERVING = remoteAccessOf({
  ...BROWSER_SERVING,
  allowed: true,
  state: "serving",
  server_addresses: ["my-mac.local", "192.168.1.5"],
  connection: { text: DETAILS, qr: ["1010", "0101", "1010", "0101"] },
});

/** The host in the connection details, a token that opens the menu of hosts. */
const hostSelect = (container: HTMLElement) => container.querySelector<HTMLElement>("[data-settings-search-id='remote-access.connection'] button[aria-label^='Host: ']");

const sshPortToken = (container: HTMLElement, port: number) =>
  container.querySelector<HTMLButtonElement>(`[data-settings-search-id='remote-access.connection'] pre button[aria-label="SSH port ${port}"]`);

it("shows states and connection details for an older daemon in a remote window without switches, an SSH server control or Rotate key", async () => {
  const { container } = await mount(BOTH_SERVING, REMOTE);
  expect(container.querySelectorAll("input[type=checkbox]")).toHaveLength(0);
  expect(groupsOf(container)).toEqual([
    ["settings.remoteAccess.group.login", ["remote-access.password"]],
    ["settings.remoteAccess.group.app", ["remote-access.remote-state", "remote-access.connection"]],
    ["settings.remoteAccess.group.browsers", ["remote-access.browser-state", "remote-access.browser-forward"]],
  ]);
  expect(container.textContent).toContain("shown here for reading only");
  expect(container.textContent).toContain(messageText("en", "settings.remoteAccess.leadRemoteApp"));
  expect(container.querySelector("[data-settings-search-id='remote-access.remote-state']")?.textContent).toContain("On");
  expect(buttonNamed(container, "Rotate key")).toBeUndefined();
  expect(buttonNamed(container, "Change port")).toBeUndefined();
  expect(container.querySelector("[data-settings-search-id='remote-access.connection'] svg, [data-settings-search-id='remote-access.connection'] [aria-label='QR code of the connection details']")).not.toBeNull();
});

it("gives a remote window's Browser group the browser's state, the forward command and the address itself with Copy, not a pointer to a Local address row", async () => {
  const writeText = vi.fn(async (_text: string) => {});
  const { container } = await mount(BOTH_SERVING, { ...REMOTE, clipboard: { writeText } } as PlatformAdapter);
  expect(rowsOf(container)).toEqual(expect.arrayContaining(["remote-access.browser-state", "remote-access.browser-forward"]));
  expect(rowsOf(container)).not.toContain("remote-access.browser-local");
  const step = container.querySelector("[data-settings-search-id='remote-access.browser-forward']")!;
  expect(step.textContent).toContain("http://127.0.0.1:3369/?key=abc");
  expect(step.textContent).not.toContain("Local address");
  expect(step.querySelector('button[aria-label="Open in browser"]')).toBeNull();
  expect(step.querySelector('button[aria-label="Copy address"]')).not.toBeNull();
});

it("says a remote window's browser access is off in its state row alone, with no row that points at a switch above", async () => {
  const off = await mount(remoteAccessOf({ browser_port: 3369, allowed: true, state: "serving", connection: { text: DETAILS, qr: ["1"] } }), REMOTE);
  expect(rowsOf(off.container)).not.toContain("remote-access.browser-off");
  const row = off.container.querySelector("[data-settings-search-id='remote-access.browser-state']")!;
  expect(row.textContent).toContain(messageText("en", "settings.remoteAccess.readOnly.browser.off"));
  expect(row.textContent).not.toMatch(/\bon on\b/);
  expect(off.container.textContent).not.toContain("above");
  expect(off.container.textContent).not.toContain("this window is connected to the computer");
});

it("states a remote window's failed way in with the reason, and its off state", async () => {
  const { container } = await mount(remoteAccessOf({ browser_port: 3369, allowed: true, state: "failed", failure: { reason: "pipe_failed", detail: "denied" } }), REMOTE);
  expect(container.querySelector("[data-settings-search-id='remote-access.remote-state']")?.textContent).toContain("Not working");
  expect(container.querySelector("[data-settings-search-id='remote-access.failed']")).not.toBeNull();
});

it("says a server's remote access is always reachable over SSH and how its browser access is changed there", async () => {
  const { container } = await mount(remoteAccessOf({ remote_setting: false, browser_port: 3369, connection: { text: DETAILS, qr: ["1"] } }), REMOTE);
  const row = container.querySelector("[data-settings-search-id='remote-access.remote-state']")!;
  expect(row.textContent).toContain("App connections over SSH");
  expect(row.textContent).not.toContain("Allow apps to connect over SSH");
  expect(row.textContent).toContain(messageText("en", "settings.remoteAccess.readOnly.remote.always"));
  expect(row.textContent).not.toMatch(/\bOn\b|\bOff\b/);
  // Said in the row, not again in the lead.
  expect(container.textContent!.match(/over SSH/g)).toHaveLength(1);
  expect(chipsOf(container)).toEqual(expect.arrayContaining(["octoboardd browser on", "octoboardd browser off"]));
  expect(rowsOf(container)).toContain("remote-access.connection");
});

it("offers the connection details of a remote window at the address it connects to first, and shows what the daemon answers", async () => {
  request.mockImplementation(async (body) => (body as { type: string }).type === "connection_details" ? { type: "connection_details", id: null, connection: PHONE_DETAILS } : { type: "ack", id: null });
  target.mockResolvedValue({ host: "10.1.2.3", port: 2200 });
  const { container } = await mount(BOTH_SERVING, REMOTE);
  expect(request).toHaveBeenCalledWith({ type: "connection_details", host: "10.1.2.3", ssh_port: 2200 });
  expect(container.textContent).toContain(PHONE_DETAILS.text);
  expect(container.textContent).not.toContain(DETAILS);
  await click(hostSelect(container));
  expect(optionTexts()).toEqual(["10.1.2.3", "my-mac.local", "192.168.1.5"]);
});

it("asks for the details again at the host picked, and copies what is shown", async () => {
  const writeText = vi.fn(async (_text: string) => {});
  request.mockImplementation(async (body) => {
    const asked = body as { type: string; host?: string };
    return asked.type === "connection_details" ? { type: "connection_details", id: null, connection: { text: `octoboard+ssh://me@${asked.host}:22`, qr: ["1"] } } : { type: "ack", id: null };
  });
  const { container } = await mount(BOTH_SERVING, { ...DESKTOP, clipboard: { writeText } } as PlatformAdapter);
  // The first address is the host the snapshot's details carry, so nothing is asked for it.
  expect(request).not.toHaveBeenCalled();
  expect(container.textContent).toContain(DETAILS);
  await click(hostSelect(container));
  await click(menuItems().find((option) => option.textContent === "192.168.1.5"));
  expect(request).toHaveBeenCalledWith({ type: "connection_details", host: "192.168.1.5" });
  expect(container.textContent).toContain("octoboard+ssh://me@192.168.1.5:22");
  await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Copy connection details"]')!.click());
  expect(writeText).toHaveBeenLastCalledWith("octoboard+ssh://me@192.168.1.5:22");
});

it("keeps the snapshot's details, puts the choice back on them and says so in an Alert under the line, with no dialog, when the daemon refuses the host", async () => {
  request.mockImplementation(async () => { throw new Error("refused"); });
  const { container } = await mount(BOTH_SERVING, REMOTE);
  const row = container.querySelector("[data-settings-search-id='remote-access.connection']")!;
  expect(row.textContent).toContain(DETAILS);
  expect(row.textContent).toContain("Could not get the connection details for 10.1.2.3");
  expect(errorAlerts.getSnapshot()).toHaveLength(0);
  expect(hostSelect(container)?.textContent).toBe("my-mac.local");
  await click(hostSelect(container));
  expect(menuItems().filter((item) => item.getAttribute("aria-checked") === "true").map((item) => item.textContent)).toEqual(["my-mac.local"]);
  expect(container.querySelector<HTMLButtonElement>('button[aria-label="Copy connection details"]')!.getAttribute("aria-disabled")).not.toBe("true");
});

it("puts a failed request back on the shown details' port too, so that the same host at the window's port can be asked for again", async () => {
  target.mockResolvedValue({ host: "my-mac.local", port: 2200 });
  let refuse = true;
  request.mockImplementation(async (body) => {
    const asked = body as { type: string; host?: string; ssh_port?: number };
    if (refuse) throw new Error("refused");
    return { type: "connection_details", id: null, connection: { text: `octoboard+ssh://me@${asked.host}:${asked.ssh_port}`, qr: ["1"] } } as Event;
  });
  const { container } = await mount(BOTH_SERVING, REMOTE);
  const row = container.querySelector("[data-settings-search-id='remote-access.connection']")!;
  expect(row.textContent).toContain("Could not get the connection details");
  expect(row.textContent).toContain(DETAILS);
  expect(row.querySelector("[aria-busy=true]")).toBeNull();
  expect(row.querySelector<HTMLButtonElement>('button[aria-label="Copy connection details"]')!.getAttribute("aria-disabled")).not.toBe("true");
  refuse = false;
  await click(hostSelect(container));
  await click(menuItems().find((option) => option.textContent === "my-mac.local"));
  expect(row.textContent).not.toContain("Could not get the connection details");
  expect(row.textContent).toContain("octoboard+ssh://me@my-mac.local:2200");
});

it("goes back to the details of a host answered earlier when another fails, asking nothing again, and names the host that failed", async () => {
  const asked: string[] = [];
  request.mockImplementation(async (body) => {
    const host = (body as { host: string }).host;
    asked.push(host);
    if (host === "c.local") throw new Error("refused");
    return { type: "connection_details", id: null, connection: { text: `octoboard+ssh://me@${host}:22`, qr: ["1"] } } as Event;
  });
  target.mockResolvedValue({ host: "build-host", port: 22 });
  const { container } = await mount(BOTH_SERVING, REMOTE);
  const row = container.querySelector("[data-settings-search-id='remote-access.connection']")!;
  expect(row.textContent).toContain("octoboard+ssh://me@build-host:22");
  await click(hostSelect(container));
  await click(menuItems().find((item) => item.textContent === "Enter the address yourself"));
  await typeInto(textField(), "c.local");
  await saveDialog();
  expect(row.textContent).toContain("Could not get the connection details for c.local");
  expect(row.textContent).toContain("octoboard+ssh://me@build-host:22");
  expect(hostSelect(container)?.textContent).toBe("build-host");
  expect(asked).toEqual(["build-host", "c.local"]);
});

it("dims the line and turns Copy off while the details of the host chosen are awaited, so that Copy never copies another host's", async () => {
  let settle!: (event: Event) => void;
  request.mockImplementation(() => new Promise<Event>((resolve) => { settle = resolve; }));
  const { container } = await mount(BOTH_SERVING, REMOTE);
  const row = container.querySelector("[data-settings-search-id='remote-access.connection']")!;
  const copy = () => row.querySelector<HTMLButtonElement>('button[aria-label="Copy connection details"]')!;
  expect(row.querySelector("[aria-busy=true]")).not.toBeNull();
  expect(copy().getAttribute("aria-disabled")).toBe("true");
  expect(hostSelect(container)?.textContent).toBe("10.1.2.3");
  await act(async () => settle({ type: "connection_details", id: null, connection: { text: "octoboard+ssh://me@10.1.2.3:22", qr: ["1"] } }));
  expect(row.querySelector("[aria-busy=true]")).toBeNull();
  expect(copy().getAttribute("aria-disabled")).not.toBe("true");
});

it("asks again for a host that failed when it is chosen again, once the choice is back on the details shown", async () => {
  let refuse = true;
  request.mockImplementation(async (body) => {
    const asked = body as { type: string; host?: string };
    if (refuse) throw new Error("refused");
    return { type: "connection_details", id: null, connection: { text: `octoboard+ssh://me@${asked.host}:22`, qr: ["1"] } } as Event;
  });
  const { container } = await mount(BOTH_SERVING, REMOTE);
  expect(container.textContent).toContain("Could not get the connection details for 10.1.2.3");
  refuse = false;
  await click(hostSelect(container));
  await click(menuItems().find((option) => option.textContent === "10.1.2.3"));
  expect(container.textContent).not.toContain("Could not get the connection details for 10.1.2.3");
  expect(container.textContent).toContain("octoboard+ssh://me@10.1.2.3:22");
  expect(hostSelect(container)?.textContent).toBe("10.1.2.3");
});

it("offers the host token with only the item that enters an address where the daemon lists one, and none where it predates the request", async () => {
  request.mockClear();
  const single = await mount({ ...BOTH_SERVING, server_addresses: ["my-mac.local"] });
  expect(hostSelect(single.container)).not.toBeNull();
  const { remote_setting: _omitted, ...older } = BOTH_SERVING;
  const legacy = await mount(older as RemoteAccess, REMOTE);
  expect(hostSelect(legacy.container)).toBeNull();
  expect(legacy.container.textContent).toContain(DETAILS);
  expect(request).not.toHaveBeenCalled();
});

/** The hosts the menu lists, without its last item that asks for one to be typed. */
const optionTexts = () => menuItems().map((item) => item.textContent).filter((text) => text !== "Enter the address yourself");
/** What the Nth `connection_details` request sent asks for. */
const askedFor = (index = 0) => request.mock.calls.map(([body]) => body as { type: string; host?: string; ssh_port?: number }).filter((body) => body.type === "connection_details")[index];

it("words a remote window's lead for reading, naming the app's Settings, and the commands only where remote access is no setting", async () => {
  const app = await mount(BOTH_SERVING, REMOTE);
  expect(app.container.textContent).toContain(messageText("en", "settings.remoteAccess.leadRemoteApp"));
  expect(chipsOf(app.container)).not.toContain("octoboardd browser on");
  const server = await mount(remoteAccessOf({ remote_setting: false, connection: { text: DETAILS, qr: ["1"] } }), REMOTE);
  expect(server.container.textContent).toContain("Change browser access on that computer with octoboardd browser on or octoboardd browser off in a terminal.");
  // Without the connection details a daemon is not read as a server whatever it says of the setting.
  const bare = await mount(remoteAccessOf({ remote_setting: false }), REMOTE);
  expect(bare.container.textContent).toContain(messageText("en", "settings.remoteAccess.leadRemoteApp"));
  expect(chipsOf(bare.container)).not.toContain("octoboardd browser on");
});

it("shows a remote window's remote access as Off, with no connection details, while the daemon has it off", async () => {
  const { container } = await mount(remoteAccessOf({ browser_port: 3369 }), REMOTE);
  const row = container.querySelector("[data-settings-search-id='remote-access.remote-state']")!;
  expect(row.textContent).toContain("Off");
  expect(row.textContent).toContain(messageText("en", "settings.remoteAccess.readOnly.remote.off"));
  expect(rowsOf(container)).toEqual(["remote-access.remote-state", "remote-access.browser-state"]);
  expect(buttonNamed(container, "Rotate key")).toBeUndefined();
});

it("gives a remote window's Browser group the state of browser access as On or Off, with the port it is open at while on", async () => {
  const on = await mount(BOTH_SERVING, REMOTE);
  const onRow = on.container.querySelector("[data-settings-search-id='remote-access.browser-state']")!;
  expect(onRow.textContent).toContain("On");
  expect(onRow.textContent).toContain("3369");
  expect(on.container.querySelectorAll("input[type=checkbox]")).toHaveLength(0);
  on.container.remove();
  const off = await mount(remoteAccessOf({ browser_port: 3369, allowed: true, state: "serving", connection: { text: DETAILS, qr: ["1"] } }), REMOTE);
  const offRow = off.container.querySelector("[data-settings-search-id='remote-access.browser-state']")!;
  expect(offRow.textContent).toContain("Off");
  expect(offRow.textContent).not.toContain("3369");
});

it("shows a remote window's browser access that could not open its port as Not working, with the reason as an alert worded for that computer and no line that points at a switch", async () => {
  const { container } = await mount(PORT_TAKEN, REMOTE);
  expect(container.querySelector("[data-settings-search-id='remote-access.browser-state']")?.textContent).toContain("Not working");
  expect(container.querySelector("[data-settings-search-id='remote-access.browser-failed']")).not.toBeNull();
  expect(container.querySelector("[data-settings-search-id='remote-access.browser-closed']")).toBeNull();
  expect(rowsOf(container)).not.toContain("remote-access.browser-address");
  expect(rowsOf(container)).not.toContain("remote-access.browser-allow");
});

it("keeps the same groups in remote windows except for the shared key", async () => {
  const remote = await mount(BOTH_SERVING, REMOTE);
  const groups = groupsOf(remote.container).map(([group]) => group);
  expect(groups).toEqual(["settings.remoteAccess.group.login", "settings.remoteAccess.group.app", "settings.remoteAccess.group.browsers"]);
  const local = await mount(BOTH_SERVING);
  expect(groupsOf(local.container).map(([group]) => group)).toEqual([...groups, "settings.remoteAccess.group.key"]);
});

it("asks for the details of the host a remote window connects to even where it is the only one offered", async () => {
  target.mockResolvedValue({ host: "10.1.2.3", port: 22 });
  const { container } = await mount({ ...BOTH_SERVING, server_addresses: [] }, REMOTE);
  expect(hostSelect(container)).not.toBeNull();
  expect(request).toHaveBeenCalledTimes(1);
  expect(askedFor()).toMatchObject({ type: "connection_details", host: "10.1.2.3" });
  expect(askedFor()!.ssh_port).toBeUndefined();
  expect(container.textContent).toContain("octoboard+ssh://me@10.1.2.3:22");
  expect(container.textContent).not.toContain(DETAILS);
});

it("asks nothing where the host a remote window connects to is the one the snapshot's details name", async () => {
  target.mockResolvedValue({ host: "my-mac.local", port: 22 });
  const { container } = await mount(BOTH_SERVING, REMOTE);
  expect(request).not.toHaveBeenCalled();
  expect(container.textContent).toContain(DETAILS);
  await click(hostSelect(container));
  expect(optionTexts()).toEqual(["my-mac.local", "192.168.1.5"]);
});

it("lists the host a remote window connects to once, first, where the daemon lists it too", async () => {
  target.mockResolvedValue({ host: "192.168.1.5", port: 22 });
  const { container } = await mount(BOTH_SERVING, REMOTE);
  await click(hostSelect(container));
  expect(optionTexts()).toEqual(["192.168.1.5", "my-mac.local"]);
});

it("puts the SSH port a remote window connects to in what it asks for, whichever address is picked, and none where it is the default", async () => {
  target.mockResolvedValue({ host: "10.1.2.3", port: 2200 });
  const { container } = await mount(BOTH_SERVING, REMOTE);
  expect(askedFor(0)).toMatchObject({ host: "10.1.2.3", ssh_port: 2200 });
  await click(hostSelect(container));
  await click(menuItems().find((option) => option.textContent === "my-mac.local"));
  expect(askedFor(1)).toMatchObject({ host: "my-mac.local", ssh_port: 2200 });
  container.remove();
  request.mockClear();
  target.mockResolvedValue({ host: "10.1.2.3", port: 22 });
  const plain = await mount(BOTH_SERVING, REMOTE);
  expect(askedFor(0)!.ssh_port).toBeUndefined();
  expect(plain.container.textContent).toContain("octoboard+ssh://me@10.1.2.3:22");
});

it("offers a remote window the daemon's own addresses alone where the shell cannot say which host it connects to", async () => {
  target.mockRejectedValue(new Error("no connection"));
  const { container } = await mount(BOTH_SERVING, REMOTE);
  expect(request).not.toHaveBeenCalled();
  expect(container.textContent).toContain(DETAILS);
  await click(hostSelect(container));
  expect(optionTexts()).toEqual(["my-mac.local", "192.168.1.5"]);
});

it("asks for the host picked in the local window without a port, and shows the snapshot's details again when the first address is picked back", async () => {
  const { container } = await mount(BOTH_SERVING);
  await click(hostSelect(container));
  await click(menuItems().find((option) => option.textContent === "192.168.1.5"));
  expect(askedFor()).toMatchObject({ host: "192.168.1.5" });
  expect(askedFor()!.ssh_port).toBeUndefined();
  expect(container.textContent).toContain("octoboard+ssh://me@192.168.1.5:22");
  await click(hostSelect(container));
  await click(menuItems().find((option) => option.textContent === "my-mac.local"));
  expect(request).toHaveBeenCalledTimes(1);
  expect(container.textContent).toContain(DETAILS);
});

it("refreshes the copied details and QR code when changing the SSH port and keeps the port when choosing another address", async () => {
  const writeText = vi.fn(async (_text: string) => {});
  const { container } = await mount(BOTH_SERVING, withClipboard(writeText));
  const text = DETAILS.replace(":22?", ":2222?");
  request.mockResolvedValueOnce({ type: "connection_details", id: null, connection: { text, qr: ["11", "01"] } });
  expect(sshPortToken(container, 22)?.textContent).toBe("22");
  await click(sshPortToken(container, 22));
  expect(textField().value).toBe("22");
  await typeInto(textField(), "2222");
  await saveDialog();
  expect(askedFor()).toMatchObject({ host: "my-mac.local", ssh_port: 2222 });
  expect(sshPortToken(container, 2222)?.textContent).toBe("2222");
  expect(container.textContent).toContain(text);
  expect(container.querySelector("svg[role=img]")?.getAttribute("viewBox")).toBe("0 0 10 10");
  await click(copyButton(container, "Copy connection details"));
  expect(writeText).toHaveBeenLastCalledWith(text);

  const next = text.replace("my-mac.local", "192.168.1.5");
  request.mockResolvedValueOnce({ type: "connection_details", id: null, connection: { text: next, qr: ["1"] } });
  await click(hostSelect(container));
  await click(menuItems().find((item) => item.textContent === "192.168.1.5"));
  expect(askedFor(1)).toMatchObject({ host: "192.168.1.5", ssh_port: 2222 });
  expect(container.textContent).toContain(next);
});

it("requires a whole SSH port from 1 to 65535 before requesting new details", async () => {
  const { container } = await mount(BOTH_SERVING);
  await click(sshPortToken(container, 22));
  for (const invalid of ["0", "65536", "1.5", ""]) {
    await typeInto(textField(), invalid);
    await saveDialog();
    expect(document.body.textContent, invalid).toContain(messageText("en", "settings.remoteAccess.port.invalid"));
  }
  expect(request).not.toHaveBeenCalled();
  const text = DETAILS.replace(":22?", ":65535?");
  request.mockResolvedValueOnce({ type: "connection_details", id: null, connection: { text, qr: ["1"] } });
  await typeInto(textField(), "65535");
  await saveDialog();
  expect(askedFor()).toMatchObject({ host: "my-mac.local", ssh_port: 65535 });
  expect(container.textContent).toContain(text);
});

it("keeps the previous SSH port and details when the daemon cannot generate the new ones", async () => {
  const { container } = await mount(BOTH_SERVING);
  await click(sshPortToken(container, 22));
  request.mockRejectedValueOnce(daemonError("internal_error", {}));
  await typeInto(textField(), "2200");
  await saveDialog();
  expect(container.textContent).toContain("Could not get the connection details for my-mac.local");
  expect(container.textContent).toContain(DETAILS);
  expect(copyButton(container, "Copy connection details").getAttribute("aria-disabled")).not.toBe("true");

  await click(sshPortToken(container, 22));
  expect(textField().value).toBe("22");
  const text = DETAILS.replace(":22?", ":2200?");
  request.mockResolvedValueOnce({ type: "connection_details", id: null, connection: { text, qr: ["1"] } });
  await typeInto(textField(), "2200");
  await saveDialog();
  expect(askedFor(1)).toMatchObject({ host: "my-mac.local", ssh_port: 2200 });
  expect(container.textContent).toContain(text);
});

it("uses the port advertised by the daemon in a local window", async () => {
  const details = { text: DETAILS.replace(":22?", ":2222?"), qr: ["1"] };
  const { container } = await mount({ ...BOTH_SERVING, connection: details });
  await click(sshPortToken(container, 2222));
  expect(textField().value).toBe("2222");
  await click(buttonNamed(document.body, "Cancel"));
  expect(request).not.toHaveBeenCalled();
  expect(container.textContent).toContain(details.text);
});

it("uses the remote window's SSH port ahead of the daemon's advertised port", async () => {
  const advertised = { text: DETAILS.replace(":22?", ":2222?"), qr: ["1"] };
  target.mockResolvedValue({ host: "10.1.2.3", port: 2200 });
  request.mockResolvedValueOnce({ type: "connection_details", id: null, connection: PHONE_DETAILS });
  const { container } = await mount({ ...BOTH_SERVING, connection: advertised }, REMOTE);
  expect(askedFor()).toMatchObject({ host: "10.1.2.3", ssh_port: 2200 });
  await click(sshPortToken(container, 2200));
  expect(textField().value).toBe("2200");
});


it("shows the editable connection description only when the daemon supports refreshing details", async () => {
  const t = translatorFor("en");
  const params = {
    addRemoteDaemon: t("remoteDaemons.add"),
    ssh: t("remoteDaemons.direct.ssh"),
    fillIn: t("remoteDaemons.form.details.fill"),
  };
  const description = ({ container }: { container: HTMLElement }) =>
    container.querySelector("[data-settings-search-id='remote-access.connection'] [data-setting-description]")?.textContent;

  expect(description(await mount(BOTH_SERVING))).toBe(t("settings.remoteAccess.connection.descriptionPick", params));
  expect(description(await mount(BOTH_SERVING, REMOTE))).toBe(t("settings.remoteAccess.connection.descriptionPick", params));
  const { remote_setting: _omitted, ...older } = BOTH_SERVING;
  expect(description(await mount(older as RemoteAccess))).toBe(t("settings.remoteAccess.connection.description", params));
});

it("asks for the connection details at a host typed in the dialog, and keeps the details shown when it is cancelled", async () => {
  const { container } = await mount(BOTH_SERVING);
  await click(hostSelect(container));
  await click(menuItems().find((item) => item.textContent === "Enter the address yourself"));
  await typeInto(textField(), "box.example.com");
  await act(async () => buttonNamed(document.body, "Cancel")!.click());
  expect(request).not.toHaveBeenCalled();
  expect(container.textContent).toContain(DETAILS);
  await click(hostSelect(container));
  await click(menuItems().find((item) => item.textContent === "Enter the address yourself"));
  await typeInto(textField(), "box.example.com");
  await saveDialog();
  expect(askedFor()).toMatchObject({ host: "box.example.com" });
  expect(container.textContent).toContain("octoboard+ssh://me@box.example.com:22");
});

const IPV6_DETAILS = "octoboard+ssh://me@[fd00::20]:22?name=my-mac";
const IPV6 = { ...BOTH_SERVING, server_addresses: ["fd00::20", "my-mac.local"], connection: { text: IPV6_DETAILS, qr: ["1"] } };

it("opens the connection details' address dialog on the host as chosen, not as written in the details, and asks for a typed IPv6 address without brackets", async () => {
  const { container } = await mount(IPV6);
  expect(hostSelect(container)?.textContent).toBe("[fd00::20]");
  await click(hostSelect(container));
  await click(menuItems().find((item) => item.textContent === "Enter the address yourself"));
  expect(textField().value).toBe("fd00::20");
  await typeInto(textField(), "[fd00::77]");
  await saveDialog();
  expect(askedFor()).toMatchObject({ host: "fd00::77" });
  expect(container.textContent).toContain("octoboard+ssh://me@[fd00::77]:22");
  expect(container.textContent).not.toContain("[[");
  await click(hostSelect(container));
  await click(menuItems().find((item) => item.textContent === "Enter the address yourself"));
  expect(textField().value).toBe("fd00::77");
});

it("offers the host menu and the details of a server's owner socket in a remote window while its remote access is no setting", async () => {
  const server = remoteAccessOf({ remote_setting: false, server_addresses: ["10.9.9.9"], connection: { text: "octoboard+ssh://me@10.9.9.9:22", qr: ["1"] } });
  target.mockResolvedValue({ host: "build-host", port: 22 });
  const { container } = await mount(server, REMOTE);
  expect(askedFor()).toMatchObject({ host: "build-host" });
  await click(hostSelect(container));
  expect(optionTexts()).toEqual(["build-host", "10.9.9.9"]);
});

it("defaults a remote window's forward command to the host its SSH connection goes to, then the daemon's addresses, as the connection details do", async () => {
  target.mockResolvedValue({ host: "10.1.2.3", port: 22 });
  const writeText = vi.fn(async (_text: string) => {});
  const { container } = await mount(BOTH_SERVING, { ...REMOTE, clipboard: { writeText } });
  expect(tokenOf(container)?.textContent).toBe("10.1.2.3");
  expect(withoutIsolates(tokenOf(container)?.getAttribute("aria-label"))).toBe("Address: 10.1.2.3, change");
  await click(tokenOf(container));
  expect(optionTexts()).toEqual(["10.1.2.3", "my-mac.local", "192.168.1.5"]);
  expect(menuItems().map((item) => item.getAttribute("aria-checked"))).toEqual(["true", "false", "false", "false"]);
  await click(menuItems().find((item) => item.textContent === "my-mac.local"));
  await act(async () => copyButton(container, "Copy forward command").click());
  expect(writeText).toHaveBeenLastCalledWith(BROWSER_SERVING.forward_command?.replace("<server>", "my-mac.local"));
});

it("draws a remote window's forward command only once the shell has said which host the connection goes to, so that its address does not jump", async () => {
  let settle!: (answer: { host: string; port: number }) => void;
  target.mockImplementation(() => new Promise((resolve) => { settle = resolve; }));
  const { container } = await mount(BOTH_SERVING, REMOTE);
  expect(tokenOf(container)).toBeNull();
  expect(container.textContent).not.toContain("<server>");
  await act(async () => settle({ host: "10.1.2.3", port: 22 }));
  expect(tokenOf(container)?.textContent).toBe("10.1.2.3");
});

it("reaches the SSH port a remote window's connection goes to in the forward command, and leaves the default port out", async () => {
  target.mockResolvedValue({ host: "10.1.2.3", port: 2200 });
  const writeText = vi.fn(async (_text: string) => {});
  const { container } = await mount(BOTH_SERVING, { ...REMOTE, clipboard: { writeText } });
  const reaching = BROWSER_SERVING.forward_command?.replace("<server>", "10.1.2.3").replace(/^ssh /, "ssh -p 2200 ");
  expect(container.textContent).toContain(reaching);
  await act(async () => copyButton(container, "Copy forward command").click());
  expect(writeText).toHaveBeenLastCalledWith(reaching);
  container.remove();
  target.mockResolvedValue({ host: "10.1.2.3", port: 22 });
  const plain = await mount(BOTH_SERVING, REMOTE);
  expect(plain.container.textContent).not.toContain("ssh -p");
});

const pairing = { ...BROWSER_SERVING, direct: true };
const directBadge = (container: HTMLElement) => container.querySelector('[data-settings-search-id="remote-access.direct"] [data-variant="soft"]');

it("names this computer when disabling direct connections in the local app", async () => {
  const { container, daemon } = await mount({ ...pairing, server_addresses: ["studio.local"] });
  await act(async () => {
    daemon.store.setState({ hosts: new Map([["local", { id: "local", kind: "local", name: "Studio", ssh_config: null }]]) });
  });
  await click(container.querySelector<HTMLInputElement>("input[type=checkbox]")!);
  expect(withoutIsolates(dialog()!.textContent!)).toContain(messageText("en", "settings.direct.disconnectLocal"));
  expect(chipsOf(dialog()!)).toEqual([]);
  await click(buttonNamed(dialog()!, "Cancel")!);
});

it("omits an unknown browser target from the lead and never identifies it by the loopback URL or placeholder", async () => {
  const { container, daemon } = await mount({ ...pairing, server_addresses: [] }, BROWSER);
  await act(async () => {
    daemon.store.setState({ hosts: new Map([["local", { id: "local", kind: "local", name: "This machine", ssh_config: null }]]) });
  });
  expect(container.textContent).toMatch(/read-only/i);
  expect(container.textContent).not.toContain("This machine");
  expect(container.textContent).not.toContain("127.0.0.1");
  await act(async () => {
    daemon.store.setState({ remoteAccess: { ...pairing, server_addresses: ["studio.local"] } });
  });
  expect(chipsOf(container)).toContain("studio.local");
});

it.each([
  ["official", DESKTOP, OFFICIAL_ORIGIN, false, false],
  ["self-hosted", DESKTOP, "wss://custom.example.org", false, true],
  ["offline", DESKTOP, OFFICIAL_ORIGIN, true, true],
  ["remote", REMOTE, OFFICIAL_ORIGIN, false, true],
] as const)("shows the service origin only where needed (%s)", async (_, platform, origin, unavailable, visible) => {
  if (platform.remoteConnection) inRemoteWindow();
  const daemon = createFixtureDaemon({
    state: { connectionState: "open", remoteAccess: pairing, host: { ...MACOS_MACHINE.host, direct_access: true } },
    direct: { enabled: true, devices: [], origin, unavailable },
  });
  let container!: HTMLElement;
  await act(async () => {
    container = mountHost(<LanguageProvider><RemoteAccessSection /></LanguageProvider>, { platform, daemon });
  });
  expect(container.textContent).toContain("Connection service");
  expect(container.textContent?.includes(origin)).toBe(visible);
});

it("keeps pairing with the device list and shows how saved devices reconnect when Direct is off", async () => {
  const { container } = await mount(pairing, REMOTE, undefined, undefined, { ...MACOS_MACHINE.host, access_via: "ssh" });
  const direct = container.querySelector('[data-settings-search-id="remote-access.direct"]')!;
  const rowNamed = (name: string) => [...direct.children].find((row) =>
    !row.matches('[role="status"]') && row.textContent?.startsWith(name),
  );
  const roster = () => rowNamed("Paired devices");
  const table = () => direct.querySelector('table[aria-label="Paired devices"]');
  const pairingButton = () => buttonNamed(roster()!, "Pair device");
  const service = rowNamed("Connection service")!;
  expect(service.textContent).toContain("Connected");
  expect(service.textContent).toContain(OFFICIAL_ORIGIN);
  expect(service.querySelector("button, [data-setting-description]")).toBeNull();
  expect(roster()?.querySelector("[data-setting-description]")?.textContent)
    .toBe(messageText("en", "settings.direct.authorityUnnamed"));
  expect(pairingButton()).toBeDefined();
  expect(table()).toBeNull();

  await click(pairingButton());
  await click(buttonNamed(dialog()!, "Allow pairing"));
  expect(pairingButton()).toBeDefined();
  expect(table()?.querySelector("tbody th")?.textContent).toContain("Blue client");

  await click(switchIn(container, "remote-access.direct"));
  await click(buttonNamed(dialog()!, "Turn off and disconnect"));
  expect(roster()?.querySelector("[data-setting-description]")?.textContent)
    .toBe(messageText("en", "settings.direct.restore"));
  expect(table()?.querySelector("tbody th")?.textContent).toContain("Blue client");
  expect(buttonNamed(direct, "Pair device")).toBeUndefined();
});

it("keeps the shared key off Direct and shows only one level of tabs", async () => {
  const { container } = await mount(pairing);
  expect(container.textContent).toContain("Allow direct connections");
  expect(container.textContent).not.toContain("Rotate key");
  await click(tabNamed(container, "Browser and SSH"));
  expect(container.querySelectorAll('[role="tab"]')).toHaveLength(2);
  expect(container.textContent).toContain("Rotate key");
  expect(container.textContent).not.toContain("Allow direct connections");
});

it.each([
  ["SSH window", REMOTE, true, "server"],
  ["browser", BROWSER, false, "Studio"],
] as const)("shows read-only direct access for an older daemon in a %s", async (_, platform, hasTabs, targetName) => {
  if (platform.remoteConnection) inRemoteWindow();
  const device = { ...examples.paired.device, connected: true };
  const daemon = createFixtureDaemon({
    state: { connectionState: "open", remoteAccess: pairing, host: { ...MACOS_MACHINE.host, direct_access: true, direct_device_rename: true } },
    direct: { enabled: true, devices: [device] },
  });
  await act(async () => {
    daemon.store.setState({ hosts: new Map([["local", { id: "local", kind: "local", name: "Studio", ssh_config: null }]]) });
  });
  let container!: HTMLElement;
  await act(async () => {
    container = mountHost(<LanguageProvider><RemoteAccessSection /></LanguageProvider>, { platform, daemon });
  });

  expect(container.textContent).toMatch(/read-only/i);
  expect(chipsOf(container)).toContain(targetName);
  expect(tabLabels(container)).toEqual(hasTabs ? ["Direct connection", "Browser and SSH"] : []);
  expect(directBadge(container)?.textContent).toBe("On");
  expect(container.textContent).toContain("Connection service");
  const table = container.querySelector('table[aria-label="Paired devices"]');
  expect(table).not.toBeNull();
  expect([...table!.querySelectorAll("thead th[scope=col]")].map((cell) => cell.textContent)).toEqual(["Device", "Paired", "Last used", "Paired via"]);
  const row = table!.querySelector("tbody tr");
  expect(row?.querySelector("th[scope=row]")?.textContent).toContain("Blue client");
  expect(row!.querySelector("th[scope=row]")?.textContent).toContain("Connected");
  const date = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short" });
  expect([...row!.querySelectorAll("td")].map((cell) => cell.textContent)).toEqual([
    date.format(device.paired_at), "Never", "Remote window or browser",
  ]);
  expect(row!.querySelector("button")).toBeNull();
  expect(container.querySelector('input[type="checkbox"], [role="switch"]')).toBeNull();
  expect(buttonNamed(container, "Pair device")).toBeUndefined();
  expect(buttonNamed(container, "Revoke")).toBeUndefined();
  expect(container.textContent).not.toContain("Rotate key");
  if (hasTabs) {
    const header = sectionIntro(container);
    expect(header.join(" ")).toMatch(/read-only/i);
    expect(container.textContent).not.toContain(messageText("en", "settings.direct.lead"));
    await click(tabNamed(container, "Browser and SSH"));
    expect(sectionIntro(container)).toEqual(header);
    expect(container.textContent).not.toContain(messageText("en", "settings.remoteAccess.lead"));
    expect(rowsOf(container)).toContain("remote-access.browser-state");
    expect(container.querySelector('input[type="checkbox"], [role="switch"]')).toBeNull();
  }
});

it("shows direct access as off in a browser without an enable switch for an older daemon", async () => {
  const { container } = await mount({ ...pairing, direct: false }, BROWSER);
  expect(directBadge(container)?.textContent).toBe("Off");
  expect(container.querySelector('input[type="checkbox"], [role="switch"]')).toBeNull();
});

it("omits direct settings in a paired window when the daemon withholds access", async () => {
  inRemoteWindow();
  const request = vi.fn(async () => { throw daemonError("direct_forbidden", {}); });
  const daemon = testDaemon({
    request,
    state: { connectionState: "open", remoteAccess: null, host: { ...MACOS_MACHINE.host, direct_access: false } },
  });
  let container!: HTMLElement;
  await act(async () => {
    container = mountHost(<LanguageProvider><RemoteAccessSection /></LanguageProvider>, { platform: REMOTE, daemon });
  });
  expect(container.querySelector('[data-settings-search-id="remote-access.direct"]')).toBeNull();
  expect(request).not.toHaveBeenCalled();
});

interface AccessControlCase {
  via: AccessVia;
  directSwitch: boolean;
  ssh: boolean;
  browser: boolean;
  rotate: boolean;
  pair: boolean;
}

// Also read by access_requests_protect_the_transport_the_user_is_using in apps/daemon/src/protocol/requests/tests.rs.
const accessControlCases = JSON.parse(
  readFileSync(new URL("../../../../apps/daemon/testdata/access_controls_cases.json", pathToFileURL(import.meta.dirname + "/")), "utf8"),
) as AccessControlCase[];
const clientsByAccess: Record<AccessVia, PlatformAdapter[]> = {
  local: [DESKTOP, BROWSER],
  browser: [BROWSER],
  ssh: [REMOTE, BROWSER],
  direct: [REMOTE],
};

it.each(accessControlCases.flatMap((testCase) => clientsByAccess[testCase.via].map((platform) => ({ ...testCase, platform }))))(
  "protects $via on $platform.kind and offers the other listeners' controls",
  async ({ via, platform, directSwitch, ssh, browser, rotate, pair }) => {
    const { container } = await mount(
      { ...BOTH_SERVING, direct: true },
      platform,
      undefined,
      undefined,
      { ...MACOS_MACHINE.host, access_via: via, external_mcp: platform !== DESKTOP },
    );
    expect(container.querySelector('[data-settings-search-id="remote-access.direct"] input[type="checkbox"]') !== null).toBe(directSwitch);
    expect(Boolean(buttonNamed(container, "Pair device"))).toBe(pair);
    expect(tabLabels(container)).toEqual(["Direct connection", "Browser and SSH"]);
    await click(tabNamed(container, "Browser and SSH"));
    expect(Boolean(switchOf(container))).toBe(ssh);
    expect(Boolean(browserSwitch(container))).toBe(browser);
    expect(rowsOf(container).includes("remote-access.browser-port")).toBe(browser);
    expect(rowsOf(container).includes("remote-access.rotate")).toBe(rotate);
    expect(rowsOf(container).includes("remote-access.browser-local")).toBe(platform === DESKTOP);
    expect(rowsOf(container).includes("remote-access.remote-login")).toBe(platform === DESKTOP);
  },
);

it.each([
  { accessVia: "browser", platform: BROWSER, access: remoteAccessOf({ ...BROWSER_SERVING, server_addresses: ["studio.local"] }), host: "studio.local", toggle: switchOf, setting: "set_remote_access" },
  { accessVia: "ssh", platform: REMOTE, access: { ...WITH_DETAILS, browser_port: 3369 }, host: "server", toggle: browserSwitch, setting: "set_browser_access" },
] as const)("names the target host when enabling $setting over $accessVia", async ({ accessVia, platform, access, host, toggle, setting }) => {
  const { container } = await mount(access, platform, undefined, "ssh", { ...MACOS_MACHINE.host, access_via: accessVia });
  await click(toggle(container));
  expect(withoutIsolates(dialog()?.textContent)).toContain(host);
  expect(dialog()?.textContent).toContain(messageText("en", "settings.remoteAccess.confirm.there"));
  expect(request).not.toHaveBeenCalledWith({ type: setting, allowed: true });
  await click(buttonNamed(dialog()!, "Allow"));
  expect(request).toHaveBeenCalledWith({ type: setting, allowed: true });
});

const SERVER_ACCESS = remoteAccessOf({
  remote_setting: false,
  allowed: false,
  state: "off",
  browser_port: 3369,
  browser_allowed: false,
  browser_state: "off",
  connection: { text: "octoboard+ssh://me@build-host:22", qr: ["1"] },
  server_addresses: ["build-host"],
});
const LINUX_SERVER: HostInfo = { ...MACOS_MACHINE.host, os: "linux", application: false };

it.each([
  { route: "SSH forwarding to an always-on Linux socket", access: SERVER_ACCESS, facts: LINUX_SERVER, via: "ssh", target: "build-host" },
  { route: "the daemon's launch port", access: BOTH_SERVING, facts: MACOS_MACHINE.host, via: "local", target: "my-mac.local" },
] as const)("approves a direct device from a browser on $route", async ({ access, facts, via, target }) => {
  const { container } = await mount(
    { ...access, direct: true },
    BROWSER,
    undefined,
    undefined,
    { ...facts, access_via: via },
  );
  await click(buttonNamed(container, "Pair device"));
  expect(chipsOf(dialog()!)).toEqual(expect.arrayContaining(["Blue client", target]));
  expect(dialog()?.textContent).toContain("000 123");
  await click(buttonNamed(dialog()!, "Allow pairing"));
  expect(dialog()).toBeNull();
  expect(container.querySelector("tbody th")?.textContent).toContain("Blue client");
});

it("describes how to connect after enabling an off browser port on the remote host", async () => {
  const { container } = await mount(
    { ...WITH_DETAILS, browser_port: 3369 },
    REMOTE, undefined, "ssh",
    { ...MACOS_MACHINE.host, access_via: "ssh" },
  );
  const row = container.querySelector('[data-settings-search-id="remote-access.browser-allow"]');
  expect(row?.querySelector("input[type=checkbox]")).toHaveProperty("checked", false);
  expect(row?.querySelector("[data-setting-description]")?.textContent).toMatch(/^When enabled, .*remote computer/);
});

it("describes remote browser port and named pipe conflicts on the target computer", async () => {
  const { container } = await mount(
    { ...PORT_TAKEN, state: "failed", failure: { reason: "pipe_failed", detail: "Access is denied" } },
    REMOTE, undefined, "ssh",
    { ...MACOS_MACHINE.host, os: "windows", access_via: "direct" },
  );
  expect(container.querySelector('[data-settings-search-id="remote-access.browser-failed"]')?.textContent)
    .toContain(messageText("en", "settings.remoteAccess.failed.portInUseThere"));
  expect(container.querySelector('[data-settings-search-id="remote-access.failed"]')?.textContent)
    .toContain(messageText("en", "settings.remoteAccess.failed.pipeFailedThere"));
  for (const searchId of ["remote-access.allow", "remote-access.browser-allow"]) {
    expect(switchIn(container, searchId)).toHaveProperty("checked", true);
    expect(container.querySelector(`[data-settings-search-id="${searchId}"] [data-setting-description]`)).toBeNull();
  }
});

it("rotates the key via Direct when the Linux owner's socket is the only way using the key", async () => {
  const { container, daemon } = await mount(
    { ...SERVER_ACCESS, direct: true }, REMOTE, undefined, "ssh", { ...LINUX_SERVER, access_via: "direct" },
  );
  const respond = daemon.request;
  const send = vi.spyOn(daemon, "request").mockImplementation(
    looseRequestSender((body) => body.type === "rotate_owner_key" ? acknowledge(body) : respond(body)),
  );

  expect(container.querySelector('[data-settings-search-id="remote-access.remote-state"]')?.textContent)
    .toContain(messageText("en", "settings.remoteAccess.readOnly.remote.always"));
  expect(switchOf(container)).toBeNull();
  expect(browserSwitch(container)).toHaveProperty("checked", false);
  const rotate = buttonNamed(container, "Rotate key");
  expect(rotate).toBeDefined();
  await click(rotate);
  await click(buttonNamed(dialog()!, "Rotate"));
  expect(send).toHaveBeenCalledWith({ type: "rotate_owner_key" });
});

it("opens SSH for a targeted navigation or a search for the browser key", async () => {
  const linked = await mount(pairing, DESKTOP, undefined, "ssh");
  expect(linked.container.textContent).toContain("Rotate key");
  const filtered = await mount(pairing, DESKTOP, { ids: new Set(["remote-access.rotate"]), groups: new Set(["settings.remoteAccess.group.key"]) });
  expect(filtered.container.textContent).toContain("Rotate key");
});

it("keeps the SSH browser steps with the browser switch even when app connections are off", async () => {
  const { container } = await mount(pairing, DESKTOP, undefined, "ssh");
  expect(groupsOf(container)).toEqual([
    ["settings.remoteAccess.group.login", ["remote-access.remote-login"]],
    ["settings.remoteAccess.group.app", ["remote-access.allow"]],
    ["settings.remoteAccess.group.browsers", ["remote-access.browser-allow", "remote-access.browser-port", "remote-access.browser-local", "remote-access.browser-forward"]],
    ["settings.remoteAccess.group.key", ["remote-access.rotate"]],
  ]);
  expect(container.textContent).toContain("Allow apps to connect over SSH");
  expect(container.textContent).toContain("Open on another device");
  expect(container.textContent).toContain("Step 2.");
});

it("leaves out both browser instructions when browser access is off", async () => {
  const { container } = await mount({ ...pairing, ...BROWSER_OFF }, DESKTOP, undefined, "ssh");
  expect(rowsOf(container)).toEqual(["remote-access.remote-login", "remote-access.allow", "remote-access.browser-allow", "remote-access.browser-port"]);
});

it("lets the local owner compare the exact digits and reject without a text field", async () => {
  const { container } = await mount(pairing);
  await click(buttonNamed(container, "Pair device")!);
  expect(dialog()?.textContent).toContain("Blue client");
  expect(dialog()?.textContent).toContain("000 123");
  const code = dialog()?.querySelector('[role="group"][aria-label="0 0 0 1 2 3"]');
  expect(code?.getAttribute("dir")).toBe("ltr");
  expect(code?.querySelector("[aria-hidden=true]")?.textContent).toBe("000 123");
  expect(dialog()?.querySelector("input")).toBeNull();
  expect(document.activeElement).not.toBe(buttonNamed(dialog()!, "Allow pairing"));
  await click(buttonNamed(dialog()!, "Reject")!);
  expect(dialog()).toBeNull();
  expect(container.textContent).not.toContain("Blue client");
});

it("keeps all eight combinations of direct, app and browser access independent", async () => {
  for (const direct of [false, true]) for (const allowed of [false, true]) for (const browser of [false, true]) {
    const { container } = await mount({ ...(browser ? BROWSER_SERVING : BROWSER_OFF), allowed, state: allowed ? "serving" : "off", direct });
    expect(container.querySelector<HTMLInputElement>("input[type=checkbox]")?.checked).toBe(direct);
    await click(tabNamed(container, "Browser and SSH"));
    expect(switchOf(container).checked).toBe(allowed);
    expect(browserSwitch(container).checked).toBe(browser);
    expect(container.textContent.includes("Open on another device")).toBe(browser);
    await click(tabNamed(container, "Direct connection"));
    expect(container.querySelector<HTMLInputElement>("input[type=checkbox]")?.checked).toBe(direct);
  }
});

it("announces service readiness after focus settles and keeps the code out of the status region", async () => {
  fakeTimers();
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  try {
    const { container } = await mount(pairing);
    await act(async () => { await vi.advanceTimersByTimeAsync(AFTER_FOCUS_MOVE_DELAY_MS); });
    const statuses = () => Array.from(container.querySelectorAll("[role=status]"), (node) => node.textContent).join(" ");
    expect(statuses()).toContain("Connection service Connected");
    await click(buttonNamed(container, "Pair device")!);
    expect(statuses()).not.toContain("000 123");
    await act(async () => {
      dialog()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(dialog()).toBeNull();
    expect(container.textContent).not.toContain("000 123");
  } finally {
    focus.mockRestore();
  }
});

it.each([DESKTOP, REMOTE, BROWSER])("preserves pairing notices across reconnect and opens only the direct tab for owners ($kind)", async (platform) => {
  if (platform.remoteConnection) inRemoteWindow();
  const daemon = testDaemon({ state: { connectionState: "open", host: { ...MACOS_MACHINE.host, direct_access: true } } });
  const open = vi.fn();
  await act(async () => {
    mountHost(<LanguageProvider><DirectPairingNotice openSettings={open} /></LanguageProvider>, { platform, daemon });
    applyDaemonEvent(daemon.store, { type: "direct_device_paired", device: { ...examples.paired.device, name: "\u202Ebad" } });
  });
  expect(dialog()?.textContent).toContain("Unknown device");
  expect(dialog()?.textContent).toContain("Remote window or browser");
  await act(async () => { daemon.store.setState({ connectionState: "reconnecting" }); });
  await act(async () => { daemon.store.setState({ connectionState: "open", snapshotEpoch: 2 }); });
  await click(buttonNamed(dialog()!, "View paired devices")!);
  expect(open).toHaveBeenCalledWith("remote-access", { accessTab: "direct" });
  await act(async () => {
    daemon.store.setState({ host: { ...MACOS_MACHINE.host, direct_access: false } });
    applyDaemonEvent(daemon.store, { type: "direct_device_paired", device: examples.paired.device });
  });
  expect(dialog()?.textContent).toContain("New device paired");
  expect(buttonNamed(dialog()!, "View paired devices")).toBeUndefined();
  await click(buttonNamed(dialog()!, "Close")!);
  expect(open).toHaveBeenCalledTimes(1);
});

it("keeps a malformed device revocable and names it neutrally in both confirmations", async () => {
  const device = { ...examples.paired.device, connected: true, name: "\u202Ebad" };
  const daemon = createFixtureDaemon({
    state: { connectionState: "open", host: { ...MACOS_MACHINE.host, access_via: "local", direct_access: true } },
    direct: { enabled: true, devices: [device] },
  });
  let container!: HTMLElement;
  await act(async () => {
    container = mountHost(<LanguageProvider><RemoteAccessSection /></LanguageProvider>, { platform: DESKTOP, daemon });
  });
  expect(container.textContent).toContain("Unknown device");
  expect(container.textContent).not.toContain("bad");
  await click(container.querySelector<HTMLInputElement>("input[type=checkbox]")!);
  expect(dialog()?.textContent).toContain("Unknown device");
  await click(buttonNamed(dialog()!, "Cancel")!);
  const deviceRow = container.querySelector('table[aria-label="Paired devices"] tbody tr');
  expect(deviceRow?.querySelector("th[scope=row]")?.textContent).toContain("Unknown device");
  expect(deviceRow!.querySelectorAll("button")).toHaveLength(1);
  expect(withoutIsolates(deviceRow!.querySelector("button")?.getAttribute("aria-label"))).toBe("Revoke pairing for Unknown device");
  await click(buttonNamed(deviceRow!, "Revoke")!);
  expect(dialog()?.textContent).toContain("Unknown device");
  await click(buttonNamed(dialog()!, "Revoke")!);
  expect(container.textContent).not.toContain("Unknown device");
});

const directCopy = translatorFor("en");
const DIRECT_DEVICE = examples.paired.device;
const DIRECT_REVISION = examples.status.result.revision;
const RENAMED_REVISION = "revision-after-rename";

async function mountDirectDeviceManagement(renameError?: CodedError) {
  let nextRenameError = renameError;
  let device: DirectDevice | undefined = DIRECT_DEVICE;
  let revision = DIRECT_REVISION;
  const send = vi.fn<RequestHandler>(async (body) => {
    if (body.type !== "direct") return acknowledge(body);
    const { operation } = body;
    switch (operation.kind) {
      case "status":
        return { type: "direct_result", id: null, result: { ...examples.status.result, kind: "status", revision } };
      case "list":
        return { type: "direct_result", id: null, result: { kind: "devices", revision, devices: device ? [device] : [] } };
      case "rename":
        if (nextRenameError) {
          const refusal = nextRenameError;
          nextRenameError = undefined;
          if (refusal.code === "direct_unknown_device") device = undefined;
          throw refusal;
        }
        device = { ...DIRECT_DEVICE, name: operation.name };
        revision = RENAMED_REVISION;
        break;
      case "revoke":
        device = undefined;
        break;
      default:
        throw new Error(`Unexpected Direct operation: ${operation.kind}`);
    }
    // Answer the write without a broadcast so the test proves the UI reloads after the reply.
    return { type: "direct_result", id: null, result: { kind: "applied", revision } };
  });
  const daemon = testDaemon({
    request: send,
    state: { connectionState: "open", host: { ...MACOS_MACHINE.host, direct_access: true, direct_device_rename: true } },
  });
  let container!: HTMLElement;
  await act(async () => {
    container = mountHost(<LanguageProvider><RemoteAccessSection /><ErrorAlerts /></LanguageProvider>, { platform: DESKTOP, daemon });
  });
  const renameElsewhere = (name: string) => act(async () => {
    device = { ...DIRECT_DEVICE, name };
    revision = RENAMED_REVISION;
    applyDaemonEvent(daemon.store, { type: "direct_access_changed", revision });
  });
  return { container, send, renameElsewhere };
}

function chooseDeviceAction(container: HTMLElement, name: string, itemName: string) {
  const triggerName = directCopy("settings.externalMcp.actions", { name });
  const buttons = [...container.querySelectorAll("tbody button")];
  const trigger = buttons.find((button) => withoutIsolates(button.getAttribute("aria-label")) === triggerName);
  expect(trigger, `Expected a menu for "${name}" among ${buttons.map((button) => button.getAttribute("aria-label")).join(", ")}`).toBeDefined();
  press(trigger!, "mouse");
  const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((entry) =>
    (withoutIsolates(entry.getAttribute("aria-label")) ?? entry.textContent) === itemName);
  expect(item, `Expected a menu item named "${itemName}"`).toBeDefined();
  act(() => item!.focus());
  tap(item!, "Enter");
}

const renameDialog = () => document.querySelector<HTMLElement>('[role="dialog"]');

it("labels the current direct device and offers it only Rename while other devices can also be revoked", async () => {
  inRemoteWindow();
  const self = { ...DIRECT_DEVICE, name: "Travel tablet", connected: true, current: true };
  const other = { ...DIRECT_DEVICE, device: "other", name: "Other tablet", connected: true };
  const daemon = createFixtureDaemon({
    state: { connectionState: "open", remoteAccess: pairing, host: { ...MACOS_MACHINE.host, access_via: "direct", direct_access: true, direct_device_rename: true } },
    direct: { enabled: true, devices: [self, other] },
  });
  let container!: HTMLElement;
  await act(async () => {
    container = mountHost(<LanguageProvider><RemoteAccessSection /></LanguageProvider>, { platform: REMOTE, daemon });
  });
  const [currentRow, otherRow] = [...container.querySelectorAll("tbody tr")];
  expect(currentRow?.querySelector("th")?.textContent).toContain(directCopy("settings.direct.current"));
  expect(otherRow?.querySelector("th")?.textContent).toContain(directCopy("settings.direct.ready"));
  expect(otherRow?.querySelector("th")?.textContent).not.toContain(directCopy("settings.direct.current"));

  press(currentRow!.querySelector("button")!, "mouse");
  const items = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
  expect(items.map((item) => item.textContent)).toEqual([directCopy("settings.accounts.renameDefault")]);
  act(() => { items[0]!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
  chooseDeviceAction(container, other.name, directCopy("settings.direct.revokeName", { device: other.name }));
  expect(dialog()?.textContent).toContain(other.name);
  await click(buttonNamed(dialog()!, directCopy("settings.direct.revoke")));
  expect(container.querySelector("tbody")?.textContent).toContain(self.name);
  expect(container.querySelector("tbody")?.textContent).not.toContain(other.name);
});

it("renames a paired device from its row menu and refreshes the name after the daemon applies it", async () => {
  const { container, send } = await mountDirectDeviceManagement();
  const renamed = "Blue travel computer";
  const name = DIRECT_DEVICE.name;
  chooseDeviceAction(container, name, directCopy("settings.accounts.renameDefault"));
  expect(renameDialog()?.textContent).toContain(directCopy("settings.direct.renameTitle"));
  expect(renameDialog()?.textContent).toContain(directCopy("common.name"));
  const field = renameDialog()?.querySelector("input");
  expect(field).toHaveProperty("value", name);
  expect(container.querySelector("tbody th")?.textContent).toContain(name);
  const save = () => buttonNamed(renameDialog()!, directCopy("common.save"));

  for (const [invalid, message] of [["   ", "dialog.nameRequired"], ["\u202Ebad", "settings.direct.invalidName"]] as const) {
    await typeInto(field!, invalid);
    await click(save());
    expect(renameDialog()?.textContent).toContain(directCopy(message));
    expect(send).not.toHaveBeenCalledWith({ type: "direct", operation: expect.objectContaining({ kind: "rename" }) });
  }

  await typeInto(field!, `  ${renamed}  `);
  await click(save());
  expect(send).toHaveBeenCalledWith({ type: "direct", operation: { kind: "rename", device: DIRECT_DEVICE.device, revision: DIRECT_REVISION, name: renamed } });
  expect(renameDialog()).toBeNull();
  expect(container.querySelector("tbody th")?.textContent).toContain(renamed);
  expect(container.querySelector("tbody th")?.textContent).not.toContain(name);

  chooseDeviceAction(container, renamed, directCopy("settings.direct.revokeName", { device: renamed }));
  expect(dialog()?.textContent).toContain(renamed);
  expect(send).not.toHaveBeenCalledWith({ type: "direct", operation: expect.objectContaining({ kind: "revoke" }) });
  await click(buttonNamed(dialog()!, directCopy("settings.direct.revoke"))!);
  expect(send).toHaveBeenCalledWith({ type: "direct", operation: { kind: "revoke", device: DIRECT_DEVICE.device, revision: RENAMED_REVISION } });
  expect(container.textContent).not.toContain(renamed);
});

it.each(["direct_stale", "direct_unknown_device", "direct_forbidden"])("closes the rename form after a %s refusal", async (code) => {
  const refusal = daemonError(code, {});
  const { container, send } = await mountDirectDeviceManagement(refusal);
  const name = DIRECT_DEVICE.name;
  const proposed = "New device name";
  chooseDeviceAction(container, name, directCopy("settings.accounts.renameDefault"));
  await typeInto(renameDialog()!.querySelector("input")!, proposed);
  await click(buttonNamed(renameDialog()!, directCopy("common.save"))!);

  expect(send.mock.calls.map(([body]) => body).filter((body) => body.type === "direct" && body.operation.kind === "rename")).toEqual([
    { type: "direct", operation: { kind: "rename", device: DIRECT_DEVICE.device, revision: DIRECT_REVISION, name: proposed } },
  ]);
  expect(alertWords()).toContain(directCopy("remoteDaemons.direct.renameFailed"));
  expect(alertWords()).toContain(refusal.message);
  expect(renameDialog()).toBeNull();
  if (code === "direct_unknown_device") {
    expect(container.querySelector("tbody th")).toBeNull();
  } else {
    expect(container.querySelector("tbody th")?.textContent).toContain(name);
    expect(container.querySelector("tbody th")?.textContent).not.toContain(proposed);
  }
});

it("keeps the proposed name after a storage error and retries it when the user saves again", async () => {
  const failure = daemonError("store_write_failed", { cause: "other", detail: "Direct connection data is unavailable." });
  const { container, send } = await mountDirectDeviceManagement(failure);
  const name = DIRECT_DEVICE.name;
  const proposed = "Office laptop";
  chooseDeviceAction(container, name, directCopy("settings.accounts.renameDefault"));
  await typeInto(renameDialog()!.querySelector("input")!, proposed);
  const save = () => buttonNamed(renameDialog()!, directCopy("common.save"));
  await click(save());

  expect(alertWords()).toContain(directCopy("remoteDaemons.direct.renameFailed"));
  expect(alertWords()).toContain(failure.message);
  expect(container.querySelector("tbody th")?.textContent).toContain(name);
  expect(renameDialog()?.querySelector("input")).toHaveProperty("value", proposed);
  await click(buttonNamed(dialog()!, directCopy("error.acknowledge"))!);
  expect(dialog()).toBeNull();

  await click(save());
  const rename = { type: "direct", operation: { kind: "rename", device: DIRECT_DEVICE.device, revision: DIRECT_REVISION, name: proposed } };
  expect(send.mock.calls.map(([body]) => body).filter((body) => body.type === "direct" && body.operation.kind === "rename")).toEqual([rename, rename]);
  expect(renameDialog()).toBeNull();
  expect(container.querySelector("tbody th")?.textContent).toContain(proposed);
});

it("withdraws an open rename when a newer revision arrives before saving", async () => {
  const { container, send, renameElsewhere } = await mountDirectDeviceManagement();
  const name = DIRECT_DEVICE.name;
  const current = "Office computer";
  chooseDeviceAction(container, name, directCopy("settings.accounts.renameDefault"));
  expect(renameDialog()?.textContent).toContain(directCopy("settings.direct.renameTitle"));

  await renameElsewhere(current);
  expect(renameDialog()).toBeNull();
  expect(container.querySelector("tbody th")?.textContent).toContain(current);
  expect(send).not.toHaveBeenCalledWith({ type: "direct", operation: expect.objectContaining({ kind: "rename" }) });
  expect(alertWords()).toContain(directCopy("remoteDaemons.direct.renameFailed"));
  expect(alertWords()).toContain(daemonError("direct_stale", {}).message);
});

async function mountDirectFocus(fail?: "enable" | "disable" | "revoke" | "issue" | "approve") {
  fakeTimers();
  const daemon = createFixtureDaemon({
    state: { connectionState: "open", remoteAccess: pairing, host: { ...MACOS_MACHINE.host, access_via: "local", direct_access: true } },
    direct: { enabled: fail !== "enable", devices: fail === "revoke" ? [examples.paired.device] : [], client: examples.pending.result.client },
  });
  const send = daemon.request;
  daemon.request = looseRequestSender(async (body) => {
    if (body.type === "direct" && body.operation.kind === fail) throw new CodedError("Stale", "direct_stale", {});
    return send(body);
  });
  let container!: HTMLElement;
  await act(async () => {
    container = mountHost(
      <LanguageProvider>
        <button data-section-entry>Access</button>
        <SettingsFocusContext.Provider value={() => container.querySelector("[data-section-entry]")}>
          <RemoteAccessSection />
        </SettingsFocusContext.Provider>
        <ErrorAlerts />
      </LanguageProvider>, { daemon, platform: DESKTOP });
  });
  act(() => container.querySelector<HTMLButtonElement>("[data-section-entry]")!.focus());
  return container;
}

async function settleDirectFocus() {
  await act(async () => { await vi.advanceTimersByTimeAsync(MODAL_CLOSE_SETTLE_MS); });
}

async function acknowledgeDirectFailure() {
  expect(errorAlerts.getSnapshot()).toHaveLength(1);
  await click(buttonNamed(dialog()!, "OK")!);
  await settleDirectFocus();
  expect(dialog()).toBeNull();
}

it.each([
  ["enable", "mouse", "Turn on"],
  ["disable", "touch", "Turn off and disconnect"],
] as const)("restores the switch after a failed %s from a %s press", async (operation, pointer, action) => {
  const container = await mountDirectFocus(operation);
  const toggle = container.querySelector<HTMLInputElement>("input[type=checkbox]")!;
  press(container.querySelector(".switch__control")!, pointer);
  await click(buttonNamed(dialog()!, action)!);
  await acknowledgeDirectFailure();
  expect(document.activeElement).toBe(toggle);
});

it.each([
  ["revoke", "Revoke", "Revoke"],
  ["issue", "Pair device", null],
  ["approve", "Pair device", "Allow pairing"],
] as const)("restores the initiating button after a failed %s", async (operation, label, action) => {
  const container = await mountDirectFocus(operation);
  const button = buttonNamed(container, label)!;
  await click(button);
  if (action) await click(buttonNamed(dialog()!, action)!);
  await acknowledgeDirectFailure();
  expect(document.activeElement).toBe(button);
});

it("returns to Pair device when approval adds the first device, even with a section fallback", async () => {
  const container = await mountDirectFocus();
  const button = buttonNamed(container, "Pair device")!;
  await click(button);
  await click(buttonNamed(dialog()!, "Allow pairing")!);
  await settleDirectFocus();
  expect(buttonNamed(container, "Revoke")).toBeDefined();
  expect(document.activeElement).toBe(button);
});
