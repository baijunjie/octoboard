// @vitest-environment jsdom
import { format } from "../i18n/catalog";
import { act } from "react";
import { beforeEach, expect, it, vi } from "vitest";

import { errorAlerts } from "../components/alerts/errorAlerts";
import { LanguageProvider } from "../i18n/react";
import { acknowledgeAllAlerts } from "../test/alertQueue";
import { buttons, type } from "../test/dom";
import { mountHost } from "../test/mountHost";
import { RemoteDaemonPathDialog, RemoteDaemonSecretDialog } from "./RemoteDaemonPrompts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const onSubmit = vi.fn();
const onSave = vi.fn(async (_path: string) => {});
const onClose = vi.fn();
beforeEach(() => {
  acknowledgeAllAlerts();
  onSubmit.mockClear();
  onSave.mockReset().mockResolvedValue(undefined);
  onClose.mockClear();
});

const input = () => document.body.querySelector<HTMLInputElement>("input")!;
const press = (name: string) => act(async () => buttons().find((button) => button.textContent?.trim() === name)!.click());
const text = () => document.body.textContent ?? "";
/** `text` without the bidirectional isolation marks around the values filled in. */
const plain = (value: string) => value.replace(/[\u2066-\u2069]/g, "");
const mount = (ui: React.ReactNode) => act(() => void mountHost(<LanguageProvider>{ui}</LanguageProvider>));

it("asks only for the server, where the user is left to the SSH config", () => {
  mount(<RemoteDaemonSecretDialog kind="password" name="Staging" onSubmit={onSubmit} onClose={onClose} />);
  expect(plain(text())).toContain("Sign in to Staging.");
  expect(plain(text())).not.toContain(" as ");
});

it("asks for a password in a masked field, saying it is used for this connection only, and hands it to onSubmit unstored", async () => {
  mount(<RemoteDaemonSecretDialog kind="password" name="Staging" user="dev" onSubmit={onSubmit} onClose={onClose} />);
  expect(text()).toContain("Enter password");
  expect(plain(text())).toContain("Sign in to Staging as dev.");
  expect(plain(input().placeholder)).toBe(format("en", "remoteDaemons.secret.password.placeholder"));
  expect(text()).toContain(format("en", "remoteDaemons.secret.description"));
  expect(input().type).toBe("password");
  type(input(), "hunter2");
  await press("Connect");
  expect(onSubmit).toHaveBeenCalledExactlyOnceWith("hunter2");
});

const textarea = () => document.body.querySelector<HTMLTextAreaElement>("textarea")!;

it("asks for a private key's text in a monospace area that takes no spell check or autofill, and hands it over and forgets it", async () => {
  mount(<RemoteDaemonSecretDialog kind="keyText" name="Staging" user="dev" onSubmit={onSubmit} onClose={onClose} />);
  expect(text()).toContain("Paste private key");
  expect(plain(text())).toContain("Sign in to Staging as dev.");
  expect(text()).toContain(format("en", "remoteDaemons.secret.description"));
  expect(document.body.querySelector("input[type=password]")).toBeNull();
  expect(textarea().getAttribute("spellcheck")).toBe("false");
  expect(textarea().getAttribute("autocomplete")).toBe("off");
  expect(textarea().className).toContain("font-mono");
  expect(text()).toContain(format("en", "remoteDaemons.secret.keyText.instructions"));
  expect(textarea().placeholder).toBe("-----BEGIN OPENSSH PRIVATE KEY-----\n*****\n-----END OPENSSH PRIVATE KEY-----");
  expect(textarea().value).toBe("");
  await press("Connect");
  expect(text()).toContain(format("en", "remoteDaemons.secret.keyText.required"));
  expect(onSubmit).not.toHaveBeenCalled();
  type(textarea(), "-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----\n");
  await press("Connect");
  expect(onSubmit).toHaveBeenCalledExactlyOnceWith("-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----\n");
  // The text is gone from the dialog's own state once handed over.
  expect(textarea().value).toBe("");
});

const reveal = () => buttons().find((button) => button.getAttribute("aria-label")?.endsWith(" value"))!;

it("starts the private key's area four lines tall and holds only dots of its text until the eye toggle shows it", () => {
  mount(<RemoteDaemonSecretDialog kind="keyText" name="Staging" user="dev" onSubmit={onSubmit} onClose={onClose} />);
  expect(textarea().rows).toBe(4);
  type(textarea(), "-----BEGIN-----\nabc\n");
  // What assistive technology reads from the area is the mask, never the key.
  expect(textarea().value).toBe("•••••••••••••••\n•••\n");
  expect(document.body.textContent).not.toContain("BEGIN");
  expect(reveal().getAttribute("aria-label")).toBe("Show value");
  act(() => reveal().click());
  expect(textarea().value).toBe("-----BEGIN-----\nabc\n");
  expect(reveal().getAttribute("aria-label")).toBe("Hide value");
  act(() => reveal().click());
  expect(textarea().value).toBe("•••••••••••••••\n•••\n");
});

it("keeps a password's own single eye toggle on its one-line field, with no text area", () => {
  mount(<RemoteDaemonSecretDialog kind="password" name="Staging" user="dev" onSubmit={onSubmit} onClose={onClose} />);
  expect(document.body.querySelector("textarea")).toBeNull();
  expect(input().type).toBe("password");
  expect(buttons().filter((button) => button.getAttribute("aria-label")?.endsWith(" value"))).toHaveLength(1);
  expect(reveal().getAttribute("aria-label")).toBe("Show value");
  act(() => reveal().click());
  expect(input().type).toBe("text");
});

it("asks for a key's passphrase in its own words", async () => {
  mount(<RemoteDaemonSecretDialog kind="passphrase" name="Staging" user="dev" onSubmit={onSubmit} onClose={onClose} />);
  expect(text()).toContain(format("en", "remoteDaemons.secret.passphrase.title"));
  // It fits a key file and a pasted key alike.
  expect(plain(input().placeholder)).toBe(format("en", "remoteDaemons.secret.passphrase.placeholder"));
  await press("Connect");
  expect(text()).toContain(format("en", "remoteDaemons.secret.passphrase.required"));
  expect(onSubmit).not.toHaveBeenCalled();
  type(input(), "open sesame");
  await press("Connect");
  expect(onSubmit).toHaveBeenCalledExactlyOnceWith("open sesame");
});

it("sends nothing for an empty password and says so", async () => {
  mount(<RemoteDaemonSecretDialog kind="password" name="Staging" user="dev" onSubmit={onSubmit} onClose={onClose} />);
  await press("Connect");
  expect(text()).toContain("Enter the password.");
  expect(onSubmit).not.toHaveBeenCalled();
});

it("says why it asks, where that is not plain", () => {
  mount(<RemoteDaemonSecretDialog kind="password" name="Staging" user="dev" message="The server no longer accepts this computer’s key." onSubmit={onSubmit} onClose={onClose} />);
  expect(text()).toContain("The server no longer accepts this computer’s key.");
});

it("closes the secret dialog on Cancel without submitting", async () => {
  mount(<RemoteDaemonSecretDialog kind="password" name="Staging" user="dev" onSubmit={onSubmit} onClose={onClose} />);
  type(input(), "typed");
  await press("Cancel");
  expect(onClose).toHaveBeenCalledOnce();
  expect(onSubmit).not.toHaveBeenCalled();
});

it("lists where octoboardd was looked for and saves the path typed, closing once the entry is saved", async () => {
  mount(<RemoteDaemonPathDialog tried={["~/.octoboard/bin/octoboardd", "/usr/local/bin/octoboardd"]} onSave={onSave} onClose={onClose} />);
  expect(text()).toContain("Looked in");
  expect(text()).toContain("~/.octoboard/bin/octoboardd");
  expect(text()).toContain("/usr/local/bin/octoboardd");
  type(input(), "/opt/octoboardd");
  await press("Save and connect");
  expect(onSave).toHaveBeenCalledExactlyOnceWith("/opt/octoboardd");
  expect(onClose).toHaveBeenCalledOnce();
});

it("has no list of places when it was told none, and refuses an empty path", async () => {
  mount(<RemoteDaemonPathDialog tried={[]} onSave={onSave} onClose={onClose} />);
  expect(text()).not.toContain("Looked in");
  await press("Save and connect");
  expect(text()).toContain("Enter the path.");
  expect(onSave).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
});

it("stays open and shows why when the entry could not be saved", async () => {
  onSave.mockRejectedValueOnce(new Error("disk full"));
  mount(<RemoteDaemonPathDialog tried={[]} onSave={onSave} onClose={onClose} />);
  type(input(), "/opt/octoboardd");
  await press("Save and connect");
  expect(onClose).not.toHaveBeenCalled();
  expect(errorAlerts.getSnapshot()[0]!.title).toBe(format("en", "remoteDaemons.form.saveFailedTitle"));
});
