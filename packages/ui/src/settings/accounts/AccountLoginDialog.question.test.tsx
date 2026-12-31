// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, onTestFinished, vi } from "vitest";

import { messageText } from "../../i18n/catalog";
import { errorAlerts } from "../../components/alerts/errorAlerts";
import { settleFrames } from "../../components/dialog/dialogTestSupport";
import { CodedError } from "../../errors/codedError";
import type { PlatformAdapter } from "../../platform";
import type { AccountLogin } from "../../protocol";
import { click, typeInto, withoutIsolates } from "../../test/dom";
import { KEEP_TOKEN, SHARE_USAGE } from "../../test/loginQuestionProvider";
import { BROWSER_HOST } from "../../test/hosts";
import { TestHost } from "../../test/TestHost";
import { testDaemon } from "../../test/testDaemon";
import { AccountLoginDialog } from "./AccountLoginDialog";

// The test-only provider is given the wording of two questions, so the test leans on no real agent's module.
vi.mock("../../providers/registry", async (importOriginal) => (await import("../../test/loginQuestionProvider")).withLoginQuestionProvider(await importOriginal()));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The login of the test-only provider's default account, waiting on a question its wording is known for, with a page
// and a code the flow gave before it asked.
const asking = (patch: Partial<AccountLogin> = {}): AccountLogin => ({
  agent: "test_agent", account: null, status: "waiting", authorization_url: "https://test.example/authorize", device_code: "ABCD-1234", opened_by_agent: false, failure: null,
  question: { id: KEEP_TOKEN, params: { path: "/home/dev/.test_agent/token" }, message: "Keep the token in a file?" },
  ...patch,
});

const ACK = { type: "ack", id: null };

function setup(login: AccountLogin = asking(), reply: () => Promise<unknown> = () => Promise.resolve(ACK), platform?: PlatformAdapter) {
  const request = vi.fn(reply);
  const onClose = vi.fn();
  const daemon = testDaemon({ state: { accountLogins: [login] }, request: request as never });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  onTestFinished(() => {
    act(() => root.unmount());
    container.remove();
  });
  act(() => root.render(<TestHost daemon={daemon} platform={platform}><AccountLoginDialog agent={login.agent} account={null} start={false} onClose={onClose} /></TestHost>));
  const dialog = () => document.querySelector<HTMLElement>('[role="alertdialog"], [role="dialog"]')!;
  const button = (name: string) => Array.from(dialog().querySelectorAll("button")).find((found) => found.textContent === name);
  const title = () => document.getElementById(dialog().getAttribute("aria-labelledby") ?? "")?.textContent;
  const set = (logins: AccountLogin[]) => act(() => daemon.store.setState({ accountLogins: logins }));
  return { request, onClose, dialog, button, title, set };
}

it("shows the agent's question in the provider's words, with its two answers, in place of the code and the page", async () => {
  const { request, dialog, button, title } = setup();
  await settleFrames();
  expect(title()).toBe("Login question");
  const text = withoutIsolates(dialog().textContent)!;
  expect(text).toContain("Test Agent needs your answer to finish logging in to account Default.");
  expect(text).toContain("Keep the token in the file /home/dev/.test_agent/token?");
  expect(text).not.toContain("ABCD-1234");
  expect(dialog().querySelector('a[href="https://test.example/authorize"]')).toBeNull();
  expect(button("Keep in the file")).toBeDefined();
  expect(button("Do not keep")).toBeDefined();
  expect(button("Cancel login")).toBeUndefined();
  // The question, with the sentence before it, is what the alert dialog is described by.
  const description = document.getElementById(dialog().getAttribute("aria-describedby") ?? "");
  expect(withoutIsolates(description?.textContent)).toContain("Keep the token in the file /home/dev/.test_agent/token?");
  // A question the user did not ask for: no answer holds focus, so a key meant for the dialog it replaced answers
  // nothing, and nothing is sent until an answer is pressed.
  expect(document.activeElement?.tagName).not.toBe("BUTTON");
  expect(dialog().contains(document.activeElement)).toBe(true);
  expect(request).not.toHaveBeenCalled();
});

it("sends a yes for the question that is open, and nothing else", async () => {
  const { request, button } = setup();
  await click(button("Keep in the file"));
  expect(request.mock.calls).toEqual([[{ type: "answer_account_login_question", agent: "test_agent", account: null, question: KEEP_TOKEN, answer: "yes" }]]);
});

it("sends a no for the question that is open, and nothing else", async () => {
  const { request, button } = setup();
  await click(button("Do not keep"));
  expect(request.mock.calls).toEqual([[{ type: "answer_account_login_question", agent: "test_agent", account: null, question: KEEP_TOKEN, answer: "no" }]]);
});

const AUTHORIZATION_CONFIRMATION = {
  id: "confirm_authorization_page_open",
  params: {},
  message: "Confirm the authorization page is open.",
};

it("confirms the browser page before showing the masked authorization code", async () => {
  const login = asking({ agent: "antigravity", device_code: null, question: AUTHORIZATION_CONFIRMATION });
  const { request, dialog, title, button, set } = setup(login);
  expect(title()).toBe("Authorize in browser");
  expect(dialog().querySelector('input[type="password"]')).toBeNull();
  expect(button("Page is open")?.disabled).toBe(false);
  await click(button("Page is open"));
  expect(request).toHaveBeenCalledExactlyOnceWith({
    type: "answer_account_login_question", agent: "antigravity", account: null, question: AUTHORIZATION_CONFIRMATION.id, answer: "yes",
  });

  set([{ ...login, question: { id: "google_authorization_code", params: {}, message: "Paste the code.", answer_kind: "secret_text" } }]);
  expect(dialog().querySelector('input[type="password"]')).not.toBeNull();
  expect(button("Page is open")).toBeUndefined();
});

it("ends the account login as soon as reopening its authorization page fails", async () => {
  const report = vi.spyOn(errorAlerts, "report").mockImplementation(() => {});
  const login = asking({ agent: "antigravity", device_code: null, question: AUTHORIZATION_CONFIRMATION });
  const open = vi.fn(async () => { throw new Error("the browser blocked the popup"); });
  const platform: PlatformAdapter = { kind: "browser", host: BROWSER_HOST, links: { open, openAuthorizationPage: open } } as PlatformAdapter;
  try {
    const { request, onClose, button } = setup(login, () => Promise.resolve(ACK), platform);
    await click(button("Open authorization page"));
    expect(open).toHaveBeenCalledExactlyOnceWith(login.authorization_url);
    expect(request).toHaveBeenCalledExactlyOnceWith({ type: "cancel_account_login", agent: "antigravity", account: null });
    expect(onClose).toHaveBeenCalledExactlyOnceWith(false, expect.any(Promise));
    expect(report).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ title: "Could not log in", message: "Could not open the authorization page" }));
  } finally {
    report.mockRestore();
  }
});

it("masks the authorization code, sends it to the waiting login and clears the field", async () => {
  const id = "google_authorization_code";
  const { request, dialog, button } = setup(asking({
    agent: "antigravity",
    device_code: null,
    question: { id, params: {}, message: "Paste the authorization code.", answer_kind: "secret_text" },
  }));
  await settleFrames();
  const field = dialog().querySelector<HTMLInputElement>('input[type="password"]')!;
  expect(field).toBeTruthy();
  expect(dialog().querySelector('a[href="https://test.example/authorize"]')).not.toBeNull();
  expect(button("Send code")?.disabled).toBe(true);
  await typeInto(field, "example-code");
  await click(button("Send code"));
  expect(request).toHaveBeenCalledExactlyOnceWith({
    type: "answer_account_login_question",
    agent: "antigravity",
    account: null,
    question: id,
    answer: { secret_text: "example-code" },
  });
  expect(field.value).toBe("");
});

const piChoice = (patch: Partial<AccountLogin> = {}) => asking({
  agent: "pi",
  device_code: null,
  authorization_url: null,
  question: { id: "sign_in_provider", params: {}, message: "Choose the model provider to sign in to.", answer_kind: "choice", options: ["anthropic", "openai-codex", "xai"] },
  ...patch,
});

it("lists the options of a choice question in the provider's words, none chosen, and sends the chosen one", async () => {
  const { request, dialog, button } = setup(piChoice());
  await settleFrames();
  const text = withoutIsolates(dialog().textContent)!;
  expect(text).toContain("Pi needs your answer to finish logging in to account Default.");
  expect(text).toContain("Choose the model provider to log in to.");
  const radios = Array.from(dialog().querySelectorAll<HTMLInputElement>('input[type="radio"]'));
  expect(radios.map((radio) => radio.value)).toEqual(["anthropic", "openai-codex", "xai"]);
  expect(radios.some((radio) => radio.checked)).toBe(false);
  expect(text).toContain("OpenAI Codex");
  expect(button("Continue")?.disabled).toBe(true);
  await click(radios[1]);
  await click(button("Continue"));
  expect(request).toHaveBeenCalledExactlyOnceWith({
    type: "answer_account_login_question",
    agent: "pi",
    account: null,
    question: "sign_in_provider",
    answer: { choice: "openai-codex" },
  });
});

it("opens a choice question on the dialog itself, with every option still reachable by Tab", async () => {
  const { dialog } = setup(piChoice());
  await settleFrames();
  expect(document.activeElement).not.toBe(null);
  expect(dialog().contains(document.activeElement)).toBe(true);
  expect(document.activeElement?.tagName).not.toBe("INPUT");
  expect(document.activeElement?.tagName).not.toBe("BUTTON");
  const radios = Array.from(dialog().querySelectorAll<HTMLInputElement>('input[type="radio"]'));
  expect(radios.map((radio) => radio.tabIndex)).toEqual([0, 0, 0]);
});

it("shows an option's description under its label where the provider words one", async () => {
  const { dialog } = setup(piChoice());
  await settleFrames();
  const text = withoutIsolates(dialog().textContent)!;
  expect(text).toContain("Anthropic");
  expect(text).toContain("Claude Pro/Max");
});

it("offers no answer to a choice whose options it has no words for", async () => {
  const { dialog, title } = setup(piChoice({
    question: { id: "sign_in_provider", params: {}, message: "Choose.", answer_kind: "choice", options: ["from_a_newer_daemon"] },
  }));
  await settleFrames();
  expect(title()).toBe("Could not show the login question");
  expect(dialog().querySelector('input[type="radio"]')).toBeNull();
});

it("shows a placeholder in the empty secret field, so it is not read as left blank", async () => {
  const { dialog } = setup(asking({
    agent: "antigravity",
    question: { id: "google_authorization_code", params: {}, message: "Paste the authorization code.", answer_kind: "secret_text" },
  }));
  await settleFrames();
  const field = dialog().querySelector<HTMLInputElement>('input[type="password"]')!;
  expect(field.value).toBe("");
  expect(field.placeholder).toBe("Value from the login page");
});

it("keeps the typed code in the field when sending it fails", async () => {
  const { dialog, button } = setup(asking({
    agent: "antigravity",
    question: { id: "google_authorization_code", params: {}, message: "Paste the authorization code.", answer_kind: "secret_text" },
  }), () => Promise.reject(new CodedError("The daemon control connection closed.", "connection_closed", {})));
  await settleFrames();
  const field = dialog().querySelector<HTMLInputElement>('input[type="password"]')!;
  await typeInto(field, "example-code");
  await click(button("Send code"));
  await settleFrames();
  expect(field.value).toBe("example-code");
});

it.each([
  ["Do not keep", "Keep in the file"],
  ["Keep in the file", "Do not keep"],
])("holds %s pending while it is being sent, and takes no other answer meanwhile", async (pressed, other) => {
  // The daemon has not answered yet.
  const { request, button } = setup(asking(), () => new Promise(() => {}));
  await click(button(pressed));
  expect(button(pressed)?.getAttribute("aria-busy")).toBe("true");
  await click(button(pressed));
  await click(button(other));
  expect(request).toHaveBeenCalledOnce();
});

it("ends the login unanswered when the question is closed without an answer", async () => {
  const { request, onClose, dialog } = setup();
  await click(dialog().querySelector('button[aria-label="Close"]'));
  expect(request.mock.calls).toEqual([[{ type: "cancel_account_login", agent: "test_agent", account: null }]]);
  expect(onClose).toHaveBeenCalledWith(false, expect.any(Promise));
});

it("goes back to the running login, focus on Cancel login, once the question is answered", async () => {
  const { dialog, button, title, set } = setup();
  await click(button("Keep in the file"));
  set([asking({ question: undefined })]);
  await settleFrames();
  expect(title()).toBe("Log in");
  expect(withoutIsolates(dialog().textContent)).toContain("Confirm this code in your browser: ABCD-1234");
  expect(button("Keep in the file")).toBeUndefined();
  expect(document.activeElement).toBe(button("Cancel login"));
});

it("takes focus back for the next question, with neither answer still pending", async () => {
  const { dialog, button, set } = setup(asking(), () => new Promise(() => {}));
  await settleFrames();
  act(() => button("Keep in the file")!.focus());
  await click(button("Keep in the file"));
  set([asking({ question: { id: SHARE_USAGE, params: {}, message: "Share usage data?" } })]);
  await settleFrames();
  expect(withoutIsolates(dialog().textContent)).toContain("Share usage data with the test agent's maker?");
  expect(document.activeElement?.tagName).not.toBe("BUTTON");
  expect(dialog().contains(document.activeElement)).toBe(true);
  expect(button("Share usage data")?.getAttribute("aria-busy")).not.toBe("true");
  expect(button("Do not share")?.getAttribute("aria-busy")).not.toBe("true");
});

it("turns into the timeout alert when a login that asked ends as timed out", async () => {
  const { request, dialog, button, title, set } = setup();
  await settleFrames();
  set([asking({ status: "timed_out", question: undefined })]);
  await settleFrames();
  expect(title()).toBe("Login timed out");
  expect(withoutIsolates(dialog().textContent)).toContain("The login to Test Agent account Default timed out.");
  expect(button("Keep in the file")).toBeUndefined();
  expect(button("Log in again")).toBeDefined();
  expect(request).not.toHaveBeenCalled();
});

it("closes, claiming no success and sending nothing, when the login is cancelled elsewhere while the question is open", async () => {
  const { request, onClose, set } = setup();
  await settleFrames();
  set([asking({ status: "cancelled", question: undefined })]);
  await settleFrames();
  expect(onClose).toHaveBeenCalledWith(false);
  expect(request).not.toHaveBeenCalled();
});

it("takes an answer the login no longer waits for as no failure", async () => {
  const { button, dialog } = setup(asking(), () => Promise.reject(new CodedError("not open", "login_question_not_open", { agent: "Test Agent" })));
  await click(button("Do not keep"));
  await click(button("Keep in the file"));
  await settleFrames();
  expect(document.querySelectorAll('[role="alertdialog"]')).toHaveLength(1);
  expect(withoutIsolates(dialog().textContent)).toContain("Keep the token in the file");
});

it("offers no answer to a question it has no words for: a failure alert says so and how to log in instead, and its button cancels the login", async () => {
  const { request, dialog, button, title } = setup(asking({ question: { id: "from_a_newer_daemon", params: {}, message: "Do the new thing?" } }));
  await settleFrames();
  expect(dialog().getAttribute("role")).toBe("alertdialog");
  expect(title()).toBe("Could not show the login question");
  const text = withoutIsolates(dialog().textContent)!;
  expect(text).toContain("The login to Test Agent account Default is waiting for an answer.");
  expect(text).not.toContain("Logging in to");
  expect(text).toContain(messageText("en", "settings.accounts.login.questionUnworded"));
  // The remedy names the account's configuration directory, so the account logged in by hand is this one.
  expect(text).toMatch(/Cancel the login, then log in with the agent's own CLI in the environment where sessions run, using \S*\.octoboard-test-agent as its configuration directory\./);
  expect(text).not.toContain("Do the new thing?");
  expect(text).not.toContain("ABCD-1234");
  expect(dialog().querySelector('a[href="https://test.example/authorize"]')).toBeNull();
  expect(Array.from(dialog().querySelectorAll("button")).map((found) => found.textContent).filter(Boolean)).toEqual(["Cancel login"]);
  expect(document.activeElement).toBe(button("Cancel login"));
  expect(request).not.toHaveBeenCalled();
  await click(button("Cancel login"));
  expect(request.mock.calls).toEqual([[{ type: "cancel_account_login", agent: "test_agent", account: null }]]);
});
