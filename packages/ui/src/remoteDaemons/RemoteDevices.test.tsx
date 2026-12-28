// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, onTestFinished, vi } from "vitest";

import { partSelector } from "../primitives";
import { errorAlerts } from "../components/alerts/errorAlerts";
import { UnsavedChangesProvider, useUnsavedChangesGuard } from "../components/dialog/UnsavedChanges";
import { closeOpenTooltip, enter, openTooltip } from "../components/hint/tooltipTestSupport";
import { ActionableError } from "../errors/actionableError";
import { setLanguage } from "../i18n/language";
import { LanguageProvider } from "../i18n/react";
import type { PlatformAdapter, RemoteDaemonConnectOutcome, RemoteDaemonHandedOutcome, RemoteDaemonEntry, RemoteDaemonLeftBehind, RemoteDaemonEntryInput, RemoteDaemonSaveOutcome, RemoteDaemonStatus, RemoteDeviceKeyRemoval, RemoteUpdateProgress } from "../platform";
import { acknowledgeAllAlerts } from "../test/alertQueue";
import { fakeTimers, runOutTimers } from "../test/clock";
import { labelledName, optionElements, pickerNamed } from "../test/dom";
import { MAC_HOST } from "../test/hosts";
import { mountHost } from "../test/mountHost";
import { RemoteDevicePage } from "./RemoteDevicePage";
import { RemoteDevicesProvider } from "./RemoteDevices";
import { RemoteDevicesSidebar } from "./RemoteDevicesSidebar";
import { useRemoteDaemons } from "./useRemoteDaemons";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const STAGING: RemoteDaemonEntry = {
  id: "staging",
  name: "Staging",
  host: "staging.example.com",
  port: 22,
  user: "deploy",
  auth: "password",
  keyPath: null,
  fingerprint: null,
  octoboarddPath: null,
  deviceKey: { declined: false, file: null, mark: null },
};
const KEYED: RemoteDaemonEntry = { ...STAGING, id: "keyed", name: "Keyed", auth: "key", keyPath: "~/.ssh/id_ed25519" };
const DEVICE: RemoteDaemonEntry = { ...STAGING, id: "device", name: "Device", auth: "device" };

const list = vi.fn(async (): Promise<RemoteDaemonEntry[]> => [STAGING]);
const status = vi.fn(async (): Promise<RemoteDaemonStatus[]> => []);
const NOT_INSTALLED: RemoteDeviceKeyRemoval = { line: { result: "not_installed" }, privateKeyLeft: null };
const REMOVED: RemoteDeviceKeyRemoval = { line: { result: "removed" }, privateKeyLeft: null };
const LEFT_LINE = { result: "left_on_host", mark: "Octoboard on Desk", file: "~/.ssh/authorized_keys", host: "staging.example.com", user: "deploy", detail: "Unreachable(\"timed out\")" } as const;
const LEFT: RemoteDeviceKeyRemoval = { line: LEFT_LINE, privateKeyLeft: null };
const KEY_KEPT = { service: "app.octoboard.desktop.remote-daemon-key", account: "device", host: "staging.example.com", user: "deploy", detail: "the keychain is locked" };
const save = vi.fn(async (entry: RemoteDaemonEntryInput, _confirmed?: string): Promise<RemoteDaemonSaveOutcome> => ({ entry: { ...entry, id: entry.id ?? "new", deviceKey: { declined: false, file: null, mark: null } }, keyRemoval: NOT_INSTALLED }));
const remove = vi.fn(async (_id: string): Promise<RemoteDeviceKeyRemoval> => NOT_INSTALLED);
const setDeviceKey = vi.fn(async (_id: string, _enabled: boolean): Promise<RemoteDeviceKeyRemoval> => NOT_INSTALLED);
const connect = vi.fn(async (_request: unknown, _onProgress?: (progress: RemoteUpdateProgress) => void): Promise<RemoteDaemonConnectOutcome> => ({ outcome: "opened" }));
const disconnect = vi.fn(async (_id: string) => {});
const showUpdates = vi.fn(async () => {});
const leftBehind = vi.fn(async (): Promise<RemoteDaemonLeftBehind[]> => []);
const notify = vi.fn(async (_notification: { title: string; body: string; target?: string }) => {});
beforeEach(() => {
  setLanguage("en");
  acknowledgeAllAlerts();
  list.mockReset().mockResolvedValue([STAGING]);
  status.mockReset().mockResolvedValue([]);
  save.mockClear();
  remove.mockReset().mockResolvedValue(NOT_INSTALLED);
  setDeviceKey.mockReset().mockResolvedValue(NOT_INSTALLED);
  disconnect.mockClear();
  showUpdates.mockClear();
  connect.mockReset().mockResolvedValue({ outcome: "opened" });
  handOver = undefined;
  launchNotice = undefined;
  chooseNotification = undefined;
  leftBehind.mockReset().mockResolvedValue([]);
  notify.mockClear();
  onShow.mockClear();
  onAttention.mockClear();
  onSelect.mockClear();
});

const onShow = vi.fn();
const onAttention = vi.fn();
const onSelect = vi.fn();
let askForPage: (() => void) | undefined;
let handOver: ((items: RemoteDaemonHandedOutcome[]) => void) | undefined;
let launchNotice: ((ids: string[]) => void) | undefined;
let chooseNotification: ((target: string) => void) | undefined;

const DESKTOP: PlatformAdapter = {
  kind: "tauri",
  host: MAC_HOST,
  remoteDaemons: {
    list: () => list(),
    status: () => status(),
    onChanged: (listener) => {
      void listener;
      return () => {};
    },
    save: (entry, confirmed) => (confirmed === undefined ? save(entry) : save(entry, confirmed)),
    remove: (id) => remove(id),
    setDeviceKey: (id, enabled) => setDeviceKey(id, enabled),
    connect: (...args) => connect(...args),
    disconnect: (id) => disconnect(id),
    leftBehind: () => leftBehind(),
    onLaunchNotice: (listener) => {
      launchNotice = listener;
      return () => {};
    },
    onPageRequested: (listener) => {
      askForPage = listener;
      return () => {};
    },
    onHandedOver: (listener) => {
      handOver = listener;
      return () => {};
    },
    showMainWindow: async () => {},
    showUpdates: () => showUpdates(),
  },
  notifications: {
    ensurePermission: async () => true,
    notify: (notification) => notify(notification),
    onChosen: (listener) => {
      chooseNotification = listener;
      return () => {};
    },
  },
};

/** The window's part of the page: the list it reads, the device it selects, whether a new device's form is open, whether
 * the page shows (a page that is not shown ends the form, as the window's does), and the guard of changes not saved. */
function Harness({ capability, shown = true }: { capability: NonNullable<PlatformAdapter["remoteDaemons"]>; shown?: boolean }) {
  const list = useRemoteDaemons(capability);
  const unsaved = useUnsavedChangesGuard();
  const [chosen, setChosen] = React.useState<string>();
  const [adding, setAdding] = React.useState(false);
  React.useEffect(() => {
    if (!shown) setAdding(false);
  }, [shown]);
  const selectedId = (list.entries.find((entry) => entry.id === chosen) ?? list.entries[0])?.id;
  return (
    <UnsavedChangesProvider guard={unsaved.guard}>
      <RemoteDevicesProvider capability={capability} list={list} selectedId={selectedId} adding={adding} onShow={onShow} onAttention={onAttention} onSelect={(id) => { onSelect(id); setChosen(id); setAdding(false); }} onAdd={() => setAdding(true)} onCancelAdd={() => setAdding(false)}>
        <RemoteDevicesSidebar />
        {shown && <RemoteDevicePage />}
      </RemoteDevicesProvider>
      {unsaved.confirmation}
    </UnsavedChangesProvider>
  );
}

async function mount(platform: PlatformAdapter = DESKTOP) {
  let container!: HTMLElement;
  await act(async () => {
    container = mountHost(<LanguageProvider><Harness capability={platform.remoteDaemons!} /></LanguageProvider>, { platform });
  });
  return container;
}

/** A button's accessible name without the isolates around the names substituted into it. */
const nameOf = (button: Element) => (button.getAttribute("aria-label") ?? "").replace(/[\u2068\u2069]/g, "");
const rowButton = (container: ParentNode, verb: "Connect to" | "Open" | "Remove", name = "Staging") =>
  Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find((button) => nameOf(button) === `${verb} ${name}`)!;
const pressTile = (container: ParentNode, name?: string) => act(async () => rowButton(container, "Connect to", name).click());

const modal = () => [...document.body.querySelectorAll("[role=dialog], [role=alertdialog]")].at(-1) as HTMLElement | undefined;
const buttonNamed = (root: ParentNode, name: string) =>
  Array.from(root.querySelectorAll<HTMLButtonElement>("button")).find((button) => button.textContent?.trim() === name);
const press = (root: ParentNode, name: string) => act(async () => buttonNamed(root, name)!.click());
const firstInput = (root: ParentNode) => root.querySelector<HTMLInputElement>("input")!;
function type(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  return act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const alert = () => errorAlerts.getSnapshot()[0];
const sentRequest = (call = -1) => connect.mock.calls.at(call)![0];

it("asks for the password first, sends it with the request, and refreshes the list once the window is open", async () => {
  const container = await mount();
  await pressTile(container);
  expect(connect).not.toHaveBeenCalled();
  expect(modal()!.textContent).toContain("never saved");
  await type(firstInput(modal()!), "hunter2");
  await press(modal()!, "Connect");
  expect(connect).toHaveBeenCalledTimes(1);
  expect(sentRequest()).toEqual({ id: "staging", secret: "hunter2", confirmFingerprint: null, action: null, browser: false });
  expect(list).toHaveBeenCalledTimes(2);
  expect(modal()).toBeUndefined();
});

it("tries a key without a secret and asks for the passphrase when the shell does", async () => {
  list.mockResolvedValue([KEYED]);
  connect.mockResolvedValueOnce({ outcome: "secret_needed", kind: "passphrase" });
  const container = await mount();
  await pressTile(container, "Keyed");
  expect(sentRequest()).toEqual({ id: "keyed", secret: null, confirmFingerprint: null, action: null, browser: false });
  expect(modal()!.textContent).toContain("Enter private key passphrase");
  await type(firstInput(modal()!), "open sesame");
  await press(modal()!, "Connect");
  expect(connect).toHaveBeenCalledTimes(2);
  // The passphrase is its own field of the request: `secret` is a password or a pasted key's text.
  expect(sentRequest()).toEqual({ id: "keyed", secret: null, passphrase: "open sesame", confirmFingerprint: null, action: null, browser: false });
});

it("connects with this computer's key without asking, and asks for the password once the server refuses the key", async () => {
  list.mockResolvedValue([DEVICE]);
  connect.mockResolvedValueOnce({ outcome: "device_key_refused", kind: "password" });
  const container = await mount();
  await pressTile(container, "Device");
  expect(sentRequest()).toEqual({ id: "device", secret: null, confirmFingerprint: null, action: null, browser: false });
  expect(modal()!.textContent).toContain("Enter password");
  expect(modal()!.textContent).toContain("The server no longer accepts this computer’s key. Sign in with the password instead.");
  await type(firstInput(modal()!), "hunter2");
  await press(modal()!, "Connect");
  expect(connect).toHaveBeenCalledTimes(2);
  expect(sentRequest()).toEqual({ id: "device", secret: "hunter2", confirmFingerprint: null, action: null, browser: false });
});

it("says whose this computer's key is where it was added for another account than the device now signs in to", async () => {
  list.mockResolvedValue([DEVICE]);
  connect.mockResolvedValueOnce({ outcome: "device_key_elsewhere", kind: "password", host: "old.example.com", user: "deploy", signsInAs: "guest" });
  const container = await mount();
  await pressTile(container, "Device");
  expect(modal()!.textContent).toContain("Enter password");
  expect(modal()!.textContent).toContain("This computer’s key was added for deploy@old.example.com, but connections to this remote device now sign in as another user. Sign in with the password instead.");
  // The user the connection resolved, not the one the list was read with.
  expect(modal()!.textContent).toContain("guest");
  await type(firstInput(modal()!), "hunter2");
  await press(modal()!, "Connect");
  expect(sentRequest()).toEqual({ id: "device", secret: "hunter2", confirmFingerprint: null, action: null, browser: false });
});

it("asks for the private key once the server refuses a key installed after a pasted key, then for its passphrase", async () => {
  list.mockResolvedValue([{ ...DEVICE, deviceKey: { declined: false, file: "~/.ssh/authorized_keys", mark: "Octoboard on Desk", previousAuth: "keyText" } }]);
  connect.mockResolvedValueOnce({ outcome: "device_key_refused", kind: "keyText" }).mockResolvedValueOnce({ outcome: "secret_needed", kind: "passphrase" });
  const container = await mount();
  await pressTile(container, "Device");
  expect(sentRequest()).toEqual({ id: "device", secret: null, confirmFingerprint: null, action: null, browser: false });
  expect(modal()!.textContent).toContain("Paste private key");
  expect(textarea(modal()!).placeholder).toBe("-----BEGIN OPENSSH PRIVATE KEY-----\n*****\n-----END OPENSSH PRIVATE KEY-----");
  expect(textarea(modal()!).value).toBe("");
  expect(modal()!.textContent).toContain("The server no longer accepts this computer’s key. Paste the private key instead.");
  expect(modal()!.textContent).not.toContain("password");
  await type(textarea(modal()!), KEY_TEXT);
  await press(modal()!, "Connect");
  expect(sentRequest()).toEqual({ id: "device", secret: KEY_TEXT, confirmFingerprint: null, action: null, browser: false });
  expect(modal()!.textContent).toContain("Enter private key passphrase");
  await type(firstInput(modal()!), "open sesame");
  await press(modal()!, "Connect");
  expect(sentRequest()).toEqual({ id: "device", secret: KEY_TEXT, passphrase: "open sesame", confirmFingerprint: null, action: null, browser: false });
});

it("tells a failed sign-in of a key installed after a pasted key in the pasted key's words", async () => {
  list.mockResolvedValue([{ ...DEVICE, deviceKey: { declined: false, file: null, mark: null, previousAuth: "keyText" } }]);
  connect.mockResolvedValueOnce({ outcome: "auth_failed", detail: "denied" });
  const container = await mount();
  await pressTile(container, "Device");
  expect(alert().message).toContain("Check the user and the pasted private key.");
});

const PASTED: RemoteDaemonEntry = { ...STAGING, id: "pasted", name: "Pasted", auth: "keyText" };
const KEY_TEXT = "-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----\n";
const textarea = (root: ParentNode) => root.querySelector<HTMLTextAreaElement>("textarea")!;

it("asks for a pasted key's text before connecting, then for its passphrase when the shell asks, sending both and keeping neither", async () => {
  list.mockResolvedValue([PASTED]);
  connect.mockResolvedValueOnce({ outcome: "secret_needed", kind: "passphrase" });
  const container = await mount();
  await pressTile(container, "Pasted");
  expect(connect).not.toHaveBeenCalled();
  expect(modal()!.textContent).toContain("Paste private key");
  expect(textarea(modal()!).placeholder).toBe("-----BEGIN OPENSSH PRIVATE KEY-----\n*****\n-----END OPENSSH PRIVATE KEY-----");
  expect(textarea(modal()!).value).toBe("");
  await type(textarea(modal()!), KEY_TEXT);
  await press(modal()!, "Connect");
  expect(sentRequest()).toEqual({ id: "pasted", secret: KEY_TEXT, confirmFingerprint: null, action: null, browser: false });
  expect(modal()!.textContent).toContain("Enter private key passphrase");
  await type(firstInput(modal()!), "open sesame");
  await press(modal()!, "Connect");
  expect(connect).toHaveBeenCalledTimes(2);
  expect(sentRequest()).toEqual({ id: "pasted", secret: KEY_TEXT, passphrase: "open sesame", confirmFingerprint: null, action: null, browser: false });
  expect(modal()).toBeFalsy();
});

const AUTO: RemoteDaemonEntry = { ...STAGING, id: "auto", name: "Auto", host: "myserver", user: "", port: null, auth: "auto" };

it("connects an automatic entry without asking for anything, and never offers it this computer's key", async () => {
  list.mockResolvedValue([AUTO]);
  const container = await mount();
  expect(container.querySelector("main input[role=\"switch\"]")).toBeNull();
  expect(container.querySelector("header")!.textContent).toContain("myserver");
  expect(container.querySelector("header")!.textContent).not.toContain("@");
  expect(container.querySelector("header")!.textContent).not.toContain("myserver:");
  await pressTile(container, "Auto");
  expect(sentRequest()).toEqual({ id: "auto", secret: null, confirmFingerprint: null, action: null, browser: false });
  expect(modal()).toBeFalsy();
});

it("never offers this computer's key to a key file entry, which signs in with a key the server accepts already", async () => {
  list.mockResolvedValue([KEYED]);
  const container = await mount();
  expect(container.querySelector("main input[role=\"switch\"]")).toBeNull();
  expect(container.textContent).not.toContain("This computer’s key");
});

it("asks a password entry that leaves the user blank for the password without naming a user", async () => {
  list.mockResolvedValue([{ ...STAGING, user: "" }]);
  const container = await mount();
  await pressTile(container);
  const asked = modal()!.textContent!.replace(/[\u2066-\u2069]/g, "");
  expect(asked).toContain("Sign in to Staging.");
  expect(asked).not.toContain(" as ");
});

it.each([[null, "myserver"], [2200, "myserver:2200"]] as const)("names the address a refused connection could not reach as the host alone where the port is left blank (%s)", async (port, address) => {
  list.mockResolvedValue([{ ...AUTO, port }]);
  connect.mockResolvedValueOnce({ outcome: "unreachable", detail: "connection refused" });
  const container = await mount();
  await pressTile(container, "Auto");
  const message = (alert().error as ActionableError).message.replace(/[\u2066-\u2069]/g, "");
  expect(message).toContain(address);
  if (port === null) expect(message).not.toContain("myserver:");
});

/** Signs in to Staging with the password, which the shell answers by asking about this computer's key. */
async function offeredKey(container: HTMLElement) {
  connect.mockResolvedValueOnce({ outcome: "device_key_offered", mark: "Octoboard on Desk", file: "~/.ssh/authorized_keys" });
  await pressTile(container);
  await type(firstInput(modal()!), "hunter2");
  await press(modal()!, "Connect");
}

it("asks before this computer's key is installed, naming the line, the file and the server, and installs it on a yes", async () => {
  const container = await mount();
  await offeredKey(container);
  // Asked without the answer: the shell wrote nothing.
  expect(sentRequest()).toEqual({ id: "staging", secret: "hunter2", confirmFingerprint: null, action: null, browser: false });
  const shown = () => modal()!.textContent!.replace(/[\u2068\u2069]/g, "");
  expect(shown()).toContain("Turn on quick sign-in?");
  expect(shown()).toContain("Add a key of this computer’s own to Staging, so the next connection does not ask for the password again.");
  expect(shown()).toContain("The public key is added to the server, and the private key is kept in the system’s credential store on this computer.");
  // The details are folded under Learn more, and opening them answers nothing.
  const details = buttonNamed(modal()!, "Learn more")!;
  expect(details.getAttribute("aria-expanded")).toBe("false");
  await press(modal()!, "Learn more");
  expect(details.getAttribute("aria-expanded")).toBe("true");
  expect(connect).toHaveBeenCalledTimes(1);
  expect(shown()).toContain("Adding it writes one line to ~/.ssh/authorized_keys for deploy@staging.example.com: this computer’s public key, marked Octoboard on Desk.");
  expect(shown()).toContain("Removing this remote device, or turning its key off, removes the line from the server and the private key from this computer.");
  expect(shown()).toContain("you are not asked again");
  // Its buttons are the two answers; the way out is the close button.
  expect(buttonNamed(modal()!, "Cancel")).toBeUndefined();
  // It came up by itself after the connection's seconds, so an Enter meant for something else answers nothing.
  expect(document.activeElement).not.toBe(buttonNamed(modal()!, "Add key"));
  await press(modal()!, "Add key");
  expect(connect).toHaveBeenCalledTimes(2);
  expect(sentRequest()).toEqual({ id: "staging", secret: "hunter2", confirmFingerprint: null, action: null, browser: false, deviceKey: true });
  expect(modal()).toBeUndefined();
});

it("installs nothing on a no, connecting again with the password and the answer for the shell to remember", async () => {
  const container = await mount();
  await offeredKey(container);
  await press(modal()!, "Do not add");
  expect(connect).toHaveBeenCalledTimes(2);
  expect(sentRequest()).toEqual({ id: "staging", secret: "hunter2", confirmFingerprint: null, action: null, browser: false, deviceKey: false });
  expect(modal()).toBeUndefined();
});

const OFFICE: RemoteDaemonEntry = { ...DEVICE, id: "office", name: "Office", fingerprint: "SHA256:office", deviceKey: { ...DEVICE.deviceKey, place: { host: "staging.example.com", port: 22, user: "deploy", fingerprint: "SHA256:office", signedIn: true } } };
const NEW_DEVICE: RemoteDaemonEntry = { ...STAGING, id: "new", name: "box.example.com", host: "box.example.com", port: null, user: "" };

/** Adds a device at another address that signs in with the key of Office, whose page is then shown. */
async function addWithOfficeKey() {
  list.mockResolvedValue([OFFICE]);
  const container = await mount();
  await act(async () => Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find((button) => nameOf(button) === "Add remote device" || button.textContent === "Add remote device")!.click());
  const host = Array.from(container.querySelectorAll<HTMLInputElement>("input")).find((input) => input.labels?.[0]?.textContent === "Host")!;
  await type(host, "box.example.com");
  await act(async () => Array.from(container.querySelectorAll<HTMLInputElement>("input[type=radio]")).find((input) => input.labels?.[0]?.textContent?.startsWith("Key of a saved device"))!.click());
  await act(async () => pickerNamed("Saved device")!.click());
  await act(async () => optionElements().find((option) => option.textContent?.startsWith("Office"))!.click());
  list.mockResolvedValue([OFFICE, NEW_DEVICE]);
  await press(container, "Save");
  return container;
}

const LENT_REQUEST = { id: "new", secret: null, confirmFingerprint: null, action: null, browser: false, lentBy: "office" };
const OFFERED = { outcome: "device_key_offered", mark: "Octoboard on Desk", file: "~/.ssh/authorized_keys" } as const;
const shownText = () => modal()!.textContent!.replace(/[\u2068\u2069]/g, "");

it("signs a new device in once with the key of the saved one chosen for it, and asks for one of its own", async () => {
  const container = await addWithOfficeKey();
  // Saving connects to nothing.
  expect(connect).not.toHaveBeenCalled();
  expect(save.mock.calls.at(-1)![0]).toMatchObject({ id: null, host: "box.example.com", auth: "password" });
  connect.mockResolvedValueOnce(OFFERED);
  await pressTile(container, "box.example.com");
  expect(sentRequest()).toEqual(LENT_REQUEST);
  expect(shownText()).toContain("This connection signed in with the key of Office. Add a separate key to box.example.com, for later connections to sign in with.");
  // What a no comes to is in sight, unlike for a device whose next connection signs in as this one.
  expect(shownText()).toContain("this connection stays open until it drops, and the next one asks for the password.");
  list.mockResolvedValue([OFFICE, { ...NEW_DEVICE, auth: "device" }]);
  await press(modal()!, "Add key");
  expect(sentRequest()).toEqual({ ...LENT_REQUEST, deviceKey: true });
  // From then on it signs in by itself.
  await pressTile(container, "box.example.com");
  expect(sentRequest()).toEqual({ id: "new", secret: null, confirmFingerprint: null, action: null, browser: false });
});

it("asks for the password at the next connection once a separate key was turned down", async () => {
  const container = await addWithOfficeKey();
  connect.mockResolvedValueOnce(OFFERED);
  await pressTile(container, "box.example.com");
  await press(modal()!, "Do not add");
  expect(sentRequest()).toEqual({ ...LENT_REQUEST, deviceKey: false });
  await pressTile(container, "box.example.com");
  expect(connect).toHaveBeenCalledTimes(2);
  expect(modal()!.textContent).toContain("Enter password");
});

it("uses the chosen device's key again after a failure or a question closed, and not once that device has none", async () => {
  const container = await addWithOfficeKey();
  connect.mockResolvedValueOnce({ outcome: "unreachable", detail: "timed out" }).mockResolvedValueOnce(OFFERED);
  await pressTile(container, "box.example.com");
  acknowledgeAllAlerts();
  await pressTile(container, "box.example.com");
  expect(sentRequest()).toEqual(LENT_REQUEST);
  await act(async () => modal()!.querySelector<HTMLButtonElement>("[aria-label=Close]")!.click());
  expect(connect).toHaveBeenCalledTimes(2);
  // The same connection asked for from a menu, which the shell answers by asking for the password.
  list.mockResolvedValue([NEW_DEVICE]);
  connect.mockResolvedValueOnce({ outcome: "unreachable", detail: "timed out" });
  await act(async () => handOver!([{ id: "new", outcome: { outcome: "secret_needed", kind: "password" } }]));
  expect(sentRequest()).toEqual(LENT_REQUEST);
  await pressTile(container, "box.example.com");
  expect(connect).toHaveBeenCalledTimes(3);
  expect(modal()!.textContent).toContain("Enter password");
});

it.each([
  [{ reason: "gone" }, "no longer has a key this computer can use"],
  [{ reason: "not_proven" }, "Connect to that device once first"],
  [{ reason: "account", lender: "deploy", entry: "root" }, "The key signs in as deploy, and this device is set to sign in as root."],
  [{ reason: "host_key", expected: "SHA256:office", actual: "SHA256:other" }, "so the key was not used"],
  [{ reason: "refused" }, "does not accept the key of the device you chose"],
] as const)("says why the chosen device's key was not used: %o", async (problem, message) => {
  const container = await addWithOfficeKey();
  connect.mockResolvedValueOnce({ outcome: "lent_key_unavailable", problem });
  await pressTile(container, "box.example.com");
  expect((alert().error as ActionableError).message.replace(/[\u2066-\u2069]/g, "")).toContain(message);
  // The password is not asked for in its place: the host may be the wrong one.
  expect(modal()?.textContent ?? "").not.toContain("Enter password");
});

it("names the line that may have stayed where the separate key was cut short", async () => {
  const container = await addWithOfficeKey();
  const lineLeft = { mark: "Octoboard on Desk", file: "~/.ssh/authorized_keys", host: "box.example.com", user: "deploy" };
  connect.mockResolvedValueOnce({ outcome: "own_key_not_installed", detail: "channel closed", lineLeft });
  await pressTile(container, "box.example.com");
  const message = (alert().error as ActionableError).message.replace(/[\u2066-\u2069]/g, "");
  expect(message).toContain("The key of the device you chose stays the same.");
  expect(message).toContain("the line marked Octoboard on Desk may still be in ~/.ssh/authorized_keys for deploy there");
});

it("says that another change held the server's keys, and names the folder only where one can stay behind", async () => {
  const container = await addWithOfficeKey();
  const told = async (folder: string | null) => {
    connect.mockResolvedValueOnce({ outcome: "own_key_not_installed", detail: "busy", lineLeft: null, locked: { folder } });
    await pressTile(container, "box.example.com");
    const message = (alert().error as ActionableError).message.replace(/[\u2066-\u2069]/g, "");
    acknowledgeAllAlerts();
    return message;
  };
  const posix = await told("~/.ssh/authorized_keys.octoboard-lock");
  expect(posix).toContain("Another change to the server’s authorized keys was under way, so nothing was changed.");
  expect(posix).toContain("left the folder ~/.ssh/authorized_keys.octoboard-lock on the server. Make sure that nobody is adding or removing a key there");
  expect(posix).toContain("Wait a moment before you try again.");
  expect(await told(null)).not.toContain("folder");
});

it("says why a line stays where another change held the server's keys while this computer's was removed", async () => {
  list.mockResolvedValue([DEVICE]);
  const container = await mount();
  await act(async () => rowButton(container, "Remove", "Device").click());
  remove.mockResolvedValueOnce({ line: { ...LEFT_LINE, locked: { folder: "~/.ssh/authorized_keys.octoboard-lock" } }, privateKeyLeft: null });
  await press(modal()!, "Remove");
  const message = (alert().error as ActionableError).message;
  expect(message).toContain("Another change to the server’s authorized keys was under way");
  expect(message).toContain("Make sure that nobody is adding or removing a key there");
});

it("says that other devices keep their keys when one is removed, where another has one", async () => {
  list.mockResolvedValue([DEVICE, OFFICE]);
  const container = await mount();
  await act(async () => rowButton(container, "Remove", "Device").click());
  expect(modal()!.textContent).toContain("Other devices keep their own keys.");
});

it("words the question about this computer's key for an entry that signs in with pasted private key text", async () => {
  list.mockResolvedValue([PASTED]);
  connect.mockResolvedValueOnce({ outcome: "device_key_offered", mark: "Octoboard on Desk", file: "~/.ssh/authorized_keys" });
  const container = await mount();
  await pressTile(container, "Pasted");
  await type(textarea(modal()!), KEY_TEXT);
  await press(modal()!, "Connect");
  expect(modal()!.textContent!.replace(/[\u2068\u2069]/g, "")).toContain("Add a key of this computer’s own to Pasted, so the next connection does not ask you to paste the private key again.");
});

it("words the question offered again, once the key is refused, in what the entry signed in with before the key", async () => {
  list.mockResolvedValue([{ ...DEVICE, deviceKey: { declined: false, file: null, mark: null, previousAuth: "keyText" } }]);
  connect
    .mockResolvedValueOnce({ outcome: "device_key_refused", kind: "keyText" })
    .mockResolvedValueOnce({ outcome: "device_key_offered", mark: "Octoboard on Desk", file: "~/.ssh/authorized_keys" });
  const container = await mount();
  await pressTile(container, "Device");
  await type(textarea(modal()!), KEY_TEXT);
  await press(modal()!, "Connect");
  const shown = modal()!.textContent!.replace(/[\u2068\u2069]/g, "");
  expect(shown).toContain("Add a key of this computer’s own to Device, so the next connection does not ask you to paste the private key again.");
  expect(shown).not.toContain("password");
});

it("words the question offered again, once the key is refused, for the password where the entry signed in with one before the key", async () => {
  list.mockResolvedValue([DEVICE]);
  connect
    .mockResolvedValueOnce({ outcome: "device_key_refused", kind: "password" })
    .mockResolvedValueOnce({ outcome: "device_key_offered", mark: "Octoboard on Desk", file: "~/.ssh/authorized_keys" });
  const container = await mount();
  await pressTile(container, "Device");
  await type(firstInput(modal()!), "hunter2");
  await press(modal()!, "Connect");
  expect(modal()!.textContent!.replace(/[\u2068\u2069]/g, "")).toContain("Add a key of this computer’s own to Device, so the next connection does not ask for the password again.");
});

it("ends the connection when the question about this computer's key is closed, sending no answer", async () => {
  const container = await mount();
  await offeredKey(container);
  await act(async () => modal()!.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!.click());
  expect(modal()).toBeUndefined();
  expect(connect).toHaveBeenCalledTimes(1);
});

it("asks about this computer's key for the browser's connection too, and holds the answered one for the browser", async () => {
  connect.mockResolvedValueOnce({ outcome: "generation_mismatch", remoteGeneration: 1, localGeneration: 2, remoteVersion: "0.9.0", localVersion: "1.0.0", updateOffered: false });
  connect.mockResolvedValueOnce({ outcome: "device_key_offered", mark: "Octoboard on Desk", file: "~/.ssh/authorized_keys" });
  const container = await mount();
  await pressTile(container);
  await type(firstInput(modal()!), "hunter2");
  await press(modal()!, "Connect");
  await press(modal()!, "Open in browser");
  await press(modal()!, "Do not add");
  expect(sentRequest()).toEqual({ id: "staging", secret: "hunter2", confirmFingerprint: null, action: null, browser: true, deviceKey: false });
});

it("takes up the question about this computer's key a connection made from a menu was left with", async () => {
  list.mockResolvedValue([KEYED]);
  await mount();
  await act(async () => handOver!([{ id: "keyed", outcome: { outcome: "device_key_offered", mark: "Octoboard on Desk", file: "~/.ssh/authorized_keys" } }]));
  expect(modal()!.textContent).toContain("Turn on quick sign-in?");
  await press(modal()!, "Add key");
  expect(sentRequest()).toEqual({ id: "keyed", secret: null, confirmFingerprint: null, action: null, browser: false, deviceKey: true });
});

const keySwitch = (container: ParentNode) => container.querySelector<HTMLInputElement>('main input[role="switch"]')!;
/** The accessible description of the key's switch: the text of what its `aria-describedby` names. */
const keyDescription = (container: ParentNode) => document.getElementById(keySwitch(container).getAttribute("aria-describedby") ?? "")?.textContent?.replace(/[\u2068\u2069]/g, "");
const INSTALLED: RemoteDaemonEntry = { ...DEVICE, deviceKey: { declined: false, file: "~/.ssh/authorized_keys", mark: "Octoboard on Desk" } };

it("says where this computer's key is installed, with its switch on, and how a daemon without it signs in", async () => {
  list.mockResolvedValue([INSTALLED, STAGING]);
  const container = await mount();
  const page = () => container.querySelector("main")!.textContent!.replace(/[\u2068\u2069]/g, "");
  expect(keySwitch(container).checked).toBe(true);
  const INSTALLED_LINE = "Added for deploy@staging.example.com. Connections from this computer sign in with it without asking for a password or passphrase.";
  expect(page()).toContain(INSTALLED_LINE);
  // The switch is on in two states: its line is its accessible description, which tells them apart.
  expect(keyDescription(container)).toBe(INSTALLED_LINE);
  expect(page()).toContain("Connections sign in with this computer’s key.");
  expect(container.querySelector("main input[type=radio]")).toBeNull();
  // One without the key says how it signs in, and that the next connection asks.
  await act(async () => rowNamed(container, "Staging").click());
  expect(keySwitch(container).checked).toBe(true);
  expect(page()).toContain("Not added yet. The next connection asks before adding it to the server.");
  expect(keyDescription(container)).toBe("Not added yet. The next connection asks before adding it to the server.");
  expect([...container.querySelectorAll<HTMLInputElement>("main input[type=radio]")].find((radio) => radio.checked)!.labels![0].textContent).toBe("Password");
});

it("names the user the SSH config gives where the entry leaves it blank, as the clean-up does", async () => {
  list.mockResolvedValue([{ ...INSTALLED, user: "", signsInAs: "deploy" }]);
  const container = await mount();
  expect(container.querySelector("main")!.textContent!.replace(/[\u2068\u2069]/g, "")).toContain("Added for deploy@staging.example.com.");
});

it("asks for the password as the user the SSH config gives, and offers the key for that user, where the entry leaves the user blank", async () => {
  list.mockResolvedValue([{ ...STAGING, user: "", signsInAs: "deploy" }]);
  const container = await mount();
  connect.mockResolvedValueOnce({ outcome: "device_key_offered", mark: "Octoboard on Desk", file: "~/.ssh/authorized_keys" });
  await pressTile(container);
  expect(modal()!.textContent!.replace(/[\u2066-\u2069]/g, "")).toContain("Sign in to Staging as deploy.");
  await type(firstInput(modal()!), "hunter2");
  await press(modal()!, "Connect");
  await press(modal()!, "Learn more");
  expect(modal()!.textContent!.replace(/[\u2066-\u2069]/g, "")).toContain("for deploy@staging.example.com");
});

it("counts a key an earlier version installed as installed, though nothing says where its line is", async () => {
  list.mockResolvedValue([DEVICE]);
  const container = await mount();
  expect(keySwitch(container).checked).toBe(true);
  expect(container.querySelector("main")!.textContent).toContain("Added for");
});

it("turns an installed key off only after asking, removing it from the server and keeping the remote device", async () => {
  list.mockResolvedValue([INSTALLED]);
  setDeviceKey.mockResolvedValue(REMOVED);
  const container = await mount();
  await act(async () => keySwitch(container).click());
  expect(setDeviceKey).not.toHaveBeenCalled();
  const question = modal()!.textContent!;
  expect(question).toContain("Turn off this computer’s key");
  expect(question).toContain("This computer’s key will be removed from");
  expect(question).toContain("Its line is taken out of the server’s authorized keys, and the private key is removed from this computer. Later connections ask for the password.");
  list.mockResolvedValue([{ ...STAGING, id: "device", name: "Device", deviceKey: { declined: true, file: null, mark: null } }]);
  await press(modal()!, "Turn off and remove");
  expect(setDeviceKey).toHaveBeenCalledExactlyOnceWith("device", false);
  expect(remove).not.toHaveBeenCalled();
  expect(modal()).toBeUndefined();
  expect(errorAlerts.getSnapshot()).toEqual([]);
  // The remote daemon stays, its switch off, saying what turning it on does.
  expect(heading(container)).toBe("Device");
  expect(keySwitch(container).checked).toBe(false);
  const OFF_LINE = "Once this is on, the next connection asks before adding this computer’s key to the server. Once it is added, later connections sign in with it.";
  expect(container.querySelector("main")!.textContent).toContain(OFF_LINE);
  expect(keyDescription(container)).toBe(OFF_LINE);
});

it("says turning off a key installed after a pasted key goes back to pasting the key", async () => {
  list.mockResolvedValue([{ ...INSTALLED, deviceKey: { ...INSTALLED.deviceKey, previousAuth: "keyText" } }]);
  const container = await mount();
  expect(container.querySelector("main")!.textContent).toContain("To use private key text or a private key file instead, turn the key off.");
  await act(async () => keySwitch(container).click());
  expect(modal()!.textContent).toContain("Later connections ask you to paste the private key.");
  expect(modal()!.textContent).not.toContain("password");
});

it("leaves an installed key as it is when turning it off is cancelled", async () => {
  list.mockResolvedValue([INSTALLED]);
  const container = await mount();
  await act(async () => keySwitch(container).click());
  await press(modal()!, "Cancel");
  expect(setDeviceKey).not.toHaveBeenCalled();
  expect(keySwitch(container).checked).toBe(true);
});

it("turns a declined key on again at once, which installs nothing until the next connection asks", async () => {
  const declined = { ...STAGING, deviceKey: { declined: true, file: null, mark: null } };
  list.mockResolvedValue([declined]);
  const container = await mount();
  expect(keySwitch(container).checked).toBe(false);
  list.mockResolvedValue([STAGING]);
  await act(async () => keySwitch(container).click());
  expect(setDeviceKey).toHaveBeenCalledExactlyOnceWith("staging", true);
  expect(modal()).toBeUndefined();
  expect(keySwitch(container).checked).toBe(true);
  // Off again, with nothing installed, asks nothing either.
  await act(async () => keySwitch(container).click());
  expect(setDeviceKey).toHaveBeenLastCalledWith("staging", false);
  expect(modal()).toBeUndefined();
});

it("raises an alert when the switch of this computer's key fails", async () => {
  const declined = { ...STAGING, deviceKey: { declined: true, file: null, mark: null } };
  list.mockResolvedValue([declined]);
  setDeviceKey.mockRejectedValue(new Error("cannot write"));
  const container = await mount();
  await act(async () => keySwitch(container).click());
  expect(alert().title).toBe("Could not change this computer’s key");
});

/** What the alert about a line left on a server says, without the isolates around what is substituted into it. */
const leftMessage = () => (alert().error as ActionableError).message.replace(/[\u2068\u2069]/g, "");

it.each<{ result: RemoteDeviceKeyRemoval; title: string; message: string; detail: string }>([
  {
    result: LEFT,
    title: "Could not remove this computer’s key from the server",
    message: "This computer’s key could not be removed from staging.example.com, so the line marked Octoboard on Desk may still be in ~/.ssh/authorized_keys for deploy there. If it is, delete it on the server to remove the key. The private key was removed from this computer.",
    detail: "Unreachable(\"timed out\")",
  },
  {
    result: { line: { result: "removed" }, privateKeyLeft: KEY_KEPT },
    title: "Could not remove this computer’s private key",
    message: "The system’s credential store did not remove the private key kept for deploy on staging.example.com. Remove it there yourself: its item is app.octoboard.desktop.remote-daemon-key, with the account device.",
    detail: "the keychain is locked",
  },
  {
    result: { line: { result: "file_incomplete", host: "staging.example.com", user: "deploy", copy: "/tmp/tmp.Ab12/before", detail: ".ssh/authorized_keys may be incomplete" }, privateKeyLeft: null },
    title: "The server’s authorized keys may be incomplete",
    message: "Removing this computer’s key from staging.example.com was cut short while the authorized keys of deploy were being rewritten, so keys may be missing from them. Their earlier content is kept on the server in /tmp/tmp.Ab12/before. Restore the file from that copy: until then, the keys it held may not sign in.",
    detail: ".ssh/authorized_keys may be incomplete",
  },
])("reports a single alert when turning off a key — $title", async ({ result, title, message, detail }) => {
  list.mockResolvedValue([INSTALLED]);
  setDeviceKey.mockResolvedValue(result);
  const container = await mount();
  await act(async () => keySwitch(container).click());
  await press(modal()!, "Turn off and remove");
  expect(errorAlerts.getSnapshot()).toHaveLength(1);
  expect(alert().title).toBe(title);
  expect(leftMessage()).toBe(message);
  expect((alert().error as ActionableError).detail).toBe(detail);
});

it("tells of both where the line stays on the server and the private key stays on this computer", async () => {
  list.mockResolvedValue([INSTALLED]);
  remove.mockResolvedValue({ line: LEFT_LINE, privateKeyLeft: KEY_KEPT });
  const container = await mount();
  await act(async () => rowButton(container, "Remove", "Device").click());
  list.mockResolvedValue([]);
  await press(modal()!, "Remove");
  const [line, key] = errorAlerts.getSnapshot();
  expect(line.title).toBe("Could not remove this computer’s key from the server");
  // The private key was not removed, so the alert about the line does not say it was.
  expect((line.error as ActionableError).message).not.toContain("The private key was removed from this computer.");
  expect(key.title).toBe("Could not remove this computer’s private key");
});

it("says removing a remote device with this computer's key removes the key too, and tells of a line left behind", async () => {
  list.mockResolvedValue([INSTALLED]);
  // A key an earlier version installed: the shell does not know its file.
  remove.mockResolvedValue({ line: { ...LEFT_LINE, file: null }, privateKeyLeft: null });
  const container = await mount();
  await act(async () => rowButton(container, "Remove", "Device").click());
  expect(modal()!.textContent).toContain("This will not stop Octoboard on the remote computer.");
  expect(modal()!.textContent).toContain("This app’s key is removed from the server, and its private key from this app.");
  list.mockResolvedValue([]);
  await press(modal()!, "Remove");
  expect(remove).toHaveBeenCalledExactlyOnceWith("device");
  expect(alert().title).toBe("Could not remove this computer’s key from the server");
  expect(leftMessage()).toContain("the line marked Octoboard on Desk may still be in the authorized keys of deploy there. If it is, delete it on the server");
  // The remote daemon is removed all the same.
  expect(heading(container)).toBe("No remote devices yet");
});

it("says nothing about a key when removing a remote device that has none", async () => {
  const container = await mount();
  await act(async () => rowButton(container, "Remove").click());
  expect(modal()!.textContent).toContain("Remove device");
  expect(modal()!.textContent).toContain("This will not stop Octoboard on the remote computer.");
  expect(modal()!.textContent).not.toContain("private key");
  await press(modal()!, "Remove");
  expect(errorAlerts.getSnapshot()).toEqual([]);
});

it("asks before a save gives this computer's key up, and tells of the line left on the server, the change saved all the same", async () => {
  list.mockResolvedValue([INSTALLED]);
  save
    .mockResolvedValueOnce({ keyGiveUp: { reason: "account", host: "build.example.com", user: "deploy", confirmation: "shown" } })
    .mockResolvedValueOnce({ entry: { ...STAGING, id: "device", name: "Device", user: "ops" }, keyRemoval: LEFT });
  const container = await mount();
  await type(field("User"), "ops");
  await press(container, "Save");
  expect(save).toHaveBeenCalledOnce();
  expect(errorAlerts.getSnapshot()).toEqual([]);
  await press(modal()!, "Remove and save");
  expect(save).toHaveBeenLastCalledWith(save.mock.calls[0][0], "shown");
  expect(modal()).toBeUndefined();
  expect(alert().title).toBe("Could not remove this computer’s key from the server");
});

it("names where this computer's key last signed in while a new address has not been connected to", async () => {
  list.mockResolvedValue([{ ...INSTALLED, host: "new.example.com", deviceKey: { ...INSTALLED.deviceKey, place: { host: "old.example.com", port: null, user: "deploy", fingerprint: "SHA256:x", signedIn: true } } }]);
  const container = await mount();
  expect(container.textContent!.replace(/[\u2068\u2069]/g, "")).toContain("Added for deploy@old.example.com.");
});

it("shows the fingerprint of a host not pinned yet and retries with it once confirmed, keeping the password", async () => {
  connect.mockResolvedValueOnce({ outcome: "host_key_unknown", fingerprint: "SHA256:abc123" });
  const container = await mount();
  await pressTile(container);
  await type(firstInput(modal()!), "pw");
  await press(modal()!, "Connect");
  const shown = () => modal()!.textContent!.replace(/[\u2068\u2069]/g, "");
  expect(shown()).toContain("Before connecting to Staging, check the server’s key fingerprint.");
  // The whole fingerprint stands on a line of its own.
  expect([...modal()!.querySelectorAll("p")].some((line) => line.textContent === "SHA256:abc123")).toBe(true);
  expect(shown()).toContain("Connect only if the fingerprints match.");
  // How to compare it and what pinning means are under Learn more, which answers nothing.
  await press(modal()!, "Learn more");
  expect(connect).toHaveBeenCalledTimes(1);
  expect(shown()).toContain("run ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub on the server");
  expect(shown()).toContain("this fingerprint is pinned for Staging");
  expect(shown()).toContain("clear the pinned host key");
  await press(modal()!, "Connect");
  expect(connect).toHaveBeenCalledTimes(2);
  expect(sentRequest()).toEqual({ id: "staging", secret: "pw", confirmFingerprint: "SHA256:abc123", action: null, browser: false });
});

it("refuses a host key that does not match, naming both fingerprints, and opens no dialog", async () => {
  connect.mockResolvedValueOnce({ outcome: "host_key_mismatch", expected: "SHA256:pinned", actual: "SHA256:presented" });
  const container = await mount();
  await pressTile(container);
  await type(firstInput(modal()!), "pw");
  await press(modal()!, "Connect");
  expect(alert().title).toBe("The host key does not match");
  expect((alert().error as ActionableError).detail).toBe("Pinned: SHA256:pinned\nPresented: SHA256:presented");
  expect(connect).toHaveBeenCalledTimes(1);
});

it("offers to start the daemon where none is running, and retries with the start action", async () => {
  connect.mockResolvedValueOnce({ outcome: "no_daemon" });
  const container = await mount();
  await pressTile(container);
  await type(firstInput(modal()!), "pw");
  await press(modal()!, "Connect");
  expect(modal()!.textContent).toContain("No daemon is running on");
  await press(modal()!, "Start daemon");
  expect(sentRequest()).toEqual({ id: "staging", secret: "pw", confirmFingerprint: null, action: "start", browser: false });
});

it("says the application has to be running where the daemon is the desktop application's, and retries on Try again", async () => {
  connect.mockResolvedValueOnce({ outcome: "application_not_running", detail: "" });
  const container = await mount();
  await pressTile(container);
  await type(firstInput(modal()!), "pw");
  await press(modal()!, "Connect");
  expect(modal()!.textContent).toContain("runs only while the app does");
  expect(modal()!.textContent).toContain("Open the app on that computer");
  expect(buttonNamed(modal()!, "Start daemon")).toBeUndefined();
  connect.mockResolvedValueOnce({ outcome: "opened" });
  await press(modal()!, "Try again");
  expect(connect).toHaveBeenCalledTimes(2);
  expect(sentRequest()).toEqual({ id: "staging", secret: "pw", confirmFingerprint: null, action: null, browser: false });
});

it("names the daemon's own words beside the application not running, when it gives some", async () => {
  connect.mockResolvedValueOnce({ outcome: "application_not_running", detail: "no owner socket" });
  const container = await mount();
  await pressTile(container);
  await type(firstInput(modal()!), "pw");
  await press(modal()!, "Connect");
  expect(modal()!.textContent).toContain("no owner socket");
});

const OLDER = { outcome: "generation_mismatch", remoteGeneration: 1, localGeneration: 2, remoteVersion: "1.4.0", localVersion: "2.0.0", updateOffered: false } as const;
const NEWER = { outcome: "generation_mismatch", remoteGeneration: 3, localGeneration: 2, remoteVersion: "3.0.0", localVersion: "2.0.0", updateOffered: false } as const;
const buttonLabels = (root: ParentNode) => Array.from(root.querySelectorAll<HTMLButtonElement>("button")).map((button) => button.textContent?.trim());

it("names both versions when the server's daemon is older, says it is updated on the server itself, and offers no update", async () => {
  connect.mockResolvedValueOnce(OLDER);
  const container = await mount();
  await pressTile(container);
  await type(firstInput(modal()!), "pw");
  await press(modal()!, "Connect");
  expect(modal()!.textContent).toContain("1.4.0");
  expect(modal()!.textContent).toContain("2.0.0");
  expect(modal()!.textContent).toContain("Update it on the server itself.");
  expect(buttonNamed(modal()!, "Update daemon")).toBeUndefined();
  // Only the request that held the password has been made: nothing asked the server to update.
  expect(connect).toHaveBeenCalledTimes(1);
  expect(connect.mock.calls.every(([request]) => (request as { action: string | null }).action !== "update")).toBe(true);
});

it.each([
  ["older", OLDER, "Cancel"],
  ["newer", NEWER, "Go to Updates"],
] as const)("offers an %s daemon's mismatch dialog Open in browser as the primary action and %s beside it, and nothing else", async (_name, outcome, other) => {
  connect.mockResolvedValueOnce(outcome);
  const container = await mount();
  await pressTile(container);
  await type(firstInput(modal()!), "pw");
  await press(modal()!, "Connect");
  const labels = buttonLabels(modal()!).filter((label) => label);
  expect(labels).toHaveLength(2);
  expect(labels).toEqual(expect.arrayContaining(["Open in browser", other]));
  // The dialog's confirming (submit) button is the primary action.
  expect(modal()!.querySelector("button[type=submit]")!.textContent!.trim()).toBe("Open in browser");
});

it("takes the owner to this app's Updates from a newer daemon's mismatch dialog, closing it", async () => {
  connect.mockResolvedValueOnce(NEWER);
  const container = await mount();
  await pressTile(container);
  await type(firstInput(modal()!), "pw");
  await press(modal()!, "Connect");
  await press(modal()!, "Go to Updates");
  expect(showUpdates).toHaveBeenCalledOnce();
  expect(modal()).toBeUndefined();
});

it("opens an older daemon's own web interface in the browser through the shell, holding the connection with the same password", async () => {
  connect.mockResolvedValueOnce(OLDER).mockResolvedValueOnce({ outcome: "opened_in_browser" });
  const container = await mount();
  await pressTile(container);
  await type(firstInput(modal()!), "pw");
  await press(modal()!, "Connect");
  await press(modal()!, "Open in browser");
  expect(sentRequest()).toEqual({ id: "staging", secret: "pw", confirmFingerprint: null, action: null, browser: true });
  expect(modal()).toBeUndefined();
});

it("offers a newer daemon's own web interface and no update", async () => {
  connect.mockResolvedValueOnce(NEWER).mockResolvedValueOnce({ outcome: "opened_in_browser" });
  const container = await mount();
  await pressTile(container);
  await type(firstInput(modal()!), "pw");
  await press(modal()!, "Connect");
  expect(modal()!.textContent).toContain("3.0.0");
  expect(modal()!.textContent).not.toContain("Updates section");
  expect(buttonNamed(modal()!, "Update daemon")).toBeUndefined();
  await press(modal()!, "Open in browser");
  expect(sentRequest()).toEqual({ id: "staging", secret: "pw", confirmFingerprint: null, action: null, browser: true });
});

const UPDATABLE = { ...OLDER, updateOffered: true } as const;
const WOULD_INTERRUPT: RemoteDaemonConnectOutcome = { outcome: "restart_would_interrupt", version: "2.0.0", remoteVersion: "1.4.0", uncertain: false, sessions: [{ id: "s1", title: "Fix the build", status: "working", agent: "claude", account: { name: "", path: false } }, { id: "s2", title: "", status: "", agent: "", account: null }], shellTerminals: ["make"], unreachedShellTerminals: 0 };
/** An update of Staging from 1.4.0 to 2.0.0 that failed as `code`. */
const updateFailed = (code: string, detail: string): RemoteDaemonConnectOutcome => ({ outcome: "update_failed", version: "2.0.0", remoteVersion: "1.4.0", code, detail });
/** The alert's body as it shows: the server and the versions as chips. */
const alertBody = async () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  await act(async () => root.render(<LanguageProvider>{alert().content}</LanguageProvider>));
  onTestFinished(() => root.unmount());
  return host;
};
/** `text` without the isolates that keep its names apart. */
const plain = (text: string) => text.replace(/[\u2068\u2069]/g, "");
/** The dialog under any alert raised over it. */
const dialogUnder = () => document.body.querySelector<HTMLElement>("[role=dialog], [role=alertdialog]")!;

async function mismatchOffered(outcome: RemoteDaemonConnectOutcome = UPDATABLE) {
  connect.mockResolvedValueOnce(outcome);
  const container = await mount();
  await pressTile(container);
  await type(firstInput(modal()!), "pw");
  await press(modal()!, "Connect");
  return container;
}

/** Holds the shell's next response so the test can exercise the dialog while a command is in flight. */
function holdConnection() {
  let reply!: (outcome: RemoteDaemonConnectOutcome) => void;
  let report: ((progress: RemoteUpdateProgress) => void) | undefined;
  connect.mockImplementationOnce((_request, onProgress) => new Promise((resolve) => {
    reply = resolve;
    report = onProgress;
  }));
  return {
    hasProgress: () => report !== undefined,
    progress: (value: RemoteUpdateProgress) => act(() => report!(value)),
    finish: (outcome: RemoteDaemonConnectOutcome) => act(async () => reply(outcome)),
  };
}

const updateBar = () => document.body.querySelector<HTMLElement>('[role="progressbar"]');

function expectUpdateProgress(label: string, percent?: number) {
  const bar = updateBar();
  expect(bar).not.toBeNull();
  expect(labelledName(bar!)).toBe(label);
  expect(bar!.getAttribute("aria-valuenow")).toBe(percent === undefined ? null : String(percent));
}

it("offers no update progress while connecting normally or opening the older daemon in a browser", async () => {
  const connection = holdConnection();
  const container = await mount();
  await pressTile(container);
  await type(firstInput(modal()!), "pw");
  await press(modal()!, "Connect");
  expect(sentRequest()).toMatchObject({ action: null, browser: false });
  expect(connection.hasProgress()).toBe(false);
  expect(updateBar()).toBeNull();
  await connection.finish(UPDATABLE);

  const browser = holdConnection();
  await press(modal()!, "Open in browser");
  expect(sentRequest()).toMatchObject({ action: null, browser: true });
  expect(browser.hasProgress()).toBe(false);
  expect(updateBar()).toBeNull();
  await browser.finish({ outcome: "opened_in_browser" });
});

it("offers to update an older daemon that updates itself to this app's version, naming the server, with Open in browser and the × as the way out", async () => {
  await mismatchOffered();
  const text = modal()!.textContent!;
  expect(text).toContain("They cannot work together until the daemon is updated. You can update it to version 2.0.0 from here.");
  expect(text).not.toContain("Update it on the server itself.");
  const labels = buttonLabels(modal()!).filter((label) => label);
  expect(labels).toEqual(expect.arrayContaining(["Open in browser", "Update daemon"]));
  expect(labels).not.toContain("Cancel");
  expect(modal()!.querySelector("button[type=submit]")!.textContent!.trim()).toBe("Update daemon");
  // It comes up after the seconds a connection takes: Enter does not install anything.
  expect(document.activeElement).not.toBe(buttonNamed(modal()!, "Update daemon"));
});

it("offers no update to a newer daemon, whatever it says of itself", async () => {
  await mismatchOffered({ ...NEWER, updateOffered: true });
  expect(buttonNamed(modal()!, "Update daemon")).toBeUndefined();
  expect(buttonNamed(modal()!, "Go to Updates")).toBeDefined();
});

it("updates the daemon over the connection with the same password, busy until the daemon's window opens, then closes", async () => {
  await mismatchOffered();
  const update = holdConnection();
  expect(updateBar()).toBeNull();
  await press(modal()!, "Update daemon");
  expect(sentRequest()).toEqual({ id: "staging", secret: "pw", confirmFingerprint: null, action: "update", browser: false });
  expect(update.hasProgress()).toBe(true);
  expectUpdateProgress("Updating the daemon…");
  // Busy: nothing in the dialog can be pressed but the pending update, so it is not dismissed by accident.
  expect(buttonNamed(modal()!, "Update daemon")!.getAttribute("aria-busy")).toBe("true");
  expect(buttonNamed(modal()!, "Open in browser")!.hasAttribute("disabled") || buttonNamed(modal()!, "Open in browser")!.getAttribute("aria-disabled") === "true").toBe(true);
  await update.progress({ phase: "downloading", downloaded: 100 });
  expectUpdateProgress("The daemon is downloading an update…");
  await update.progress({ phase: "downloading", downloaded: 600, total: 800 });
  expectUpdateProgress("The daemon is downloading an update…", 75);
  expect(updateBar()!.textContent).toContain("75%");
  await update.progress({ phase: "installing" });
  expectUpdateProgress("Installing the update…");
  expect(updateBar()!.textContent).not.toContain("75%");
  await update.progress({ phase: "restarting" });
  expectUpdateProgress("Waiting for the daemon to restart…");
  await update.progress({ phase: "reconnecting" });
  expectUpdateProgress("Reconnecting…");
  await update.finish({ outcome: "opened" });
  expect(modal()).toBeUndefined();
  expect(updateBar()).toBeNull();
  expect(errorAlerts.getSnapshot()).toEqual([]);
});

it("clears a failed update's progress and starts fresh on retry", async () => {
  await mismatchOffered();
  const first = holdConnection();
  await press(modal()!, "Update daemon");
  await first.progress({ phase: "downloading", downloaded: 600, total: 800 });
  expectUpdateProgress("The daemon is downloading an update…", 75);
  await first.finish(updateFailed("download_failed", "could not read the archive"));
  expect(alert().title).toBe("Could not update Octoboard on the remote device");
  expect(updateBar()).toBeNull();

  acknowledgeAllAlerts();
  const retry = holdConnection();
  await press(dialogUnder(), "Update daemon");
  expectUpdateProgress("Updating the daemon…");
  await retry.finish({ outcome: "opened" });
  expect(updateBar()).toBeNull();
});

it("asks before a restart that would interrupt work, listing the sessions, and restarts with the owner's answer", async () => {
  await mismatchOffered();
  const update = holdConnection();
  await press(modal()!, "Update daemon");
  await update.progress({ phase: "installing" });
  expectUpdateProgress("Installing the update…");
  await update.finish(WOULD_INTERRUPT);
  expect(updateBar()).toBeNull();
  const text = modal()!.textContent!;
  expect(text).toContain("Restart Octoboard on the remote device");
  expect(text).toContain("Version 2.0.0 is installed on Staging. Octoboard there runs version 1.4.0 until it restarts.");
  expect(text).toContain("Fix the build");
  expect(text).toContain("and 1 more");
  expect(text).toContain("ends programs running in terminals");
  expect(buttonLabels(modal()!).filter((label) => label)).toEqual(expect.arrayContaining(["Later", "Restart"]));
  const restart = holdConnection();
  await press(modal()!, "Restart");
  expect(sentRequest()).toEqual({ id: "staging", secret: "pw", confirmFingerprint: null, action: "update_and_restart", browser: false });
  expectUpdateProgress("Updating the daemon…");
  await restart.progress({ phase: "restarting" });
  expectUpdateProgress("Waiting for the daemon to restart…");
  await restart.finish({ outcome: "opened" });
  expect(modal()).toBeUndefined();
  expect(updateBar()).toBeNull();
});

it("leaves the version installed on Later, the dialog saying it waits for a restart, whose Restart daemon checks again", async () => {
  await mismatchOffered();
  connect.mockResolvedValueOnce(WOULD_INTERRUPT);
  await press(modal()!, "Update daemon");
  await press(modal()!, "Later");
  const text = modal()!.textContent!;
  expect(text).toContain("Versions do not match");
  expect(text).toContain("Version 2.0.0 is installed, and the daemon uses it once it restarts.");
  expect(document.activeElement).not.toBe(buttonNamed(modal()!, "Restart daemon"));
  connect.mockResolvedValueOnce(WOULD_INTERRUPT);
  await press(modal()!, "Restart daemon");
  expect(sentRequest()).toMatchObject({ action: "update" });
  expect(modal()!.textContent).toContain("Restart Octoboard on the remote device");
});

it("says why an update failed in an alert over the dialog, which keeps offering it", async () => {
  await mismatchOffered();
  connect.mockResolvedValueOnce(updateFailed("busy", "another update holds the lock"));
  await press(modal()!, "Update daemon");
  expect(alert().title).toBe("Could not update Octoboard on the remote device");
  expect(plain((alert().error as Error).message)).toBe("Octoboard on Staging is already being updated. Try again once that update has finished.");
  expect((alert().error as ActionableError).detail).toBe("another update holds the lock");
  acknowledgeAllAlerts();
  expect(buttonNamed(dialogUnder(), "Update daemon")).toBeDefined();
});

it("stops offering the update once this app's version turns out to have no build for servers", async () => {
  await mismatchOffered();
  connect.mockResolvedValueOnce(updateFailed("no_release", "no archive"));
  await press(modal()!, "Update daemon");
  expect(plain((alert().error as Error).message)).toBe("Version 2.0.0 has no build for servers, so Octoboard on Staging cannot be updated to it from here. Update it on the server itself.");
  acknowledgeAllAlerts();
  expect(buttonNamed(dialogUnder(), "Update daemon")).toBeUndefined();
  expect(buttonNamed(dialogUnder(), "Cancel")).toBeDefined();
});

it.each([
  ["not_writable", "Octoboard on Staging was not updated: this user cannot replace its octoboardd. Have the owner of the folder it is installed in update it with the command under Error details."],
  ["lookup_failed", "Version 2.0.0 could not be downloaded to Staging, so Octoboard there was not updated. Try again."],
  ["download_failed", "Version 2.0.0 could not be downloaded to Staging, so Octoboard there was not updated. Try again."],
])("says why an update that failed as %s did and what to do, the server and the version as chips, and keeps offering it", async (code, message) => {
  await mismatchOffered();
  connect.mockResolvedValueOnce(updateFailed(code, "exit 2"));
  await press(modal()!, "Update daemon");
  expect(plain((alert().error as Error).message)).toBe(message);
  expect(alert().error).toBeInstanceOf(ActionableError);
  expect((alert().error as ActionableError).recovery).toBe("none");
  expect((alert().error as ActionableError).detail).toBe("exit 2");
  const body = await alertBody();
  expect(plain(body.textContent!)).toBe(message);
  const chips = [...body.querySelectorAll("[data-inline-reference]")].map((chip) => chip.textContent);
  expect(chips).toContain("Staging");
  if (message.includes("2.0.0")) expect(chips).toContain("2.0.0");
  if (code === "not_writable") expect(chips).toEqual(expect.arrayContaining(["octoboardd", "Error details"]));
  acknowledgeAllAlerts();
  expect(buttonNamed(dialogUnder(), "Update daemon")).toBeDefined();
});

it.each(["unsupported", "failed", "replace_failed"])("says the daemon was not updated, still running its version, for an update that failed as %s, as an unexpected failure with what the server said", async (code) => {
  await mismatchOffered();
  connect.mockResolvedValueOnce(updateFailed(code, "exit 2"));
  await press(modal()!, "Update daemon");
  expect(alert().title).toBe("Could not update Octoboard on the remote device");
  expect(plain((await alertBody()).textContent!)).toBe("Octoboard on Staging was not updated, and still runs version 1.4.0.");
  // Unexpected: no remedy is claimed, and the alert offers to report it with what the server said.
  expect(alert().error).not.toBeInstanceOf(ActionableError);
  // The report names the daemon's code ahead of what it said.
  expect((alert().error as Error).message).toBe(`${code}: exit 2`);
  acknowledgeAllAlerts();
  expect(buttonNamed(dialogUnder(), "Update daemon")).toBeDefined();
});

it.each([
  ["restart_failed", "Version 2.0.0 is installed on Staging, but restarting Octoboard there into it failed.", false],
  ["refused", "Version 2.0.0 is installed on Staging, but Octoboard there refused to restart and still runs version 1.4.0.", true],
])("says a restart that failed as %s left the version installed, under its own title, and keeps asking", async (code, message, actionable) => {
  await mismatchOffered();
  connect.mockResolvedValueOnce(WOULD_INTERRUPT);
  await press(modal()!, "Update daemon");
  connect.mockResolvedValueOnce(updateFailed(code, "did not come back"));
  await press(modal()!, "Restart");
  expect(alert().title).toBe("Could not restart Octoboard on the remote device");
  expect(plain((await alertBody()).textContent!)).toBe(message);
  // A refusal is told with its remedy; a restart that failed for a reason unknown is unexpected, reported with its code.
  expect(alert().error instanceof ActionableError).toBe(actionable);
  if (actionable) expect((alert().error as ActionableError).detail).toBe("did not come back");
  else expect((alert().error as Error).message).toBe(`${code}: did not come back`);
  acknowledgeAllAlerts();
  expect(buttonNamed(dialogUnder(), "Restart")).toBeDefined();
  expect(buttonNamed(dialogUnder(), "Later")).toBeDefined();
});

it("keeps the one dialog through the update's stages, so focus goes back to where it was once it closes", async () => {
  await mismatchOffered();
  const dialog = modal()!;
  connect.mockResolvedValueOnce(WOULD_INTERRUPT);
  await press(modal()!, "Update daemon");
  expect(modal()).toBe(dialog);
  await press(modal()!, "Later");
  expect(modal()).toBe(dialog);
  expect(dialog.contains(document.activeElement)).toBe(true);
});

it("asks a restart the shell handed back after the page was loaded again on its own, and restarts with the answer", async () => {
  await mount();
  await act(async () => handOver!([{ id: "staging", outcome: WOULD_INTERRUPT }]));
  const text = plain(modal()!.textContent!);
  expect(text).toContain("Version 2.0.0 is installed on Staging. Octoboard there runs version 1.4.0 until it restarts.");
  expect(text).toContain("Fix the build");
  connect.mockResolvedValueOnce({ outcome: "opened" });
  await press(modal()!, "Restart");
  expect(sentRequest()).toMatchObject({ id: "staging", action: "update_and_restart" });
  expect(modal()).toBeUndefined();
});

it("goes on with a handed-back restart once the password the shell asks for is given", async () => {
  await mount();
  await act(async () => handOver!([{ id: "staging", outcome: WOULD_INTERRUPT }]));
  const first = holdConnection();
  await press(modal()!, "Restart");
  expect(sentRequest()).toMatchObject({ secret: null, action: "update_and_restart" });
  expectUpdateProgress("Updating the daemon…");
  await first.finish({ outcome: "secret_needed", kind: "password" });
  expect(modal()!.textContent).toContain("Enter password");
  expect(updateBar()).toBeNull();
  const retry = holdConnection();
  await type(firstInput(modal()!), "pw");
  await press(modal()!, "Connect");
  expect(sentRequest()).toEqual({ id: "staging", secret: "pw", confirmFingerprint: null, action: "update_and_restart", browser: false });
  // Back at the restart question, busy for the whole resumed update: Restart is pending, Later and Escape do nothing.
  expect(buttonNamed(modal()!, "Restart")!.getAttribute("aria-busy")).toBe("true");
  expect(isDisabled(buttonNamed(modal()!, "Later")!)).toBe(true);
  expectUpdateProgress("Updating the daemon…");
  await retry.progress({ phase: "restarting" });
  expectUpdateProgress("Waiting for the daemon to restart…");
  const question = modal()!;
  await act(async () => question.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  expect(modal()).toBe(question);
  await retry.finish({ outcome: "opened" });
  expect(modal()).toBeUndefined();
});

it("goes on with a handed-back restart once the passphrase the shell asks for is given, sending it as the passphrase", async () => {
  await mount();
  await act(async () => handOver!([{ id: "staging", outcome: WOULD_INTERRUPT }]));
  connect.mockResolvedValueOnce({ outcome: "secret_needed", kind: "passphrase" });
  await press(modal()!, "Restart");
  connect.mockResolvedValueOnce({ outcome: "opened" });
  await type(firstInput(modal()!), "phrase");
  await press(modal()!, "Connect");
  expect(sentRequest()).toEqual({ id: "staging", secret: null, passphrase: "phrase", confirmFingerprint: null, action: "update_and_restart", browser: false });
  expect(modal()).toBeUndefined();
});

it("raises the alert of an update failure the shell handed back", async () => {
  await mount();
  await act(async () => handOver!([{ id: "staging", outcome: updateFailed("failed", "exit 1") }]));
  expect(alert().title).toBe("Could not update Octoboard on the remote device");
  expect(plain((await alertBody()).textContent!)).toBe("Octoboard on Staging was not updated, and still runs version 1.4.0.");
});

it("shows the new mismatch where the daemon is still of another generation once updated, offering the update again only where it is behind", async () => {
  await mismatchOffered();
  connect.mockResolvedValueOnce({ ...NEWER, updateOffered: true });
  await press(modal()!, "Update daemon");
  expect(modal()!.textContent).toContain("3.0.0");
  expect(buttonNamed(modal()!, "Update daemon")).toBeUndefined();
  expect(buttonNamed(modal()!, "Go to Updates")).toBeDefined();
});

it("settles anything else an update ends with as a connection's outcome, closing the dialog", async () => {
  await mismatchOffered();
  connect.mockResolvedValueOnce({ outcome: "no_daemon" });
  await press(modal()!, "Update daemon");
  expect(modal()!.textContent).toContain("No daemon is running on Staging.");
});

it("connects an entry held for the browser without asking for the password again", async () => {
  status.mockResolvedValue([{ id: "staging", state: "connected", via: "browser" }]);
  connect.mockResolvedValueOnce({ outcome: "opened_in_browser" });
  const container = await mount();
  expect(container.textContent).toContain("Opened in browser");
  // A connected one offers Open in place of Connect.
  expect(rowButton(container, "Connect to")).toBeUndefined();
  await act(async () => rowButton(container, "Open").click());
  expect(modal()).toBeUndefined();
  expect(sentRequest()).toEqual({ id: "staging", secret: null, confirmFingerprint: null, action: null, browser: false });
});

it("asks where octoboardd is, saves the path in the entry and connects again", async () => {
  connect.mockResolvedValueOnce({ outcome: "octoboardd_not_found", tried: ["~/.octoboard/bin/octoboardd", "/usr/local/bin/octoboardd"] });
  const container = await mount();
  await pressTile(container);
  await type(firstInput(modal()!), "pw");
  await press(modal()!, "Connect");
  expect(modal()!.textContent).toContain("/usr/local/bin/octoboardd");
  await type(modal()!.querySelector<HTMLInputElement>("input")!, "/opt/octoboard/octoboardd");
  await press(modal()!, "Save and connect");
  expect(save).toHaveBeenCalledWith({ ...STAGING, octoboarddPath: "/opt/octoboard/octoboardd" });
  expect(sentRequest()).toEqual({ id: "staging", secret: "pw", confirmFingerprint: null, action: null, browser: false });
});

it.each([
  [{ outcome: "unreachable", detail: "connection refused" }, "Could not reach the server"],
  [{ outcome: "host_not_found", detail: "failed to lookup address information" }, "Could not find the host"],
  [{ outcome: "auth_failed", detail: "denied" }, "Could not sign in"],
  [{ outcome: "key_unreadable", detail: "bad key" }, "Could not read the private key"],
  [{ outcome: "no_owner_endpoint", detail: "no socket" }, "The daemon cannot be connected to"],
  [{ outcome: "endpoint_unreachable", detail: "timed out" }, "Could not reach the daemon"],
  [{ outcome: "action_failed", action: "start", detail: "exit 1" }, "Could not start the daemon"],
] as [RemoteDaemonConnectOutcome, string][])("raises an alert for %o, with the shell's detail kept apart", async (outcome, title) => {
  connect.mockResolvedValueOnce(outcome);
  const container = await mount();
  await pressTile(container);
  await type(firstInput(modal()!), "pw");
  await press(modal()!, "Connect");
  expect(alert().title).toBe(title);
  expect((alert().error as ActionableError).detail).toBe((outcome as { detail: string }).detail);
});

it("names the host a name lookup could not find, and says a .local name works only on the same local network", async () => {
  connect.mockResolvedValueOnce({ outcome: "host_not_found", detail: "nodename nor servname provided" });
  const container = await mount();
  await pressTile(container);
  await type(firstInput(modal()!), "pw");
  await press(modal()!, "Connect");
  const message = (alert().error as ActionableError).message;
  expect(message).toContain("staging.example.com");
  expect(message).toContain(".local");
  expect(message).not.toContain("SSH server");
});

it.each([
  [STAGING, "Check the user and the password."],
  [KEYED, "Check the user and the private key file."],
  [PASTED, "Check the user and the pasted private key."],
  [{ ...STAGING, id: "auto", name: "Auto", auth: "auto" as const }, "that the server accepts one of your SSH keys"],
])("tells what to check by the way the entry signs in when the server refuses it", async (entry, advice) => {
  list.mockResolvedValue([entry]);
  connect.mockResolvedValueOnce({ outcome: "auth_failed", detail: "denied" });
  const container = await mount();
  await pressTile(container, entry.name);
  if (entry.auth === "password") {
    await type(firstInput(modal()!), "pw");
    await press(modal()!, "Connect");
  } else if (entry.auth === "keyText") {
    await type(textarea(modal()!), KEY_TEXT);
    await press(modal()!, "Connect");
  }
  expect((alert().error as ActionableError).message).toContain(advice);
});

it.each([
  [KEYED, "The file is missing or cannot be opened, the key cannot be decoded, or the passphrase is wrong."],
  [PASTED, "The pasted key cannot be decoded, or the passphrase is wrong."],
])("tells why the private key could not be read by the way the entry holds it", async (entry, body) => {
  list.mockResolvedValue([entry]);
  connect.mockResolvedValueOnce({ outcome: "key_unreadable", detail: "bad key" });
  const container = await mount();
  await pressTile(container, entry.name);
  if (entry.auth === "keyText") {
    await type(textarea(modal()!), KEY_TEXT);
    await press(modal()!, "Connect");
  }
  expect((alert().error as ActionableError).message).toBe(body);
});

it("names the folder of keys in the refusal of an automatic sign-in as a reference, and as text in the report", async () => {
  list.mockResolvedValue([{ ...STAGING, id: "auto", name: "Auto", auth: "auto" }]);
  connect.mockResolvedValueOnce({ outcome: "auth_failed", detail: "denied" });
  const container = await mount();
  await pressTile(container, "Auto");
  expect((alert().error as ActionableError).message.replace(/[\u2066-\u2069]/g, "")).toContain("from the SSH agent or from ~/.ssh.");
  expect(alert().content).toBeDefined();
});

it("says a host reached through a proxy in the SSH config is not supported, and what to do instead", async () => {
  list.mockResolvedValue([{ ...STAGING, id: "auto", name: "Auto", auth: "auto" }]);
  connect.mockResolvedValueOnce({ outcome: "config_unsupported", host: "box", keyword: "ProxyJump" });
  const container = await mount();
  await pressTile(container, "Auto");
  expect(alert().title).toBe("Cannot connect through a proxy");
  const message = (alert().error as ActionableError).message;
  expect(message).toContain("box");
  expect(message).toContain("ProxyJump");
  expect(message.replace(/[\u2066-\u2069]/g, "")).toContain("in your ~/.ssh/config, which is not supported. Add an entry with the address box stands for");
});

it("asks for the user when neither the entry nor the SSH config gives one", async () => {
  list.mockResolvedValue([{ ...STAGING, id: "auto", name: "Auto", auth: "auto" }]);
  connect.mockResolvedValueOnce({ outcome: "user_unknown" });
  const container = await mount();
  await pressTile(container, "Auto");
  expect(alert().title).toBe("No user to sign in as");
  const message = (alert().error as ActionableError).message.replace(/[\u2066-\u2069]/g, "");
  expect(message).toContain("User is blank and your ~/.ssh/config gives none");
  expect(message).toContain("Fill in the field.");
});

it("raises a failure the app does not recognise as unexpected, with the shell's text as what failed", async () => {
  connect.mockResolvedValueOnce({ outcome: "failed", detail: "odd" });
  const container = await mount();
  await pressTile(container);
  await type(firstInput(modal()!), "pw");
  await press(modal()!, "Connect");
  expect(alert().title).toBe("Could not connect to the remote device");
  expect(alert().error).not.toBeInstanceOf(ActionableError);
  expect((alert().error as Error).message).toBe("odd");
});

it("asks before removing an entry", async () => {
  const container = await mount();
  await act(async () => rowButton(container, "Remove").click());
  expect(remove).not.toHaveBeenCalled();
  expect(modal()!.textContent).toContain("will be removed from the device list on this device.");
  await press(modal()!, "Remove");
  expect(remove).toHaveBeenCalledWith("staging");
});

it("never keeps the password beyond the connection it was typed for: a new connection asks again", async () => {
  const container = await mount();
  await pressTile(container);
  await type(firstInput(modal()!), "hunter2");
  await press(modal()!, "Connect");
  expect(modal()).toBeUndefined();
  await pressTile(container);
  expect(connect).toHaveBeenCalledTimes(1);
  expect(modal()!.textContent).toContain("never saved");
  expect(firstInput(modal()!).value).toBe("");
});

it("connects to nothing when the password dialog is cancelled", async () => {
  const container = await mount();
  await pressTile(container);
  await type(firstInput(modal()!), "hunter2");
  await press(modal()!, "Cancel");
  expect(modal()).toBeUndefined();
  expect(connect).not.toHaveBeenCalled();
});

it("connects to nothing, and pins nothing, when the host key is not confirmed", async () => {
  connect.mockResolvedValueOnce({ outcome: "host_key_unknown", fingerprint: "SHA256:abc123" });
  const container = await mount();
  await pressTile(container);
  await type(firstInput(modal()!), "pw");
  await press(modal()!, "Connect");
  expect(modal()!.textContent).toContain("SHA256:abc123");
  await press(modal()!, "Cancel");
  expect(modal()).toBeUndefined();
  expect(connect).toHaveBeenCalledTimes(1);
  expect(save).not.toHaveBeenCalled();
});

it("confirms a host key for an entry that signs in with this computer's key without asking for a password", async () => {
  list.mockResolvedValue([DEVICE]);
  connect.mockResolvedValueOnce({ outcome: "host_key_unknown", fingerprint: "SHA256:abc123" });
  const container = await mount();
  await pressTile(container, "Device");
  await press(modal()!, "Connect");
  expect(connect).toHaveBeenCalledTimes(2);
  expect(sentRequest()).toEqual({ id: "device", secret: null, confirmFingerprint: "SHA256:abc123", action: null, browser: false });
});

it("takes the next outcome after a start, which can need the host key confirmed first, like any other", async () => {
  connect
    .mockResolvedValueOnce({ outcome: "no_daemon" })
    .mockResolvedValueOnce({ outcome: "action_failed", action: "start", detail: "exit 1" });
  const container = await mount();
  await pressTile(container);
  await type(firstInput(modal()!), "pw");
  await press(modal()!, "Connect");
  await press(modal()!, "Start daemon");
  expect(modal()).toBeUndefined();
  expect(alert().title).toBe("Could not start the daemon");
});

it("closes the start question and the version mismatch on Cancel without acting", async () => {
  connect.mockResolvedValueOnce({ outcome: "no_daemon" });
  const container = await mount();
  await pressTile(container);
  await type(firstInput(modal()!), "pw");
  await press(modal()!, "Connect");
  await press(modal()!, "Cancel");
  expect(modal()).toBeUndefined();
  expect(connect).toHaveBeenCalledTimes(1);

  connect.mockResolvedValueOnce(OLDER);
  await pressTile(container);
  await type(firstInput(modal()!), "pw");
  await press(modal()!, "Connect");
  await press(modal()!, "Cancel");
  expect(modal()).toBeUndefined();
  expect(connect).toHaveBeenCalledTimes(2);
});

it("raises an alert when the connect command itself fails, and lets the entry be tried again", async () => {
  connect.mockRejectedValueOnce(new Error("no such command"));
  const container = await mount();
  await pressTile(container);
  await type(firstInput(modal()!), "pw");
  await press(modal()!, "Connect");
  expect(alert().title).toBe("Could not connect to the remote device");
  expect(rowButton(container, "Connect to").disabled).toBe(false);
});

it("shows an entry that is reconnecting as such, with Open in place of Connect", async () => {
  status.mockResolvedValue([{ id: "staging", state: "reconnecting", via: "window" }]);
  const container = await mount();
  expect(container.textContent).toContain("Reconnecting");
  expect(rowButton(container, "Open")).toBeDefined();
  expect(rowButton(container, "Connect to")).toBeUndefined();
});

// The shell focuses the window an entry already has when it is asked to connect (the rail relies on it, sending no
// secret), so there is nothing a password could be for; the page's Open button says it only brings the window forward.
it("brings a connected entry's window forward without asking for the password again", async () => {
  status.mockResolvedValue([{ id: "staging", state: "connected", via: "window" }]);
  const container = await mount();
  expect(container.textContent).toContain("Connected");
  await act(async () => rowButton(container, "Open").click());
  expect(modal()).toBeUndefined();
  expect(sentRequest()).toEqual({ id: "staging", secret: null, confirmFingerprint: null, action: null, browser: false });
});

it("leaves the entry in place when removing it is cancelled, and raises an alert when removing it fails", async () => {
  const container = await mount();
  await act(async () => rowButton(container, "Remove").click());
  await press(modal()!, "Cancel");
  expect(remove).not.toHaveBeenCalled();
  expect(modal()).toBeUndefined();

  remove.mockRejectedValueOnce(new Error("store locked"));
  await act(async () => rowButton(container, "Remove").click());
  await press(modal()!, "Remove");
  expect(alert().title).toBe("Could not remove device");
});

it("shows a question the shell handed over, and sends what the owner gives with the retry", async () => {
  await mount();
  await act(async () => handOver!([{ id: "staging", outcome: { outcome: "secret_needed", kind: "password" } }]));
  expect(modal()!.textContent).toContain("never saved");
  await type(firstInput(modal()!), "hunter2");
  await press(modal()!, "Connect");
  expect(sentRequest()).toEqual({ id: "staging", secret: "hunter2", confirmFingerprint: null, action: null, browser: false });
});

it("offers Connect, and shows a question the shell handed over, for an entry whose held connection is another account's", async () => {
  status.mockResolvedValue([{ id: null, state: "connected", via: "window" }]);
  const container = await mount();
  expect(rowButton(container, "Connect to")).toBeDefined();
  expect(rowButton(container, "Open")).toBeUndefined();
  await act(async () => handOver!([{ id: "staging", outcome: { outcome: "secret_needed", kind: "password" } }]));
  expect(modal()!.textContent).toContain("never saved");
});

it("raises the alert of a failure the shell handed over", async () => {
  await mount();
  await act(async () => handOver!([{ id: "staging", outcome: { outcome: "auth_failed", detail: "denied" } }]));
  expect(alert().title).toBe("Could not sign in");
});

it("takes what was handed over only once the list has been read, and one question at a time", async () => {
  let answer!: (entries: RemoteDaemonEntry[]) => void;
  list.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
  list.mockResolvedValue([STAGING, KEYED]);
  await mount();
  await act(async () => handOver!([
    { id: "staging", outcome: { outcome: "secret_needed", kind: "password" } },
    { id: "keyed", outcome: { outcome: "no_daemon" } },
  ]));
  expect(modal()).toBeUndefined();
  await act(async () => answer([STAGING, KEYED]));
  expect(modal()!.textContent).toContain("never saved");
  await act(async () => buttonNamed(modal()!, "Cancel")!.click());
  expect(modal()!.textContent).toContain("Start");
});

it("drops what was handed over for an entry that is no longer saved", async () => {
  await mount();
  await act(async () => handOver!([{ id: "gone", outcome: { outcome: "no_daemon" } }]));
  expect(modal()).toBeUndefined();
  expect(connect).not.toHaveBeenCalled();
});

it("holds what was handed over while a connection of this page is under way, and shows it once that ends", async () => {
  list.mockResolvedValue([KEYED, { ...KEYED, id: "other", name: "Other" }]);
  let finish!: (outcome: RemoteDaemonConnectOutcome) => void;
  connect.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
  const container = await mount();
  await pressTile(container, "Keyed");
  await act(async () => handOver!([{ id: "other", outcome: { outcome: "no_daemon" } }]));
  expect(modal()).toBeUndefined();
  await act(async () => finish({ outcome: "opened" }));
  expect(modal()!.textContent).toContain("No daemon is running on");
});

it("shows each hand-over that arrives after another was dealt with", async () => {
  await mount();
  await act(async () => handOver!([{ id: "staging", outcome: { outcome: "no_daemon" } }]));
  await press(modal()!, "Cancel");
  expect(modal()).toBeUndefined();
  await act(async () => handOver!([{ id: "staging", outcome: { outcome: "auth_failed", detail: "denied" } }]));
  expect(alert().title).toBe("Could not sign in");
});

it("answers a handed-over host key question by retrying that entry with it confirmed", async () => {
  await mount();
  await act(async () => handOver!([{ id: "staging", outcome: { outcome: "host_key_unknown", fingerprint: "SHA256:abc123" } }]));
  expect(modal()!.textContent).toContain("SHA256:abc123");
  await press(modal()!, "Connect");
  expect(sentRequest()).toEqual({ id: "staging", secret: null, confirmFingerprint: "SHA256:abc123", action: null, browser: false });
});

it("holds a question handed over while the Remove confirmation is open", async () => {
  const container = await mount();
  await act(async () => rowButton(container, "Remove").click());
  await act(async () => handOver!([{ id: "staging", outcome: { outcome: "no_daemon" } }]));
  expect(modal()!.textContent).toContain("will be removed from the device list on this device.");
  await press(modal()!, "Cancel");
  expect(modal()!.textContent).toContain("No daemon is running on");
});

it("draws neither the list nor the empty state until the list has been read", async () => {
  let answer!: (entries: RemoteDaemonEntry[]) => void;
  list.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
  const container = await mount();
  expect(container.textContent).not.toContain("No remote devices yet");
  expect(container.querySelector("h1")).toBeNull();
  await act(async () => answer([STAGING]));
  expect(container.textContent).toContain("Staging");
});


it("asks for the page to be shown when the shell asks for it, and draws attention to it when it hands something over", async () => {
  await mount();
  await act(async () => askForPage!());
  expect(onShow).toHaveBeenCalledTimes(1);
  await act(async () => handOver!([{ id: "staging", outcome: { outcome: "no_daemon" } }]));
  // Once for the hand-over, and once for the question it raises.
  expect(onAttention.mock.calls.length).toBeGreaterThan(1);
  expect(onShow).toHaveBeenCalledTimes(1);
});


it("draws attention to the page when a connection started on the page ends in a question or a failure, and not when it opens", async () => {
  list.mockResolvedValue([KEYED]);
  const container = await mount();
  await pressTile(container, "Keyed");
  expect(onAttention).not.toHaveBeenCalled();
  connect.mockResolvedValueOnce({ outcome: "no_daemon" });
  await pressTile(container, "Keyed");
  expect(onAttention).toHaveBeenCalledTimes(1);
  await press(modal()!, "Cancel");
  onAttention.mockClear();
  connect.mockResolvedValueOnce({ outcome: "auth_failed", detail: "denied" });
  await pressTile(container, "Keyed");
  expect(onAttention).toHaveBeenCalledTimes(1);
  onAttention.mockClear();
  connect.mockResolvedValueOnce({ outcome: "opened_in_browser" });
  await pressTile(container, "Keyed");
  expect(onAttention).not.toHaveBeenCalled();
});


// The Remote devices page as the window lays it out: the sidebar's list, and the content area's page of the selected
// device, which share the provider's state.
const byLabel = (root: ParentNode, label: string) => root.querySelector<HTMLElement>(`[aria-label="${label}"]`)!;
const deviceRows = (container: ParentNode) => [...container.querySelectorAll<HTMLElement>("[data-list-motion]")].map((wrapper) => wrapper.querySelector<HTMLElement>("[role=button]")!);
const rowNamed = (container: ParentNode, name: string) => deviceRows(container).find((row) => row.textContent?.startsWith(name))!;
const heading = (container: ParentNode) => container.querySelector("h1")?.textContent;
const field = (label: string) => [...document.body.querySelectorAll<HTMLInputElement>("input")].find((input) => input.labels?.[0]?.textContent === label)!;
const addFromSidebar = (container: ParentNode) => act(async () => byLabel(container, "Add remote device").click());
const actionsOf = (root: ParentNode, name: string) => [...root.querySelectorAll<HTMLElement>("button[aria-label]")].find((one) => one.getAttribute("aria-label")!.replace(/[\u2068\u2069]/g, "") === `Actions for remote device ${name}`)!;
const menuItem = (name: string) => [...document.body.querySelectorAll<HTMLElement>("[role=menuitem]")].find((item) => item.textContent?.trim() === name);
const isDisabled = (element: HTMLElement) => (element as HTMLButtonElement).disabled || element.getAttribute("aria-disabled") === "true";

it("heads the sidebar with Remote devices and Add remote device", async () => {
  const container = await mount();
  // The device's own page has its name for a heading, so this is the sidebar's.
  expect(container.querySelector("h2")?.textContent).toBe("Remote devices");
  expect(byLabel(container, "Add remote device")).not.toBeNull();
});

it("lists the saved devices in the order saved, each with its state where it is held, and the first one is shown", async () => {
  const lab = { ...STAGING, id: "lab", name: "Home lab" };
  list.mockResolvedValue([KEYED, STAGING, lab]);
  status.mockResolvedValue([{ id: "staging", state: "connected", via: "window" }, { id: "lab", state: "reconnecting", via: "window" }]);
  const container = await mount();
  const rows = deviceRows(container);
  expect(rows.map((row) => row.textContent)).toEqual(["Keyed", "Staging", "Home lab"]);
  expect(nameOf(rows[0])).toBe("Keyed, Not connected");
  expect(heading(container)).toBe("Keyed");
});

it.each([
  ["connected", "window", "Connected", "lucide-server"],
  ["connected", "browser", "Opened in browser", "lucide-server"],
  ["reconnecting", "window", "Reconnecting", undefined],
] as const)("shows the %s connection via %s as the row's leading glyph with a tooltip and names it on the row", async (state, via, label, glyph) => {
  list.mockResolvedValue([KEYED, STAGING]);
  status.mockResolvedValue([{ id: "staging", state, via }]);
  const container = await mount();
  const row = rowNamed(container, "Staging");
  expect(row.textContent).toBe("Staging");
  expect(row.getAttribute("aria-label")).toContain("Staging");
  expect(row.getAttribute("aria-label")).toContain(label);

  const trigger = row.querySelector("[role=presentation]")!;
  expect((trigger as HTMLElement).tabIndex).toBe(-1);
  if (glyph !== undefined) {
    const icon = trigger.querySelector(`svg.${glyph}`)!;
    expect(icon.closest('[aria-hidden="true"]')).not.toBeNull();
    expect(icon.classList.contains("text-success-soft-foreground")).toBe(true);
    expect(icon.classList.contains("size-4")).toBe(true);
    expect(trigger.querySelector(partSelector.spinner)).toBeNull();
  }
  // Only the browser marks its kind of connection again, at the row's end; the name says the state once.
  expect(row.querySelectorAll(`svg[class*="lucide-server"], svg.lucide-link, svg.lucide-triangle-alert, ${partSelector.spinner}`)).toHaveLength(1);
  expect(row.querySelectorAll("svg.lucide-app-window")).toHaveLength(via === "browser" ? 1 : 0);
  expect(nameOf(row)).toBe(`Staging, ${label}`);

  fakeTimers({ beforeDrain: closeOpenTooltip });
  enter(trigger);
  runOutTimers();
  expect(openTooltip()?.textContent).toBe(label);
});

/** The row's ⋮ menu button. */
const menuOf = (row: ParentNode, name: string) =>
  Array.from(row.querySelectorAll<HTMLButtonElement>("button")).find((button) => nameOf(button) === `Actions for remote device ${name}`)!;

it("marks a connection held for the browser with a grey browser window before the row's menu, its words in a tooltip", async () => {
  list.mockResolvedValue([KEYED, STAGING]);
  status.mockResolvedValue([{ id: "staging", state: "connected", via: "browser" }]);
  const container = await mount();
  const row = rowNamed(container, "Staging");
  const marks = row.querySelectorAll("[role=presentation]");
  const mark = Array.from(marks).find((one) => one.querySelector("svg.lucide-app-window"))!;
  expect(mark).not.toBe(marks[0]);
  const icon = mark.querySelector("svg.lucide-app-window")!;
  expect(icon.classList.contains("text-app-muted")).toBe(true);
  expect(icon.closest('[aria-hidden="true"]')).not.toBeNull();
  const menu = menuOf(row, "Staging");
  expect(mark.compareDocumentPosition(menu) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

  fakeTimers({ beforeDrain: closeOpenTooltip });
  enter(mark);
  runOutTimers();
  expect(openTooltip()?.textContent).toBe("Opened in browser");
});

it("lays out a row's controls as a session row's: the menu folds away beside the browser mark, which then ends the row", async () => {
  list.mockResolvedValue([KEYED, STAGING]);
  status.mockResolvedValue([{ id: "staging", state: "connected", via: "browser" }]);
  const container = await mount();
  for (const name of ["Keyed", "Staging"]) {
    const slot = menuOf(rowNamed(container, name), name).closest('[class*="transition-[opacity,max-width]"]')!;
    expect(slot.classList.contains("max-w-0"), name).toBe(true);
    expect(slot.classList.contains("overflow-hidden"), name).toBe(true);
    expect(slot.classList.contains("opacity-0"), name).toBe(true);
  }
  // The mark stands outside the folding slot, so it stays at the row's end while the menu is hidden.
  const row = rowNamed(container, "Staging");
  const mark = row.querySelector("svg.lucide-app-window")!;
  expect(mark.closest('[class*="transition-[opacity,max-width]"]')).toBeNull();
});

it("draws a reconnecting device's row with the grey spinner, nothing amber", async () => {
  list.mockResolvedValue([KEYED, STAGING]);
  status.mockResolvedValue([{ id: "staging", state: "reconnecting", via: "window" }]);
  const container = await mount();
  const trigger = rowNamed(container, "Staging").querySelector("[role=presentation]")!;
  const spinner = trigger.querySelector(partSelector.spinner)!;
  expect(spinner.closest('[aria-hidden="true"]')).not.toBeNull();
  expect(spinner.classList.contains("text-app-muted")).toBe(true);
  expect(trigger.innerHTML).not.toContain("text-warning-soft-foreground");
});

it("draws a device nothing holds with the grey crossed-out server glyph and names it Not connected, in a tooltip too", async () => {
  list.mockResolvedValue([KEYED, STAGING]);
  const container = await mount();
  const row = rowNamed(container, "Staging");
  expect(nameOf(row)).toBe("Staging, Not connected");
  const trigger = row.querySelector("[role=presentation]")!;
  const icon = trigger.querySelector("svg.lucide-server-off")!;
  expect(icon.closest('[aria-hidden="true"]')).not.toBeNull();
  expect(icon.classList.contains("text-app-muted")).toBe(true);
  expect(icon.classList.contains("size-4")).toBe(true);

  fakeTimers({ beforeDrain: closeOpenTooltip });
  enter(trigger);
  runOutTimers();
  expect(openTooltip()?.textContent).toBe("Not connected");
});

it("draws the device being connected with the spinner in its glyph's place and names it Connecting", async () => {
  list.mockResolvedValue([KEYED, STAGING]);
  let finish!: (outcome: RemoteDaemonConnectOutcome) => void;
  connect.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
  const container = await mount();
  await pressTile(container, "Keyed");
  const row = rowNamed(container, "Keyed");
  expect(nameOf(row)).toBe("Keyed, Connecting");
  const trigger = row.querySelector("[role=presentation]")!;
  expect(trigger.querySelector(partSelector.spinner)).not.toBeNull();
  expect(trigger.querySelector("svg.lucide-server-off")).toBeNull();
  expect(nameOf(rowNamed(container, "Staging"))).toBe("Staging, Not connected");
  await act(async () => finish({ outcome: "opened" }));
});

it("marks the selected device's row, and a press on another row shows that device in its place", async () => {
  list.mockResolvedValue([KEYED, STAGING]);
  const container = await mount();
  const current = () => deviceRows(container).filter((row) => row.getAttribute("aria-current") === "true").map((row) => row.textContent);
  expect(current()).toEqual(["Keyed"]);
  await act(async () => rowNamed(container, "Staging").click());
  expect(current()).toEqual(["Staging"]);
  expect(heading(container)).toBe("Staging");
  expect(field("Host").value).toBe("staging.example.com");
});

it("names where the shown device connects to and how it is connected in its header", async () => {
  status.mockResolvedValue([{ id: "staging", state: "connected", via: "window" }]);
  const container = await mount();
  const header = container.querySelector("header")!;
  expect(header.querySelector("h1")!.textContent).toBe("Staging");
  expect(header.textContent).toContain("Connected");
  expect(header.querySelector(partSelector.spinner)).toBeNull();
  expect(header.textContent).toContain("deploy@staging.example.com:22");
  // A device that is not held has no state to name.
  list.mockResolvedValue([KEYED]);
  status.mockResolvedValue([]);
  const idle = await mount();
  expect(idle.querySelector("header")!.textContent).not.toContain("Connected");
});

it("keeps the reconnecting label in a warning badge beside a spinner that takes the badge's own text colour", async () => {
  status.mockResolvedValue([{ id: "staging", state: "reconnecting", via: "window" }]);
  const container = await mount();
  const badge = container.querySelector('header [data-color="warning"][data-variant="soft"]')!;
  expect(badge.textContent).toBe("Reconnecting");
  const spinner = badge.querySelector(partSelector.spinner)!;
  expect(spinner.getAttribute("aria-hidden")).toBe("true");
  expect(spinner.classList.contains("size-3.5")).toBe(true);
  expect(spinner.classList.contains("text-app-muted")).toBe(false);
});

it("connects one device at a time: the shown device's Connect is unavailable while another connects, and pending on the one that does", async () => {
  list.mockResolvedValue([KEYED, { ...KEYED, id: "other", name: "Other" }]);
  let finish!: (outcome: RemoteDaemonConnectOutcome) => void;
  connect.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
  const container = await mount();
  await pressTile(container, "Keyed");
  await act(async () => rowNamed(container, "Other").click());
  const other = rowButton(container, "Connect to", "Other");
  expect(isDisabled(other)).toBe(true);
  await act(async () => other.click());
  expect(connect).toHaveBeenCalledTimes(1);
  await act(async () => finish({ outcome: "opened" }));
  expect(isDisabled(rowButton(container, "Connect to", "Other"))).toBe(false);
});

it("connects to a device from its row's menu, which offers Open where it is held and Remove", async () => {
  list.mockResolvedValue([KEYED, STAGING]);
  status.mockResolvedValue([{ id: "staging", state: "connected", via: "window" }]);
  const container = await mount();
  await act(async () => actionsOf(container, "Keyed").click());
  expect(menuItem("Connect")).toBeDefined();
  expect(menuItem("Remove")).toBeDefined();
  expect(menuItem("Open")).toBeUndefined();
  await act(async () => menuItem("Connect")!.click());
  expect(sentRequest()).toEqual({ id: "keyed", secret: null, confirmFingerprint: null, action: null, browser: false });

  await act(async () => actionsOf(container, "Staging").click());
  expect(menuItem("Open")).toBeDefined();
  expect(menuItem("Connect")).toBeUndefined();
});

it("removes a device from its row's menu after asking, though it is not the one shown", async () => {
  list.mockResolvedValue([KEYED, STAGING]);
  const container = await mount();
  await act(async () => actionsOf(container, "Staging").click());
  await act(async () => menuItem("Remove")!.click());
  expect(remove).not.toHaveBeenCalled();
  expect(modal()!.textContent).toContain("will be removed from the device list on this device.");
  expect(modal()!.textContent).toContain("Staging");
  await press(modal()!, "Remove");
  expect(remove).toHaveBeenCalledWith("staging");
});

it("opens the same menu on a right-click of a row", async () => {
  const container = await mount();
  await act(async () => void rowNamed(container, "Staging").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 10, clientY: 10 })));
  expect(menuItem("Connect")).toBeDefined();
  expect(menuItem("Remove")).toBeDefined();
});

it("removes the shown device from the page after asking", async () => {
  const container = await mount();
  await act(async () => rowButton(container, "Remove").click());
  expect(remove).not.toHaveBeenCalled();
  await press(modal()!, "Remove");
  expect(remove).toHaveBeenCalledExactlyOnceWith("staging");
});

it("shows the next device once the shown one is removed", async () => {
  list.mockResolvedValue([STAGING, KEYED]);
  const container = await mount();
  await act(async () => rowButton(container, "Remove").click());
  list.mockResolvedValue([KEYED]);
  await press(modal()!, "Remove");
  expect(heading(container)).toBe("Keyed");
});

it("shows the empty state alone as the page, and a compact empty row in the sidebar, which starts Add", async () => {
  list.mockResolvedValue([]);
  const container = await mount();
  const headings = [...container.querySelectorAll("main :is(h1, h2, h3)")];
  expect(headings.map((one) => [one.tagName, one.textContent])).toEqual([["H1", "No remote devices yet"]]);
  expect(container.textContent).toContain("A remote device is another computer this app connects to over SSH.");
  expect(deviceRows(container)).toEqual([]);
  const guide = [...container.querySelectorAll("main a")].find((anchor) => anchor.textContent?.includes("SSH connection guide"));
  expect(guide?.getAttribute("href")).toBe("https://octoboard.dev/docs/remote-connections/");
  expect(container.querySelector("form")).toBeNull();
  const emptyRow = [...container.querySelectorAll<HTMLButtonElement>("button")].find((one) => one.textContent?.includes("No remote devices yet") && !one.closest("main"))!;
  expect(emptyRow).toBeDefined();
  await act(async () => emptyRow.click());
  expect(heading(container)).toBe("Add remote device");
  expect(container.querySelector("form")).not.toBeNull();
  // The row is there while the form is open too.
  expect([...container.querySelectorAll("button")].some((one) => one.textContent?.includes("No remote devices yet") && !one.closest("main"))).toBe(true);
});

it("starts Add from the page's empty state too", async () => {
  list.mockResolvedValue([]);
  const container = await mount();
  await act(async () => buttonNamed(container.querySelector("main")!, "Add remote device")!.click());
  expect(heading(container)).toBe("Add remote device");
});

it("shows a blank form titled Add remote device, with no device selected, and Cancel returns to the device shown before", async () => {
  list.mockResolvedValue([KEYED, STAGING]);
  const container = await mount();
  await act(async () => rowNamed(container, "Staging").click());
  await addFromSidebar(container);
  expect(heading(container)).toBe("Add remote device");
  expect(field("Host").value).toBe("");
  expect(field("SSH port").value).toBe("");
  expect(deviceRows(container).some((row) => row.getAttribute("aria-current") === "true")).toBe(false);
  await press(container, "Cancel");
  expect(heading(container)).toBe("Staging");
  expect(save).not.toHaveBeenCalled();
});

it("returns to the empty state when Add is cancelled with nothing saved", async () => {
  list.mockResolvedValue([]);
  const container = await mount();
  await addFromSidebar(container);
  await press(container, "Cancel");
  expect(heading(container)).toBe("No remote devices yet");
});

it("saves a new device and shows it selected", async () => {
  list.mockResolvedValue([STAGING]);
  const container = await mount();
  await addFromSidebar(container);
  await type(field("Host"), "box.example.com");
  await type(field("User"), "me");
  const created = { id: "new", name: "box.example.com", host: "box.example.com", port: null, user: "me", auth: "auto" as const, keyPath: null, fingerprint: null, octoboarddPath: null, deviceKey: { declined: false, file: null, mark: null } };
  list.mockResolvedValue([STAGING, created]);
  await press(container, "Save");
  expect(save).toHaveBeenCalledExactlyOnceWith({ id: null, name: "box.example.com", host: "box.example.com", port: null, user: "me", auth: "auto", keyPath: null, fingerprint: null, octoboarddPath: null });
  expect(container.querySelector("form")!.parentElement!.querySelector("h1")!.textContent).toBe("box.example.com");
  expect(deviceRows(container).map((row) => row.textContent)).toEqual(["Staging", "box.example.com"]);
  expect(deviceRows(container).filter((row) => row.getAttribute("aria-current") === "true").map((row) => row.textContent)).toEqual(["box.example.com"]);
});

it("saves a change to the shown device without changing what is shown", async () => {
  const container = await mount();
  await type(field("User"), "ops");
  await press(container, "Save");
  const { deviceKey: _deviceKey, ...sent } = STAGING;
  expect(save).toHaveBeenCalledExactlyOnceWith({ ...sent, user: "ops" });
  expect(heading(container)).toBe("Staging");
});

const asking = () => document.body.querySelector<HTMLElement>('[role="alertdialog"]');
const answerQuestion = (name: string) => act(async () => buttonNamed(asking()!, name)!.click());

it("asks before what was changed and not saved is dropped when another device is chosen or Add is started, and keeps it on Keep editing", async () => {
  list.mockResolvedValue([KEYED, STAGING]);
  const container = await mount();
  await type(field("User"), "ops");
  await act(async () => rowNamed(container, "Staging").click());
  expect(asking()!.textContent).toContain("The changes in this form have not been saved. They will be lost.");
  expect(heading(container)).toBe("Keyed");
  await answerQuestion("Keep editing");
  expect(asking()).toBeNull();
  expect(field("User").value).toBe("ops");
  expect(onSelect).not.toHaveBeenCalled();
  await addFromSidebar(container);
  expect(asking()).not.toBeNull();
  await answerQuestion("Keep editing");
  expect(heading(container)).toBe("Keyed");
  expect(field("User").value).toBe("ops");
});

it("shows the other device once Discard is answered, and the new device's blank form for Add", async () => {
  list.mockResolvedValue([KEYED, STAGING]);
  const container = await mount();
  await type(field("User"), "ops");
  await act(async () => rowNamed(container, "Staging").click());
  await answerQuestion("Discard");
  expect(asking()).toBeNull();
  expect(heading(container)).toBe("Staging");
  expect(field("User").value).toBe("deploy");
  expect(save).not.toHaveBeenCalled();

  await type(field("User"), "ops");
  await addFromSidebar(container);
  await answerQuestion("Discard");
  expect(heading(container)).toBe("Add remote device");
  expect(field("Host").value).toBe("");
});

it("asks nothing for Revert, Cancel, an untouched form, the device already shown or a new form's Add pressed again", async () => {
  list.mockResolvedValue([KEYED, STAGING]);
  const container = await mount();
  await act(async () => rowNamed(container, "Staging").click());
  expect(asking()).toBeNull();
  await act(async () => rowNamed(container, "Keyed").click());
  expect(asking()).toBeNull();
  await type(field("User"), "ops");
  await act(async () => rowNamed(container, "Keyed").click());
  expect(asking()).toBeNull();
  await press(container, "Revert");
  expect(field("User").value).toBe("deploy");

  await addFromSidebar(container);
  await type(field("Host"), "box");
  await addFromSidebar(container);
  expect(asking()).toBeNull();
  await press(container, "Cancel");
  expect(asking()).toBeNull();
  expect(heading(container)).toBe("Keyed");
});

it("does nothing for another device chosen while a save is in flight", async () => {
  list.mockResolvedValue([KEYED, STAGING]);
  save.mockImplementationOnce(() => new Promise(() => {}));
  const container = await mount();
  await type(field("User"), "ops");
  await press(container, "Save");
  await act(async () => rowNamed(container, "Staging").click());
  expect(asking()).toBeNull();
  expect(heading(container)).toBe("Keyed");
});

it("selects the device a hand-over is for, over the one shown and over a new form nothing was typed in, and shows its question", async () => {
  list.mockResolvedValue([STAGING, KEYED]);
  const container = await mount();
  expect(heading(container)).toBe("Staging");
  await addFromSidebar(container);
  await act(async () => handOver!([{ id: "keyed", outcome: { outcome: "no_daemon" } }]));
  expect(heading(container)).toBe("Keyed");
  expect(container.querySelector("form")!.querySelector("input[type=radio]")).not.toBeNull();
  expect(modal()!.textContent).toContain("No daemon is running on");
});

it("shows a hand-over's question over a form with changes not saved, without selecting its device or discarding the form", async () => {
  list.mockResolvedValue([STAGING, KEYED]);
  const container = await mount();
  await addFromSidebar(container);
  await type(field("Host"), "box");
  await act(async () => handOver!([{ id: "keyed", outcome: { outcome: "no_daemon" } }]));
  expect(onSelect).not.toHaveBeenCalled();
  expect(heading(container)).toBe("Add remote device");
  expect(modal()!.textContent).toContain("No daemon is running on");
  expect(modal()!.textContent).not.toContain("have not been saved");
  await act(async () => buttonNamed(modal()!, "Cancel")!.click());
  expect(field("Host").value).toBe("box");
});

it("selects nothing for a hand-over of a device that is no longer saved", async () => {
  list.mockResolvedValue([STAGING, KEYED]);
  const container = await mount();
  await act(async () => handOver!([{ id: "gone", outcome: { outcome: "no_daemon" } }]));
  expect(heading(container)).toBe("Staging");
  expect(modal()).toBeUndefined();
});

/** Answers the next read of the list when `answer` is called, in place of the list at once. */
function holdNextListRead() {
  let answer!: (entries: RemoteDaemonEntry[]) => void;
  list.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
  return (entries: RemoteDaemonEntry[]) => answer(entries);
}
const filledNew = async (container: ParentNode) => {
  await addFromSidebar(container);
  await type(field("Host"), "box.example.com");
  await type(field("User"), "me");
};
const CREATED: RemoteDaemonEntry = { id: "new", name: "box.example.com", host: "box.example.com", port: 22, user: "me", auth: "password", keyPath: null, fingerprint: null, octoboarddPath: null, deviceKey: { declined: false, file: null, mark: null } };

it("selects a device that was added only once the list holds it, and selects nothing in between", async () => {
  list.mockResolvedValue([STAGING, KEYED]);
  const container = await mount();
  await filledNew(container);
  const answer = holdNextListRead();
  await press(container, "Save");
  // Saved, and the list is being read again: the form is still what shows, and nothing was selected.
  expect(save).toHaveBeenCalledOnce();
  expect(onSelect).not.toHaveBeenCalled();
  expect(heading(container)).toBe("Add remote device");
  await act(async () => answer([STAGING, KEYED, CREATED]));
  expect(onSelect).toHaveBeenCalledExactlyOnceWith("new");
  expect(heading(container)).toBe("box.example.com");
});

it("keeps a new device's form as it is while its save is in flight, cancelling and choosing another device doing nothing, and selects the new device once the list holds it", async () => {
  list.mockResolvedValue([STAGING, KEYED]);
  const container = await mount();
  await filledNew(container);
  const answer = holdNextListRead();
  await press(container, "Save");
  expect(buttonNamed(container, "Cancel")!.disabled).toBe(true);
  await act(async () => rowNamed(container, "Keyed").click());
  expect(asking()).toBeNull();
  expect(onSelect).not.toHaveBeenCalled();
  expect(heading(container)).toBe("Add remote device");
  await act(async () => answer([STAGING, KEYED, CREATED]));
  expect(onSelect.mock.calls).toEqual([["new"]]);
  expect(heading(container)).toBe("box.example.com");
});

it("selects nothing for a device added when the page was left before the list answered", async () => {
  list.mockResolvedValue([STAGING]);
  const view = (shown: boolean) => <LanguageProvider><Harness capability={DESKTOP.remoteDaemons!} shown={shown} /></LanguageProvider>;
  let container!: ReturnType<typeof mountHost>;
  await act(async () => {
    container = mountHost(view(true), { platform: DESKTOP });
  });
  await filledNew(container);
  const answer = holdNextListRead();
  await press(container, "Save");
  await act(async () => container.render(view(false)));
  await act(async () => answer([STAGING, CREATED]));
  expect(onSelect).not.toHaveBeenCalled();
});

it("keeps a device that is changed, not added, where it is, and reads the list once more", async () => {
  const container = await mount();
  const reads = list.mock.calls.length;
  await type(field("User"), "ops");
  await press(container, "Save");
  expect(list.mock.calls.length).toBe(reads + 1);
  expect(onSelect).not.toHaveBeenCalled();
});

it("shows the empty state only when nothing is saved, whichever device is selected", async () => {
  list.mockResolvedValue([STAGING]);
  const container = await mount();
  expect(container.textContent).not.toContain("No remote devices yet");
  expect(heading(container)).toBe("Staging");
});

/** An item of the menu opened last, which one still closing does not hide. */
const newestMenuItem = (name: string) => [...([...document.body.querySelectorAll("[role=menu]")].at(-1)?.querySelectorAll<HTMLElement>("[role=menuitem]") ?? [])].find((item) => item.textContent?.trim() === name);

it("makes the row menu's Connect unavailable while another device is being connected, and Remove stays", async () => {
  list.mockResolvedValue([KEYED, STAGING]);
  connect.mockImplementationOnce(() => new Promise(() => {}));
  const container = await mount();
  await act(async () => actionsOf(container, "Staging").click());
  expect(isDisabled(newestMenuItem("Connect")!)).toBe(false);
  await act(async () => document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  await pressTile(container, "Keyed");
  await act(async () => actionsOf(container, "Staging").click());
  expect(isDisabled(newestMenuItem("Connect")!)).toBe(true);
  expect(isDisabled(newestMenuItem("Remove")!)).toBe(false);
  // The one being connected is still its own to press.
  await act(async () => document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  await act(async () => actionsOf(container, "Keyed").click());
  expect(isDisabled(newestMenuItem("Connect")!)).toBe(false);
});

it.each([
  ["a device", [STAGING]],
  ["no device saved", []],
])("casts the docked sidebar's edge shadow from the page's main area as the sessions' does, with %s", async (_, entries) => {
  list.mockResolvedValue(entries);
  const container = await mount();
  const main = container.querySelector("main[data-region=devices]")!;
  expect(main).not.toBeNull();
  for (const name of ["pane-docked:shadow-(--panel-shadow)", "relative"]) expect(main.classList.contains(name), name).toBe(true);
});

const LEFT_BEHIND_STAGING: RemoteDaemonLeftBehind = { id: "staging", outcome: { outcome: "generation_mismatch", remoteGeneration: 1, localGeneration: 2, remoteVersion: "1.4.0", localVersion: "2.0.0", updateOffered: false } };

it("marks a device a launch left unconnected for a version mismatch in its header and on its row", async () => {
  list.mockResolvedValue([KEYED, STAGING]);
  leftBehind.mockResolvedValue([LEFT_BEHIND_STAGING]);
  const container = await mount();
  const row = rowNamed(container, "Staging");
  expect(row.getAttribute("aria-label")).toContain("Versions do not match");
  const icon = row.querySelector("[role=presentation] svg.lucide-server-crash")!;
  expect(icon.classList.contains("text-warning-soft-foreground")).toBe(true);
  expect(rowNamed(container, "Keyed").getAttribute("aria-label")).not.toContain("Versions do not match");
  await act(async () => row.click());
  const badge = container.querySelector('header [data-color="warning"][data-variant="soft"]')!;
  expect(badge.textContent).toBe("Versions do not match");
});

it("drops the mark once a connection holds the device", async () => {
  leftBehind.mockResolvedValue([LEFT_BEHIND_STAGING]);
  status.mockResolvedValue([{ id: "staging", state: "connected", via: "browser" }]);
  const container = await mount();
  const header = container.querySelector("header")!;
  expect(header.textContent).toContain("Opened in browser");
  expect(header.textContent).not.toContain("Versions do not match");
});

it("shows the version mismatch dialog when a marked device is connected from the page", async () => {
  leftBehind.mockResolvedValue([LEFT_BEHIND_STAGING]);
  connect.mockResolvedValueOnce(LEFT_BEHIND_STAGING.outcome);
  const container = await mount();
  await pressTile(container);
  await type(firstInput(modal()!), "pw");
  await press(modal()!, "Connect");
  expect(modal()!.textContent).toContain("Versions do not match");
  expect(modal()!.textContent).toContain("1.4.0");
});

it("raises one notification naming the devices a launch left behind, once the list is read", async () => {
  const lab = { ...STAGING, id: "lab", name: "Home lab" };
  list.mockResolvedValue([STAGING, lab, KEYED]);
  await mount();
  await act(async () => launchNotice!(["staging", "lab", "gone"]));
  expect(notify).toHaveBeenCalledOnce();
  expect(notify.mock.calls[0][0]).toEqual({
    title: "Could not reopen 2 remote windows",
    body: "The daemons on \u2068Staging\u2069 and \u2068Home lab\u2069 do not match this app’s version.",
    target: "remote-daemons:launch-mismatch",
  });
});

it("raises nothing for a notice that names only devices removed since", async () => {
  await mount();
  await act(async () => launchNotice!(["gone"]));
  expect(notify).not.toHaveBeenCalled();
});

it("shows the version mismatch dialog of each device still left behind when the notification is chosen", async () => {
  list.mockResolvedValue([KEYED, STAGING]);
  const container = await mount();
  await act(async () => launchNotice!(["staging"]));
  expect(notify.mock.calls[0][0].title).toBe("Could not reopen a remote window");
  leftBehind.mockResolvedValue([LEFT_BEHIND_STAGING]);
  // Another notification's target is not this one's.
  await act(async () => chooseNotification!("session:s-1"));
  expect(modal()).toBeUndefined();
  await act(async () => chooseNotification!("remote-daemons:launch-mismatch"));
  expect(onAttention).toHaveBeenCalled();
  expect(onSelect).toHaveBeenLastCalledWith("staging");
  expect(heading(container)).toBe("Staging");
  expect(modal()!.textContent).toContain("Versions do not match");
  expect(modal()!.textContent).toContain("Update it on the server itself.");
  // Nothing was connected to show it.
  expect(connect).not.toHaveBeenCalled();
});

it("offers the update from the dialog a notification opens, connecting with what the device signs in with", async () => {
  list.mockResolvedValue([DEVICE]);
  await mount();
  await act(async () => launchNotice!(["device"]));
  leftBehind.mockResolvedValue([{ id: "device", outcome: UPDATABLE }]);
  await act(async () => chooseNotification!("remote-daemons:launch-mismatch"));
  await press(modal()!, "Update daemon");
  expect(sentRequest()).toEqual({ id: "device", secret: null, confirmFingerprint: null, action: "update", browser: false });
  expect(modal()).toBeUndefined();
});

it("shows nothing when the notification is chosen after the device was brought back", async () => {
  await mount();
  await act(async () => launchNotice!(["staging"]));
  leftBehind.mockResolvedValue([]);
  await act(async () => chooseNotification!("remote-daemons:launch-mismatch"));
  expect(modal()).toBeUndefined();
  expect(onAttention).not.toHaveBeenCalled();
});

function directDesktop(approvedId?: string) {
  const direct = vi.fn<NonNullable<NonNullable<PlatformAdapter["remoteDaemons"]>["direct"]>>(async (request) => {
    switch (request.kind) {
      case "inspect": return { kind: "target", name: "Studio", origin: "wss://service.example.org", expiresAt: Date.now() + 90000 };
      case "start": return { kind: "waiting", code: "012345" };
      case "wait": return approvedId ? { kind: "paired", id: approvedId } : new Promise<never>(() => {});
      case "retry": case "remove": case "rename": return { kind: "changed" };
      case "cancel": return { kind: "cancelled" };
    }
  });
  return { ...DESKTOP, remoteDaemons: { ...DESKTOP.remoteDaemons!, direct } };
}

it.each([true, false])("inspects locally and displays the target code before approval, existing SSH device %s", async (existing) => {
  const desktop = directDesktop();
  const direct = desktop.remoteDaemons.direct;
  const container = await mount(desktop);
  if (existing) await press(container, "Add direct connection");
  else await addFromSidebar(container);
  if (!existing) expect(container.textContent).not.toContain("Add direct connection");
  const field = container.querySelector<HTMLInputElement>('input[type="password"]')!;
  await type(field, "sample-link");
  expect(direct).not.toHaveBeenCalled();
  await press(container, "Review pairing");
  expect(direct).toHaveBeenCalledTimes(1);
  expect(direct.mock.calls[0][0]).toMatchObject({ kind: "inspect", id: existing ? STAGING.id : null });
  expect(container.textContent).toContain("wss://service.example.org");
  await press(container, "Request pairing");
  expect(container.textContent).toContain("012 345");
  expect(container.textContent).toContain("Studio");
  expect(container.querySelector('input[type="password"]')).toBeNull();
  expect(direct.mock.calls.map(([request]) => request.kind)).toEqual(["inspect", "start", "wait"]);
  await press(container, "Cancel pairing");
  expect(direct.mock.calls.at(-1)![0].kind).toBe("cancel");
  expect(save).not.toHaveBeenCalled();
});

it.each(["network", "timeout", "offline", "limited", "disabled", "key"] as const)("tries Direct before a password and switches only on request after %s", async (reason) => {
  list.mockResolvedValue([{ ...STAGING, direct: true }]);
  connect.mockResolvedValueOnce({ outcome: "direct_failed", reason, sshFallback: true }).mockResolvedValueOnce({ outcome: "secret_needed", kind: "password" });
  const container = await mount(directDesktop());
  await pressTile(container);
  expect(connect).toHaveBeenCalledTimes(1);
  expect(sentRequest()).not.toHaveProperty("switchToSsh");
  expect(buttonNamed(modal()!, "Retry")).toBeTruthy();
  await press(modal()!, "Switch to SSH");
  expect(sentRequest()).toMatchObject({ switchToSsh: true });
  expect(modal()!.querySelector('input[type="password"]')).toBeTruthy();
  await type(firstInput(modal()!), "sample");
  await press(modal()!, "Connect");
  expect(sentRequest()).toMatchObject({ switchToSsh: true, secret: "sample" });
});

it.each(["mismatch", "revoked", "incompatible", "offline", "invalid", "ssh_unavailable"] as const)("never offers SSH after %s", async (reason) => {
  list.mockResolvedValue([{ ...STAGING, direct: true }]);
  connect.mockResolvedValueOnce({ outcome: "direct_failed", reason, sshFallback: false });
  const container = await mount(directDesktop());
  await pressTile(container);
  expect(buttonNamed(modal()!, "Switch to SSH")).toBeUndefined();
  if (reason === "mismatch" || reason === "revoked") expect(buttonNamed(modal()!, "Pair again")).toBeTruthy();
  expect(connect).toHaveBeenCalledTimes(1);
});

it("retries a Direct-only device without requesting an SSH password or offering server actions", async () => {
  list.mockResolvedValue([{ ...STAGING, direct: true, auth: "auto", host: "", user: "", port: null }]);
  connect.mockResolvedValueOnce({ outcome: "direct_failed", reason: "offline", sshFallback: false });
  const container = await mount(directDesktop());
  expect(container.querySelector("form")).toBeNull();
  await pressTile(container);
  expect(buttonNamed(modal()!, "Switch to SSH")).toBeUndefined();
  await press(modal()!, "Retry");
  expect(connect).toHaveBeenCalledTimes(2);
  expect(sentRequest()).toMatchObject({ action: null, secret: null });
});

it.each([true, false])("selects the approved device and preserves an existing SSH route %s", async (existing) => {
  const entry = existing ? { ...STAGING, direct: true } : { ...STAGING, id: "studio", name: "Studio", host: "", user: "", direct: true };
  const desktop = directDesktop(entry.id);
  const container = await mount(desktop);
  if (existing) await press(container, "Add direct connection");
  else await addFromSidebar(container);
  await type(container.querySelector<HTMLInputElement>('input[type="password"]')!, "sample-link");
  await press(container, "Review pairing");
  list.mockResolvedValue([entry]);
  await press(container, "Request pairing");
  expect(heading(container)).toBe(entry.name);
  expect(container.textContent).toContain("Paired");
  expect(container.textContent?.includes("Backup")).toBe(existing);
  expect(save).not.toHaveBeenCalled();
  expect(connect).not.toHaveBeenCalled();
});

it("keeps an invalid manually entered invitation editable after dismissing the error", async () => {
  const desktop = directDesktop();
  desktop.remoteDaemons.direct.mockRejectedValueOnce("invalid");
  const container = await mount(desktop);
  await addFromSidebar(container);
  const input = container.querySelector<HTMLInputElement>('input[type="password"]')!;
  await type(input, "incomplete");
  expect(desktop.remoteDaemons.direct).not.toHaveBeenCalled();
  await press(container, "Review pairing");
  await press(modal()!, "Close");
  expect(input.value).toBe("incomplete");
});

it("keeps a draft when switching back to SSH", async () => {
  const container = await mount(directDesktop());
  await addFromSidebar(container);
  const tab = (index: number) => act(async () => container.querySelectorAll<HTMLElement>('[role="tab"]')[index].click());
  await tab(1);
  await type(field("Host"), "draft.example.org");
  await tab(0);
  await tab(1);
  expect(field("Host").value).toBe("draft.example.org");
});

it("asks before leaving a pending approval and keeps its request on Continue pairing", async () => {
  const desktop = directDesktop();
  const container = await mount(desktop);
  await addFromSidebar(container);
  await type(container.querySelector<HTMLInputElement>('input[type="password"]')!, "sample");
  await press(container, "Review pairing");
  await press(container, "Request pairing");
  await act(async () => rowNamed(container, "Staging").click());
  expect(asking()!.textContent).toContain("Cancel pairing?");
  await answerQuestion("Continue pairing");
  expect(container.textContent).toContain("012 345");
  expect(desktop.remoteDaemons.direct.mock.calls.at(-1)![0].kind).toBe("wait");
});

it("wakes the existing Direct window on retry without launching SSH", async () => {
  list.mockResolvedValue([{ ...STAGING, direct: true }]);
  status.mockResolvedValue([{ id: STAGING.id, state: "reconnecting", via: "direct", sshFallback: true }]);
  const desktop = directDesktop();
  const container = await mount(desktop);
  expect(buttonNamed(container, "Switch to SSH")).toBeTruthy();
  await press(container, "Retry");
  expect(desktop.remoteDaemons.direct).toHaveBeenCalledWith({ kind: "retry", id: STAGING.id });
  expect(connect).not.toHaveBeenCalled();
});

it("asks before dropping Direct while retaining the saved SSH device", async () => {
  list.mockResolvedValue([{ ...STAGING, direct: true }]);
  const desktop = directDesktop();
  const container = await mount(desktop);
  expect(buttonNamed(container, "Pair again")).toBeTruthy();
  await press(container, "Remove direct connection");
  expect(desktop.remoteDaemons.direct).not.toHaveBeenCalled();
  await press(modal()!, "Remove");
  expect(desktop.remoteDaemons.direct).toHaveBeenCalledWith({ kind: "remove", id: STAGING.id });
});

it("requires a separate SSH action to update a paired device after its greeting reports an older version", async () => {
  list.mockResolvedValue([{ ...STAGING, direct: true }]);
  connect.mockResolvedValueOnce(UPDATABLE);
  const container = await mount(directDesktop());
  await pressTile(container);
  expect(connect).toHaveBeenCalledTimes(1);
  expect(buttonNamed(modal()!, "Open in browser via SSH")).toBeTruthy();
  await press(modal()!, "Update via SSH");
  expect(sentRequest()).toMatchObject({ action: "update", switchToSsh: true });
});

it("never offers an SSH update or browser tunnel on a Direct-only version mismatch", async () => {
  list.mockResolvedValue([{ ...STAGING, direct: true, auth: "auto", host: "", user: "", port: null }]);
  connect.mockResolvedValueOnce(OLDER);
  const container = await mount(directDesktop());
  await pressTile(container);
  expect(modal()!.textContent).toContain("Update it on the server itself.");
  expect(modal()!.textContent).not.toContain("SSH");
  expect(modal()!.textContent).not.toContain("Open in browser");
});

it("keeps the paired name in one row while adding SSH", async () => {
  list.mockResolvedValue([{ ...STAGING, direct: true, host: "", user: "", port: null, auth: "auto" }]);
  const container = await mount(directDesktop());
  expect(buttonNamed(container, "Rename")).toBeTruthy();
  await press(container, "Add SSH");
  expect(field("Name")).toBeUndefined();
  await type(field("Host"), "host.example.org");
  await press(container, "Save");
  expect(save.mock.calls[0][0]).toMatchObject({ id: STAGING.id, name: STAGING.name, host: "host.example.org" });
});

it("does not suggest SSH when the device must be paired again", async () => {
  list.mockResolvedValue([{ ...STAGING, direct: true, needsPairing: true }]);
  const container = await mount(directDesktop());
  expect(container.textContent).toContain("Pair again to connect");
  expect(container.textContent).not.toContain("you can switch to SSH");
  await press(container, "Pair again");
  expect(modal()!.querySelector('input[type="password"]')).toBeTruthy();
});

it("describes the official service without an empty address slot", async () => {
  const desktop = directDesktop();
  desktop.remoteDaemons.direct.mockResolvedValueOnce({ kind: "target", name: "Studio", origin: "wss://direct.octoboard.dev", expiresAt: Date.now() + 90000 });
  const container = await mount(desktop);
  await addFromSidebar(container);
  await type(container.querySelector<HTMLInputElement>('input[type="password"]')!, "sample");
  await press(container, "Review pairing");
  expect(container.textContent).toContain("The connection service and an address lookup service");
  expect(container.textContent).not.toContain("direct.octoboard.dev");
});

it("returns focus to the pairing link after an unexpected error is acknowledged", async () => {
  const desktop = directDesktop();
  desktop.remoteDaemons.direct.mockRejectedValueOnce("internal");
  const container = await mount(desktop);
  await addFromSidebar(container);
  const input = container.querySelector<HTMLInputElement>('input[type="password"]')!;
  await type(input, "sample");
  await press(container, "Review pairing");
  expect(alert()).toBeDefined();
  // The harness omits the global error dialog. Model its focused button leaving on dismissal.
  const dismiss = document.body.appendChild(document.createElement("button"));
  dismiss.focus();
  dismiss.remove();
  expect(document.activeElement).toBe(document.body);
  await act(async () => errorAlerts.acknowledge());
  await vi.waitFor(() => expect(document.activeElement).toBe(input));
});

it("never checks typed pairing text just because Cancel takes focus", async () => {
  const desktop = directDesktop();
  const container = await mount(desktop);
  await addFromSidebar(container);
  const input = container.querySelector<HTMLInputElement>('input[type="password"]')!;
  await type(input, "unfinished");
  await act(async () => input.blur());
  await press(container, "Cancel");
  expect(desktop.remoteDaemons.direct).not.toHaveBeenCalled();
});

it("guards a hidden SSH draft when canceling Add from Direct", async () => {
  const container = await mount(directDesktop());
  await addFromSidebar(container);
  const tab = (index: number) => act(async () => container.querySelectorAll<HTMLElement>('[role="tab"]')[index].click());
  await tab(1);
  await type(field("Host"), "draft.example.org");
  await tab(0);
  await press(container, "Cancel");
  await answerQuestion("Keep editing");
  await tab(1);
  expect(field("Host").value).toBe("draft.example.org");
});

it.each(["Name", "User", "Host", "SSH port"])("explains a misplaced pairing link under the SSH %s field", async (label) => {
  const container = await mount(directDesktop());
  const input = field(label);
  await type(input, "octoboard+direct://v1/sample");
  await press(container, "Save");
  expect(input.getAttribute("aria-invalid")).toBe("true");
  expect(container.textContent).toContain("Paste the pairing link under Direct connection.");
  expect(save).not.toHaveBeenCalled();
  expect(modal()).toBeUndefined();
});

it("returns focus to Add SSH after canceling and only offers removal of the whole Direct-only device", async () => {
  list.mockResolvedValue([{ ...STAGING, direct: true, host: "", user: "", port: null, auth: "auto" }]);
  const container = await mount(directDesktop());
  expect(buttonNamed(container, "Remove direct connection")).toBeUndefined();
  await press(container, "Add SSH");
  expect(buttonNamed(container, "Add SSH")).toBeUndefined();
  await press(container, "Cancel");
  await act(async () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
  expect(document.activeElement).toBe(buttonNamed(container, "Add SSH"));
});

it("cancels just the pending request when switching back to a draft in SSH", async () => {
  const desktop = directDesktop();
  const container = await mount(desktop);
  await addFromSidebar(container);
  const tab = (index: number) => act(async () => container.querySelectorAll<HTMLElement>('[role="tab"]')[index].click());
  await tab(1);
  await type(field("Host"), "draft.example.org");
  await tab(0);
  await type(container.querySelector<HTMLInputElement>('input[type="password"]')!, "sample");
  await press(container, "Review pairing");
  await press(container, "Request pairing");
  await tab(1);
  expect(asking()!.textContent).toContain("Cancel pairing?");
  expect(asking()!.textContent).not.toContain("They will be lost.");
  await answerQuestion("Cancel pairing");
  expect(field("Host").value).toBe("draft.example.org");
  expect(desktop.remoteDaemons.direct.mock.calls.at(-1)![0].kind).toBe("cancel");
});

it("asks before Escape dismisses a new pairing request for a saved route", async () => {
  list.mockResolvedValue([{ ...STAGING, direct: true }]);
  const desktop = directDesktop();
  const container = await mount(desktop);
  await press(container, "Pair again");
  await type(firstInput(modal()!), "sample");
  await press(modal()!, "Review pairing");
  await press(modal()!, "Request pairing");
  await act(async () => modal()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  expect(asking()!.textContent).toContain("Cancel pairing?");
  await answerQuestion("Continue pairing");
  expect(modal()!.textContent).toContain("012 345");
  expect(desktop.remoteDaemons.direct.mock.calls.at(-1)![0].kind).toBe("wait");
});
