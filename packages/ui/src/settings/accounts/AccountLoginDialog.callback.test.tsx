// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, onTestFinished, vi } from "vitest";

import { messageText } from "../../i18n/catalog";
import { errorAlerts } from "../../components/alerts/errorAlerts";
import { AFTER_FOCUS_MOVE_DELAY_MS } from "../../components/announce/StatusAnnouncer";
import { firstWriteDelayPassed } from "../../components/announce/statusAnnouncerTestSupport";
import { settleFrames } from "../../components/dialog/dialogTestSupport";
import type { PlatformAdapter } from "../../platform";
import type { AccountLogin, LoopbackCallback } from "../../protocol";
import { callbackSignInKey } from "../../remoteDaemons/callbackSignInKey";
import type { CallbackForward } from "../../store";
import { fakeTimers } from "../../test/clock";
import { click, type, withoutIsolates } from "../../test/dom";
import { daemonError } from "../../test/daemonError";
import { BROWSER_HOST } from "../../test/hosts";
import { TestHost } from "../../test/TestHost";
import { testDaemon } from "../../test/testDaemon";
import { AccountLoginDialog } from "./AccountLoginDialog";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CALLBACK: LoopbackCallback = { scheme: "http", host: "localhost", port: 1455, path: "/auth/callback" };
const PASTED = "http://localhost:1455/auth/callback?code=abc&state=xyz";
const ACK = { type: "ack", id: null };


// A login of Claude Code's work account, waiting at a loopback callback on the daemon's machine.
const waiting = (patch: Partial<AccountLogin> = {}): AccountLogin => ({
  agent: "claude", account: "work", status: "waiting", authorization_url: "https://claude.test/authorize", device_code: null, opened_by_agent: false, failure: null, callback: CALLBACK, ...patch,
});

const forwardOf = (status: "forwarding" | "forwarded" | "unavailable"): CallbackForward => {
  const signIn = { kind: "account_login" as const, agent: "claude" as const, account: "work" };
  if (status === "forwarded") return { signIn, port: CALLBACK.port, status, lease: 1 };
  if (status === "unavailable") return { signIn, port: CALLBACK.port, status, reason: "port_taken" };
  return { signIn, port: CALLBACK.port, status };
};

function setup({ login = waiting(), start = false, isLocal = false, desktop = false, forward, reply = () => Promise.resolve(ACK) }: {
  login?: AccountLogin;
  start?: boolean;
  /** Whether the connection counts the window on the daemon's machine; `"unknown"` for a window that cannot tell. */
  isLocal?: boolean | "unknown";
  /** Whether the window is the desktop app's rather than a browser page. */
  desktop?: boolean;
  forward?: CallbackForward;
  reply?: () => Promise<unknown>;
} = {}) {
  const request = vi.fn(reply);
  const callbackForwards = new Map(forward ? [[callbackSignInKey(forward.signIn), forward]] : []);
  const daemon = testDaemon({ isLocal: isLocal === "unknown" ? undefined : isLocal, state: { accountLogins: start ? [] : [login], callbackForwards }, request: request as never });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  onTestFinished(() => {
    act(() => root.unmount());
    container.remove();
  });
  const platform: PlatformAdapter = { kind: desktop ? "tauri" : "browser", host: BROWSER_HOST } as PlatformAdapter;
  act(() => root.render(<TestHost daemon={daemon} platform={platform}><AccountLoginDialog agent="claude" account="work" start={start} onClose={() => {}} /></TestHost>));
  const dialog = () => document.querySelector<HTMLElement>('[role="alertdialog"], [role="dialog"]')!;
  const field = () => Array.from(dialog().querySelectorAll("input")).find((input) => input.labels?.[0]?.textContent === "Address from the browser");
  const button = (name: string) => Array.from(dialog().querySelectorAll("button")).find((found) => found.textContent === name);
  const text = () => withoutIsolates(dialog().textContent) ?? "";
  const send = async (address = PASTED) => {
    type(field()!, address);
    await click(button("Send"));
    await settleFrames();
  };
  const set = (logins: AccountLogin[]) => act(() => daemon.store.setState({ accountLogins: logins }));
  const setForward = (next: CallbackForward) => act(() => daemon.store.setState({ callbackForwards: new Map([[callbackSignInKey(next.signIn), next]]) }));
  return { request, dialog, field, button, text, send, set, setForward };
}

it("shows what the login is waiting for and delays the first progress announcement", async () => {
  fakeTimers();
  let acknowledge!: (reply: typeof ACK) => void;
  const reply = new Promise<typeof ACK>((resolve) => (acknowledge = resolve));
  const { request, dialog, set } = setup({ start: true, reply: () => reply });
  const progress = (message: string) =>
    [...dialog().querySelectorAll('[aria-hidden="true"]')].find((line) => line.textContent === message);
  const announcement = () => dialog().querySelector('[role="status"]');
  const starting = "Waiting for the sign-in program to respond…";
  const browser = "Waiting for you to authorize in your browser…";

  expect(request).toHaveBeenCalledExactlyOnceWith({ type: "start_account_login", agent: "claude", account: "work", confirm_browser_open: true });
  expect(progress(starting)).toBeDefined();
  expect(announcement()?.textContent).toBe("");

  const beforeAcknowledgement = AFTER_FOCUS_MOVE_DELAY_MS / 2;
  act(() => vi.advanceTimersByTime(beforeAcknowledgement));
  set([waiting({ status: "starting", authorization_url: null, callback: undefined })]);
  await act(async () => acknowledge(ACK));
  expect(progress(starting)).toBeDefined();
  act(() => vi.advanceTimersByTime(AFTER_FOCUS_MOVE_DELAY_MS - beforeAcknowledgement - 1));
  expect(announcement()?.textContent).toBe("");
  act(() => vi.advanceTimersByTime(1));
  expect(announcement()?.textContent).toBe(starting);
  expect(progress(starting)).toBeDefined();

  set([waiting({ callback: undefined })]);
  expect(progress(browser)).toBeDefined();
  expect(progress(starting)).toBeUndefined();
  expect(announcement()?.textContent).toBe(browser);
});

it("offers no field in the desktop app's own window on the daemon's machine", async () => {
  const local = setup({ isLocal: true, desktop: true });
  await settleFrames();
  expect(local.field()).toBeUndefined();
  expect(local.text()).not.toContain(messageText("en", "settings.signInCallback.disclosure"));
});

it("folds the field under a disclosure in a browser reaching the daemon at a loopback address, which may be an SSH forward", async () => {
  const { field, text, dialog } = setup({ isLocal: true });
  await settleFrames();
  const trigger = Array.from(dialog().querySelectorAll("button")).find((found) => found.textContent === "Page did not open after authorizing?")!;
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  expect(text()).not.toContain(messageText("en", "settings.signInCallback.prompt"));
  await click(trigger);
  await settleFrames();
  expect(field()).toBeDefined();
  expect(text()).toContain(messageText("en", "settings.signInCallback.ifNotOpened"));
});

it("asks for the address in a desktop window on a daemon elsewhere where the forward is not asked for", async () => {
  const { field, text } = setup({ isLocal: false, desktop: true });
  await settleFrames();
  expect(field()).toBeDefined();
  expect(text()).not.toContain(messageText("en", "settings.signInCallback.disclosure"));
});

it("offers the field in a window that cannot tell whether it is on the daemon's machine", async () => {
  const { field } = setup({ isLocal: "unknown" });
  await settleFrames();
  expect(field()).toBeDefined();
});

it("offers no field for a login with no loopback callback, even from another computer", async () => {
  const { field, text } = setup({ login: waiting({ callback: undefined }) });
  await settleFrames();
  expect(field()).toBeUndefined();
  expect(text()).not.toContain(messageText("en", "settings.signInCallback.disclosure"));
});

it.each([["not asked for, as in a browser at an address other than a loopback one", undefined], ["unavailable", forwardOf("unavailable")]])("asks for the address as the way to finish where the forward is %s, with an example of it", async (_, forward) => {
  const { field, text } = setup({ forward });
  await settleFrames();
  expect(field()).toBeDefined();
  expect(withoutIsolates(field()!.placeholder)).toBe("Ex. http://localhost:1455/auth/callback?code=…");
  expect(text()).toContain(messageText("en", "settings.signInCallback.prompt"));
  expect(text()).not.toContain(messageText("en", "settings.signInCallback.disclosure"));
});

it("says under the field that an address is wanted when Send is pressed with none, and not after one was delivered", async () => {
  const { request, button, field, text } = setup();
  await settleFrames();
  // Nothing said before a submit.
  expect(text()).not.toContain(messageText("en", "settings.signInCallback.required"));
  // Send is available with nothing typed.
  expect(button("Send")!.hasAttribute("disabled")).toBe(false);
  expect(button("Send")!.getAttribute("aria-disabled")).not.toBe("true");
  await click(button("Send"));
  await settleFrames();
  expect(request).not.toHaveBeenCalled();
  expect(text()).toContain(messageText("en", "settings.signInCallback.required"));
  expect(field()!.getAttribute("aria-invalid")).toBe("true");
  // Typing takes the message away; the field emptied by a delivery does not bring it back.
  type(field()!, PASTED);
  await settleFrames();
  expect(text()).not.toContain(messageText("en", "settings.signInCallback.required"));
  await click(button("Send"));
  await settleFrames();
  expect(field()!.value).toBe("");
  expect(text()).toContain("Address sent.");
  expect(text()).not.toContain(messageText("en", "settings.signInCallback.required"));
  expect(field()!.getAttribute("aria-invalid")).not.toBe("true");
});

it.each(["forwarding", "forwarded"] as const)("folds the field under a disclosure while the callback is %s", async (status) => {
  const { field, text, dialog } = setup({ forward: forwardOf(status) });
  await settleFrames();
  const trigger = Array.from(dialog().querySelectorAll("button")).find((found) => found.textContent === "Page did not open after authorizing?")!;
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  await click(trigger);
  await settleFrames();
  expect(field()).toBeDefined();
  expect(text()).toContain(messageText("en", "settings.signInCallback.ifNotOpened"));
});

it("lays out a typed address left to right, and the placeholder in the UI's direction", async () => {
  const { field } = setup();
  await settleFrames();
  expect(field()!.getAttribute("dir")).toBeNull();
  type(field()!, PASTED);
  await settleFrames();
  expect(field()!.getAttribute("dir")).toBe("ltr");
});

const DISCLOSURE = "Page did not open after authorizing?";
/** The visible line saying the address was delivered, as opposed to the status region saying it. */
const sentLine = (root: HTMLElement) => [...root.querySelectorAll("p")].find((line) => line.textContent === "Address sent. Waiting for the result…");
const LOGIN_FAILED = { code: "login_failed", params: { agent: "Claude Code", detail: "denied" }, message: "denied" };

it.each([["empty", ""], ["holding an address", PASTED]])("keeps a field shown unfolded in place, %s, with its focus, when the forward starts", async (_, typed) => {
  const { field, setForward, dialog } = setup({ forward: forwardOf("unavailable") });
  await settleFrames();
  const shown = field()!;
  if (typed) type(shown, typed);
  act(() => shown.focus());
  setForward(forwardOf("forwarding"));
  await settleFrames();
  setForward(forwardOf("forwarded"));
  await settleFrames();
  expect(field()).toBe(shown);
  expect(shown.value).toBe(typed);
  expect(document.activeElement).toBe(shown);
  expect(withoutIsolates(dialog().textContent)).not.toContain(DISCLOSURE);
});

it("keeps a field shown unfolded in place though focus has left the window when the forward starts", async () => {
  const { field, setForward, dialog } = setup({ forward: forwardOf("unavailable") });
  await settleFrames();
  const shown = field()!;
  act(() => shown.focus());
  // Switching to the browser to copy the address: focus leaves with no element to take it.
  act(() => shown.blur());
  setForward(forwardOf("forwarding"));
  await settleFrames();
  expect(field()).toBe(shown);
  expect(withoutIsolates(dialog().textContent)).not.toContain(DISCLOSURE);
});

it("brings a folded field out of its disclosure when the forward fails, and does not fold it again", async () => {
  const { field, dialog, setForward } = setup({ forward: forwardOf("forwarded") });
  await settleFrames();
  const trigger = () => Array.from(dialog().querySelectorAll("button")).find((found) => found.textContent === DISCLOSURE);
  expect(trigger()?.getAttribute("aria-expanded")).toBe("false");
  setForward(forwardOf("unavailable"));
  await settleFrames();
  expect(trigger()).toBeUndefined();
  expect(field()).toBeDefined();
  expect(withoutIsolates(dialog().textContent)).toContain(messageText("en", "settings.signInCallback.prompt"));
  setForward(forwardOf("forwarding"));
  await settleFrames();
  expect(trigger()).toBeUndefined();
  expect(field()).toBeDefined();
});

it("takes focus back to the field when the forward fails while focus is in it within the disclosure", async () => {
  const { field, dialog, setForward } = setup({ forward: forwardOf("forwarded") });
  await settleFrames();
  await click(Array.from(dialog().querySelectorAll("button")).find((found) => found.textContent === DISCLOSURE));
  await settleFrames();
  type(field()!, PASTED);
  act(() => field()!.focus());
  setForward(forwardOf("unavailable"));
  await settleFrames();
  expect(field()!.value).toBe(PASTED);
  expect(document.activeElement).toBe(field());
});

it("starts a forwarded login started again folded, though the field stood unfolded in the last one", async () => {
  const { send, set, setForward, button, field, dialog } = setup({ forward: forwardOf("unavailable") });
  await settleFrames();
  await send();
  setForward(forwardOf("forwarded"));
  await settleFrames();
  expect(field()).toBeDefined();
  set([waiting({ status: "failed", failure: LOGIN_FAILED })]);
  await settleFrames();
  await click(button("Log in again"));
  await settleFrames();
  set([waiting()]);
  await settleFrames();
  const trigger = Array.from(dialog().querySelectorAll("button")).find((found) => found.textContent === DISCLOSURE);
  expect(trigger?.getAttribute("aria-expanded")).toBe("false");
});

it("starts the next login folded though the field held focus when the last one ended", async () => {
  const { set, setForward, button, field, dialog } = setup({ forward: forwardOf("unavailable") });
  await settleFrames();
  act(() => field()!.focus());
  // The field goes while it holds focus, which fires no blur.
  set([waiting({ status: "failed", failure: LOGIN_FAILED })]);
  await settleFrames();
  setForward(forwardOf("forwarding"));
  await click(button("Log in again"));
  await settleFrames();
  set([waiting()]);
  await settleFrames();
  const trigger = Array.from(dialog().querySelectorAll("button")).find((found) => found.textContent === DISCLOSURE);
  expect(trigger?.getAttribute("aria-expanded")).toBe("false");
});

it("sends the pasted address, holds Send while it goes, and says once it was delivered", async () => {
  let deliver: (value: unknown) => void = () => {};
  const { request, button, field, text } = setup({ reply: () => new Promise((resolve) => (deliver = resolve)) });
  await settleFrames();
  type(field()!, PASTED);
  act(() => button("Send")!.focus());
  await click(button("Send"));
  expect(request.mock.calls).toEqual([[{ type: "submit_account_login_callback", agent: "claude", account: "work", address: PASTED }]]);
  expect(button("Send")!.getAttribute("aria-busy")).toBe("true");
  // A second press while it goes sends nothing more.
  await click(button("Send"));
  expect(request).toHaveBeenCalledTimes(1);
  await act(async () => deliver(ACK));
  await settleFrames();
  expect(field()!.value).toBe("");
  expect(text()).toContain(messageText("en", "settings.signInCallback.sent"));
  expect(button("Send")!.getAttribute("aria-busy")).not.toBe("true");
  // The field emptied, Send keeps focus rather than dropping it to the page.
  expect(document.activeElement).toBe(button("Send"));
  await firstWriteDelayPassed();
  expect([...document.querySelectorAll('[role="status"]')].some((region) => region.textContent === messageText("en", "settings.signInCallback.sent"))).toBe(true);
});

it("announces the delivered address from outside the disclosure, and has no status region while the disclosure is closed", async () => {
  const { dialog, field, button } = setup({ forward: forwardOf("forwarded") });
  await settleFrames();
  const trigger = () => Array.from(dialog().querySelectorAll("button")).find((found) => found.textContent === "Page did not open after authorizing?")!;
  const statuses = () => [...dialog().querySelectorAll('[role="status"]')];
  // The dialog's own regions (the login's state) stand apart from the field's.
  const others = statuses().length;
  await click(trigger());
  await settleFrames();
  expect(statuses().length).toBe(others + 1);
  await firstWriteDelayPassed();
  type(field()!, PASTED);
  await click(button("Send"));
  await settleFrames();
  const status = statuses().find((region) => region.textContent === "Address sent. Waiting for the result…");
  expect(status).toBeDefined();
  const panel = document.getElementById(trigger().getAttribute("aria-controls") ?? "");
  expect(panel).not.toBeNull();
  expect(panel!.contains(status!)).toBe(false);
  // Closing the disclosure takes the region away with the field it speaks for.
  await click(trigger());
  await settleFrames();
  expect(statuses().length).toBe(others);
  // Opening it again shows the sent line but does not say the old delivery again.
  await click(trigger());
  await settleFrames();
  await firstWriteDelayPassed();
  expect(withoutIsolates(dialog().textContent)).toContain(messageText("en", "settings.signInCallback.sent"));
  expect(statuses().some((region) => region.textContent === messageText("en", "settings.signInCallback.sent"))).toBe(false);
  expect(statuses().length).toBe(others + 1);
  // The line nothing is saying stays readable to a screen reader.
  expect(sentLine(dialog())!.getAttribute("aria-hidden")).toBeNull();
  // A new address delivered is said again.
  type(field()!, `${PASTED}&again=1`);
  await click(button("Send"));
  await settleFrames();
  expect(statuses().some((region) => region.textContent === messageText("en", "settings.signInCallback.sent"))).toBe(true);
  expect(sentLine(dialog())!.getAttribute("aria-hidden")).toBe("true");
});

it("leaves a delivery said in the disclosure unsaid when the field comes out of it after the disclosure was closed", async () => {
  const { dialog, field, button, setForward } = setup({ forward: forwardOf("forwarded") });
  await settleFrames();
  const trigger = () => Array.from(dialog().querySelectorAll("button")).find((found) => found.textContent === DISCLOSURE);
  const statuses = () => [...dialog().querySelectorAll('[role="status"]')];
  const others = statuses().length;
  await click(trigger());
  await settleFrames();
  await firstWriteDelayPassed();
  type(field()!, PASTED);
  await click(button("Send"));
  await settleFrames();
  await click(trigger());
  await settleFrames();
  setForward(forwardOf("unavailable"));
  await settleFrames();
  await firstWriteDelayPassed();
  expect(trigger()).toBeUndefined();
  expect(statuses().length).toBe(others + 1);
  expect(statuses().some((region) => region.textContent === messageText("en", "settings.signInCallback.sent"))).toBe(false);
  expect(sentLine(dialog())!.getAttribute("aria-hidden")).toBeNull();
});

it("keeps the same status region, not written again, when the field comes out of the open disclosure it delivered from", async () => {
  const { dialog, field, button, setForward } = setup({ forward: forwardOf("forwarded") });
  await settleFrames();
  const trigger = () => Array.from(dialog().querySelectorAll("button")).find((found) => found.textContent === DISCLOSURE);
  const sentRegion = () => [...dialog().querySelectorAll('[role="status"]')].find((region) => region.textContent === "Address sent. Waiting for the result…");
  await click(trigger());
  await settleFrames();
  await firstWriteDelayPassed();
  type(field()!, PASTED);
  await click(button("Send"));
  await settleFrames();
  const region = sentRegion();
  expect(region).toBeDefined();
  setForward(forwardOf("unavailable"));
  await settleFrames();
  expect(trigger()).toBeUndefined();
  // The same region, not one mounted afresh, so nothing is written to it again.
  expect(region!.isConnected).toBe(true);
  expect(sentRegion()).toBe(region);
});

it("starts a login started again with an empty field, nothing said sent and no refusal", async () => {
  const { send, set, button, field, text } = setup();
  await settleFrames();
  await send();
  expect(text()).toContain("Address sent.");
  set([waiting({ status: "failed", failure: { code: "login_failed", params: { agent: "Claude Code", detail: "denied" }, message: "denied" } })]);
  await settleFrames();
  await click(button("Log in again"));
  await settleFrames();
  set([waiting()]);
  await settleFrames();
  expect(field()!.value).toBe("");
  expect(text()).not.toContain("Address sent.");
  expect(field()!.getAttribute("aria-invalid")).not.toBe("true");
});

it("clears the message asking for an address when the login is started again", async () => {
  const { set, button, field, text } = setup();
  await settleFrames();
  await click(button("Send"));
  await settleFrames();
  expect(text()).toContain(messageText("en", "settings.signInCallback.required"));
  set([waiting({ status: "failed", failure: { code: "login_failed", params: { agent: "Claude Code", detail: "denied" }, message: "denied" } })]);
  await settleFrames();
  await click(button("Log in again"));
  await settleFrames();
  set([waiting()]);
  await settleFrames();
  expect(text()).not.toContain(messageText("en", "settings.signInCallback.required"));
  expect(field()!.getAttribute("aria-invalid")).not.toBe("true");
});

it.each([
  ["sign_in_callback_not_loopback", "This is not the address the browser was sent to. Copy the whole address from the browser’s address bar and paste it here."],
  ["sign_in_callback_mismatch", "This address is not the one this sign-in is waiting for. Paste the address the browser was sent to this time, or start again."],
])("says under the field why the daemon refused the address (%s), keeping what was typed", async (code, words) => {
  const report = vi.spyOn(errorAlerts, "report").mockImplementation(() => {});
  const { send, field, text } = setup({ reply: () => Promise.reject(daemonError(code, {})) });
  await settleFrames();
  await send();
  expect(text()).toContain(words);
  expect(field()!.value).toBe(PASTED);
  expect(field()!.getAttribute("aria-invalid")).toBe("true");
  expect(text()).not.toContain("Address sent.");
  // Typing again clears the refusal.
  type(field()!, `${PASTED}&more=1`);
  await settleFrames();
  expect(text()).not.toContain(words);
  expect(report).not.toHaveBeenCalled();
  report.mockRestore();
});

it.each([
  ["sign_in_callback_not_answered", "Nothing on the computer running the daemon answered this address. It may no longer be expected. Start again."],
  ["login_not_running", "No login is running for this account."],
])("raises a refusal saying the login cannot go on (%s) as an error alert, keeping what was typed", async (code, words) => {
  const report = vi.spyOn(errorAlerts, "report").mockImplementation(() => {});
  const { send, field, text } = setup({ reply: () => Promise.reject(daemonError(code, {})) });
  await settleFrames();
  await send();
  expect(report.mock.calls.map(([alert]) => [alert.title, withoutIsolates(String(alert.message))])).toEqual([["Could not send the address", words]]);
  expect(field()!.value).toBe(PASTED);
  expect(field()!.getAttribute("aria-invalid")).not.toBe("true");
  expect(text()).not.toContain(words);
  report.mockRestore();
});

it("raises any other failure to send the address as an error alert", async () => {
  const report = vi.spyOn(errorAlerts, "report").mockImplementation(() => {});
  const { send, field } = setup({ reply: () => Promise.reject(daemonError("connection_closed", {})) });
  await settleFrames();
  await send();
  expect(report.mock.calls.map(([alert]) => alert.title)).toEqual(["Could not send the address"]);
  expect(field()!.value).toBe(PASTED);
  report.mockRestore();
});
