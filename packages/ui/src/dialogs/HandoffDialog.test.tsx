// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, onTestFinished, vi } from "vitest";

import { partSelector } from "../primitives";
import { press } from "../components/alerts/detailsTestSupport";
import { AFTER_FOCUS_MOVE_DELAY_MS } from "../components/announce/StatusAnnouncer";
import { errorAlerts } from "../components/alerts/errorAlerts";
import { CodedError } from "../errors/codedError";
import { accountOf, workspaceOf, projectOf, sessionOf } from "../fixtures/builders";
import { currentLanguage, setLanguage } from "../i18n/language";
import type { AccountQuota, Agent, AgentAvailability, Session, SessionBranchItem, Settings } from "../protocol";
import { createStateStore, DaemonProvider, type Daemon, type State } from "../store";
import { buttons, withoutIsolates } from "../test/dom";
import { availabilityOf } from "../fixtures/fixtureProviders";
import { testDaemon } from "../test/testDaemon";
import { TEST_AGENTS, TEST_PROVIDERS } from "../test/testProviders";
import { HandoffDialog } from "./HandoffDialog";
import { fakeTimers, fakeTimersKeepingFrames, flushPromises } from "../test/clock";
import { framesAsTimers, settleFrames } from "../components/dialog/dialogTestSupport";

vi.mock("../preferences/theme", () => ({ useOctoboardTheme: () => ({ resolved: "dark" }) }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const parentWorkspace = workspaceOf("c-1", "Main");
const project = projectOf("p-1", parentWorkspace.id, "Search API");
const hub = sessionOf("s-hub", parentWorkspace.id, undefined, "Hub", "idle");
const branch = (name: string): SessionBranchItem => ({
  kind: "branch", repository: "/r", branch: name, path: null, uncommitted: false, project: project.id, session: "s-1", state: "removable", detail: null,
});

/** While set, a `handoff_session` request is not answered until it settles. */
let heldHandoff: Promise<void> | undefined;

function mount(session: Session, others: Session[] = [], branches: SessionBranchItem[] | "fail" | "failTwice" | "gitMissing" = [], availability: Partial<Record<Agent, AgentAvailability["availability"]>> = {}, added: Agent[] | null = null, accountQuotas: AccountQuota[] = [], settings: Partial<Settings> = {}, handoffError?: Error) {
  const sessions = new Map([session, ...others].map((s) => [s.id, s]));
  const initial: Partial<State> = {
    workspaces: new Map([[parentWorkspace.id, parentWorkspace]]),
    projects: new Map([[project.id, project]]),
    sessions,
  };
  const defaults = createStateStore().getState();
  initial.settings = { ...defaults.settings, added_agents: added, ...settings };
  initial.accountQuotas = accountQuotas;
  initial.agentAvailability = availabilityOf(TEST_PROVIDERS, availability);
  let inspections = 0;
  const request = vi.fn(async (body: { type: string }) => {
    if (body.type === "inspect_session_branches" && branches === "failTwice" && ++inspections <= 2) throw new Error("git failed");
    if (body.type === "inspect_session_branches" && branches === "failTwice") return { type: "session_branches_inspected", id: null, items: [] };
    if (body.type === "inspect_session_branches" && branches === "fail") throw new Error("git failed");
    if (body.type === "inspect_session_branches" && branches === "gitMissing") throw new CodedError("`git` was not found", "binary_not_found", { binary: "git" });
    if (body.type === "inspect_session_branches") return { type: "session_branches_inspected", id: null, items: branches };
    if (body.type === "handoff_session" && handoffError) throw handoffError;
    if (body.type === "handoff_session" && heldHandoff) await heldHandoff;
    if (body.type === "handoff_session") return { type: "session_opened", id: null, session: sessionOf("s-new", parentWorkspace.id, session.project_id ?? undefined, session.title, "working", { agent: "codex" }) };
    return { type: "ack", id: null };
  });
  const daemon = testDaemon({ state: initial, request: request as unknown as Daemon["request"] });
  const onClose = vi.fn();
  const onHandedOff = vi.fn();
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  act(() => root.render(<DaemonProvider value={daemon}><HandoffDialog session={session} onClose={onClose} onHandedOff={onHandedOff} /></DaemonProvider>));
  onTestFinished(() => {
    act(() => root.unmount());
    container.remove();
  });
  return { request, onClose, onHandedOff, daemon };
}

const settle = flushPromises;
const elapse = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

it("says what moves for a project session, then hands off to another agent and selects the receiving session", async () => {
  const owned = sessionOf("s-bound", parentWorkspace.id, project.id, "Bound", "archived", { bound_to: "s-1" });
  const session = sessionOf("s-1", parentWorkspace.id, project.id, "Fix search", "idle", { bound_to: hub.id });
  const { request, onClose, onHandedOff } = mount(session, [hub, owned], [branch("feat/a"), branch("feat/b")]);
  await settle();

  const text = document.body.textContent ?? "";
  expect(text).toContain("2 branches it is responsible for");
  expect(text).toContain("1 session it owns, archived ones included");
  expect(text).toContain("Its place under Hub");

  await act(async () => buttons().find((b) => b.textContent === "Hand off")?.click());
  await settle();
  const sent = request.mock.calls.map(([body]) => body).find((body) => body.type === "handoff_session");
  expect(sent).toMatchObject({ type: "handoff_session", session: "s-1", agent: "codex", account: null, terminal_appearance: "dark" });
  expect(onHandedOff).toHaveBeenCalledExactlyOnceWith("s-new");
  expect(onClose).toHaveBeenCalledOnce();
});

it("warns of the number of background tasks the session left running, lists none of them, and still hands off", async () => {
  const session = sessionOf("s-1", parentWorkspace.id, project.id, "Fix search", "idle", {
    background_tasks: [{ id: "b1", type: "shell", description: "npm run dev" }, { id: "b2", type: "agent" }, { id: "b3" }],
  });
  const { request } = mount(session);
  await settle();

  const alert = document.body.querySelector(partSelector.alert)?.textContent;
  expect(alert).toContain("Background tasks may stop");
  expect(alert).toContain("This session has 3 background tasks running");
  expect(document.body.textContent).not.toContain("npm run dev");
  expect(document.body.querySelector("li")).toBeNull();
  await act(async () => buttons().find((b) => b.textContent === "Hand off")?.click());
  await settle();
  expect(request.mock.calls.some(([body]) => body.type === "handoff_session")).toBe(true);
});

it("keeps the background warning as it was while the handoff runs, though the session's tasks end", async () => {
  const session = sessionOf("s-1", parentWorkspace.id, project.id, "Fix search", "idle", { background_tasks: [{ id: "b1", description: "npm run dev" }] });
  let release!: () => void;
  heldHandoff = new Promise<void>((resolve) => { release = resolve; });
  onTestFinished(() => { release(); heldHandoff = undefined; });
  const { daemon } = mount(session);
  await settle();
  await act(async () => buttons().find((b) => b.textContent === "Hand off")?.click());
  await settle();

  act(() => daemon.store.setState((state) => ({ ...state, sessions: new Map([[session.id, { ...session, status: "archived" as const, background_tasks: undefined }]]) })));
  await settle();
  expect(document.body.querySelector(partSelector.alert)?.textContent).toContain("This session has 1 background task running");
});

it("shows no background warning for a session with nothing running in the background", async () => {
  mount(sessionOf("s-1", parentWorkspace.id, project.id, "Fix search", "idle", { background_tasks: [] }));
  await settle();
  expect(document.body.querySelector(partSelector.alert)).toBeNull();
});

it.each([
  [true, "soon"],
  [false, null],
])("hands off to the account whose weekly quota resets soonest only while automatic selection is on (%s)", async (autoSelect, expected) => {
  const now = Date.now();
  const session = sessionOf("s-1", parentWorkspace.id, project.id, "Fix search", "idle");
  const { request } = mount(session, [], [], {}, null, [
    {
      agent: "codex", account: "soon", fetched_at: now, plan: null, unavailable: null,
      windows: [{ kind: "weekly", label: null, used_percent: 1, resets_at: now + 3_600_000, window_minutes: 7 * 24 * 60 }], email: null,
    },
  ], {
    auto_select_account: autoSelect,
    accounts: [accountOf("soon", "codex", "Soon", "/tmp/codex-soon")],
  });
  await settle();
  await act(async () => buttons().find((button) => button.textContent === "Hand off")?.click());
  await settle();
  const sent = request.mock.calls.map(([body]) => body).find((body) => body.type === "handoff_session");
  expect(sent).toMatchObject({ type: "handoff_session", agent: "codex", account: expected });
});

it("asks for no branches of a hub session and says when nothing moves", async () => {
  const { request } = mount(hub);
  await settle();
  expect(request.mock.calls.some(([body]) => body.type === "inspect_session_branches")).toBe(false);
  expect(document.body.textContent).toContain("it is responsible for no branches, owns no sessions and reports to no session");
});

const mark = () => document.body.querySelector<HTMLElement>('button[aria-label="Branches to move unknown"]');
const popoverRetry = () => [...document.body.querySelectorAll<HTMLElement>("[data-status-mark-popover] button")].find((button) => button.textContent === "Try again");
const announcements = () => [...document.body.querySelectorAll('[role="status"]')].map((node) => node.textContent).filter((text) => text?.includes("Could not check"));

it("says the branches could not be checked rather than that nothing moves, in a mark after the heading", async () => {
  fakeTimers();
  const { request } = mount(sessionOf("s-1", parentWorkspace.id, project.id, "Fix search", "idle"), [], "fail");
  await elapse(0);
  const text = (document.body.textContent ?? "").replace(/[\u2066-\u2069]/g, "");
  expect(text).not.toContain("it is responsible for no branches");
  // A mark right after the heading, not an Alert and not a line of text beside it.
  expect(document.body.querySelector(partSelector.alert)).toBeNull();
  expect(text).not.toContain("Could not check which branches it is responsible for");
  const heading = document.body.querySelector("h3")!;
  expect(heading.textContent).toBe("Moves to the new session");
  expect(heading.nextElementSibling).toBe(mark());
  expect(document.body.querySelector("li")).toBeNull();
  // The popover holds the sentence, the failure's own sentence and Try again.
  press(mark()!);
  const popover = document.body.querySelector('[role="dialog"][aria-label="Branches to move unknown"]')!;
  expect(popover).not.toBeNull();
  expect(popover.textContent).toContain("Could not check which branches it is responsible for");
  expect(popover.textContent).toContain("Something unexpected went wrong.");
  expect(popoverRetry()).toBeDefined();
  // It arrived after the dialog opened, so the dialog speaks it once, after the opening focus move.
  expect(announcements()).toEqual([]);
  await elapse(AFTER_FOCUS_MOVE_DELAY_MS);
  expect(announcements()).toEqual(["Could not check which branches it is responsible for."]);
  const asked = () => request.mock.calls.filter(([body]) => body.type === "inspect_session_branches").length;
  expect(asked()).toBe(1);
  const spoken: string[] = [];
  const observer = new MutationObserver((records) => records.forEach((record) => record.addedNodes.forEach((node) => {
    if (node.textContent?.includes("Could not check")) spoken.push(node.textContent);
  })));
  observer.observe(document.body, { childList: true, subtree: true });
  onTestFinished(() => observer.disconnect());
  await act(async () => popoverRetry()!.click());
  expect(asked()).toBe(2);
  await elapse(0);
  // The retry failed again in the same words: the mark stays, and the sentence is written, so spoken, again.
  expect(mark()).not.toBeNull();
  expect(announcements()).toEqual(["Could not check which branches it is responsible for."]);
  expect(spoken).toEqual(["Could not check which branches it is responsible for."]);
});

it("offers Download Git before Try again in the mark's popover when no Git is found, and Try again asks the check again", async () => {
  fakeTimers();
  const { request } = mount(sessionOf("s-1", parentWorkspace.id, project.id, "Fix search", "idle"), [], "gitMissing");
  await elapse(0);
  press(mark()!);
  const popover = document.body.querySelector<HTMLElement>('[data-status-mark-popover] [role="dialog"]')!;
  expect(popover.textContent).toContain("Git is not installed, or it is not on PATH.");
  expect(popover.textContent).toContain("Install Git in the environment where sessions run");
  const controls = [...popover.querySelectorAll("a, button")].map((control) => control.textContent);
  expect(controls.slice(-2)).toEqual([expect.stringContaining("Download Git"), "Try again"]);
  expect(popover.querySelector("a")?.getAttribute("href")).toBe("https://git-scm.com/downloads");
  await act(async () => popoverRetry()!.click());
  expect(request.mock.calls.filter(([body]) => body.type === "inspect_session_branches")).toHaveLength(2);
});

it("keeps focus inside the dialog when a retry of the check succeeds and takes the mark away", async () => {
  // Frames as timers, so the popover's opening focus, a frame after it opens, has run before Try again is pressed:
  // the popover then closes with focus in it, focus falls to the page, and the mark goes before the frame that would
  // give focus back to it. The clock is faked too, so the 500 ms refocus of each dialog's `useDialog` never fires
  // mid-test.
  framesAsTimers();
  fakeTimersKeepingFrames();
  mount(sessionOf("s-1", parentWorkspace.id, project.id, "Fix search", "idle"), [], "failTwice");
  await settle();
  const dialog = document.body.querySelector('[role="dialog"]')!;
  const popover = () => document.body.querySelector('[data-status-mark-popover] [role="dialog"]');
  act(() => mark()!.focus());
  press(mark()!);
  await settleFrames();
  expect(popover()?.contains(document.activeElement)).toBe(true);
  await act(async () => popoverRetry()!.click());
  await settleFrames();
  // The retry failed again: the mark stays, and takes back the focus its popover held.
  expect(mark()).not.toBeNull();
  expect(document.activeElement).toBe(mark());
  press(mark()!);
  await settleFrames();
  expect(popover()?.contains(document.activeElement)).toBe(true);
  await act(async () => popoverRetry()!.click());
  await settleFrames();
  // The retry succeeded: the mark, whose popover held focus, is gone, and focus did not fall to the page.
  expect(mark()).toBeNull();
  expect(document.activeElement).toBe(dialog);
});

it("turns into an acknowledgement-only failure modal when no other agent can be picked", async () => {
  const { request, onClose } = mount(hub, [], [], Object.fromEntries(TEST_AGENTS.filter((agent) => agent !== "claude").map((agent) => [agent, "unavailable" as const])));
  await settle();
  const dialog = document.body.querySelector('[role="alertdialog"]');
  expect(dialog?.textContent).toContain("No other agent is available to take this session over.");
  expect(dialog?.querySelector("form")).toBeNull();
  expect(dialog?.querySelector(partSelector.dialogIcon)).not.toBeNull();
  // Only the acknowledgement is offered in the footer; it and the close button are what close the dialog.
  expect(Array.from(dialog?.querySelectorAll("button") ?? []).filter((button) => !button.matches(partSelector.dialogCloseButton)).map((button) => button.textContent)).toEqual(["OK"]);
  expect(onClose).not.toHaveBeenCalled();
  expect(errorAlerts.getSnapshot()).toEqual([]);
  expect(request.mock.calls.some(([body]) => body.type === "handoff_session")).toBe(false);
  await act(async () => buttons().find((b) => b.textContent === "OK")?.click());
  expect(onClose).toHaveBeenCalledOnce();
});

it("also turns into the failure modal when the only other agents are not added", async () => {
  const { onClose } = mount(hub, [], [], { claude: "available", codex: "available", grok: "available" }, ["claude"]);
  await settle();
  expect(document.body.querySelector('[role="alertdialog"]')?.textContent).toContain("No other agent is available");
  expect(onClose).not.toHaveBeenCalled();
  expect(errorAlerts.getSnapshot()).toEqual([]);
});

it("shows the receiving agent's only account in an account picker, its usage drawn in the option", async () => {
  const session = sessionOf("s-1", parentWorkspace.id, project.id, "Fix search", "idle");
  const quota: AccountQuota = {
    agent: "codex", account: null, fetched_at: Date.now(), plan: null, unavailable: null,
    windows: [{ kind: "session", label: null, used_percent: 30, resets_at: Date.now() + 3_600_000, window_minutes: 300 }], email: null,
  };
  mount(session, [], [], { claude: "available", codex: "available", grok: "unavailable" }, null, [quota]);
  await settle();
  const triggers = [...document.body.querySelectorAll(partSelector.selectTrigger)];
  const accountPicker = triggers.find((trigger) => withoutIsolates(trigger.getAttribute("aria-label"))?.includes("Codex account"));
  expect(accountPicker?.textContent).toContain("Default");
  expect(triggers[0].getAttribute("aria-describedby")).toBeNull();
  expect(document.body.querySelectorAll('[class*="quota-meter--"]')).toHaveLength(1);
});

it("offers a receiving account at its quota limit and hands off when picked", async () => {
  const session = sessionOf("s-1", parentWorkspace.id, project.id, "Fix search", "idle");
  const spent = accountOf("a-spent", "codex", "Spent", "/accounts/spent");
  const quota: AccountQuota = {
    agent: "codex", account: spent.id, fetched_at: 0, plan: null, unavailable: null,
    windows: [{ kind: "session", label: null, used_percent: 100, resets_at: null, window_minutes: 300 }], email: null,
  };
  const { request, onHandedOff } = mount(session, [], [], { claude: "unavailable", codex: "available", grok: "unavailable" }, null, [quota], { accounts: [spent] });
  await settle();
  const accountPicker = [...document.body.querySelectorAll<HTMLElement>(partSelector.selectTrigger)]
    .find((trigger) => withoutIsolates(trigger.getAttribute("aria-label"))?.includes("Codex account"))!;
  expect(accountPicker.textContent).toContain("Default");
  await act(async () => accountPicker.click());
  const option = [...document.body.querySelectorAll<HTMLElement>('[role="option"]')]
    .find((item) => item.textContent?.includes("Spent"))!;
  expect(option.textContent).toContain("Limit reached");
  expect(option.getAttribute("aria-disabled")).not.toBe("true");
  await act(async () => option.click());
  expect(document.body.querySelector(`${partSelector.fieldError} [role="alert"]`)).toBeNull();
  await act(async () => buttons().find((button) => button.textContent === "Hand off")!.click());
  expect(request.mock.calls.find(([body]) => body.type === "handoff_session")?.[0]).toMatchObject({ account: spent.id });
  expect(onHandedOff).toHaveBeenCalledExactlyOnceWith("s-new");
});

// A handoff is not the user opening a session of their own: the daemon still refuses it onto an account last read as
// logged out, so the dialog refuses it too rather than warning.
it("refuses a handoff onto the receiving agent's account last read as logged out, with no warning that it would open all the same", async () => {
  const session = sessionOf("s-1", parentWorkspace.id, project.id, "Fix search", "idle");
  const quota: AccountQuota = {
    agent: "codex", account: null, fetched_at: Date.now(), plan: null, windows: [], email: null,
    unavailable: { code: "quota_not_signed_in", params: { agent: "Codex" }, message: "x" },
  };
  const { request, onHandedOff } = mount(session, [], [], { claude: "unavailable", codex: "available", grok: "unavailable" }, null, [quota]);
  await settle();
  expect(document.body.querySelector(`${partSelector.fieldError} [role="alert"]`)?.textContent).toContain("is not logged in, so a session cannot use it");
  expect(document.body.textContent).not.toContain("was last read as logged out");
  const handOff = buttons().find((button) => button.textContent === "Hand off")!;
  expect(handOff.hasAttribute("disabled") || handOff.getAttribute("aria-disabled") === "true").toBe(true);
  await act(async () => handOff.click());
  await settle();
  expect(request.mock.calls.some(([body]) => body.type === "handoff_session")).toBe(false);
  expect(onHandedOff).not.toHaveBeenCalled();
});

it("falls back to a used-up receiving account when the inherited account is turned off", async () => {
  const session = sessionOf("s-1", parentWorkspace.id, project.id, "Fix search", "idle");
  const quota: AccountQuota = {
    agent: "codex", account: "a-x", fetched_at: 0, plan: null, unavailable: null,
    windows: [{ kind: "session", label: null, used_percent: 100, resets_at: null, window_minutes: 300 }], email: null,
  };
  const { request, onHandedOff } = mount(session, [], [], { claude: "unavailable", codex: "available", grok: "unavailable" }, null, [quota], {
    disabled_default_accounts: ["codex"],
    accounts: [accountOf("a-x", "codex", "Spare", "/tmp/codex-x")],
  });
  await settle();
  expect(document.body.querySelector(`${partSelector.fieldError} [role="alert"]`)).toBeNull();
  const handOff = buttons().find((button) => button.textContent === "Hand off")!;
  expect(handOff.hasAttribute("disabled") || handOff.getAttribute("aria-disabled") === "true").toBe(false);
  await act(async () => handOff.click());
  await settle();
  expect(request.mock.calls.find(([body]) => body.type === "handoff_session")?.[0]).toMatchObject({ account: "a-x" });
  expect(onHandedOff).toHaveBeenCalledExactlyOnceWith("s-new");
});

it.each([["en", "handed off. A new session"], ["zh-CN", "移交。另一个智能体的新会话"]] as const)("joins the two sentences as %s does", (language, joined) => {
  const before = currentLanguage();
  setLanguage(language);
  onTestFinished(() => setLanguage(before));
  mount(sessionOf("s-1", parentWorkspace.id, project.id, "Fix search", "idle"));
  const sentence = document.body.querySelector("[role=dialog] p.text-sm")!;
  expect(sentence.textContent).toContain(joined);
  if (language === "en") {
    const whitespaceOnly = Array.from(sentence.childNodes).filter((node) => node.nodeType === Node.TEXT_NODE && node.textContent!.trim() === "");
    expect(whitespaceOnly).toEqual([]);
  }
});

it.each([
  ["handoff_archive_failed", "archiving the original session failed"],
  ["handoff_move_failed", "handing the work off to it did not complete"],
])("treats a %s as handed off: closes, selects the receiving session and raises the alert", async (code) => {
  const error = new CodedError("text", code, { receiving_session: "s-new", reason: "locked", reason_code: "session_locked", session: "s-1" });
  const session = sessionOf("s-1", parentWorkspace.id, project.id, "Fix search", "idle");
  const { onClose, onHandedOff } = mount(session, [], [], {}, null, [], {}, error);
  await settle();
  await act(async () => buttons().find((b) => b.textContent === "Hand off")?.click());
  await settle();
  expect(onHandedOff).toHaveBeenCalledExactlyOnceWith("s-new");
  expect(onClose).toHaveBeenCalledOnce();
  const raised = errorAlerts.getSnapshot();
  expect(raised).toHaveLength(1);
  expect(raised[0].title).toBe("Could not finish the handoff");
  // The message names the receiving session; the original, which may share its name, is not named again.
  expect(raised[0].session).toBeUndefined();
});

it("keeps the dialog open and the old title for another handoff failure", async () => {
  const error = new CodedError("text", "session_locked", { session: "s-1" });
  const session = sessionOf("s-1", parentWorkspace.id, project.id, "Fix search", "idle");
  const { onClose, onHandedOff } = mount(session, [], [], {}, null, [], {}, error);
  await settle();
  await act(async () => buttons().find((b) => b.textContent === "Hand off")?.click());
  await settle();
  expect(onHandedOff).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
  const raised = errorAlerts.getSnapshot();
  expect(raised[0].title).toBe("Could not hand off the session");
});
