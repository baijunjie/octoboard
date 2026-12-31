// @vitest-environment jsdom
import { messageText } from "../../i18n/catalog";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { setInteractionModality } from "react-aria";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { partSelector } from "../../primitives";
import { AFTER_FOCUS_MOVE_DELAY_MS, FIRST_WRITE_DELAY_MS } from "../../components/announce/StatusAnnouncer";
import { CodedError } from "../../errors/codedError";
import { errorAlerts } from "../../components/alerts/errorAlerts";
import { isolate } from "../../i18n/isolate";
import type { Event, HistoryMessage, Session, SessionContext } from "../../protocol";
import type { RequestHandler } from "../../requests";
import type { Daemon, State } from "../../store";
import { TestHost } from "../../test/TestHost";
import { sessionOf } from "../../fixtures/builders";
import { settleLazyImport } from "../../test/lazyImport";
import { testDaemon } from "../../test/testDaemon";
import { SessionHistoryView } from "./SessionHistoryView";
import { fakeTimers } from "../../test/clock";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const request = vi.fn<RequestHandler>();
vi.mock("../../components/alerts/errorAlerts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../components/alerts/errorAlerts")>();
  return { ...actual, errorAlerts: { ...actual.errorAlerts, report: vi.fn() } };
});
let daemon: Daemon;
const host = (ui: React.ReactNode) => <TestHost daemon={daemon}>{ui}</TestHost>;
/** Updates the daemon's state the way a broadcast would. */
const setState = (state: Partial<State>) => act(() => daemon.store.setState(state));
vi.mock("../../preferences/theme", () => ({ useOctoboardTheme: () => ({ resolved: "light" }) }));
vi.mock("../../viewer/markdown/MarkdownDocument", () => ({
  MarkdownDocument: ({ text }: { text: string }) => <div data-testid="markdown">{text}</div>,
}));

const session = { id: "s-1", started_at: 1700000000000, ended_at: 1700000600000, bound_to: null };
const roots: Root[] = [];
beforeEach(() => {
  request.mockReset();
  daemon = testDaemon({ state: { homeDir: "/home/dev" }, request });
  vi.mocked(errorAlerts.report).mockClear();
});
afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount());
  document.body.replaceChildren();
});

const history: HistoryMessage[] = [
  { speaker: "octoboard", text: "## Goal\n\nShip it", turn: 1 },
  { speaker: "agent", text: "**Planned**", turn: 1 },
  { speaker: "user", text: "Why is it slow?", turn: 2, at: 1_792_334_800_000 },
  { speaker: "agent", text: "The query scans the table.", turn: 2 },
];

async function mount(reply: Event | Promise<Event> | Error, context?: SessionContext): Promise<HTMLElement> {
  request.mockImplementation(async () => {
    if (reply instanceof Error) throw reply;
    return reply;
  });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  roots.push(root);
  await act(async () => root.render(host(<SessionHistoryView session={{ ...session, context }} />)));
  // Settle the lazy renderer even when this is the first test to show an agent reply.
  if (!vi.isFakeTimers()) await settleLazyImport();
  return container;
}

const articles = (container: HTMLElement) =>
  [...container.querySelectorAll("article")].map((node) => document.getElementById(node.getAttribute("aria-labelledby")!)?.textContent);

it("shows the context size beside the heading, before the dates", async () => {
  const container = await mount({ type: "session_history", id: null, session: "s-1", messages: history }, { tokens: 130000, window: 200000, used_percent: 65 });
  const header = container.querySelector("header")!;
  const badge = header.querySelector<HTMLElement>('[role="img"]')!;
  expect(header.querySelector("h2")!.compareDocumentPosition(badge) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(badge.compareDocumentPosition(header.querySelector("time")!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(badge.getAttribute("aria-label")).toContain(`${isolate("65%")} used`);
  expect(badge.querySelector(`[data-variant] > ${partSelector.progressCircle}`)).not.toBeNull();

});

it("shows no context badge in the header for a session whose size is unknown", async () => {
  const container = await mount({ type: "session_history", id: null, session: "s-1", messages: history });
  expect(container.querySelector('header [role="img"]')).toBeNull();
});

it("shows the session's archive and creation times even when its history is unavailable", async () => {
  const container = await mount({ type: "session_history", id: null, session: "s-1", messages: [], unavailable: true });
  const times = [...container.querySelectorAll<HTMLTimeElement>("header time")];
  expect(times.map((time) => time.dateTime)).toEqual(["2023-11-14T22:23:20.000Z", "2023-11-14T22:13:20.000Z"]);
  expect(times[0].textContent).toContain("Archived");
  expect(times[1].textContent).toContain("Created");
});

it("shows user messages and agent replies while omitting Octoboard messages", async () => {
  const container = await mount({ type: "session_history", id: null, session: "s-1", messages: history });
  expect(request).toHaveBeenCalledWith({ type: "read_session_history", session: "s-1" });
  expect(articles(container)).toEqual(["Agent", "You", "Agent"]);
  expect(container.textContent).toContain("Why is it slow?");
  expect(container.textContent).toContain("The query scans the table.");
  expect(container.textContent).not.toContain("Ship it");
  expect(container.querySelector("[role=switch]")).toBeNull();
  expect(container.querySelector("h2")?.textContent).toBe("Session history");
  expect(container.querySelector("[role=region]")?.getAttribute("aria-label")).toBe(messageText("en", "history.messages"));
});

it("shows a message of a speaker this build does not know, its text intact, with no speaker label and not as the user's", async () => {
  const messages: HistoryMessage[] = [
    { speaker: "user", text: "Why is it slow?", turn: 1 },
    { speaker: "from_a_newer_daemon", text: "A word from elsewhere", turn: 1 },
  ];
  const container = await mount({ type: "session_history", id: null, session: "s-1", messages });
  const nodes = [...container.querySelectorAll("article")];
  expect(nodes).toHaveLength(2);
  expect(nodes[1].textContent).toContain("A word from elsewhere");
  expect(nodes[1].hasAttribute("aria-labelledby")).toBe(false);
  expect(nodes[1].textContent).not.toContain("You");
  expect(nodes[1].textContent).not.toContain("Agent");
  expect(articles(container)).toEqual(["You", undefined]);
});

it("draws no header over a message of a speaker this build does not know that has no time, and a header of the time alone for one that has", async () => {
  const messages: HistoryMessage[] = [
    { speaker: "user", text: "Why is it slow?", turn: 1 },
    { speaker: "from_a_newer_daemon", text: "No time here", turn: 1 },
    { speaker: "from_a_newer_daemon", text: "Timed word", turn: 2, at: 1_700_000_000_000 },
  ];
  const container = await mount({ type: "session_history", id: null, session: "s-1", messages });
  const [known, undated, dated] = [...container.querySelectorAll("article")];
  // A known speaker is headed by its name, the same message box beneath.
  expect(known!.children).toHaveLength(2);
  // Only the message box: no empty line above it.
  expect(undated!.children).toHaveLength(1);
  expect(undated!.querySelector("time")).toBeNull();
  // The time stands alone in its header, with no name beside it.
  expect(dated!.children).toHaveLength(2);
  expect(dated!.firstElementChild!.children).toHaveLength(1);
  expect(dated!.querySelector("time")?.dateTime).toBe("2023-11-14T22:13:20.000Z");
  expect(dated!.firstElementChild!.textContent).toBe(dated!.querySelector("time")!.textContent);
});

it("renders agent replies as Markdown without a toggle", async () => {
  const container = await mount({ type: "session_history", id: null, session: "s-1", messages: history });
  expect([...container.querySelectorAll("[data-testid=markdown]")].map((node) => node.textContent)).toEqual([
    "**Planned**",
    "The query scans the table.",
  ]);
});

it("says nothing was said in a session with no messages", async () => {
  const container = await mount({ type: "session_history", id: null, session: "s-1", messages: [] });
  expect(container.textContent).toContain(messageText("en", "history.empty"));
  expect(container.querySelector("article")).toBeNull();
});

it("points at reopening when the record is unavailable", async () => {
  const container = await mount({ type: "session_history", id: null, session: "s-1", messages: [], unavailable: true });
  expect(container.textContent).toContain(messageText("en", "history.unavailable"));
  // The record's state, not a failed load, so it is a neutral empty panel rather than a failure or an
  // Alert: the heading says what is missing, the line why, and the remedy under it, with no Try again
  // and no Details button.
  const panel = container.querySelector(partSelector.emptyState)!;
  expect(container.querySelector(partSelector.alert)).toBeNull();
  expect(panel.querySelector(".bg-danger-soft")).toBeNull();
  expect(panel.querySelector("h2")?.textContent).toBe(messageText("en", "history.unavailable"));
  expect(panel.querySelector("p")?.textContent).toBe(messageText("en", "history.unavailable.description"));
  expect(panel.querySelectorAll("p")[1]?.textContent).toBe(messageText("en", "history.unavailable.remedy"));
  expect(panel.querySelector("button")).toBeNull();
  // The status region speaks it, so the panel is silent and does not announce itself as well.
  expect(panel.getAttribute("aria-hidden")).toBe("true");
  expect(container.querySelector("[role=alert]")).toBeNull();
});

it("shows a failed request as an error with Try again, and reads again when it is pressed", async () => {
  const container = await mount(new Error("gone"));
  expect(container.textContent).toContain(messageText("en", "history.failed"));
  expect(container.textContent).toContain(messageText("en", "error.unexpected.summary"));
  // It arrived after the view painted, so the title and the reason announce themselves, and nothing else does.
  const announcement = container.querySelector("[role=alert]")!;
  expect(announcement.textContent).toBe("Could not load the history of this sessionSomething unexpected went wrong.");
  // The reason, its raw text and Try again are inside the one panel.
  const panel = container.querySelector(partSelector.emptyState)!;
  expect(panel.querySelector(`:scope > ${partSelector.surface}`)?.textContent).toBe("gone");
  expect([...panel.querySelectorAll("button")].map((button) => button.getAttribute("aria-label") ?? button.textContent)).toEqual(["Copy", "Try again"]);
  expect(errorAlerts.report).not.toHaveBeenCalled();
  expect(container.textContent).not.toContain(messageText("en", "history.unavailable"));
  request.mockResolvedValue({ type: "session_history", id: null, session: "s-1", messages: history });
  const retry = [...container.querySelectorAll("button")].find((button) => button.textContent === "Try again")!;
  await act(async () => retry.click());
  await act(async () => {});
  expect(request).toHaveBeenCalledTimes(2);
  expect(container.querySelector("[role=alert]")).toBeNull();
  expect(articles(container)).toEqual(["Agent", "You", "Agent"]);
});

it("reads a failed request again when a fresh snapshot arrives, but a loaded one is left alone", async () => {
  const container = await mount(new Error("gone"));
  request.mockResolvedValue({ type: "session_history", id: null, session: "s-1", messages: history });
  setState({ snapshotEpoch: 1 });
  const root = roots[0]!;
  await act(async () => root.render(host(<SessionHistoryView session={session} />)));
  await act(async () => {});
  expect(articles(container)).toEqual(["Agent", "You", "Agent"]);
  const reads = request.mock.calls.length;
  setState({ snapshotEpoch: 2 });
  await act(async () => root.render(host(<SessionHistoryView session={session} />)));
  expect(request.mock.calls.length).toBe(reads);
});

it("treats a history containing only Octoboard messages as empty", async () => {
  const container = await mount({ type: "session_history", id: null, session: "s-1", messages: history.filter((message) => message.speaker === "octoboard") });
  expect(container.textContent).toContain(messageText("en", "history.empty"));
  expect(container.querySelector("article")).toBeNull();
});

it("speaks an unavailable and an empty history through a status", async () => {
  fakeTimers();
  const unavailable = await mount({ type: "session_history", id: null, session: "s-1", messages: [], unavailable: true });
  await act(async () => void vi.advanceTimersByTime(FIRST_WRITE_DELAY_MS));
  expect(unavailable.querySelector("[role=status]")?.textContent).toContain(messageText("en", "history.unavailable.remedy"));
  const empty = await mount({ type: "session_history", id: null, session: "s-1", messages: [] });
  await act(async () => void vi.advanceTimersByTime(FIRST_WRITE_DELAY_MS));
  expect(empty.querySelector("[role=status]")?.textContent).toContain(messageText("en", "history.empty"));
});

describe("its status sentence while the history is not exposed", () => {
  /** The view mounted on `reply` with the status region past its first write delay; `show` renders it again exposed or not. */
  async function mountHeld(reply: Event | Error, exposed: boolean) {
    fakeTimers();
    request.mockImplementation(async () => {
      if (reply instanceof Error) throw reply;
      return reply;
    });
    const container = document.body.appendChild(document.createElement("div"));
    const root = createRoot(container);
    roots.push(root);
    const show = (now: boolean) => act(async () => root.render(host(<SessionHistoryView session={session} exposed={now} />)));
    await show(exposed);
    await act(async () => void vi.advanceTimersByTime(FIRST_WRITE_DELAY_MS));
    return { container, show };
  }
  const status = (container: HTMLElement) => container.querySelector("[role=status]")?.textContent;

  it.each([
    ["an empty history", { type: "session_history", id: null, session: "s-1", messages: [] } as Event, "No messages in this session"],
    ["an unavailable one", { type: "session_history", id: null, session: "s-1", messages: [], unavailable: true } as Event, "Reopen the session to see its conversation view."],
  ])("holds the sentence of %s while it sits under the archive view, and says it once after the focus move that exposure makes", async (_case, reply, sentence) => {
    const { container, show } = await mountHeld(reply, false);
    await act(async () => void vi.advanceTimersByTime(AFTER_FOCUS_MOVE_DELAY_MS * 3));
    expect(status(container) ?? "").toBe("");
    await show(true);
    await act(async () => void vi.advanceTimersByTime(AFTER_FOCUS_MOVE_DELAY_MS - 1));
    expect(status(container) ?? "").toBe("");
    await act(async () => void vi.advanceTimersByTime(1));
    expect(status(container)).toContain(sentence);
  });

  it("holds the loading sentence while not exposed, and says it once exposed", async () => {
    request.mockImplementation(() => new Promise(() => {}));
    fakeTimers();
    const container = document.body.appendChild(document.createElement("div"));
    const root = createRoot(container);
    roots.push(root);
    const show = (exposed: boolean) => act(async () => root.render(host(<SessionHistoryView session={session} exposed={exposed} />)));
    await show(false);
    await act(async () => void vi.advanceTimersByTime(FIRST_WRITE_DELAY_MS + AFTER_FOCUS_MOVE_DELAY_MS));
    expect(status(container) ?? "").toBe("");
    await show(true);
    await act(async () => void vi.advanceTimersByTime(AFTER_FOCUS_MOVE_DELAY_MS));
    expect(status(container)).toBe(messageText("en", "history.loading"));
  });

  it("does not say a sentence again that was already written when the view is covered and exposed again", async () => {
    const { container, show } = await mountHeld({ type: "session_history", id: null, session: "s-1", messages: [] }, true);
    await act(async () => void vi.advanceTimersByTime(AFTER_FOCUS_MOVE_DELAY_MS));
    expect(status(container)).toContain(messageText("en", "history.empty"));
    const writes = vi.fn();
    const observer = new MutationObserver(writes);
    observer.observe(container, { childList: true, characterData: true, subtree: true });
    await show(false);
    await show(true);
    await act(async () => void vi.advanceTimersByTime(AFTER_FOCUS_MOVE_DELAY_MS * 3));
    expect(observer.takeRecords()).toEqual([]);
    expect(status(container)).toContain(messageText("en", "history.empty"));
    observer.disconnect();
  });

  it("does not hold a failure's alert, which is not a status sentence", async () => {
    const { container } = await mountHeld(new Error("gone"), false);
    expect(container.querySelector("[role=alert]")?.textContent).toContain(messageText("en", "history.failed"));
  });
});

it("shows a loading state until the reply arrives", async () => {
  fakeTimers();
  request.mockImplementation(() => new Promise(() => {}));
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  roots.push(root);
  await act(async () => root.render(host(<SessionHistoryView session={session} />)));
  await act(async () => void vi.advanceTimersByTime(FIRST_WRITE_DELAY_MS));
  expect(container.querySelector("[role=status]")?.textContent).toBe(messageText("en", "history.loading"));
  expect(container.querySelector("article")).toBeNull();
});

it("keeps focus in the view when Try again goes away under it, on the view while the messages are not there yet", async () => {
  const container = await mount(new Error("gone"));
  let answer!: (reply: Event) => void;
  request.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
  const retry = [...container.querySelectorAll("button")].find((button) => button.textContent === "Try again")!;
  retry.focus();
  await act(async () => retry.click());
  expect(document.activeElement).toBe(container.querySelector("section"));
  await act(async () => answer({ type: "session_history", id: null, session: "s-1", messages: history }));
  expect(container.querySelector("[role=region][tabindex]")).not.toBeNull();
  expect(document.activeElement).toBe(container.querySelector("section"));
});


it("retains the daemon reason for rich rendering inside the Alert, which announces it once and opens no error alert dialog", async () => {
  const failure = new CodedError("Session missing-session was not found.", "unknown_session", { session: "missing-session" });
  const container = await mount(failure);
  expect(container.querySelector("code")?.textContent).toBe("missing-session");
  expect(container.querySelectorAll("[role=alert]")).toHaveLength(1);
  expect(container.querySelector("[role=alert]")?.querySelector("button")).toBeNull();
  expect(errorAlerts.report).not.toHaveBeenCalled();
  await act(async () => roots[0]!.render(host(<SessionHistoryView session={session} />)));
  expect(container.querySelectorAll("[role=alert]")).toHaveLength(1);
  expect([...container.querySelectorAll("button")].some((button) => button.textContent === "Try again")).toBe(true);
});

const owner = { id: "owner-1", title: "Release captain", kind: "hub" } as Session;

async function mountChild(boundTo: string | null, onSelectSession: ((session: Session) => void) | null = vi.fn()): Promise<HTMLElement> {
  request.mockResolvedValue({ type: "session_history", id: null, session: "s-1", messages: history });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  roots.push(root);
  await act(async () => root.render(host(<SessionHistoryView session={{ ...session, bound_to: boundTo }} onSelectSession={onSelectSession ?? undefined} />)));
  await act(async () => {});
  return container;
}

it("links an owned session's history to its owner under the heading, and pressing it selects the owner", async () => {
  setState({ sessions: new Map([[owner.id, owner]]) });
  const onSelectSession = vi.fn();
  const container = await mountChild("owner-1", onSelectSession);
  const link = [...container.querySelectorAll("header button")].find((button) => button.textContent?.includes("Release captain"))!;
  expect(link.closest("p")?.textContent).toBe("Reports to Release captain");
  await act(async () => (link as HTMLButtonElement).click());
  expect(onSelectSession).toHaveBeenCalledWith(owner);
});

it("rings the owner link only when it has keyboard focus itself, not when the history section does", async () => {
  setState({ sessions: new Map([[owner.id, owner]]) });
  const container = await mountChild("owner-1");
  const section = container.querySelector<HTMLElement>("section")!;
  const link = container.querySelector<HTMLElement>("header button")!;
  act(() => setInteractionModality("keyboard"));
  act(() => section.focus());
  expect(section.hasAttribute("data-focus-visible")).toBe(true);
  expect(link.hasAttribute("data-focus-visible")).toBe(false);
  act(() => link.focus());
  expect(link.hasAttribute("data-focus-visible")).toBe(true);
});

it("shows no owner line for an unbound session or an owner the client does not know", async () => {
  setState({ sessions: new Map([[owner.id, owner]]) });
  expect((await mountChild(null)).querySelector("header p")).toBeNull();
  expect((await mountChild("deleted-owner")).querySelector("header p")).toBeNull();
});

it("shows no owner line when nothing can show the owner", async () => {
  setState({ sessions: new Map([[owner.id, owner]]) });
  expect((await mountChild("owner-1", null)).querySelector("header p")).toBeNull();
});

it("shows a session the user sent by its id as the session's chip, and leaves an id nothing knows, and an agent's words, as text", async () => {
  setState({ sessions: new Map([["s-2", sessionOf("s-2", "c", "p", "Fix the build", "idle")]]) });
  const messages: HistoryMessage[] = [
    { speaker: "user", text: "ask s-2 to look, not s-9", turn: 1 },
    { speaker: "agent", text: "s-2 is done", turn: 1 },
  ];
  const container = await mount({ type: "session_history", id: null, session: "s-1", messages });
  const [user, agent] = [...container.querySelectorAll("article")];
  const chips = user.querySelectorAll("[data-mention=session]");
  expect(chips).toHaveLength(1);
  expect(chips[0].textContent).toBe("Fix the build");
  expect(user.textContent).toContain("ask Fix the build to look, not s-9");
  expect(agent.querySelector("[data-mention]")).toBeNull();
  expect(agent.textContent).toContain("s-2 is done");
});
