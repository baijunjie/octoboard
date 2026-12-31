// @vitest-environment jsdom
import { format } from "../i18n/catalog";
import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { errorAlerts } from "../components/alerts/errorAlerts";
import { LanguageProvider } from "../i18n/react";
import type { FilePickerCapability, PlatformAdapter, RemoteDaemonEntry, RemoteDaemonEntryInput, RemoteDaemonKeyGiveUp } from "../platform";
import { BROWSER_HOST } from "../test/hosts";
import { acknowledgeAllAlerts } from "../test/alertQueue";
import { buttons, click, inputLabelled, optionElements, pickerNamed, type } from "../test/dom";
import { mountHost } from "../test/mountHost";
import { RemoteDaemonForm } from "./RemoteDaemonForm";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SAVED: RemoteDaemonEntry = {
  id: "staging",
  name: "Staging",
  host: "staging.example.com",
  port: 2222,
  user: "deploy",
  auth: "password",
  keyPath: null,
  fingerprint: "SHA256:pinned",
  octoboarddPath: "/opt/octoboardd",
  deviceKey: { declined: false, file: null, mark: null },
};

const onSave = vi.fn(async (_entry: RemoteDaemonEntryInput, _confirmed: string | undefined, _lentBy: string | null): Promise<RemoteDaemonKeyGiveUp | undefined> => undefined);
const onCancel = vi.fn();
beforeEach(() => {
  acknowledgeAllAlerts();
  onSave.mockReset().mockResolvedValue(undefined);
  onCancel.mockClear();
});

/** The form for `entry` (a new device's blank one without), whose `render(entry)` shows it again with another entry, as
 * the page does when the shell changes what it holds. */
function mount(entry?: RemoteDaemonEntry, { cancellable = entry === undefined, readText, filePicker }: { cancellable?: boolean; readText?: () => Promise<string>; filePicker?: FilePickerCapability["pick"] } = {}) {
  const view = (shown: RemoteDaemonEntry | undefined) => (
    <LanguageProvider><RemoteDaemonForm entry={shown} onSave={onSave} onCancel={cancellable ? onCancel : undefined} /></LanguageProvider>
  );
  const platform: PlatformAdapter = { kind: "browser", host: BROWSER_HOST, clipboard: { writeText: async () => {}, readText }, filePicker: filePicker && { pick: filePicker } };
  const container = mountHost(view(entry), { platform });
  return { render: (shown: RemoteDaemonEntry | undefined) => container.render(view(shown)) };
}

const field = (label: string) => inputLabelled(label)!;
const button = (name: string) => buttons().find((candidate) => candidate.textContent?.trim() === name);
const isDisabled = (name: string) => {
  const target = button(name)!;
  return target.disabled || target.getAttribute("aria-disabled") === "true";
};
const press = (name: string) => act(async () => button(name)!.click());
const radio = (name: string) => [...document.body.querySelectorAll<HTMLInputElement>("input[type=radio]")].find((input) => input.labels?.[0]?.textContent?.startsWith(name));
/** Leaves the field, as the user does by moving on. */
const leave = (label: string) => act(() => { field(label).focus(); field(label).blur(); });
const text = () => document.body.textContent ?? "";
const saved = () => onSave.mock.calls.at(-1)![0];
/** Fills in what a new entry needs. */
function fillNew() {
  type(field("Host"), "box.example.com");
  type(field("User"), "me");
}

it("starts a new entry on automatic sign-in and no port or user, with no pinned host key to show and nothing to save yet", () => {
  mount();
  expect(field("SSH port").value).toBe("");
  expect(field("User").value).toBe("");
  expect(radio("Automatic")!.checked).toBe(true);
  expect(text()).toContain(format("en", "remoteDaemons.form.auth.auto.description", { ssh: "ssh" }));
  // What a blank field stands for is its placeholder alone, with no "Ex." before it.
  expect(field("SSH port").placeholder).toBe("22");
  expect(field("User").placeholder).toBe("Same as ssh");
  expect(radio("This computer")).toBeUndefined();
  expect(text()).not.toContain("Pinned host key");
  expect(inputLabelled("Private key file path")).toBeUndefined();
  expect(isDisabled("Save")).toBe(true);
});

it("saves a new entry named after its host when the name is blank", async () => {
  mount();
  fillNew();
  expect(isDisabled("Save")).toBe(false);
  await press("Save");
  expect(saved()).toEqual({
    id: null,
    name: "box.example.com",
    host: "box.example.com",
    port: null,
    user: "me",
    auth: "auto",
    keyPath: null,
    fingerprint: null,
    octoboarddPath: null,
  });
});

it("saves a host alone, the user and the port being left to the SSH config", async () => {
  mount();
  type(field("Host"), "myserver");
  await press("Save");
  expect(saved()).toMatchObject({ host: "myserver", user: "", port: null, auth: "auto" });
  expect(text()).toContain(format("en", "remoteDaemons.form.host.description", { config: "~/.ssh/config" }));
});

it("saves a new entry under the name that was typed", async () => {
  mount();
  fillNew();
  type(field("Name"), "Build box");
  await press("Save");
  expect(saved()).toMatchObject({ id: null, name: "Build box", host: "box.example.com" });
});

it("cancels a new entry through Cancel, and offers no Revert for it", async () => {
  mount();
  expect(button("Revert")).toBeUndefined();
  fillNew();
  await press("Cancel");
  expect(onCancel).toHaveBeenCalledOnce();
  expect(onSave).not.toHaveBeenCalled();
});

it("saves nothing while a field is wrong, says so and puts focus there, and a port is a number from 1 to 65535", async () => {
  mount();
  fillNew();
  for (const wrong of ["0", "65536", "22a", "-1", "2 2"]) {
    type(field("SSH port"), wrong);
    await press("Save");
    expect(text(), wrong).toContain(format("en", "remoteDaemons.form.port.invalid"));
    expect(document.activeElement, wrong).toBe(field("SSH port"));
  }
  expect(onSave).not.toHaveBeenCalled();
  type(field("SSH port"), "65535");
  expect(isDisabled("Save")).toBe(false);
  await press("Save");
  expect(saved().port).toBe(65535);
  type(field("SSH port"), "  ");
  await press("Save");
  expect(saved().port).toBeNull();
});

it("says nothing of a field until it was edited and left, and of every invalid one once Save is pressed", async () => {
  mount();
  expect(text()).not.toContain(format("en", "remoteDaemons.form.host.required"));
  type(field("Host"), "box");
  type(field("Host"), "");
  type(field("User"), "me");
  // Edited but not left yet, and nothing said of a field because another control changed.
  expect(text()).not.toContain(format("en", "remoteDaemons.form.host.required"));
  await leave("Host");
  expect(text()).toContain(format("en", "remoteDaemons.form.host.required"));
  type(field("SSH port"), "x");
  type(field("Name"), "Box");
  expect(text()).not.toContain(format("en", "remoteDaemons.form.port.invalid"));
  expect(isDisabled("Save")).toBe(false);
  await press("Save");
  expect(onSave).not.toHaveBeenCalled();
  expect(text()).toContain(format("en", "remoteDaemons.form.port.invalid"));
  // Focus goes to the first invalid field, in the order the address is written.
  expect(document.activeElement).toBe(field("Host"));
});

it("lets the key file's path stay blank for the default key, shown as its placeholder, and sends the path once one is typed", async () => {
  mount();
  fillNew();
  await act(async () => radio("Private key file")!.click());
  expect(field("Private key file path").placeholder).toBe("~/.ssh/id_ed25519");
  expect(isDisabled("Save")).toBe(false);
  await press("Save");
  expect(saved()).toMatchObject({ auth: "key", keyPath: null });
  type(field("Private key file path"), "  ~/.ssh/id_rsa ");
  await press("Save");
  expect(saved()).toMatchObject({ auth: "key", keyPath: "~/.ssh/id_rsa" });
});

it("drops the key file's path again when the entry goes back to a password", async () => {
  mount();
  fillNew();
  await act(async () => radio("Private key file")!.click());
  type(field("Private key file path"), "~/.ssh/id_ed25519");
  await act(async () => radio("Password")!.click());
  await press("Save");
  expect(saved()).toMatchObject({ auth: "password", keyPath: null });
});

it("offers Automatic, Password, Private key file and Private key text, in that order, each with a one-line description, and never this computer's key", () => {
  mount();
  const names = ["Automatic", "Password", "Private key file", "Private key text"];
  const choices = [...document.body.querySelectorAll<HTMLInputElement>("input[type=radio]")];
  expect(choices.map((choice) => names.find((name) => choice.labels?.[0]?.textContent?.startsWith(name)))).toEqual(names);
});

it.each([["auto", "Automatic"], ["password", "Password"], ["key", "Private key file"], ["keyText", "Private key text"]] as const)("keeps the way a saved entry signs in: %s stays on %s", (auth, name) => {
  mount({ ...SAVED, auth, keyPath: auth === "key" ? "~/.ssh/id_rsa" : null });
  expect(radio(name)!.checked).toBe(true);
  expect(inputLabelled("Private key file path") !== undefined).toBe(auth === "key");
});

it("asks for no field of its own for a private key's text, which is pasted at each connection, and saves the entry with no path", async () => {
  mount();
  fillNew();
  await act(async () => radio("Private key text")!.click());
  expect(inputLabelled("Private key file path")).toBeUndefined();
  expect(document.body.querySelector("textarea")).toBeNull();
  await press("Save");
  expect(saved()).toMatchObject({ auth: "keyText", keyPath: null });
});

it("leaves the key file's path out for an entry that signs in automatically, and saves it so", async () => {
  mount({ ...SAVED, auth: "auto" });
  expect(inputLabelled("Private key file path")).toBeUndefined();
  expect(button("Browse")).toBeUndefined();
  type(field("Name"), "Renamed");
  await press("Save");
  expect(saved()).toMatchObject({ auth: "auto", keyPath: null });
});

it("shows the user and the port a saved entry leaves blank as blank, and sends them back as they were", async () => {
  mount({ ...SAVED, user: "", port: null, auth: "auto" });
  expect(field("User").value).toBe("");
  expect(field("SSH port").value).toBe("");
  expect(isDisabled("Save")).toBe(true);
  type(field("Name"), "Renamed");
  await press("Save");
  expect(saved()).toMatchObject({ user: "", port: null });
});

it("takes a blank key file path for the same as none, and a typed one for a change", () => {
  mount({ ...SAVED, auth: "key", keyPath: null });
  expect(field("Private key file path").value).toBe("");
  type(field("Private key file path"), "   ");
  expect(isDisabled("Save")).toBe(true);
  type(field("Private key file path"), "~/.ssh/id_rsa");
  expect(isDisabled("Save")).toBe(false);
});

it("names where this computer's key is by its host alone where no user is known", async () => {
  onSave.mockResolvedValue({ reason: "account", host: "staging.example.com", user: "", confirmation: "shown" });
  mount({ ...SAVED, auth: "device", user: "" });
  type(field("Host"), "other.example.com");
  await press("Save");
  const shown = text().replace(/[\u2068\u2069]/g, "");
  expect(shown).toContain(format("en", "remoteDaemons.deviceKey.repoint.body", { destination: "staging.example.com" }));
  expect(shown).not.toContain("@staging.example.com");
});

it("offers no use of this computer's own key to an entry the shell has not switched to it", () => {
  mount(SAVED);
  expect(radio("This computer")).toBeUndefined();
});

it("says an entry the shell has switched to this computer's own key signs in with it, in place of the choice, and saves it so", async () => {
  mount({ ...SAVED, auth: "device" });
  // The key is turned off at its own switch, not by choosing another way here.
  expect(radio("This computer")).toBeUndefined();
  expect(radio("Password")).toBeUndefined();
  expect(radio("Private key file")).toBeUndefined();
  expect(text()).toContain(format("en", "remoteDaemons.deviceKey.signsIn"));
  type(field("User"), "ops");
  await press("Save");
  expect(saved()).toMatchObject({ id: "staging", auth: "device", keyPath: null, user: "ops" });
});

it("says turning off a key installed after a pasted key goes back to private key text", () => {
  mount({ ...SAVED, auth: "device", deviceKey: { declined: false, file: null, mark: null, previousAuth: "keyText" } });
  expect(text()).toContain(format("en", "remoteDaemons.deviceKey.signsIn.keyText"));
});

const INSTALLED: RemoteDaemonEntry = { ...SAVED, auth: "device", deviceKey: { declined: false, file: "~/.ssh/authorized_keys", mark: "Octoboard on Desk" } };
/** The text without the isolates around what is substituted. */
const plainText = () => text().replace(/[\u2068\u2069]/g, "");
const question = (over: Partial<RemoteDaemonKeyGiveUp> = {}): RemoteDaemonKeyGiveUp => ({ reason: "account", host: "staging.example.com", user: "deploy", confirmation: "shown", ...over });

it("saves another address of a daemon with this computer's key without a warning or a question", async () => {
  mount(INSTALLED);
  type(field("Host"), "other.example.com");
  type(field("SSH port"), "22");
  expect(plainText()).not.toContain("removes this computer’s key");
  await press("Save");
  expect(onSave).toHaveBeenCalledOnce();
  expect(saved()).toMatchObject({ host: "other.example.com", port: 22, user: "deploy", auth: "device", fingerprint: "SHA256:pinned" });
  expect(button("Remove and save")).toBeUndefined();
});

it("asks before a save that gives this computer's key up, and keeps the draft with nothing saved on Cancel", async () => {
  onSave.mockResolvedValue(question());
  mount(INSTALLED);
  type(field("User"), "ops");
  await press("Save");
  expect(onSave.mock.calls).toEqual([[expect.objectContaining({ user: "ops" }), undefined, null]]);
  expect(plainText()).toContain(format("en", "remoteDaemons.deviceKey.repoint.body", { destination: "deploy@staging.example.com" }));
  expect(plainText()).toContain(format("en", "remoteDaemons.deviceKey.giveUp.account"));
  expect(plainText()).toContain(format("en", "remoteDaemons.deviceKey.turnOff.message"));
  expect(plainText()).toContain(format("en", "remoteDaemons.deviceKey.giveUp.keep"));
  const cancel = [...document.querySelectorAll<HTMLElement>("[role=alertdialog] button, [role=dialog] button")].find((one) => one.textContent?.trim() === "Cancel")!;
  await act(async () => cancel.click());
  expect(onSave).toHaveBeenCalledOnce();
  expect(button("Remove and save")).toBeUndefined();
  expect(field("User").value).toBe("ops");
  expect(isDisabled("Save")).toBe(false);
});

it("sends the same save again with what the owner agreed to, and asks again where the device changed meanwhile", async () => {
  onSave.mockResolvedValueOnce(question()).mockResolvedValueOnce(question({ confirmation: "changed", host: "moved.example.com" }));
  mount(INSTALLED);
  type(field("User"), "ops");
  await press("Save");
  await press("Remove and save");
  expect(onSave.mock.calls[1]).toEqual([onSave.mock.calls[0][0], "shown", null]);
  expect(plainText()).toContain("deploy@moved.example.com");
  await press("Remove and save");
  expect(onSave.mock.calls[2]).toEqual([onSave.mock.calls[0][0], "changed", null]);
  expect(button("Remove and save")).toBeUndefined();
  // Save has nothing left to do, so focus goes to the form's first field rather than nowhere.
  await vi.waitFor(() => expect(document.activeElement).toBe(field("Name")));
});

it.each([
  ["host_key", "The key is used only with the host key that was pinned when it was added.", true],
  ["sign_in", "The new way of signing in does not use the key.", false],
] as const)("says why the key goes for %s", async (reason, why, offersAnother) => {
  onSave.mockResolvedValue(question({ reason }));
  mount(INSTALLED);
  type(field("Name"), "Renamed");
  await press("Save");
  expect(plainText()).toContain(why);
  expect(plainText()).toContain("the private key is removed from this computer");
  expect(plainText().includes("add a new remote device instead")).toBe(offersAnother);
});

it("keeps the question open with the failure told when the confirmed save fails", async () => {
  onSave.mockResolvedValueOnce(question()).mockRejectedValueOnce(new Error("disk full"));
  mount(INSTALLED);
  type(field("User"), "ops");
  await press("Save");
  await press("Remove and save");
  expect(errorAlerts.getSnapshot()).toHaveLength(1);
  expect(field("User").value).toBe("ops");
});

it("says that clearing the host key gives up this computer's key where one is installed", async () => {
  mount(INSTALLED);
  await press("Clear fingerprint");
  expect(plainText()).toContain(format("en", "remoteDaemons.form.fingerprint.clearConfirm.message.deviceKey"));
  expect(plainText()).not.toContain(format("en", "remoteDaemons.form.fingerprint.clearConfirm.message"));
});

it("shows an entry as it is saved, with Save and Revert unavailable until something is changed", () => {
  mount(SAVED);
  expect(field("Name").value).toBe("Staging");
  expect(field("Host").value).toBe("staging.example.com");
  expect(field("SSH port").value).toBe("2222");
  expect(field("User").value).toBe("deploy");
  expect(field("Path of octoboardd").value).toBe("/opt/octoboardd");
  expect(isDisabled("Save")).toBe(true);
  expect(isDisabled("Revert")).toBe(true);
});

it("edits an entry as it is saved, keeping its id and sending every field back", async () => {
  mount(SAVED);
  type(field("User"), "ops");
  expect(isDisabled("Save")).toBe(false);
  expect(isDisabled("Revert")).toBe(false);
  await press("Save");
  // What the entry keeps about this computer's key is not the form's to send.
  const { deviceKey: _deviceKey, ...sent } = SAVED;
  expect(saved()).toEqual({ ...sent, user: "ops" });
});

it("takes the fields back to what is saved on Revert, and Save with them", async () => {
  mount(SAVED);
  type(field("User"), "ops");
  type(field("Name"), "Prod");
  await press("Revert");
  expect(field("User").value).toBe("deploy");
  expect(field("Name").value).toBe("Staging");
  expect(isDisabled("Save")).toBe(true);
  expect(isDisabled("Revert")).toBe(true);
  expect(onSave).not.toHaveBeenCalled();
});

it("takes back a change typed over, so that what equals the saved entry is not a change", () => {
  mount(SAVED);
  type(field("User"), "ops");
  type(field("User"), "deploy");
  expect(isDisabled("Save")).toBe(true);
});

/** The open confirmation dialog, if any. */
const confirmation = () => document.body.querySelector<HTMLElement>("[role=alertdialog], [role=dialog]");
const inConfirmation = (name: string) =>
  [...confirmation()!.querySelectorAll<HTMLButtonElement>("button")].find((candidate) => candidate.textContent?.trim() === name || candidate.getAttribute("aria-label") === name)!;
/** The form's own Clear fingerprint button, outside any dialog. */
const clearButton = () => buttons().find((candidate) => candidate.textContent?.trim() === "Clear fingerprint" && !candidate.closest("[role=alertdialog], [role=dialog]"))!;
const askToClear = () => act(async () => clearButton().click());

it("shows the pinned host key of an entry with a danger Clear fingerprint button and a short warning beside it", () => {
  mount(SAVED);
  expect(text()).toContain("SHA256:pinned");
  expect(clearButton().className).toContain("danger-soft");
  expect(text()).toContain(format("en", "remoteDaemons.form.fingerprint.clearHelp"));
});

it("clears the pinned host key only once confirmed, in the form alone, so that saving it makes the next connection confirm one again", async () => {
  mount(SAVED);
  await askToClear();
  // Asked, not cleared yet.
  expect(confirmation()!.textContent).toContain(format("en", "remoteDaemons.form.fingerprint.clearConfirm.title"));
  expect(confirmation()!.textContent).toContain(format("en", "remoteDaemons.form.fingerprint.clearConfirm.message"));
  expect(text()).toContain("SHA256:pinned");
  await act(async () => inConfirmation("Clear fingerprint").click());
  expect(confirmation()).toBeNull();
  expect(text()).toContain("Not pinned yet");
  // Nothing saved by confirming: Save does it, like any other change.
  expect(onSave).not.toHaveBeenCalled();
  expect(isDisabled("Save")).toBe(false);
  await press("Save");
  expect(saved().fingerprint).toBeNull();
});

it("hands focus to Save once the cleared fingerprint takes its Clear button away", async () => {
  vi.useFakeTimers();
  try {
    mount(SAVED);
    clearButton().focus();
    await askToClear();
    await act(async () => inConfirmation("Clear fingerprint").click());
    await act(async () => vi.advanceTimersByTime(1000));
    expect(confirmation()).toBeNull();
    // The question would give focus back to its Clear button, which the clearing took away: Save, which it enabled, takes it.
    expect(document.activeElement).toBe(buttons().find((candidate) => candidate.textContent?.trim() === "Save"));
  } finally {
    vi.useRealTimers();
  }
});

it("leaves the pinned host key as it was when the question is cancelled, escaped or closed", async () => {
  mount(SAVED);
  for (const close of [
    () => inConfirmation("Cancel").click(),
    () => confirmation()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
    () => inConfirmation("Close").click(),
  ]) {
    await askToClear();
    expect(confirmation()).not.toBeNull();
    await act(async () => close());
    expect(confirmation()).toBeNull();
    expect(text()).toContain("SHA256:pinned");
    expect(isDisabled("Save")).toBe(true);
  }
  expect(onSave).not.toHaveBeenCalled();
});

it("drops the question once the form shows another fingerprint, so it never clears the new one", async () => {
  const form = mount(SAVED);
  await askToClear();
  form.render({ ...SAVED, fingerprint: "SHA256:fresh" });
  expect(confirmation()).toBeNull();
  expect(text()).toContain("SHA256:fresh");
  // Coming back to the first one does not bring the old question back.
  form.render(SAVED);
  expect(confirmation()).toBeNull();
  expect(text()).toContain("SHA256:pinned");
});

it("says a saved entry has no pinned host key yet when it has none", () => {
  mount({ ...SAVED, fingerprint: null });
  expect(text()).toContain("Not pinned yet");
});

it("lets a field the user has not touched follow the saved entry, and keeps what was typed", () => {
  const form = mount({ ...SAVED, fingerprint: null });
  type(field("Name"), "Mine");
  form.render({ ...SAVED, name: "Renamed elsewhere", host: "other.example.com", fingerprint: "SHA256:fresh", octoboarddPath: "/srv/octoboardd" });
  // Typed over: kept.
  expect(field("Name").value).toBe("Mine");
  // Not touched: the shell's change shows, a newly pinned host key and a path saved from a question included.
  expect(field("Host").value).toBe("other.example.com");
  expect(field("Path of octoboardd").value).toBe("/srv/octoboardd");
  expect(text()).toContain("SHA256:fresh");
});

it("has nothing left to save once the shell hands back the entry that was saved", async () => {
  const form = mount(SAVED);
  type(field("Name"), "");
  type(field("User"), "ops");
  await press("Save");
  // A blank name was saved as the host, which the form then shows.
  expect(saved()).toMatchObject({ name: "staging.example.com", user: "ops" });
  form.render({ ...SAVED, name: "staging.example.com", user: "ops" });
  expect(field("Name").value).toBe("staging.example.com");
  expect(isDisabled("Save")).toBe(true);
  expect(isDisabled("Revert")).toBe(true);
});

/** The dialog's field, the only text area on the page. */
const details = () => document.body.querySelector<HTMLTextAreaElement>("textarea");
const OPEN_DETAILS = "Fill in from connection details…";
/** Cancels the dialog, whose button comes after the form's own. */
const cancelDialog = () => act(async () => buttons().filter((candidate) => candidate.textContent?.trim() === "Cancel").at(-1)!.click());
/** Opens the dialog that takes connection details. */
const openDetails = () => press(OPEN_DETAILS);
/** Types `line` into the dialog and confirms it, as the user does. */
async function fillIn(line: string) {
  await openDetails();
  type(details()!, line);
  await press("Fill in");
}

it("puts the button that opens the dialog on the Connection card's heading row", () => {
  mount();
  const heading = [...document.body.querySelectorAll("h2")].find((candidate) => candidate.textContent === "Connection")!;
  expect(heading.parentElement!.contains(button(OPEN_DETAILS)!)).toBe(true);
});

it("has no connection details field of its own, only a button that opens the dialog for it", async () => {
  mount();
  expect(details()).toBeNull();
  await openDetails();
  expect(details()).not.toBeNull();
  expect(text()).toContain(format("en", "remoteDaemons.form.details.description", { command: "octoboardd connection" }));
});

it("names the dialog's one field by the dialog's title alone, as a monospace text area with an example of the format as its placeholder", async () => {
  mount();
  await openDetails();
  const area = details()!;
  expect(area.labels?.[0]?.textContent).toBe("Connection details");
  expect(area.labels?.[0]?.className).toContain("sr-only");
  expect(area.placeholder).toBe("Ex. octoboard+ssh://alex@server.example.com:22");
  expect(area.getAttribute("spellcheck")).toBe("false");
});

it("fills the fields from connection details, pinning the host key they carry, and keeps the typed name where they give none", async () => {
  mount();
  type(field("Name"), "My box");
  await fillIn("octoboard+ssh://me@198.51.100.7:2200?fingerprint=SHA256:abc&octoboardd=/srv/octoboardd");
  expect(field("Host").value).toBe("198.51.100.7");
  expect(field("SSH port").value).toBe("2200");
  expect(field("User").value).toBe("me");
  expect(field("Path of octoboardd").value).toBe("/srv/octoboardd");
  expect(text()).toContain("SHA256:abc");
  // The dialog has closed, and the form holds no trace of the text.
  expect(details()).toBeNull();
  await press("Save");
  expect(saved()).toMatchObject({ name: "My box", host: "198.51.100.7", port: 2200, user: "me", fingerprint: "SHA256:abc", octoboarddPath: "/srv/octoboardd" });
});

it("offers to clear the fingerprint the details pinned on a new entry, asking first and saving nothing", async () => {
  mount();
  fillNew();
  await fillIn("octoboard+ssh://me@198.51.100.7:2200?fingerprint=SHA256:abc");
  expect(clearButton().className).toContain("danger-soft");
  await askToClear();
  await act(async () => inConfirmation("Cancel").click());
  expect(text()).toContain("SHA256:abc");
  await askToClear();
  await act(async () => inConfirmation("Clear fingerprint").click());
  expect(text()).not.toContain("SHA256:abc");
  expect(onSave).not.toHaveBeenCalled();
  await press("Save");
  expect(saved().fingerprint).toBeNull();
});

it("takes the machine's own name from the details as the entry's", async () => {
  mount();
  await fillIn("octoboard+ssh://me@box:22?name=Build%20box");
  expect(field("Name").value).toBe("Build box");
  await press("Save");
  expect(saved().name).toBe("Build box");
});

it("keeps the pinned host key when the details carry none, removing a pin only through Clear fingerprint", async () => {
  mount(SAVED);
  await fillIn("octoboard+ssh://me@new-host:22");
  await press("Save");
  expect(saved()).toMatchObject({ host: "new-host", fingerprint: "SHA256:pinned", octoboarddPath: null });
});

it("never types a host key in: details with none for a new entry leave it unpinned", async () => {
  mount();
  await fillIn("octoboard+ssh://me@new-host:22");
  await press("Save");
  expect(saved()).toMatchObject({ host: "new-host", fingerprint: null });
});

it("says text that is not connection details is not, from the first confirm on, and fills nothing from it", async () => {
  mount();
  await openDetails();
  type(details()!, "ssh me@box");
  expect(text()).not.toContain("These are not connection details.");
  await press("Fill in");
  expect(text()).toContain("These are not connection details.");
  // The dialog stays open, and nothing was filled.
  expect(details()).not.toBeNull();
  expect(field("Host").value).toBe("");
  // Nothing at all is no details either.
  type(details()!, "   ");
  await press("Fill in");
  expect(text()).toContain("These are not connection details.");
  expect(field("Host").value).toBe("");
});

it("changes nothing when the dialog is cancelled, and the form stays clean", async () => {
  mount();
  await openDetails();
  type(details()!, "octoboard+ssh://me@198.51.100.7:2200");
  await cancelDialog();
  expect(details()).toBeNull();
  expect(field("Host").value).toBe("");
  expect(field("User").value).toBe("");
  expect(isDisabled("Save")).toBe(true);
  // A dialog opened again starts empty.
  await openDetails();
  expect(details()!.value).toBe("");
});

it("makes the form dirty only through the fields the details filled", async () => {
  mount(SAVED);
  await openDetails();
  await cancelDialog();
  expect(isDisabled("Save")).toBe(true);
  await fillIn("octoboard+ssh://deploy@staging.example.com:2222?octoboardd=/opt/octoboardd");
  // The same as the entry holds: nothing to save.
  expect(isDisabled("Save")).toBe(true);
  await fillIn("octoboard+ssh://root@staging.example.com:2222?octoboardd=/opt/octoboardd");
  expect(isDisabled("Save")).toBe(false);
  expect(field("User").value).toBe("root");
});

it("shows why when the shell refuses the entry, and keeps what was typed", async () => {
  onSave.mockRejectedValueOnce(new Error("name taken"));
  mount();
  fillNew();
  type(field("Name"), "Taken");
  await press("Save");
  expect(errorAlerts.getSnapshot()[0]!.title).toBe(format("en", "remoteDaemons.form.saveFailedTitle"));
  expect(field("Name").value).toBe("Taken");
  expect(field("Host").value).toBe("box.example.com");
  expect(isDisabled("Save")).toBe(false);
});

it("enables Save for any change to save, and for nothing else: what saves the same is not a change", () => {
  mount({ ...SAVED, name: "staging.example.com" });
  expect(isDisabled("Save")).toBe(true);
  // Blanks around the text, the port as typed, a blank name (which is saved as the host) and a blank path of `octoboardd`
  // (none) come to what is held.
  type(field("User"), " deploy ");
  expect(field("User").value).toBe(" deploy ");
  expect(isDisabled("Save")).toBe(true);
  type(field("SSH port"), "02222");
  type(field("Name"), "");
  type(field("Path of octoboardd"), "/opt/octoboardd  ");
  expect(isDisabled("Save")).toBe(true);
  expect(isDisabled("Revert")).toBe(true);
  type(field("User"), "ops");
  expect(isDisabled("Save")).toBe(false);
});

it("takes a key file's path that is no longer the way to sign in for no change", async () => {
  mount(SAVED);
  await act(async () => radio("Private key file")!.click());
  type(field("Private key file path"), "~/.ssh/id_ed25519");
  expect(isDisabled("Save")).toBe(false);
  await act(async () => radio("Password")!.click());
  expect(isDisabled("Save")).toBe(true);
});

it("saves what was typed trimmed, and the blank name as the trimmed host", async () => {
  mount();
  type(field("Host"), "  box.example.com ");
  type(field("User"), " me ");
  type(field("Name"), "   ");
  await press("Save");
  expect(saved()).toMatchObject({ name: "box.example.com", host: "box.example.com", user: "me" });
});

it("enables Save as soon as something changed, even where the form is not valid, and a Save then says what is wrong of every field and puts focus on the first", async () => {
  mount();
  expect(isDisabled("Save")).toBe(true);
  type(field("Name"), "Box");
  expect(isDisabled("Save")).toBe(false);
  expect(text()).not.toContain(format("en", "remoteDaemons.form.host.required"));
  await press("Save");
  expect(onSave).not.toHaveBeenCalled();
  expect(text()).toContain(format("en", "remoteDaemons.form.host.required"));
  // The address is written user@host:port, so the host's field is the first that can be invalid.
  expect(document.activeElement).toBe(field("Host"));
});

it("says nothing of a field that was focused and left unchanged", async () => {
  mount();
  type(field("Name"), "Box");
  await leave("Host");
  await leave("SSH port");
  expect(text()).not.toContain(format("en", "remoteDaemons.form.host.required"));
  expect(text()).not.toContain(format("en", "remoteDaemons.form.port.invalid"));
});

it("takes back what Save said once the fields are reverted", async () => {
  mount(SAVED);
  type(field("SSH port"), "x");
  await press("Save");
  expect(text()).toContain(format("en", "remoteDaemons.form.port.invalid"));
  await press("Revert");
  expect(text()).not.toContain(format("en", "remoteDaemons.form.port.invalid"));
  // Nor does a change after it say anything before the field is left again.
  type(field("SSH port"), "x");
  expect(text()).not.toContain(format("en", "remoteDaemons.form.port.invalid"));
});

it("follows the saved entry again for a field whose draft the entry came to equal, and for a field that was saved", () => {
  const form = mount(SAVED);
  type(field("User"), "ops");
  form.render({ ...SAVED, user: "ops" });
  expect(field("User").value).toBe("ops");
  expect(isDisabled("Save")).toBe(true);
  // Followed again, so a later change of the entry shows.
  form.render({ ...SAVED, user: "root" });
  expect(field("User").value).toBe("root");
});

it("shows the entry's own name again after a blank name was saved as the host and the entry is renamed elsewhere", async () => {
  const form = mount(SAVED);
  type(field("Name"), "");
  await press("Save");
  expect(saved()).toMatchObject({ name: "staging.example.com" });
  form.render({ ...SAVED, name: "staging.example.com" });
  form.render({ ...SAVED, name: "Renamed elsewhere" });
  expect(field("Name").value).toBe("Renamed elsewhere");
});

const pasteButton = () => buttons().find((candidate) => candidate.getAttribute("aria-label") === "Paste");
const pressPaste = () => act(async () => pasteButton()!.click());

it("offers Paste beside the dialog's field where the clipboard can be read", async () => {
  mount(undefined, { readText: async () => "" });
  await openDetails();
  expect(pasteButton()).toBeDefined();
});

it("offers no Paste beside the dialog's field where the clipboard cannot be read", async () => {
  mount();
  await openDetails();
  expect(pasteButton()).toBeUndefined();
});

it("puts the clipboard in the dialog's field, replacing what it held, and fills the fields once confirmed", async () => {
  mount(undefined, { readText: async () => "octoboard+ssh://me@198.51.100.7:2200?fingerprint=SHA256:abc&octoboardd=/srv/octoboardd&name=Build%20box" });
  await openDetails();
  type(details()!, "old text");
  await pressPaste();
  expect(details()!.value).toBe("octoboard+ssh://me@198.51.100.7:2200?fingerprint=SHA256:abc&octoboardd=/srv/octoboardd&name=Build%20box");
  // Nothing is filled before the dialog is confirmed.
  expect(field("Host").value).toBe("");
  await press("Fill in");
  expect(field("Host").value).toBe("198.51.100.7");
  expect(field("SSH port").value).toBe("2200");
  expect(field("User").value).toBe("me");
  expect(field("Name").value).toBe("Build box");
  expect(field("Path of octoboardd").value).toBe("/srv/octoboardd");
  expect(text()).toContain("SHA256:abc");
  await press("Save");
  expect(saved()).toMatchObject({ name: "Build box", host: "198.51.100.7", port: 2200, user: "me", fingerprint: "SHA256:abc", octoboarddPath: "/srv/octoboardd" });
});

it("puts a pasted text with blanks around it into the field trimmed", async () => {
  mount(undefined, { readText: async () => "\n  octoboard+ssh://me@198.51.100.7:2200  " });
  await openDetails();
  await pressPaste();
  expect(details()!.value).toBe("octoboard+ssh://me@198.51.100.7:2200");
  await press("Fill in");
  expect(field("Host").value).toBe("198.51.100.7");
});

it("leaves the field as it was for an empty clipboard", async () => {
  mount(undefined, { readText: async () => "" });
  await openDetails();
  await pressPaste();
  expect(details()!.value).toBe("");
});

it("raises the alert titled for the connection details when the clipboard cannot be read", async () => {
  mount(undefined, { readText: async () => { throw new Error("denied"); } });
  await openDetails();
  await pressPaste();
  expect(errorAlerts.getSnapshot()[0]).toMatchObject({ title: format("en", "remoteDaemons.form.details.pasteFailedTitle"), message: format("en", "common.pasteFailedCause") });
});

it("does not overwrite a field being edited because an unrelated reload gave the form a new entry object", () => {
  const entry = { ...SAVED, name: "staging.example.com" };
  const form = mount(entry);
  // Cleared, which saves as the host: the same as what is held, so the draft saves nothing different.
  type(field("Name"), "");
  expect(field("Name").value).toBe("");
  form.render({ ...entry });
  expect(field("Name").value).toBe("");
  // Nor does it when another field's saved value changes.
  form.render({ ...entry, user: "root" });
  expect(field("Name").value).toBe("");
  expect(field("User").value).toBe("root");
});

it("takes back what Save said, and what was left, once a save has succeeded", async () => {
  mount(SAVED);
  type(field("SSH port"), "x");
  await press("Save");
  expect(text()).toContain(format("en", "remoteDaemons.form.port.invalid"));
  type(field("SSH port"), "22");
  type(field("User"), "ops");
  type(field("Host"), "");
  await leave("Host");
  expect(text()).toContain(format("en", "remoteDaemons.form.host.required"));
  type(field("Host"), "box");
  await press("Save");
  expect(saved()).toMatchObject({ user: "ops", host: "box" });
  // Nothing of the earlier form is said of a field edited now, before it is left.
  type(field("Host"), "");
  type(field("SSH port"), "x");
  expect(text()).not.toContain(format("en", "remoteDaemons.form.host.required"));
  expect(text()).not.toContain(format("en", "remoteDaemons.form.port.invalid"));
});

it.each(["staging.example.com:22", "[fe80::1]:22", "192.0.2.7:3369", "box:"])("refuses the host %s, which carries a port, and says the port goes under SSH port", async (host) => {
  mount();
  fillNew();
  type(field("Host"), host);
  await leave("Host");
  expect(text()).toContain(format("en", "remoteDaemons.form.host.withPort", { port: "SSH port" }));
  await press("Save");
  expect(onSave).not.toHaveBeenCalled();
});

it("says nothing of a host with a port until the field was edited and left, and a Save with one saves nothing and puts focus on Host", async () => {
  mount();
  type(field("User"), "me");
  type(field("Host"), "box.example.com:22");
  expect(text()).not.toContain("Enter only the host here");
  await press("Save");
  expect(onSave).not.toHaveBeenCalled();
  expect(text()).toContain(format("en", "remoteDaemons.form.host.withPort", { port: "SSH port" }));
  expect(document.activeElement).toBe(field("Host"));
  type(field("Host"), "box.example.com");
  expect(text()).not.toContain("Enter only the host here");
  await press("Save");
  expect(saved().host).toBe("box.example.com");
});

it.each(["staging.example.com", "192.0.2.7", "fe80::1", "::1", "2001:db8::8a2e:370:7334"])("accepts the host %s", async (host) => {
  mount();
  fillNew();
  type(field("Host"), host);
  await leave("Host");
  expect(text()).not.toContain("Enter only the host here");
  await press("Save");
  expect(saved().host).toBe(host);
});

it("accepts a bracketed IPv6 host and saves it without the brackets, which a name lookup cannot read", async () => {
  mount();
  fillNew();
  type(field("Host"), " [fe80::1] ");
  await leave("Host");
  expect(text()).not.toContain("Enter only the host here");
  await press("Save");
  expect(saved().host).toBe("fe80::1");
});

it("tells in the host's help tip what to enter from another network, with a link to the guide for it, and what a blank user or port stands for", async () => {
  mount();
  expect(text()).not.toContain("port mapping");
  await click(buttons().find((help) => help.getAttribute("aria-label") === "About the host"));
  expect(text()).toContain("Where it can’t, use an address from a VPN or a port mapping");
  expect(text()).toContain(format("en", "remoteDaemons.form.host.help.blank", { user: "User", port: "SSH port", config: "~/.ssh/config" }));
  expect(field("Host").labels?.[0].textContent).toBe("Host");
  const link = [...document.body.querySelectorAll("a")].find((anchor) => anchor.textContent?.includes("Connecting from another network"));
  expect(link?.getAttribute("href")).toBe("https://octoboard.dev/docs/remote-connections/#from-another-network");
});

describe("choosing the key file in the system's open dialog", () => {
  const pick = vi.fn<FilePickerCapability["pick"]>();
  beforeEach(() => pick.mockReset().mockResolvedValue(undefined));
  const mountWithKey = (options: { picker?: boolean } = {}) => {
    mount(undefined, { filePicker: options.picker === false ? undefined : pick });
    return act(async () => radio("Private key file")!.click());
  };
  const isPending = () => button("Browse")!.hasAttribute("data-pending");

  it("offers Browse beside the key file's path, and only for the key file sign-in", async () => {
    mount(undefined, { filePicker: pick });
    expect(button("Browse")).toBeUndefined();
    await act(async () => radio("Private key file")!.click());
    expect(button("Browse")).toBeDefined();
    await act(async () => radio("Password")!.click());
    expect(button("Browse")).toBeUndefined();
  });

  it("offers no Browse where the platform has no file picker", async () => {
    await mountWithKey({ picker: false });
    expect(field("Private key file path")).toBeDefined();
    expect(button("Browse")).toBeUndefined();
  });

  it("opens the dialog titled for the key file at the field's trimmed value", async () => {
    await mountWithKey();
    type(field("Private key file path"), "  ~/keys/work_ed25519  ");
    await press("Browse");
    expect(pick).toHaveBeenCalledExactlyOnceWith({ title: "Choose a private key file", initialPath: "~/keys/work_ed25519" });
  });

  it.each(["", "   "])("opens the dialog at ~/.ssh while the field is blank (%j)", async (value) => {
    await mountWithKey();
    type(field("Private key file path"), value);
    await press("Browse");
    expect(pick).toHaveBeenCalledExactlyOnceWith({ title: "Choose a private key file", initialPath: "~/.ssh" });
  });

  it("puts the chosen path in the field, which makes the entry ready to save and is what Save sends", async () => {
    await mountWithKey();
    fillNew();
    pick.mockResolvedValue("/Users/me/.ssh/id_rsa");
    await press("Browse");
    expect(field("Private key file path").value).toBe("/Users/me/.ssh/id_rsa");
    await press("Save");
    expect(saved()).toMatchObject({ auth: "key", keyPath: "/Users/me/.ssh/id_rsa" });
  });

  it("replaces a typed path with the chosen one and counts it as a change to a saved entry", async () => {
    mount({ ...SAVED, auth: "key", keyPath: "~/.ssh/old" }, { filePicker: pick });
    expect(isDisabled("Save")).toBe(true);
    pick.mockResolvedValue("/keys/new");
    await press("Browse");
    expect(pick).toHaveBeenCalledWith({ title: "Choose a private key file", initialPath: "~/.ssh/old" });
    expect(field("Private key file path").value).toBe("/keys/new");
    expect(isDisabled("Save")).toBe(false);
  });

  it("changes nothing when the dialog is dismissed, and raises no alert", async () => {
    await mountWithKey();
    type(field("Private key file path"), "~/typed");
    await press("Browse");
    expect(field("Private key file path").value).toBe("~/typed");
    expect(errorAlerts.getSnapshot()).toEqual([]);
    expect(isPending()).toBe(false);
  });

  it("raises an alert titled for the file dialog when it cannot be opened, keeps the field, and frees the button", async () => {
    // Not a `vi.fn` that rejects: its recorded result is an unhandled rejection of its own.
    let opened = 0;
    mount(undefined, { filePicker: async () => { opened += 1; throw new Error("no dialog"); } });
    await act(async () => radio("Private key file")!.click());
    type(field("Private key file path"), "~/typed");
    await press("Browse");
    expect(errorAlerts.getSnapshot()[0]).toMatchObject({ title: "Could not open the file dialog" });
    expect(field("Private key file path").value).toBe("~/typed");
    expect(isPending()).toBe(false);
    await press("Browse");
    expect(opened).toBe(2);
  });

  it("shows Browse pending while the dialog is open, ignores a second press meanwhile, and frees it once answered", async () => {
    await mountWithKey();
    let answer!: (path: string | undefined) => void;
    pick.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    await press("Browse");
    expect(isPending()).toBe(true);
    await press("Browse");
    expect(pick).toHaveBeenCalledTimes(1);
    await act(async () => answer("/keys/chosen"));
    expect(isPending()).toBe(false);
    expect(field("Private key file path").value).toBe("/keys/chosen");
  });
});

describe("signing in with the key of a saved device", () => {
  const PLACE = { host: "10.0.0.4", port: null, user: "deploy", fingerprint: SAVED.fingerprint, signedIn: true };
  const LENDER: RemoteDaemonEntry = { ...SAVED, id: "office", name: "Office", host: "10.0.0.4", auth: "device", deviceKey: { ...SAVED.deviceKey, place: PLACE } };
  const UNPROVEN: RemoteDaemonEntry = { ...LENDER, id: "unproven", name: "Unproven", deviceKey: SAVED.deviceKey };
  const OPTION = "Key of a saved device";
  const mountWith = (lenders: RemoteDaemonEntry[], entry?: RemoteDaemonEntry, lentBy?: string) =>
    mountHost(<LanguageProvider><RemoteDaemonForm entry={entry} lenders={lenders} lentBy={lentBy} onSave={onSave} onCancel={entry ? undefined : onCancel} /></LanguageProvider>, { platform: { kind: "browser", host: BROWSER_HOST, clipboard: { writeText: async () => {} } } });
  const choose = async (name: string) => {
    await click(pickerNamed("Saved device"));
    await click(optionElements().find((option) => option.textContent?.startsWith(name)));
  };

  it("is offered to a new device alone, where a saved one has a key", () => {
    mountWith([]);
    expect(radio(OPTION)).toBeUndefined();
    mountWith([LENDER], SAVED);
    expect(radio(OPTION)).toBeUndefined();
    mountWith([LENDER]);
    expect(radio(OPTION)).toBeDefined();
    expect(radio("Automatic")!.checked).toBe(true);
  });

  it("saves nothing until a device is chosen, and then a password entry with the chosen device beside it", async () => {
    mountWith([LENDER, UNPROVEN]);
    fillNew();
    await click(radio(OPTION));
    // None is chosen for the user, not even the only one there could be.
    await press("Save");
    expect(onSave).not.toHaveBeenCalled();
    expect(text()).toContain("Choose a device.");
    await choose("Office");
    await press("Save");
    expect(saved()).toMatchObject({ id: null, host: "box.example.com", auth: "password", fingerprint: null });
    expect(onSave.mock.calls.at(-1)!.slice(1)).toEqual([undefined, "office"]);
    // Nothing of the other device goes with the entry itself.
    expect(JSON.stringify(saved())).not.toContain("office");
  });

  it.each([
    ["its key has signed in nowhere on record, as one an earlier version added", { ...LENDER, deviceKey: SAVED.deviceKey }],
    ["its address was changed and its key has not signed in since", { ...LENDER, deviceKey: { ...LENDER.deviceKey, place: { ...PLACE, signedIn: false } } }],
    ["no host key was recorded with the sign-in", { ...LENDER, deviceKey: { ...LENDER.deviceKey, place: { ...PLACE, fingerprint: null } } }],
    ["its pinned host key was cleared", { ...LENDER, fingerprint: null }],
  ])("lists a device that cannot be chosen and says what to do first where %s", async (_why, lender) => {
    mountWith([lender]);
    fillNew();
    await click(radio(OPTION));
    await click(pickerNamed("Saved device"));
    const option = optionElements()[0];
    expect(option.getAttribute("aria-disabled")).toBe("true");
    expect(option.textContent).toContain(format("en", "remoteDaemons.lentKey.device.notProven"));
    await click(option);
    await press("Save");
    expect(onSave).not.toHaveBeenCalled();
  });

  it("stays chosen on the page of the device it was chosen for, which can take another way to sign in instead", async () => {
    mountWith([LENDER], { ...SAVED, fingerprint: null }, "office");
    expect(radio(OPTION)!.checked).toBe(true);
    expect(isDisabled("Save")).toBe(true);
    await click(radio("Password"));
    await press("Save");
    expect(saved()).toMatchObject({ id: "staging", auth: "password" });
    expect(onSave.mock.calls.at(-1)![2]).toBeNull();
  });
});
