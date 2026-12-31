// @vitest-environment jsdom
import { format } from "../i18n/catalog";
import { act } from "react";
import { expect, it, onTestFinished, vi } from "vitest";

import { partSelector } from "../primitives";
import { FIRST_WRITE_DELAY_MS } from "../components/announce/StatusAnnouncer";
import { CodedError } from "../errors/codedError";
import { setLanguage } from "../i18n/language";
import { accountOf, workspaceOf, projectOf, sessionOf, snapshotState } from "../fixtures/builders";
import { CODE } from "../errors/codes";
import { t } from "../i18n/language";
import type { AccountQuota, Agent, Session, SessionStatus } from "../protocol";
import type { SessionRequest, TrustPrompt } from "../store";
import { press } from "../components/alerts/detailsTestSupport";
import { findButton, mountPendingQuestionDialog, pressButton } from "./pendingQuestionTestSupport";
import { fakeTimers } from "../test/clock";
import { availabilityOf } from "../fixtures/fixtureProviders";
import { TEST_PROVIDERS } from "../test/testProviders";
import { BROWSER_HOST } from "../test/hosts";
import type { RequestHandler } from "../requests";
import { scheduledTaskOf } from "../fixtures/scheduledTaskBuilders";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const request: SessionRequest = {
  requestId: "r-1",
  session: "s-1",
  kind: "project",
  workspace: "c-1",
  project: "p-1",
  agent: "codex",
  branches: [],
  requestedAt: 2,
  action: "start",
};

const workspaceRequest: SessionRequest = { ...request, requestId: "r-workspace", session: "s-2", kind: "hub", project: null, requestedAt: 1 };

const ack = () => Promise.resolve({ type: "ack", id: null });

const mount = (reply = ack) => mountPendingQuestionDialog({ sessionRequests: [request] }, reply);

// Without the marks that isolate each name, which say nothing about the words around them.
const dialogText = () => (document.body.querySelector("[role=alertdialog]")?.textContent ?? "").replace(/[\u2066-\u2069]/g, "");

// What the user decides on is on the dialog: the agent, where the session would be, that it would
// report to them — for a project session and a hub session alike.
it.each([
  { asked: request, where: "The session s-1 asks to start a Codex session in the project p-1 of the workspace c-1" },
  { asked: workspaceRequest, where: "The session s-2 asks to start a Codex hub session in the workspace c-1" },
])("shows who asks, where the session would be, that it reports to the user: $asked.kind", ({ asked, where }) => {
  mountPendingQuestionDialog({ sessionRequests: [asked] }, ack);
  expect(dialogText()).toContain("Start a session?");
  expect(dialogText()).toContain(where);
  expect(dialogText()).toContain("The new session would report to you.");
  expect([...document.querySelectorAll("[data-inline-reference]")].map((chip) => chip.textContent)).toEqual([asked.session, "Codex", asked.project, asked.workspace].filter(Boolean));
});

it("keeps known names as names even when they equal record IDs", () => {
  const session = sessionOf("s-1", "c-1", "p-1", "s-1", "working");
  mountPendingQuestionDialog({
    sessions: new Map([[session.id, session]]),
    workspaces: new Map([["c-1", workspaceOf("c-1", "c-1")]]),
    projects: new Map([["p-1", projectOf("p-1", "c-1", "p-1")]]),
    sessionRequests: [request],
  }, ack);
  expect(dialogText()).toContain("The session s-1 asks to start a Codex session in the project p-1 of the workspace c-1");
  expect(document.querySelectorAll("[data-inline-reference] code")).toHaveLength(0);
});

// The branches an approval would transfer are named, each as code and joined as the language joins
// a list, and a request that transfers none reads as it did without them.
it.each([
  { branches: ["fix/refunds"], where: "The branch fix/refunds would be transferred to it." },
  { branches: ["fix/refunds", "100%25-done"], where: "The branches fix/refunds, 100%-done would be transferred to it." },
])("names the branches transferred: $branches", ({ branches, where }) => {
  mountPendingQuestionDialog({ sessionRequests: [{ ...request, branches }] }, ack);
  expect(dialogText()).toContain("The new session would report to you. " + where);
  const codes = [...document.querySelectorAll("[data-inline-reference] code")].map((code) => code.textContent);
  expect(codes).toEqual([request.session, request.project, request.workspace, ...branches.map((branch) => branch.replace("%25", "%"))]);
});

// A claim names the session that asks, the project the branches are in and the branches, each as code;
// nothing starts, so there is no agent, workspace or report line, it says archiving the session cleans the
// branches up, and the title and the button say what an approval does.
it.each([
  { branches: ["fix/refunds"], text: "asks to claim branches of the project p-1 that no session is working on. It would then be working on the branch fix/refunds, and archiving it cleans the branch up like branches it created." },
  {
    branches: ["fix/refunds", "100%25-done"],
    text: "asks to claim branches of the project p-1 that no session is working on. It would then be working on the branches fix/refunds, 100%-done, and archiving it cleans them up like branches it created.",
  },
])("words a claim on branches and names them: $branches", async ({ branches, text }) => {
  const dialog = mountPendingQuestionDialog({ sessionRequests: [{ ...request, action: "claim_branches", branches }] }, ack);
  expect(document.body.querySelector("[role=alertdialog] [slot=title]")?.textContent).toBe("Claim branches?");
  expect(dialogText()).toContain("The session s-1 " + text);
  expect(dialogText()).not.toContain("report to you");
  const codes = [...document.querySelectorAll("[data-inline-reference] code")].map((code) => code.textContent);
  expect(codes).toEqual([request.session, request.project, ...branches.map((branch) => branch.replace("%25", "%"))]);
  await pressButton("Claim branches");
  expect(dialog.sent()).toEqual([{ type: "answer_session_request", request_id: "r-1", approve: true }]);
});

// The project is named by its name where the store knows it, as the other sentences name theirs.
it("names the project a claim is in by its name", () => {
  mountPendingQuestionDialog({
    projects: new Map([["p-1", projectOf("p-1", "c-1", "Shop")]]),
    sessionRequests: [{ ...request, action: "claim_branches", branches: ["fix/refunds"] }],
  }, ack);
  expect(dialogText()).toContain("asks to claim branches of the project Shop that no session is working on.");
});

it("refuses a claim on branches when the user presses Refuse", async () => {
  const dialog = mountPendingQuestionDialog({ sessionRequests: [{ ...request, action: "claim_branches", branches: ["fix/refunds"] }] }, ack);
  await pressButton("Refuse");
  expect(dialog.sent()).toEqual([{ type: "answer_session_request", request_id: "r-1", approve: false }]);
});

it("puts no space between the question and the branches in a language with none after its full stop", () => {
  setLanguage("zh-CN");
  onTestFinished(() => setLanguage("en"));
  mountPendingQuestionDialog({ sessionRequests: [{ ...request, branches: ["fix/refunds", "feat/pay"] }] }, ack);
  expect(dialogText()).toContain("新会话将向你汇报。分支 fix/refunds、feat/pay 将转移给新会话。");
});

it("joins the question and the branches without a whitespace-only text node", () => {
  mountPendingQuestionDialog({ sessionRequests: [{ ...request, branches: ["fix/refunds"] }] }, ack);
  const walker = document.createTreeWalker(document.body.querySelector("[role=alertdialog]")!, NodeFilter.SHOW_TEXT);
  const blank: string[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) if ((node as Text).data !== "" && (node as Text).data.trim() === "") blank.push((node as Text).data);
  expect(blank).toEqual([]);
  expect(dialogText()).toContain("The new session would report to you. The branch fix/refunds");
});

it("says nothing of branches when none is transferred", () => {
  mountPendingQuestionDialog({ sessionRequests: [request] }, ack);
  expect(dialogText()).not.toContain("transferred");
  expect([...document.querySelectorAll("[data-inline-reference] code")].map((code) => code.textContent)).toEqual([request.session, request.project, request.workspace]);
});

// The requester may live in another project or workspace than the one it asks in, which the dialog is
// the only place to see; its project and workspace are named only where they are not the ones the
// session is asked in, and it goes by its display title, its own name often being just its project's.
it.each([
  { requester: sessionOf("s-1", "c-1", "p-1", "Shop", "working", { terminal_title: "Refund flow" }), where: "The session Refund flow｜Shop asks to start" },
  { requester: sessionOf("s-1", "c-1", "p-3", "Billing agent", "working"), where: "The session Billing agent in the project Shop asks to start" },
  { requester: sessionOf("s-1", "c-1", undefined, "Planner", "working"), where: "The hub session Planner asks to start" },
  { requester: sessionOf("s-1", "c-2", "p-2", "Billing agent", "working"), where: "The session Billing agent in the project Ledger of the workspace Other asks to start" },
  { requester: sessionOf("s-1", "c-2", undefined, "Planner", "working"), where: "The session Planner in the workspace Other asks to start" },
])("names where the requester is: $where", ({ requester, where }) => {
  mountPendingQuestionDialog(
    {
      sessions: new Map([[requester.id, requester]]),
      workspaces: new Map([workspaceOf("c-1", "Main"), workspaceOf("c-2", "Other")].map((c) => [c.id, c])),
      projects: new Map([projectOf("p-2", "c-2", "Ledger"), projectOf("p-3", "c-1", "Shop")].map((p) => [p.id, p])),
      sessionRequests: [request],
    },
    ack,
  );
  expect(dialogText()).toContain(where);
});

// Dismissing the dialog without choosing is a refusal, not a "later": the daemon holds the call
// waiting until it is answered.
it("dismissing the dialog refuses the request", async () => {
  const dialog = mount();
  const element = document.body.querySelector("[role=alertdialog]");
  await act(async () => {
    element?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  expect(dialog.sent()).toEqual([{ type: "answer_session_request", request_id: "r-1", approve: false }]);
});

// Once the session has stopped waiting, an approval started nothing, which the user has to be told;
// a refusal would have started nothing anyway.
it.each([
  { label: "Start session", notified: 1 },
  { label: "Refuse", notified: 0 },
])("an answer given after the session stopped waiting: $label", async ({ label, notified }) => {
  const notWaiting = new CodedError("no longer waiting", CODE.session_request_not_waiting, { session: "s-1" });
  const dialog = mount(() => Promise.reject(notWaiting));
  await pressButton(label);
  const alerts = dialog.alerts();
  expect(alerts).toHaveLength(notified);
  if (notified) expect(alerts[0]).toEqual({ error: notWaiting, title: format("en", "dialog.sessionRequest.approveFailedTitle"), session: "s-1" });
});

// A reopen or resume fails with the target's own resume error, which says "this session": the notification
// is about the session the error names, else the target, not the one that asked.
it.each<{ label: string; params: Record<string, string>; subject: string }>([
  { label: "an error naming a session", params: { session: "t-9" }, subject: "t-9" },
  { label: "an error naming none", params: {}, subject: "t-1" },
])("an approval of a reopen that fails with $label raises a notification about the session brought back", async ({ params, subject }) => {
  const reopen: SessionRequest = { ...request, action: "reopen", target: "t-1", reopenedOwners: [] };
  const failure = new CodedError("could not be resumed", "session_already_starting", params);
  const dialog = mountPendingQuestionDialog({ sessionRequests: [reopen] }, () => Promise.reject(failure));
  await pressButton("Reopen session");
  expect(dialog.alerts()).toEqual([{ error: failure, title: format("en", "dialog.sessionRequest.approveFailedTitle"), session: subject }]);
});

it.each<"reopen" | "resume">(["reopen", "resume"])("an approval of a %s that finds the request no longer waiting raises a notification about the requester", async (action) => {
  const asked: SessionRequest = { ...request, action, target: "t-1", reopenedOwners: [] };
  const failure = new CodedError("no longer waiting", CODE.session_request_not_waiting, { session: "t-9" });
  const dialog = mountPendingQuestionDialog({ sessionRequests: [asked] }, () => Promise.reject(failure));
  await pressButton(action === "reopen" ? "Reopen session" : "Resume session");
  expect(dialog.alerts()).toEqual([{ error: failure, title: format("en", "dialog.sessionRequest.approveFailedTitle"), session: "s-1" }]);
});

it("an approval of a start that fails raises a notification about the requesting session", async () => {
  const failure = new CodedError("could not start", "launch_failed", { session: "other" });
  const dialog = mount(() => Promise.reject(failure));
  await pressButton("Start session");
  expect(dialog.alerts()).toEqual([{ error: failure, title: format("en", "dialog.sessionRequest.approveFailedTitle"), session: "s-1" }]);
});

// A request already on screen is not swapped under the user's pointer, neither for a trust prompt
// nor for a request that arrives later with an earlier time; the trust prompt follows once the
// request on screen has been answered.
it("what arrives while a request is on screen waits behind it", async () => {
  const prompt: TrustPrompt = { session: "s-1", agent: "claude", project: "p-1", path: "/tmp/shop", trustDir: null };
  const title = () => document.body.querySelector("[role=alertdialog] [slot=title]")?.textContent;
  const dialog = mount();
  await act(async () => dialog.store.setState({ trustPrompts: [prompt], sessionRequests: [workspaceRequest, request] }));
  const shown = dialogText();
  await act(async () => dialog.store.setState({ sessionRequests: [workspaceRequest] }));
  expect([shown.includes("session in the project p-1"), title()]).toEqual([true, "Trust this folder?"]);
});

// A request to resume a conversation names the session it would bring back with its agent, account
// and place, whom it reports to and the owners that come back with it; what the agent wrote is
// nowhere on it. The title and the button say which of the three things an approval does.
const names = {
  workspaces: new Map([workspaceOf("c-1", "Main")].map((c) => [c.id, c])),
  projects: new Map([projectOf("p-1", "c-1", "Shop")].map((p) => [p.id, p])),
};

const reopening: SessionRequest = { ...request, action: "reopen", target: "s-held", reopenedOwners: [] };

it.each([
  {
    name: "reopen",
    asked: { ...reopening, owner: "s-boss", reopenedOwners: ["s-boss"] },
    title: "Reopen a session?",
    button: "Reopen session",
    text: "asks to reopen the session Old work, a Codex session on Default in the project Shop of the workspace Main. It reports to Boss. Its archived owner Boss would be reopened with it.",
  },
  {
    name: "resume",
    asked: { ...reopening, action: "resume" as const },
    title: "Resume a session?",
    button: "Resume session",
    text: "asks to resume the interrupted session Old work, a Codex session on Default in the project Shop of the workspace Main. It reports to you.",
  },
  {
    name: "record",
    asked: { ...request, action: "resume_record" as const, account: "a-work", conversation: "11111111-2222-3333-4444-555555555555" },
    title: "Resume a conversation?",
    button: "Resume conversation",
    text: "asks to resume the conversation 11111111-2222-3333-4444-555555555555 in a new Codex session on Work, in the project Shop of the workspace Main. The new session would report to you.",
  },
])("words the question for what an approval does: $name", async ({ asked, title, button, text }) => {
  const held = sessionOf("s-held", "c-1", "p-1", "Old work", "archived");
  const boss = sessionOf("s-boss", "c-1", "p-1", "Boss", "archived");
  const dialog = mountPendingQuestionDialog({
    ...snapshotState({ sessions: [held, boss] }),
    ...names,
    settings: { ...snapshotState({}).settings!, accounts: [accountOf("a-work", "codex", "Work", "/a/work")] },
    sessionRequests: [asked],
  }, ack);
  expect(document.body.querySelector("[role=alertdialog] [slot=title]")?.textContent).toBe(title);
  expect(dialogText()).toContain(text);
  expect(dialogText()).not.toContain("sharing change");
  await pressButton(button);
  expect(dialog.sent()).toEqual([{ type: "answer_session_request", request_id: "r-1", approve: true }]);
});

// An account the store does not know is named by its id, as any other id it does not know is: for the
// account that holds a record, and for a session that recorded one; a session the store does not know
// has none to name.
it.each([
  { name: "a record's account", asked: { ...request, action: "resume_record" as const, account: "a-gone", conversation: "x" }, sessions: [], id: "a-gone" },
  { name: "a session's account", asked: reopening, sessions: [sessionOf("s-held", "c-1", "p-1", "Old work", "archived", { account_id: "a-gone" })], id: "a-gone" },
])("shows an unknown account by its id: $name", ({ asked, sessions, id }) => {
  mountPendingQuestionDialog({ ...snapshotState({ sessions }), ...names, sessionRequests: [asked] }, ack);
  const chip = [...document.body.querySelectorAll("[role=alertdialog] *")].find((el) => el.children.length === 0 && el.textContent === id);
  expect(chip).toBeDefined();
  expect(chip?.closest("[dir=ltr]")).not.toBeNull();
});

it("shows a dash for a session the store does not know", () => {
  mountPendingQuestionDialog({ ...snapshotState({}), ...names, sessionRequests: [reopening] }, ack);
  expect(dialogText()).toContain("a Codex session on —");
});

// The account's unfinished sharing change is warned of in the dialog, which is the confirmation, by a
// warning mark right after the account in the sentence, for the account of the session that comes back
// and for the one that holds a record, and not otherwise.
const incompleteMark = () => document.body.querySelector<HTMLElement>('[role=alertdialog] button[aria-label="Sharing may be incomplete"]');

function expectMarkAfterAccount(mark: HTMLElement, name: string) {
  const paragraph = mark.closest("p")!;
  const account = [...paragraph.querySelectorAll("[data-inline-reference]")].find((reference) => reference.textContent === name)!;
  expect(account).toBeDefined();
  expect(account.compareDocumentPosition(mark) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
  const between = document.createRange();
  between.setStartAfter(account);
  between.setEndBefore(mark);
  expect(between.toString().trim()).toBe("");
}

it.each([
  { name: "a session's account", asked: reopening },
  { name: "a record's account", asked: { ...request, action: "resume_record" as const, account: "a-half", conversation: "x" } },
])("marks the account whose last sharing change did not finish, in the sentence: $name", ({ asked }) => {
  const held = sessionOf("s-held", "c-1", "p-1", "Old work", "archived", { account_id: "a-half" });
  const half = { id: "a-half", agent: "codex" as const, name: "Half", config_dir: "/a/half", share_default_config: true, share_default_config_incomplete: true, disabled: false, versions: {} };
  mountPendingQuestionDialog({
    ...snapshotState({ sessions: [held] }),
    ...names,
    settings: { ...snapshotState({}).settings!, accounts: [half] },
    sessionRequests: [asked],
  }, ack);
  const mark = incompleteMark()!;
  expect(mark).not.toBeNull();
  // In the question's paragraph, right after the account's reference, and nothing of it written beside.
  expect(mark.closest("p")?.textContent).toContain("Half");
  expect(mark.previousElementSibling).toBeNull();
  expectMarkAfterAccount(mark, "Half");
  expect(document.body.querySelector(partSelector.alert)).toBeNull();
  expect(dialogText()).not.toContain("The last sharing change");
  // The popover holds the sentence and the consequence.
  press(mark);
  const popover = document.body.querySelector('[role="dialog"]')!;
  expect(popover.getAttribute("aria-label")).toBe(format("en", "dialog.sessionRequest.incomplete.mark"));
  expect(popover.textContent?.replace(/[\u2066-\u2069]/g, "")).toBe("The last sharing change of Half did not finish.Its configuration and conversations may be incomplete.");
});

it("does not warn while the account's sharing change is running", () => {
  const held = sessionOf("s-held", "c-1", "p-1", "Old work", "archived", { account_id: "a-half" });
  const half = { id: "a-half", agent: "codex" as const, name: "Half", config_dir: "/a/half", share_default_config: true, share_default_config_incomplete: true, disabled: false, versions: {} };
  mountPendingQuestionDialog({
    ...snapshotState({ sessions: [held], accountSharing: [{ account: "a-half", progress: { share: true, phase: "changing", done: 1, total: 3 } }] }),
    ...names,
    settings: { ...snapshotState({}).settings!, accounts: [half] },
    sessionRequests: [reopening],
  }, ack);
  expect(incompleteMark()).toBeNull();
});

const halfCodex = { id: "a-half", agent: "codex" as const, name: "Half", config_dir: "/a/half", share_default_config: true, share_default_config_incomplete: true, disabled: false, versions: {} };
const settingsWith = (accounts: unknown[]) => ({ ...snapshotState({}).settings!, accounts: accounts as never });
const statusTexts = () => [...document.body.querySelectorAll('[role="status"]')].map((node) => node.textContent).filter(Boolean);

it.each([
  { name: "a switch of a session the window does not know", asked: { ...request, action: "switch" as const, agent: "codex" as const, target: "s-gone", account: "a-half" }, state: { ...names } },
  { name: "a handoff in a workspace the window does not know", asked: { ...request, action: "handoff" as const, agent: "codex" as const, target: "s-held", account: "a-half" }, state: {} },
])("marks the account in the sentence where the form is not drawn: $name", ({ asked, state }) => {
  const held = sessionOf("s-held", "c-1", "p-1", "Old work", "idle", { account_id: "a-one" });
  mountPendingQuestionDialog({ ...snapshotState({ sessions: [held] }), ...state, settings: settingsWith([halfCodex]), sessionRequests: [asked] }, ack);
  const mark = incompleteMark()!;
  expect(mark).not.toBeNull();
  expect(mark.closest("p")?.textContent).toContain("Half");
  expectMarkAfterAccount(mark, "Half");
  expect(document.body.querySelectorAll('[role=alertdialog] button[aria-label="Sharing may be incomplete"]')).toHaveLength(1);
});

it("says a sharing change that ends unfinished while the dialog is open once, and not one it opened with", async () => {
  fakeTimers();
  const held = sessionOf("s-held", "c-1", "p-1", "Old work", "archived", { account_id: "a-half" });
  const { store } = mountPendingQuestionDialog({
    ...snapshotState({ sessions: [held] }),
    ...names,
    settings: settingsWith([{ ...halfCodex, share_default_config_incomplete: false }]),
    sessionRequests: [reopening],
  }, ack);
  await act(() => vi.advanceTimersByTimeAsync(FIRST_WRITE_DELAY_MS));
  expect(incompleteMark()).toBeNull();
  expect(statusTexts()).toEqual([]);
  await act(async () => store.setState((s) => ({ settings: { ...s.settings, accounts: [halfCodex] } })));
  expect(incompleteMark()).not.toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(FIRST_WRITE_DELAY_MS));
  expect(statusTexts().map((text) => text?.replace(/[\u2066-\u2069]/g, ""))).toEqual([format("en", "dialog.sessionRequest.incompleteTitle", { account: "Half" })]);
});

it("does not say an unfinished sharing change the dialog opened with", async () => {
  fakeTimers();
  const held = sessionOf("s-held", "c-1", "p-1", "Old work", "archived", { account_id: "a-half" });
  mountPendingQuestionDialog({ ...snapshotState({ sessions: [held] }), ...names, settings: settingsWith([halfCodex]), sessionRequests: [reopening] }, ack);
  await act(() => vi.advanceTimersByTimeAsync(FIRST_WRITE_DELAY_MS));
  expect(incompleteMark()).not.toBeNull();
  expect(statusTexts()).toEqual([]);
});

it("does not say an unfinished sharing change of the request that comes up after the first is answered", async () => {
  fakeTimers();
  const held = sessionOf("s-held", "c-1", "p-1", "Old work", "archived", { account_id: "a-one" });
  const other = sessionOf("s-other", "c-1", "p-1", "Other work", "archived", { account_id: "a-half" });
  const first: SessionRequest = { ...reopening, requestId: "r-first", requestedAt: 1 };
  const second: SessionRequest = { ...reopening, requestId: "r-second", target: "s-other", requestedAt: 2 };
  const { store } = mountPendingQuestionDialog({
    ...snapshotState({ sessions: [held, other] }),
    ...names,
    settings: settingsWith([{ ...halfCodex, id: "a-one", name: "One", share_default_config_incomplete: false }, halfCodex]),
    sessionRequests: [first, second],
  }, ack);
  expect(incompleteMark()).toBeNull();
  await act(async () => store.setState({ sessionRequests: [second] }));
  await act(() => vi.advanceTimersByTimeAsync(FIRST_WRITE_DELAY_MS));
  expect(incompleteMark()).not.toBeNull();
  expect(statusTexts()).toEqual([]);
});

// A request to switch a session's account or hand it off names the session, the agent and the account
// asked for, and holds a form that starts on those values: an approval carries what the form ended on,
// and nothing it was not asked to change.
const owned = sessionOf("s-held", "c-1", "p-1", "Old work", "idle", { account_id: "a-one" });
const claudeAccounts = [
  accountOf("a-one", "claude", "One", "/a/one"),
  accountOf("a-two", "claude", "Two", "/a/two"),
];
const switching: SessionRequest = { ...request, action: "switch", agent: "claude", target: "s-held", account: "a-two" };

const mountOwned = (asked: SessionRequest) => mountPendingQuestionDialog({
  ...snapshotState({ sessions: [owned] }),
  ...names,
  settings: { ...snapshotState({}).settings!, accounts: claudeAccounts },
  sessionRequests: [asked],
}, ack);

it("a switch names the session and the account asked for, and approves with that account", async () => {
  const dialog = mountOwned(switching);
  expect(document.body.querySelector("[role=alertdialog] [slot=title]")?.textContent).toBe("Switch account?");
  expect(dialogText()).toContain("asks to switch its session Old work to the Claude Code account Two.");
  expect(dialogText()).toContain("continued automatically after the switch where that is safe.");
  await pressButton("Switch account");
  expect(dialog.sent()).toEqual([{ type: "answer_session_request", request_id: "r-1", approve: true, account: "a-two" }]);
});

it("a switch to the account the session is on cannot be confirmed", () => {
  mountOwned({ ...switching, account: "a-one" });
  expect(dialogText()).toContain("The session is on One already");
  expect(findButton("Switch account")?.disabled).toBe(true);
});

it("refusing a switch sends no values", async () => {
  const dialog = mountOwned(switching);
  await pressButton("Refuse");
  expect(dialog.sent()).toEqual([{ type: "answer_session_request", request_id: "r-1", approve: false }]);
});

it("a handoff approves with the agent and account asked for", async () => {
  const dialog = mountOwned({ ...request, action: "handoff", agent: "codex", target: "s-held", account: null, model: "gpt-x" });
  expect(document.body.querySelector("[role=alertdialog] [slot=title]")?.textContent).toBe("Hand off a session?");
  expect(dialogText()).toContain("asks to hand off its session Old work to a new Codex session on the account Default.");
  expect(dialogText()).not.toContain("Fix the build");
  await pressButton("Hand off session");
  expect(dialog.sent()).toEqual([{ type: "answer_session_request", request_id: "r-1", approve: true, agent: "codex", account: null, model: "gpt-x" }]);
});

it("a handoff approves with the agent the user changed it to", async () => {
  const dialog = mountOwned({ ...request, action: "handoff", agent: "codex", target: "s-held", account: null });
  const trigger = document.body.querySelector<HTMLElement>(`[role=alertdialog] ${partSelector.selectTrigger}`);
  await act(async () => trigger?.click());
  const grok = [...document.body.querySelectorAll<HTMLElement>("[role=option]")].find((option) => option.textContent?.includes("Grok"));
  await act(async () => grok?.click());
  await pressButton("Hand off session");
  expect(dialog.sent()).toEqual([expect.objectContaining({ type: "answer_session_request", approve: true, agent: "grok", account: null })]);
});

it("a handoff of a session that is working cannot be confirmed", () => {
  const working = sessionOf("s-held", "c-1", "p-1", "Old work", "working", { account_id: "a-one" });
  mountPendingQuestionDialog({
    ...snapshotState({ sessions: [working] }),
    ...names,
    settings: { ...snapshotState({}).settings!, accounts: claudeAccounts },
    sessionRequests: [{ ...request, action: "handoff", agent: "codex", target: "s-held", account: null }],
  }, ack);
  expect(dialogText()).toContain("still working or waiting for you");
  expect(findButton("Hand off session")?.disabled).toBe(true);
});

/** The handoff request dialog for `target` (a session of the project `p-1`) among `others`. */
function mountHandoffOf(target: ReturnType<typeof sessionOf>, ...others: ReturnType<typeof sessionOf>[]) {
  mountPendingQuestionDialog({
    ...snapshotState({ sessions: [target, ...others] }),
    ...names,
    settings: { ...snapshotState({}).settings!, accounts: claudeAccounts },
    sessionRequests: [{ ...request, action: "handoff", agent: "codex", target: target.id, account: null }],
  }, ack);
}

it.each<[string, SessionStatus, Partial<Session>]>([
  ["waiting for the user", "waiting_user", {}],
  ["showing its background agents", "dormant", {}],
])("a handoff of a session that is %s cannot be confirmed", (_name, status, extra) => {
  mountHandoffOf(sessionOf("s-held", "c-1", "p-1", "Old work", status, { account_id: "a-one", ...extra }));
  expect(dialogText()).toContain("still working or waiting for you");
  expect(findButton("Hand off session")?.disabled).toBe(true);
});

it("a handoff of a session stopped at its usage limit, which shows as waiting for the user, can be confirmed", () => {
  mountHandoffOf(sessionOf("s-held", "c-1", "p-1", "Old work", "waiting_user", { account_id: "a-one", at_usage_limit: true }));
  expect(dialogText()).not.toContain("still working or waiting for you");
  expect(findButton("Hand off session")?.disabled).toBe(false);
});

it.each<[string, SessionStatus, Partial<Session>]>([
  ["starting", "starting", {}],
  ["working", "working", {}],
  ["waiting for the user", "waiting_user", {}],
  ["dormant", "dormant", {}],
  ["running work in the background", "idle", { background_tasks: [{ id: "t" }] }],
  ["idle with nothing running", "idle", {}],
  ["interrupted", "interrupted", {}],
  ["archived", "archived", {}],
])("a handoff of a session whose child is %s can be confirmed", (_name, status, extra) => {
  mountHandoffOf(
    sessionOf("s-held", "c-1", "p-1", "Old work", "idle", { account_id: "a-one" }),
    sessionOf("s-child", "c-1", "p-1", "Child work", status, { bound_to: "s-held", ...extra }),
  );
  expect(dialogText()).not.toContain("still working or waiting for you");
  expect(findButton("Hand off session")?.disabled).toBe(false);
});

it.each<[string, SessionStatus, Partial<Session>]>([
  ["idle", "idle", {}],
  ["stopped at its usage limit", "waiting_user", { at_usage_limit: true }],
])("a handoff of a session that is %s with work in the background can be confirmed, and warns of the tasks", (_name, status, extra) => {
  mountHandoffOf(sessionOf("s-held", "c-1", "p-1", "Old work", status, { account_id: "a-one", ...extra, background_tasks: [{ id: "t", description: "npm run dev" }] }));
  expect(dialogText()).toContain(format("en", "dialog.handoff.backgroundTitle"));
  expect(dialogText()).toContain("This session has 1 background task running");
  expect(dialogText()).not.toContain("npm run dev");
  expect(dialogText()).not.toContain("still working or waiting for you");
  expect(findButton("Hand off session")?.disabled).toBe(false);
});

it.each([["no list", undefined], ["an empty list", []]])("a handoff of a session with %s of background tasks shows no warning of tasks", (_name, tasks) => {
  mountHandoffOf(sessionOf("s-held", "c-1", "p-1", "Old work", "idle", { account_id: "a-one", background_tasks: tasks }));
  expect(dialogText()).not.toContain(format("en", "dialog.handoff.backgroundTitle"));
  expect(document.body.querySelector("li")).toBeNull();
});

it("a handoff request counts the background tasks without listing them", () => {
  mountHandoffOf(sessionOf("s-held", "c-1", "p-1", "Old work", "idle", {
    account_id: "a-one",
    background_tasks: [{ id: "b1", type: "shell", description: "npm run dev" }, { id: "b2", type: "agent" }, { id: "b3" }],
  }));
  expect(dialogText()).toContain("This session has 3 background tasks running");
  expect(dialogText()).not.toContain("npm run dev");
  expect(document.body.querySelector("li")).toBeNull();
});

it("a handoff is not held back by a busy session that is bound to another session", () => {
  mountHandoffOf(
    sessionOf("s-held", "c-1", "p-1", "Old work", "idle", { account_id: "a-one" }),
    sessionOf("s-other", "c-1", "p-1", "Other work", "working", { bound_to: "s-elsewhere" }),
  );
  expect(findButton("Hand off session")?.disabled).toBe(false);
});

it("a switch to an account that no longer exists says so and cannot be confirmed", () => {
  mountOwned({ ...switching, account: "a-gone" });
  expect(dialogText()).toContain(format("en", "dialog.sessionRequest.switch.accountGone"));
  expect(findButton("Switch account")?.disabled).toBe(true);
});

// An account the user turned off is listed but cannot be chosen, whether it is a stored account or the
// agent's default one, and the dialog says why; Confirm stays off until the user picks another.
it.each([
  { name: "a stored account", asked: switching, accounts: [claudeAccounts[0], { ...claudeAccounts[1], disabled: true }], extra: {} },
  { name: "the default account", asked: { ...switching, account: null }, accounts: claudeAccounts, extra: { settings: { ...snapshotState({}).settings!, accounts: claudeAccounts, disabled_default_accounts: ["claude" as const] } } },
])("a switch to a turned-off account cannot be confirmed: $name", ({ asked, accounts, extra }) => {
  mountPendingQuestionDialog({
    ...snapshotState({ sessions: [owned] }),
    ...names,
    settings: { ...snapshotState({}).settings!, accounts: accounts as never },
    sessionRequests: [asked],
    ...extra,
  }, ack);
  // The error of the account field, which is marked invalid.
  expect(document.querySelector(`${partSelector.fieldError} [role="alert"]`)?.textContent?.trim()).toBeTruthy();
  // The account's own error says it all: no second alert for the hold on the session sits outside the field.
  expect([...document.querySelectorAll('[role="alert"]')].filter((alert) => !alert.closest(partSelector.fieldError))).toEqual([]);
  expect(findButton("Switch account")?.disabled).toBe(true);
});

// An account found not logged in is listed but cannot be chosen, and the dialog says why.
it("a switch to an account that is not logged in cannot be confirmed", () => {
  mountPendingQuestionDialog({
    ...snapshotState({ sessions: [owned] }),
    ...names,
    settings: { ...snapshotState({}).settings!, accounts: claudeAccounts },
    accountQuotas: [{ agent: "claude", account: "a-two", fetched_at: 0, plan: null, windows: [], unavailable: { code: "quota_not_signed_in", params: { agent: "Claude Code" }, message: "x" }, email: null }],
    sessionRequests: [switching],
  }, ack);
  // The error of the account field, which is marked invalid.
  expect(document.querySelector(`${partSelector.fieldError} [role="alert"]`)?.textContent?.trim()).toBeTruthy();
  // The account's own error says it all: no second alert for the hold on the session sits outside the field.
  expect([...document.querySelectorAll('[role="alert"]')].filter((alert) => !alert.closest(partSelector.fieldError))).toEqual([]);
  expect(findButton("Switch account")?.disabled).toBe(true);
});

// The provider of an account found not logged in decides what the dialog says to do about it.
it("a switch to an account that is not logged in says how to log in with the provider's own command when it has no login flow", () => {
  const session = sessionOf("s-held", "c-1", "p-1", "Old work", "idle", { agent: "test_agent", account_id: "t-one" });
  mountPendingQuestionDialog({
    ...snapshotState({ sessions: [session] }),
    ...names,
    settings: { ...snapshotState({}).settings!, accounts: [accountOf("t-one", "test_agent", "One", "/t/one"), accountOf("t-two", "test_agent", "Two", "/t/two")] },
    accountQuotas: [{ agent: "test_agent", account: "t-two", fetched_at: 0, plan: null, windows: [], unavailable: { code: "quota_not_signed_in", params: { agent: "Test Agent" }, message: "x" }, email: null }],
    sessionRequests: [{ ...switching, agent: "test_agent", account: "t-two" }],
  }, ack);
  const error = document.querySelector(`${partSelector.fieldError} [role="alert"]`)!;
  expect(error.textContent).toContain("is not logged in, so a session cannot use it. To log in, run test-agent login in a terminal, with /t/two as its configuration directory.");
  expect(findButton("Switch account")?.disabled).toBe(true);
});

it("a handoff to a signed-out account of a provider with no login flow says how to log in with the provider's own command", () => {
  const session = sessionOf("s-held", "c-1", "p-1", "Old work", "idle", { agent: "claude", account_id: "a-one" });
  mountPendingQuestionDialog({
    ...snapshotState({ sessions: [session] }),
    ...names,
    providers: TEST_PROVIDERS,
    agentAvailability: availabilityOf(TEST_PROVIDERS, { test_agent: "available" }),
    settings: { ...snapshotState({}).settings!, added_agents: ["claude", "test_agent"], accounts: [accountOf("t-two", "test_agent", "Two", "/t/two")] },
    accountQuotas: [{ agent: "test_agent", account: "t-two", fetched_at: 0, plan: null, windows: [], unavailable: { code: "quota_not_signed_in", params: { agent: "Test Agent" }, message: "x" }, email: null }],
    sessionRequests: [{ ...request, action: "handoff", agent: "test_agent", target: "s-held", account: "t-two" }],
  }, ack);
  expect(dialogText()).toContain("is not logged in, so a session cannot use it. To log in, run test-agent login in a terminal, with /t/two as its configuration directory.");
});

const half = { id: "a-two", agent: "claude" as const, name: "Two", config_dir: "/a/two", share_default_config: true, share_default_config_incomplete: true, disabled: false, versions: {} };
const mountWith = (asked: SessionRequest, session = owned, accounts: typeof claudeAccounts | (typeof claudeAccounts[number] | typeof half)[] = claudeAccounts, extra: Parameters<typeof mountPendingQuestionDialog>[0] = {}, reply = ack) => mountPendingQuestionDialog({
  ...snapshotState({ sessions: [session] }),
  ...names,
  settings: { ...snapshotState({}).settings!, accounts: accounts as never },
  sessionRequests: [asked],
  ...extra,
}, reply);
const pickOption = async (text: string, which = 0) => {
  const trigger = document.body.querySelectorAll<HTMLElement>(`[role=alertdialog] ${partSelector.selectTrigger}`)[which];
  await act(async () => trigger.click());
  const option = [...document.body.querySelectorAll<HTMLElement>("[role=option]")].find((item) => item.textContent?.includes(text));
  await act(async () => option?.click());
};

it("a switch leaves out a turned-off account that is neither the session's nor the one chosen", async () => {
  const three = accountOf("a-three", "claude", "Three", "/a/three", { disabled: true });
  mountWith(switching, owned, [...claudeAccounts, three] as never);
  const trigger = document.body.querySelector<HTMLElement>(`[role=alertdialog] ${partSelector.selectTrigger}`);
  await act(async () => trigger?.click());
  const options = [...document.body.querySelectorAll<HTMLElement>("[role=option]")].map((option) => option.textContent ?? "");
  expect(options.some((text) => text.includes("Two"))).toBe(true);
  expect(options.some((text) => text.includes("Three"))).toBe(false);
});

it("a switch lists an account that is not logged in with why, in short under its name and in full as its description", async () => {
  mountWith({ ...switching, account: null }, owned, claudeAccounts, {
    accountQuotas: [{ agent: "claude", account: "a-two", fetched_at: 0, plan: null, windows: [], unavailable: { code: "quota_not_signed_in", params: { agent: "Claude Code" }, message: "x" }, email: null }],
  });
  const trigger = document.body.querySelector<HTMLElement>(`[role=alertdialog] ${partSelector.selectTrigger}`);
  await act(async () => trigger?.click());
  const two = [...document.body.querySelectorAll<HTMLElement>("[role=option]")].find((option) => option.textContent?.includes("Two"));
  expect(two?.getAttribute("aria-disabled")).toBe("true");
  expect(two?.querySelector('[aria-hidden="true"].text-xs')?.textContent).toBe("Not logged in");
  expect(two?.querySelector(".sr-only")?.textContent).toBe(format("en", "accountChoice.signedOut.detail"));
});

it("a switch marks an unfinished sharing change of the account its form is on, inside the account field, and follows the form", async () => {
  mountWith(switching, owned, [claudeAccounts[0], half]);
  const mark = incompleteMark()!;
  expect(mark).not.toBeNull();
  // Inside the account picker's box, beside its trigger, not written under it.
  expect(mark.closest(".relative")?.querySelector(partSelector.selectTrigger)).not.toBeNull();
  expect(document.body.querySelector(partSelector.alert)).toBeNull();
  expect(dialogText()).not.toContain("The last sharing change");
  press(mark);
  expect(document.body.querySelector('[role="dialog"]')?.textContent?.replace(/[\u2066-\u2069]/g, "")).toContain("The last sharing change of Two did not finish");
  expect(document.body.querySelector('[role="dialog"]')?.textContent).toContain(format("en", "dialog.sessionRequest.incomplete"));
  await act(async () => document.body.querySelector('[role="dialog"]')!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  await pickOption("Default");
  expect(incompleteMark()).toBeNull();
});

it("a switch says an unfinished sharing change of its account once when it appears after the dialog opened", async () => {
  fakeTimers();
  const { store } = mountWith(switching, owned, [claudeAccounts[0], { ...half, share_default_config_incomplete: false }]);
  await act(() => vi.advanceTimersByTimeAsync(FIRST_WRITE_DELAY_MS));
  expect(incompleteMark()).toBeNull();
  await act(async () => store.setState((s) => ({ settings: { ...s.settings, accounts: [claudeAccounts[0], half] as never } })));
  expect(incompleteMark()).not.toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(FIRST_WRITE_DELAY_MS));
  expect(statusTexts().map((text) => text?.replace(/[\u2066-\u2069]/g, ""))).toEqual([format("en", "dialog.sessionRequest.incompleteTitle", { account: "Two" })]);
});

it("a handoff marks an unfinished sharing change of the account its form is on, inside the joined account picker", () => {
  const codexHalf = { ...half, id: "a-codex", agent: "codex" as const, name: "Half" };
  const handoff: SessionRequest = { ...request, action: "handoff", agent: "codex", target: "s-held", account: "a-codex" };
  mountWith(handoff, owned, [codexHalf] as never);
  const mark = incompleteMark()!;
  expect(mark).not.toBeNull();
  const triggers = [...document.body.querySelectorAll(`[role=alertdialog] ${partSelector.selectTrigger}`)];
  expect(mark.closest(".relative")?.querySelector(partSelector.selectTrigger)).toBe(triggers[1]);
  expect(document.body.querySelector(partSelector.alert)).toBeNull();
});

const spentQuota = (agent: Agent, account: string): AccountQuota => ({
  agent, account, fetched_at: 0, plan: null, unavailable: null, email: null,
  windows: [{ kind: "session", label: null, used_percent: 100, resets_at: null, window_minutes: 300 }],
});

it("approves a handoff onto the requested account at its quota limit", async () => {
  const codexSpent = accountOf("a-codex", "codex", "Spent", "/a/codex");
  const dialog = mountWith({ ...request, action: "handoff", agent: "codex", target: "s-held", account: codexSpent.id }, owned, [codexSpent] as never, {
    accountQuotas: [spentQuota("codex", codexSpent.id)],
  });
  expect(document.querySelector(`${partSelector.fieldError} [role="alert"]`)).toBeNull();
  expect(findButton("Hand off session")?.disabled).toBe(false);
  await pressButton("Hand off session");
  expect(dialog.sent()).toEqual([{ type: "answer_session_request", request_id: "r-1", approve: true, agent: "codex", account: codexSpent.id }]);
});

it("offers and approves a switch onto the account the user picks at its quota limit", async () => {
  const dialog = mountWith({ ...switching, account: null }, owned, claudeAccounts, {
    accountQuotas: [spentQuota("claude", "a-two")],
  });
  const trigger = document.body.querySelector<HTMLElement>(`[role=alertdialog] ${partSelector.selectTrigger}`)!;
  await act(async () => trigger.click());
  const option = [...document.body.querySelectorAll<HTMLElement>('[role="option"]')].find((item) => item.textContent?.includes("Two"))!;
  expect(option.textContent).toContain("Limit reached");
  expect(option.getAttribute("aria-disabled")).not.toBe("true");
  await act(async () => option.click());
  expect(document.querySelector(`${partSelector.fieldError} [role="alert"]`)).toBeNull();
  expect(findButton("Switch account")?.disabled).toBe(false);
  await pressButton("Switch account");
  expect(dialog.sent()).toEqual([{ type: "answer_session_request", request_id: "r-1", approve: true, account: "a-two" }]);
});

it("a switch approves with the account the user picked instead", async () => {
  const dialog = mountWith(switching);
  await pickOption("Default");
  await pressButton("Switch account");
  expect(dialog.sent()).toEqual([{ type: "answer_session_request", request_id: "r-1", approve: true, account: null }]);
});

it("a switch has no clear button on its account picker", () => {
  mountWith(switching);
  const picker = document.body.querySelector(`[role=alertdialog] ${partSelector.selectTrigger}`)?.closest(partSelector.select);
  expect(picker).not.toBeNull();
  expect(picker?.querySelector(partSelector.selectClearButton)).toBeNull();
});

it("the form is locked while the approval is carried out", async () => {
  const dialog = mountWith(switching, owned, claudeAccounts, {}, () => new Promise(() => {}));
  await pressButton("Switch account");
  const trigger = document.body.querySelector<HTMLElement>(`[role=alertdialog] ${partSelector.selectTrigger}`);
  expect(trigger?.hasAttribute("disabled") || trigger?.getAttribute("aria-disabled") === "true" || trigger?.hasAttribute("data-disabled")).toBe(true);
  expect(dialog.sent()).toHaveLength(1);
});

it.each([
  { name: "locked", session: sessionOf("s-held", "c-1", "p-1", "Old work", "idle", { locked: true }), text: "is locked" },
  { name: "being switched", session: sessionOf("s-held", "c-1", "p-1", "Old work", "idle", { switching_account: true }), text: "switch" },
])("a handoff of a session that is $name cannot be confirmed", ({ session, text }) => {
  mountWith({ ...request, action: "handoff", agent: "codex", target: "s-held", account: null }, session);
  expect(dialogText()).toContain(text);
  expect(findButton("Hand off session")?.disabled).toBe(true);
});

it("a handoff of a session whose account changes its sharing cannot be confirmed", () => {
  const session = sessionOf("s-held", "c-1", "p-1", "Old work", "idle", { account_id: "a-one" });
  mountWith({ ...request, action: "handoff", agent: "codex", target: "s-held", account: null }, session, claudeAccounts, {
    accountSharing: new Map([["a-one", { account: "a-one", progress: { share: true, phase: "changing", done: 1, total: 3 } }]]) as never,
  });
  expect(findButton("Hand off session")?.disabled).toBe(true);
});

it("a handoff whose account was removed says so, shows empty pickers, and can be confirmed once the user picks", async () => {
  const dialog = mountWith({ ...request, action: "handoff", agent: "codex", target: "s-held", account: "a-gone" });
  expect(dialogText()).toContain("no longer available");
  expect(findButton("Hand off session")?.disabled).toBe(true);
  expect(dialogText()).toContain("Choose an agent");
  await pickOption("Codex");
  expect(findButton("Hand off session")?.disabled).toBe(false);
  await pressButton("Hand off session");
  expect(dialog.sent()).toEqual([expect.objectContaining({ approve: true, agent: "codex" })]);
});

it("a handoff whose agent can no longer be picked shows empty pickers until the user picks", async () => {
  mountWith({ ...request, action: "handoff", agent: "codex", target: "s-held", account: null }, owned, claudeAccounts, {
    settings: { ...snapshotState({}).settings!, accounts: claudeAccounts as never, added_agents: ["claude", "grok"] },
  });
  expect(dialogText()).toContain("no longer available");
  expect(findButton("Hand off session")?.disabled).toBe(true);
  await pickOption("Grok");
  expect(findButton("Hand off session")?.disabled).toBe(false);
});

it("a switch of a session that is still starting cannot be confirmed", () => {
  mountWith(switching, sessionOf("s-held", "c-1", "p-1", "Old work", "starting", { account_id: "a-one" }));
  expect(dialogText()).toContain("still starting");
  expect(findButton("Switch account")?.disabled).toBe(true);
});

// The session being archived ends the dialog's purpose: the dialog is the failure, and acknowledging it refuses.
it("a switch of a session that is archived turns the dialog into a failure modal, and acknowledging it refuses the request", async () => {
  const dialog = mountWith(switching, sessionOf("s-held", "c-1", "p-1", "Old work", "archived", { account_id: "a-one" }));
  expect(document.querySelector(`[role="alertdialog"] ${partSelector.dialogIcon}`)).not.toBeNull();
  expect(dialogText()).toContain(format("en", "dialog.sessionRequest.switch.archivedTitle"));
  expect(dialogText()).toContain(format("en", "dialog.sessionRequest.switch.archived"));
  expect(findButton("Switch account")).toBeUndefined();
  expect(findButton("Refuse")).toBeUndefined();
  await pressButton("OK");
  expect(dialog.sent()).toEqual([expect.objectContaining({ approve: false })]);
});

it("a refusal that fails keeps the dialog's failure title", async () => {
  const failure = new CodedError("could not refuse", "launch_failed", { session: "other" });
  const dialog = mount(() => Promise.reject(failure));
  await pressButton("Refuse");
  expect(dialog.alerts()).toEqual([{ error: failure, title: format("en", "dialog.sessionRequest.refuseFailedTitle"), session: "s-1" }]);
});

// A request for a scheduled task is a plain confirmation: the title and button say what it does, the sentence names the
// task as the Scheduled tasks page does and where it starts its sessions, and an approval carries nothing of a form.
const saved = scheduledTaskOf("t-1", "c-1", { project_id: "p-1", launch: { title: "Morning report", compatibility: {} } });
const taskRequest = (extra: object): SessionRequest => ({ ...request, requestId: "r-task", ...extra }) as SessionRequest;
const mountTask = (asked: SessionRequest, extra: Parameters<typeof mountPendingQuestionDialog>[0] = {}, reply = ack) => mountPendingQuestionDialog({
  ...snapshotState({}),
  ...names,
  scheduledTasks: new Map([[saved.id, saved]]),
  scheduledTasksZone: "UTC",
  sessionRequests: [asked],
  ...extra,
}, reply);

it.each([
  { action: "update_scheduled_task", title: "Change a scheduled task?", confirm: "Change task", text: "asks to change the scheduled task Morning report. It would start a session in the project Shop of the workspace Main." },
  { action: "delete_scheduled_task", title: "Delete a scheduled task?", confirm: "Delete task", text: "asks to delete the scheduled task Morning report, which starts a session in the project Shop of the workspace Main." },
  { action: "run_scheduled_task", title: "Run a scheduled task?", confirm: "Run now", text: "asks to run the scheduled task Morning report now." },
  { action: "set_scheduled_task_enabled", enabled: true, title: "Enable a scheduled task?", confirm: "Enable task", text: "asks to enable the scheduled task Morning report, which starts" },
  { action: "set_scheduled_task_enabled", enabled: false, title: "Disable a scheduled task?", confirm: "Disable task", text: "asks to disable the scheduled task Morning report, which starts" },
])("a request to $action names the task and what it starts, and approves with no edits", async ({ title, confirm, text, ...asked }) => {
  const dialog = mountTask(taskRequest({ ...asked, task: "t-1" }));
  expect(document.body.querySelector("[role=alertdialog] [slot=title]")?.textContent).toBe(title);
  expect(dialogText()).toContain(text);
  expect(findButton("Refuse")).toBeDefined();
  await pressButton(confirm);
  expect(dialog.sent()).toEqual([{ type: "answer_session_request", request_id: "r-task", approve: true }]);
  // The reply of an approval is an ack with no session, which is a success: nothing is raised.
  expect(dialog.alerts()).toEqual([]);
});

it("a delete is marked as destructive", () => {
  mountTask(taskRequest({ action: "delete_scheduled_task", task: "t-1" }));
  expect(findButton("Delete task")!.className).toMatch(/danger/);
});

it.each([
  { action: "update_scheduled_task", confirm: "Change task" },
  { action: "run_scheduled_task", confirm: "Run now" },
  { action: "set_scheduled_task_enabled", confirm: "Enable task" },
])("a $action is not marked as destructive", ({ action, confirm }) => {
  mountTask(taskRequest({ action, task: "t-1", enabled: true }));
  expect(findButton(confirm)!.className).not.toMatch(/danger/);
});

it("a delete says the task will not run again and the sessions it started stay", () => {
  mountTask(taskRequest({ action: "delete_scheduled_task", task: "t-1" }));
  expect(dialogText()).toContain(format("en", "scheduledTasks.deleteMessage"));
});

it("refusing a task request sends the refusal and no edits", async () => {
  const dialog = mountTask(taskRequest({ action: "delete_scheduled_task", task: "t-1" }));
  await pressButton("Refuse");
  expect(dialog.sent()).toEqual([{ type: "answer_session_request", request_id: "r-task", approve: false }]);
});

it.each([
  { label: "an approval that fails", failure: new CodedError("could not run", "launch_failed", { session: "other" }), title: "Could not approve the request" },
  { label: "an approval that finds the session no longer waiting", failure: new CodedError("no longer waiting", CODE.session_request_not_waiting, { session: "s-1" }), title: "Could not approve the request" },
])("a task request's $label raises the notification other requests raise, about the requesting session", async ({ failure, title }) => {
  const dialog = mountTask(taskRequest({ action: "run_scheduled_task", task: "t-1" }), {}, () => Promise.reject(failure));
  await pressButton("Run now");
  expect(dialog.alerts()).toEqual([{ error: failure, title, session: "s-1" }]);
});

it("a task request reads none of what a session request's sentence does, even where the event carries branches", () => {
  mountTask(taskRequest({ action: "run_scheduled_task", task: "t-1", branches: ["feat/a"] }));
  expect(dialogText()).not.toContain("would report to you");
  expect(dialogText()).not.toContain("feat/a");
});

it("an update whose launch names nothing lists the agent as Automatic", () => {
  mountTask(taskRequest({ action: "update_scheduled_task", task: "t-1", launch: { compatibility: {} } }));
  expect(dialogText()).toContain("It would change the launch settings.");
  expect(document.body.querySelector("[role=alertdialog] dl")!.textContent).toBe("AgentAutomatic");
});

it("names nothing of the agent the event carries, which means nothing for a task request", () => {
  mountTask(taskRequest({ action: "update_scheduled_task", task: "t-1", agent: "claude", prompt: "New prompt" }));
  expect(dialogText()).not.toMatch(/claude|codex/i);
  expect(document.querySelector("[data-inline-reference] [class*=provider]")).toBeNull();
});

it("a task the window does not know, and a workspace the task starts in, are named as the start dialog names them", () => {
  mountTask(taskRequest({ action: "run_scheduled_task", task: "t-gone", kind: "hub", project: null }));
  expect(dialogText()).toContain("asks to run the scheduled task t-gone now. It would start a hub session in the workspace Main.");
});

const create = {
  action: "create_scheduled_task",
  prompt: "Check the dependencies\nand open a PR",
  launch: { title: "Dependency check", agent: "claude", account: "a-two", model: "claude-opus-5-5", effort: "high", bound_to: "s-held", compatibility: {} },
  schedule: { kind: "daily", time: { hour: 9, minute: 30 } },
  enabled: false,
};

it("a create names the task by its launch title and lists the schedule and the launch settings it names", () => {
  mountTask(taskRequest(create), { sessions: new Map([[owned.id, owned]]), settings: { ...snapshotState({}).settings!, accounts: claudeAccounts } });
  expect(dialogText()).toContain("asks to create the scheduled task Dependency check.");
  expect(dialogText()).toContain("RunsEvery day at 9:30 AM");
  expect(dialogText()).toContain("EnabledOff");
  expect(dialogText()).toContain("AgentClaude Code");
  expect(dialogText()).toContain("AccountTwo");
  expect(dialogText()).toContain("ModelOpus 5.5");
  expect(dialogText()).toContain("Reasoning efforthigh");
  expect(dialogText()).toContain("Report toOld work");
  // Each value stands alone in its row, so none of them is a chip.
  expect(document.querySelectorAll("dl [data-inline-reference]")).toHaveLength(0);
});

it("a create lists the compatibility switches its launch holds, named as the provider names them, an unknown one by its id", () => {
  mountTask(taskRequest({ ...create, launch: { agent: "codex", account: "a-gone", compatibility: { from_a_newer_daemon: false, claude_compatibility: true } } }));
  expect(dialogText()).toContain("Claude compatibility for CodexOn");
  expect(dialogText()).toContain("from_a_newer_daemonOff");
  // The declared switch comes first, then the one the provider does not declare; ids stand as plain code, with no chip.
  expect(dialogText().indexOf("Claude compatibility")).toBeLessThan(dialogText().indexOf("from_a_newer_daemon"));
  expect([...document.querySelectorAll("dl .font-mono")].map((id) => id.textContent)).toEqual(["a-gone", "from_a_newer_daemon"]);
  expect(document.querySelectorAll("dl [data-inline-reference]")).toHaveLength(0);
});

it("a create lists the automatic-archiving switch as On or Off", () => {
  mountTask(taskRequest({ ...create, autoArchive: true }));
  expect(dialogText()).toContain("Archive sessions automaticallyOn");
});

it("a create omits unspecified automatic archiving and catch-up settings", () => {
  mountTask(taskRequest(create));
  expect(dialogText()).not.toContain(format("en", "scheduledTasks.form.autoArchive"));
  expect(dialogText()).not.toContain(format("en", "scheduledTasks.form.catchUp"));
});

it("an update that changes the automatic-archiving switch says so and lists its new value", () => {
  mountTask(taskRequest({ action: "update_scheduled_task", task: "t-1", autoArchive: false }));
  expect(dialogText()).toContain("It would change the automatic archiving.");
  expect(dialogText()).toContain("Archive sessions automaticallyOff");
});

it("a prompt-only update omits archiving, catch-up, compatibility and script settings", () => {
  mountTask(taskRequest({ action: "update_scheduled_task", task: "t-1", prompt: "New prompt" }));
  expect(dialogText()).not.toContain("archiving");
  expect(dialogText()).not.toContain(format("en", "scheduledTasks.form.autoArchive"));
  expect(dialogText()).not.toContain("catch-up");
  expect(dialogText()).not.toContain(format("en", "scheduledTasks.form.catchUp"));
  expect(dialogText()).not.toContain("compatibility");
  expect(dialogText()).not.toContain("script");
  expect(dialogText()).not.toContain("Timeout");
});

it.each([
  [0, "Off"],
  [1, "1 hour"],
  [24, "24 hours"],
  [72, "3 days"],
  [168, "7 days"],
])("a create lists a catch-up window of %i hours as %s", (hours, shown) => {
  mountTask(taskRequest({ ...create, catchUpHours: hours }));
  expect(dialogText()).toContain(`Catch up missed runs${shown}`);
});

it("an update that changes the catch-up window says so and lists its new value", () => {
  mountTask(taskRequest({ action: "update_scheduled_task", task: "t-1", catchUpHours: 12 }));
  expect(dialogText()).toContain("It would change the catch-up of missed runs.");
  expect(dialogText()).toContain("Catch up missed runs12 hours");
});

it("a create of a manual-only task lists no catch-up window, as a manual task has nothing to catch up", () => {
  mountTask(taskRequest({ ...create, schedule: { kind: "manual" }, catchUpHours: 24 }));
  expect(dialogText()).toContain("RunsManual only");
  expect(dialogText()).not.toContain(format("en", "scheduledTasks.form.catchUp"));
});

it("an update to a manual-only schedule lists no catch-up window, though it names one", () => {
  mountTask(taskRequest({ action: "update_scheduled_task", task: "t-1", schedule: { kind: "manual" }, catchUpHours: 12 }));
  expect(dialogText()).toContain("RunsManual only");
  expect(dialogText()).not.toContain(format("en", "scheduledTasks.form.catchUp"));
  expect(dialogText()).not.toContain(format("en", "dialog.sessionRequest.task.change.catchUp"));
});

it.each([
  [{ kind: "manual" }, false],
  [{ kind: "daily", time: { hour: 9, minute: 0 } }, true],
] as const)("an update that keeps the schedule of a task on %j lists the catch-up window: %s", (schedule, listed) => {
  const existing = scheduledTaskOf("t-1", "c-1", { project_id: "p-1", launch: { title: "Morning report", compatibility: {} }, schedule });
  mountTask(taskRequest({ action: "update_scheduled_task", task: "t-1", catchUpHours: 12 }), { scheduledTasks: new Map([[existing.id, existing]]) });
  expect(dialogText().includes("Catch up missed runs12 hours")).toBe(listed);
});

it("an update that moves a manual task to a schedule lists the catch-up window it names", () => {
  const manual = scheduledTaskOf("t-manual", "c-1", { project_id: "p-1", launch: { title: "Morning report", compatibility: {} }, schedule: { kind: "manual" } });
  mountTask(taskRequest({ action: "update_scheduled_task", task: "t-manual", schedule: { kind: "daily", time: { hour: 9, minute: 0 } }, catchUpHours: 6 }), { scheduledTasks: new Map([[manual.id, manual]]) });
  expect(dialogText()).toContain("Catch up missed runs6 hours");
});

it("a create lists a yearly schedule in words", () => {
  mountTask(taskRequest({ ...create, schedule: { kind: "yearly", month: 3, day: 15, time: { hour: 9, minute: 30 } } }));
  expect(dialogText()).toContain("RunsEvery year on March 15 at 9:30 AM");
});

it("a create without a title is named by the first line of its prompt and lists no setting it leaves open", () => {
  mountTask(taskRequest({ ...create, launch: { compatibility: {} } }));
  expect(dialogText()).toContain("asks to create the scheduled task Check the dependencies.");
  expect(dialogText()).not.toContain("Model");
  expect(dialogText()).not.toContain("Account");
});

it("an update says which parts change and lists their new values only", () => {
  mountTask(taskRequest({ action: "update_scheduled_task", task: "t-1", prompt: "New prompt", schedule: { kind: "manual" }, workspace: "c-1", project: null }));
  expect(dialogText()).toContain("It would change the prompt, the schedule, and where it starts sessions.");
  expect(dialogText()).toContain("RunsManual only");
  expect(dialogText()).not.toContain("Model");
});

// The text the requesting session wrote is behind a disclosure folded to begin with, shown verbatim in a block that scrolls
// within bounded height; a request with none has no disclosure.
it.each([
  { asked: { ...request, prompt: "Fix the **bug**\n  in <b>search</b> https://example.com" }, label: "Brief written by the session" },
  { asked: taskRequest({ action: "update_scheduled_task", task: "t-1", prompt: "Fix the **bug**\n  in <b>search</b> https://example.com" }), label: "Prompt written by the session" },
  { asked: { ...request, action: "handoff", target: "s-held", account: null, prompt: "Fix the **bug**\n  in <b>search</b> https://example.com" } as SessionRequest, label: "Note written by the session" },
])("shows the text the session wrote in a folded disclosure, as plain text: $label", async ({ asked, label }) => {
  mountTask(asked, { sessions: new Map([[owned.id, owned]]) });
  const trigger = findButton(label)!;
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  await act(async () => trigger.click());
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  const block = document.body.querySelector("[role=alertdialog] pre")!;
  expect(block.textContent).toBe("Fix the **bug**\n  in <b>search</b> https://example.com");
  expect(block.querySelector("a, b, strong")).toBeNull();
  expect(block.closest("[class*=max-h]")).not.toBeNull();
});

it("a request that carries no text of the session's own has no disclosure", () => {
  mount();
  expect(findButton("Brief written by the session")).toBeUndefined();
  expect(document.body.querySelector("[role=alertdialog] pre")).toBeNull();
});

it.each([
  { name: "an update that does not change the prompt", asked: { action: "update_scheduled_task", task: "t-1", schedule: { kind: "manual" } } },
  { name: "a turn on", asked: { action: "set_scheduled_task_enabled", task: "t-1", enabled: true } },
  { name: "a delete", asked: { action: "delete_scheduled_task", task: "t-1" } },
  { name: "a run", asked: { action: "run_scheduled_task", task: "t-1" } },
])("$name has no disclosure of text the session wrote", ({ asked }) => {
  mountTask(taskRequest(asked));
  expect(document.body.querySelector("[role=alertdialog] button[aria-expanded]")).toBeNull();
  expect(document.body.querySelector("[role=alertdialog] pre")).toBeNull();
});

it.each(["switch", "resume"])("a %s has no disclosure of text the session wrote", (action) => {
  mountTask({ ...request, action, target: "s-held", account: null, reopenedOwners: [] } as SessionRequest, { sessions: new Map([[owned.id, owned]]) });
  expect(dialogText()).toContain(action === "switch" ? "Switch account?" : "Resume a session?");
  for (const label of ["Brief written by the session", "Note written by the session", "Prompt written by the session"]) expect(findButton(label)).toBeUndefined();
  expect(document.body.querySelector("[role=alertdialog] pre")).toBeNull();
});

// The script step of a task request: its condition and timeout among the new values, the script in full.
const inlineScript = { source: { kind: "inline", text: "git fetch\n  git status -sb\n" }, condition: "stdout_not_empty", timeout_seconds: 600 };

it("a create with an inline script lists its condition and timeout, and shows the whole text in a folded disclosure", async () => {
  mountTask(taskRequest({ ...create, script: inlineScript }));
  expect(dialogText()).toContain("Start a sessionWhen standard output is not empty");
  expect(dialogText()).toContain("Timeout10 minutes");
  const trigger = findButton("Script written by the session")!;
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  await act(async () => trigger.click());
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  expect([...document.body.querySelectorAll("[role=alertdialog] pre")].map((block) => block.textContent)).toContain("git fetch\n  git status -sb\n");
  // The prompt's own disclosure stands beside it.
  expect(findButton("Prompt written by the session")).toBeDefined();
});

it("a create with a file script lists the file and each argument in full, and no disclosure for the script", () => {
  const path = "/opt/very/long/path/to/some/tools/check-disk-usage-and-report.sh";
  mountTask(taskRequest({ ...create, script: { source: { kind: "file", path, args: ["--root", "/var/data dir"] }, condition: "exit_code_nonzero", timeout_seconds: 7200 } }));
  expect(dialogText()).toContain(`File path${path}`);
  expect(dialogText()).toContain("Arguments--root/var/data dir");
  expect(dialogText()).toContain(format("en", "scheduledTasks.script.condition.exitCodeNonzero"));
  expect(dialogText()).toContain("Timeout2 hours");
  expect(findButton("Script written by the session")).toBeUndefined();
});

it("a create whose script never starts a session has no prompt to show and is named by its script", () => {
  mountTask(taskRequest({ ...create, prompt: "", launch: { compatibility: {} }, script: { ...inlineScript, condition: "never" } }));
  expect(dialogText()).toContain("asks to create the scheduled task git fetch.");
  expect(dialogText()).toContain(format("en", "scheduledTasks.script.condition.never"));
  expect(findButton("Prompt written by the session")).toBeUndefined();
  expect(findButton("Script written by the session")).toBeDefined();
});

it("an update that changes the script says so and lists its new values", () => {
  mountTask(taskRequest({ action: "update_scheduled_task", task: "t-1", script: { ...inlineScript, timeout_seconds: 90 } }));
  expect(dialogText()).toContain("It would change the script.");
  expect(dialogText()).toContain("Timeout90 seconds");
  expect(findButton("Script written by the session")).toBeDefined();
});

it("an update that removes the script says so", () => {
  mountTask(taskRequest({ action: "update_scheduled_task", task: "t-1", script: null }));
  expect(dialogText()).toContain("It would change the script.");
  expect(dialogText()).toContain("ScriptRemoved");
  expect(findButton("Script written by the session")).toBeUndefined();
});

it("an update that clears the prompt says so in its changes and shows the prompt as removed, with no prompt disclosure", () => {
  mountTask(taskRequest({ action: "update_scheduled_task", task: "t-1", prompt: "" }));
  expect(dialogText()).toContain("It would change the prompt.");
  expect(dialogText()).toContain("PromptRemoved");
  expect(findButton("Prompt written by the session")).toBeUndefined();
});

// A request to change the extension library is a plain confirmation: the title and button say what it does, the sentence
// names what it acts on, and the list under it what more the call asks; an approval carries nothing of a form.
const extensionRequest = (extra: object): SessionRequest => ({ ...request, requestId: "r-ext", ...extra }) as SessionRequest;
const currentRules = [{ session_kinds: "both" as const }];
/** Answers `get_extension_rules` with `currentRules` (or with `rulesReply`), and every other request with `ack`. */
const extensionReply = (rulesReply: () => Promise<unknown> = () => Promise.resolve({ type: "extension_rules", id: null, extension: "e-1", rules: currentRules })) =>
  ((body: { type: string }) => (body.type === "get_extension_rules" ? rulesReply() : ack())) as () => Promise<unknown>;
const mountExtension = (asked: SessionRequest, reply = extensionReply()) => mountPendingQuestionDialog({ ...snapshotState({}), ...names, sessionRequests: [asked] }, reply);
const answers = (dialog: ReturnType<typeof mountExtension>) => dialog.sent().filter((body) => (body as { type: string }).type === "answer_session_request");

it.each([
  { asked: { action: "add_extension_marketplace", source: "acme/agent-plugins" }, title: "Add a marketplace?", confirm: "Add marketplace", texts: ["asks to add a plugin marketplace.", "acme/agent-plugins", "Detect automatically"] },
  { asked: { action: "add_extension_marketplace", source: "acme/agent-plugins", format: "codex" }, title: "Add a marketplace?", confirm: "Add marketplace", texts: ["acme/agent-plugins", "Codex"] },
  { asked: { action: "remove_extension_marketplace", marketplace: "m-1", marketplaceName: "acme-plugins", source: "acme/agent-plugins" }, title: "Remove a marketplace?", confirm: "Remove marketplace", texts: ["asks to remove the marketplace acme-plugins.", "can no longer be updated", "acme/agent-plugins"] },
  { asked: { action: "install_marketplace_plugin", marketplace: "m-1", marketplaceName: "acme-plugins", plugin: "test-writer", rules: [{ session_kinds: "both" }] }, title: "Install a plugin?", confirm: "Install plugin", texts: ["asks to install the plugin test-writer from the marketplace acme-plugins.", "Hub and project sessions · Every workspace · Every agent", "Changes reach new and restarted sessions."] },
  { asked: { action: "import_extension", source: "/Users/dev/Downloads/pr-summary.zip", rules: [{ workspace_ids: ["c-1"], session_kinds: "project" }] }, title: "Import a skill or plugin?", confirm: "Import", texts: ["asks to import a skill or a plugin.", "/Users/dev/Downloads/pr-summary.zip", "Project sessions · Main · Every agent"] },
  { asked: { action: "install_extension_update", extension: "e-1", name: "docs-writer", packageKind: "plugin", marketplaceName: "acme-plugins" }, title: "Update a plugin?", confirm: "Update", texts: ["asks to update the plugin docs-writer to the version its marketplace offers.", "Plugin", "acme-plugins"] },
  { asked: { action: "set_extension_auto_update", extension: "e-1", name: "docs-writer", autoUpdate: true }, title: "Enable automatic updates?", confirm: "Enable updates", texts: ["asks to enable automatic updates of the plugin docs-writer.", "installed at daemon start and once a day"] },
  { asked: { action: "set_extension_auto_update", extension: "e-1", name: "docs-writer", autoUpdate: false }, title: "Disable automatic updates?", confirm: "Disable updates", texts: ["asks to disable automatic updates of the plugin docs-writer.", "only when you update the plugin yourself"] },
  { asked: { action: "set_extension_enabled", extension: "e-1", name: "docs-writer", packageKind: "plugin", enabled: false }, title: "Disable a skill or plugin?", confirm: "Disable", texts: ["asks to disable the plugin docs-writer, so it is given to no session. Its rules are kept.", "Plugin", "Changes reach new and restarted sessions."] },
  { asked: { action: "set_extension_enabled", extension: "e-1", name: "docs-writer", packageKind: "plugin", skill: "doc-check", enabled: false }, title: "Disable a skill or plugin?", confirm: "Disable", texts: ["asks to disable the skill doc-check of the plugin docs-writer, so it is given to no session. The plugin's rules are kept.", "Plugin"] },
  { asked: { action: "set_extension_enabled", extension: "e-1", name: "docs-writer", packageKind: "plugin", server: "github", enabled: true }, title: "Enable plugin MCP server?", confirm: "Enable", texts: ["asks to enable the MCP server github of the plugin docs-writer, so it is given to the sessions the plugin's rules match.", "Plugin"] },
  { asked: { action: "set_extension_enabled", extension: "e-1", name: "code-review", packageKind: "skill", enabled: true }, title: "Enable a skill or plugin?", confirm: "Enable", texts: ["asks to enable the skill code-review, so it is given to the sessions its rules match.", "Skill"] },
  { asked: { action: "delete_extension", extension: "e-1", name: "code-review", packageKind: "skill" }, title: "Delete skill?", confirm: "Delete", texts: ["asks to delete the skill code-review, with every version it holds.", "Skill"] },
  { asked: { action: "delete_extension", extension: "e-2", name: "docs-writer", packageKind: "plugin" }, title: "Delete plugin?", confirm: "Delete", texts: ["asks to delete the plugin docs-writer, with every version it holds.", "Plugin"] },
  { asked: { action: "delete_extension", extension: "e-3", name: "acme", packageKind: "connector" }, title: "Delete connector?", confirm: "Delete", texts: ["asks to delete the connector acme, with its rules and secrets.", "Connector"] },
  { asked: { action: "set_extension_enabled", extension: "e-3", name: "acme", packageKind: "connector", enabled: false }, title: "Disable connector?", confirm: "Disable", texts: ["asks to disable the connector acme, so it is given to no session.", "Connector"] },
  {
    asked: {
      action: "create_connector",
      name: "acme",
      description: "Acme's issue tracker",
      server: {
        type: "local",
        command: "npx",
        args: ["-y", "@acme/mcp", "two words"],
        env: { ACME_TOKEN: { kind: "env", text: "${ACME_TOKEN}" }, ACME_KEY: { kind: "secret", set: false }, MODE: { kind: "plain", text: "ro" } },
        cwd: "/srv/acme",
      },
      rules: [{ session_kinds: "hub" }],
    },
    title: "Create a connector?",
    confirm: "Create connector",
    texts: ["asks to create the connector acme, an MCP server given to the sessions its rules match.", "Acme's issue tracker", "npx -y @acme/mcp \"two words\"", "/srv/acme", "ACME_TOKEN: ${ACME_TOKEN}, from the environment", "ACME_KEY: Secret, not set", "MODE: ro", "Hub sessions", "Changes reach new and restarted sessions."],
  },
  {
    asked: {
      action: "update_connector",
      extension: "e-3",
      name: "acme",
      packageKind: "connector",
      newName: "acme-two",
      descriptionCleared: true,
      server: { type: "remote", url: "https://mcp.acme.dev/sse", transport: "sse", headers: { Authorization: { kind: "secret", set: true } } },
    },
    title: "Change a connector?",
    confirm: "Change connector",
    texts: ["asks to change the connector acme.", "acme-two", "Removed", "https://mcp.acme.dev/sse", "SSE", "Authorization: Secret, set", "Sign in with OAuth", "Off"],
  },
  {
    asked: {
      action: "update_plugin_server",
      extension: "e-2",
      name: "docs-writer",
      packageKind: "plugin",
      server: "github",
      asked: {
        variables: { HOST: { kind: "plain", text: "mcp.acme.dev" }, API_KEY: { kind: "secret", set: false } },
        env: {},
        headers: { Authorization: { kind: "secret", set: true } },
        oauth: { client_id: "octoboard-app" },
      },
    },
    title: "Change an MCP server’s settings?",
    confirm: "Change settings",
    texts: ["asks to change the settings of the MCP server github of the plugin docs-writer.", "Variables", "HOST: mcp.acme.dev", "API_KEY: Secret, not set", "Environment variables", "None: every value given before is taken back.", "Headers", "Authorization: Secret, set", "Sign in with OAuth", "On", "Client ID", "octoboard-app", "Changes reach new and restarted sessions."],
  },
  {
    asked: { action: "update_plugin_server", extension: "e-2", name: "docs-writer", packageKind: "plugin", server: "github", asked: { oauth_off: true } },
    title: "Change an MCP server’s settings?",
    confirm: "Change settings",
    texts: ["asks to change the settings of the MCP server github of the plugin docs-writer.", "Sign in with OAuth", "Off"],
  },
])("a request to $asked.action says what it asks, and approves with no edits", async ({ asked, title, confirm, texts }) => {
  const dialog = mountExtension(extensionRequest(asked));
  expect(document.body.querySelector("[role=alertdialog] [slot=title]")?.textContent).toBe(title);
  for (const text of texts) expect(dialogText()).toContain(text);
  expect(dialogText()).not.toContain("would report to you");
  await pressButton(confirm);
  expect(answers(dialog)).toEqual([{ type: "answer_session_request", request_id: "r-ext", approve: true }]);
  expect(dialog.alerts()).toEqual([]);
});

it.each([
  { action: "delete_extension", confirm: "Delete", destructive: true },
  { action: "remove_extension_marketplace", confirm: "Remove marketplace", destructive: true },
  { action: "install_extension_update", confirm: "Update", destructive: false },
  { action: "set_extension_rules", confirm: "Change rules", destructive: false },
])("a $action is marked as destructive: $destructive", ({ action, confirm, destructive }) => {
  mountExtension(extensionRequest({ action, extension: "e-1", marketplace: "m-1", rules: [] }));
  expect(/danger/.test(findButton(confirm)!.className)).toBe(destructive);
});

it("a package the daemon gives no name or kind for is named by its id, as a skill or plugin", () => {
  mountExtension(extensionRequest({ action: "delete_extension", extension: "e-gone" }));
  expect(document.body.querySelector("[role=alertdialog] [slot=title]")?.textContent).toBe(format("en", "dialog.sessionRequest.deleteExtension.title"));
  expect(dialogText()).toContain("asks to delete the skill or plugin e-gone");
});

it("a rules change shows the package's current rules, read from the library, beside the new ones", async () => {
  const dialog = mountExtension(extensionRequest({ action: "set_extension_rules", extension: "e-1", name: "docs-writer", rules: [{ workspace_ids: ["c-1"], session_kinds: "hub" }] }));
  await act(async () => {});
  expect(dialog.sent()).toContainEqual({ type: "get_extension_rules", extension: "e-1" });
  const rows = [...document.body.querySelectorAll("[role=alertdialog] dt")].map((dt) => [dt.textContent, dt.nextElementSibling?.textContent]);
  expect(rows).toEqual([["Current rules", "Hub and project sessions · Every workspace · Every agent"], ["New rules", "Hub sessions · ⁨Main⁩ · Every agent"]]);
  expect(dialogText()).toContain("asks to replace the rules of the skill or plugin docs-writer");
  await pressButton("Change rules");
  expect(answers(dialog)).toEqual([{ type: "answer_session_request", request_id: "r-ext", approve: true }]);
});

it("a rules change that leaves no rule says the package would reach no session", async () => {
  mountExtension(extensionRequest({ action: "set_extension_rules", extension: "e-1", rules: [] }));
  await act(async () => {});
  const newRules = [...document.body.querySelectorAll("[role=alertdialog] dt")].find((dt) => dt.textContent === "New rules");
  expect(newRules?.nextElementSibling?.textContent).toBe(format("en", "settings.extensions.rules.reachesNone"));
});

it("a rules change whose current rules cannot be read says so, and can still be answered", async () => {
  const dialog = mountExtension(
    extensionRequest({ action: "set_extension_rules", extension: "e-1", rules: [] }),
    extensionReply(() => Promise.reject(new CodedError("gone", "extension_not_found", {}))),
  );
  expect(dialogText()).toContain(format("en", "dialog.sessionRequest.extension.rulesLoading"));
  await act(async () => {});
  expect(dialogText()).toContain(format("en", "dialog.sessionRequest.extension.rulesFailed"));
  await pressButton("Refuse");
  expect(answers(dialog)).toEqual([{ type: "answer_session_request", request_id: "r-ext", approve: false }]);
});

it("an extension request withdrawn or timed out while on screen closes without a message", async () => {
  const dialog = mountExtension(extensionRequest({ action: "delete_extension", extension: "e-1" }));
  expect(dialog.onScreen()).toBe(true);
  await act(async () => dialog.store.setState({ sessionRequests: [] }));
  expect(dialog.onScreen()).toBe(false);
  expect(dialog.alerts()).toEqual([]);
});

it("an approval of an extension request that is no longer waiting raises the notification other requests raise", async () => {
  const failure = new CodedError("no longer waiting", CODE.session_request_not_waiting, { session: "s-1" });
  const dialog = mountExtension(
    extensionRequest({ action: "install_extension_update", extension: "e-1" }),
    ((body: { type: string }) => (body.type === "answer_session_request" ? Promise.reject(failure) : ack())) as () => Promise<unknown>,
  );
  await pressButton("Update");
  expect(dialog.alerts()).toEqual([{ error: failure, title: format("en", "dialog.sessionRequest.approveFailedTitle"), session: "s-1" }]);
});

it("a rules change names the kind the request carries", async () => {
  mountExtension(extensionRequest({ action: "set_extension_rules", extension: "e-1", name: "docs-writer", packageKind: "plugin", rules: [] }));
  await act(async () => {});
  expect(dialogText()).toContain("asks to replace the rules of the plugin docs-writer");
});

it.each<[string, object, boolean]>([
  ["a model", { model: "claude-opus-5-5", compatibility: {} }, true],
  ["a switch", { compatibility: { claude_compatibility: true } }, true],
  ["nothing but a name", { title: "Report", compatibility: {} }, false],
  ["a model beside an agent", { agent: "claude", model: "claude-opus-5-5", compatibility: {} }, false],
])("says that settings are for the default agent only for an automatic launch that holds %s", (_, launch, said) => {
  mountTask(taskRequest({ ...create, launch }));
  expect(dialogText().includes(t("scheduledTasks.launch.defaultAgentOnly"))).toBe(said);
});

it("shows the account Automatic for a create that names an agent alone", () => {
  mountTask(taskRequest({ ...create, launch: { agent: "claude", compatibility: {} } }));
  expect(dialogText()).toContain("AccountAutomatic");
});

it.each([
  { packageKind: "connector", server: undefined, subject: "Acme" },
  { packageKind: "plugin", server: "docs", subject: "docs" },
] as const)("opens the approved $packageKind sign-in on request and waits for browser confirmation", async ({ packageKind, server, subject }) => {
  const authorization_url = "https://example.com/authorize";
  const open = vi.fn(async () => {});
  const reply: RequestHandler = async (body) => body.type === "answer_session_request"
    ? { type: "connector_sign_in_started", id: null, extension: "ext-1", server, run: 7, authorization_url, confirm_browser_open: true }
    : { type: "ack", id: null };
  const asked: SessionRequest = { ...workspaceRequest, action: "sign_in_connector", extension: "ext-1", name: "Acme", packageKind, server };
  const dialog = mountPendingQuestionDialog({ sessionRequests: [asked] }, reply, {
    platform: { kind: "browser", host: BROWSER_HOST, links: { open, openAuthorizationPage: open } },
  });
  expect(dialogText()).toContain(`asks you to sign in to ${subject}.`);
  if (server) expect(dialogText()).toContain("Acme");
  expect(open).not.toHaveBeenCalled();

  await pressButton("Sign in");
  act(() => dialog.store.setState({ sessionRequests: [] }));

  const accepted = { type: "answer_session_request", request_id: workspaceRequest.requestId, approve: true };
  expect(dialog.sent()).toEqual([accepted]);
  expect(open).not.toHaveBeenCalled();
  expect(findButton("Page is open")?.disabled).toBe(true);
  expect(findButton("Open authorization page")).toBeDefined();

  await pressButton("Open authorization page");

  expect(open).toHaveBeenCalledExactlyOnceWith(authorization_url);
  expect(dialog.sent()).toEqual([accepted]);
  expect(findButton("Page is open")?.disabled).toBe(false);

  await pressButton("Page is open");

  expect(dialog.sent()).toEqual([
    accepted,
    { type: "confirm_connector_sign_in_open", extension: "ext-1", ...(server && { server }), run: 7 },
  ]);
});

it("refuses a sign-in without opening a browser", async () => {
  const open = vi.fn(async () => {});
  const asked: SessionRequest = { ...workspaceRequest, action: "sign_in_connector", extension: "ext-1", name: "Acme", packageKind: "connector" };
  const dialog = mountPendingQuestionDialog({ sessionRequests: [asked] }, ack, {
    platform: { kind: "browser", host: BROWSER_HOST, links: { open, openAuthorizationPage: open } },
  });
  expect(dialogText()).toContain("asks you to sign in to Acme.");
  await pressButton("Refuse");
  expect(dialog.sent()).toEqual([{ type: "answer_session_request", request_id: workspaceRequest.requestId, approve: false }]);
  expect(open).not.toHaveBeenCalled();
});

it.each([
  ["matched", "Update path"],
  ["empty", "Move files"],
  ["copy", "Copy and migrate"],
  ["copy_empty", "Copy and migrate"],
] as const)("shows both paths and the action before approving a %s migration", async (check, confirm) => {
  const asked: SessionRequest = {
    ...workspaceRequest,
    action: "migrate_project",
    kind: "project",
    project: "p-1",
    migration: { source: "/code/original", destination: "/code/target", check },
  };
  const dialog = mountPendingQuestionDialog({ sessionRequests: [asked] }, ack);
  expect(dialog.onScreen()).toBe(true);
  expect(dialogText()).toContain("/code/original");
  expect(dialogText()).toContain("/code/target");
  if (check === "copy" || check === "copy_empty") {
    expect(dialogText()).toContain(check === "copy_empty"
      ? "This directory is empty. Move the project files directly into it."
      : "Create any missing directories, then move the project files here.");
    expect(dialogText()).toContain("Across volumes, files are copied and verified before the original directory goes to");
  }
  expect(answers(dialog)).toEqual([]);

  expect(findButton(confirm)?.disabled).toBe(false);
  await pressButton(confirm);
  expect(answers(dialog)).toEqual([{ type: "answer_session_request", request_id: asked.requestId, approve: true }]);
});

it("can refuse a project migration without editing the source or destination", async () => {
  const asked: SessionRequest = {
    ...workspaceRequest,
    action: "migrate_project",
    kind: "project",
    project: "p-1",
    migration: { source: "/code/original", destination: "/code/target", check: "missing" },
  };
  const dialog = mountPendingQuestionDialog({ sessionRequests: [asked] }, ack);
  expect(findButton("Refuse")?.disabled).toBe(false);
  await pressButton("Refuse");
  expect(answers(dialog)).toEqual([{ type: "answer_session_request", request_id: asked.requestId, approve: false }]);
});
