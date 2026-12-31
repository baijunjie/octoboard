// @vitest-environment jsdom
import { format } from "../i18n/catalog";
import { act, StrictMode } from "react";
import { setInteractionModality } from "react-aria";
import { describe, expect, it, vi } from "vitest";

import { partSelector } from "../primitives";
import type { RequestHandler } from "../requests";
import { AFTER_FOCUS_MOVE_DELAY_MS } from "../components/announce/StatusAnnouncer";
import { enter, leave, mountForTooltip, openTooltip } from "../components/hint/tooltipTestSupport";
import { accountOf, workspaceOf, projectOf, queuedMessage, sessionOf, snapshotState } from "../fixtures/builders";
import { errorAlerts } from "../components/alerts/errorAlerts";
import { isolate } from "../i18n/isolate";
import type { Account, Project, Session, SessionBranchItem } from "../protocol";
import { CodedError } from "../errors/codedError";
import { DaemonProvider, type Daemon, type State } from "../store";
import { defaultDaemonReply, testDaemon, withEmptyReplies } from "../test/testDaemon";
import type { DialogRequest } from "./dialogRequest";
import { RequestedDialog } from "./RequestedDialog";
import { DEFAULT_GIT_WORKFLOW } from "../git/gitWorkflow";
import { DEFAULT_SETTINGS } from "../store/defaultSettings";
import { fakeTimers, runOutTimers } from "../test/clock";
import { withModality } from "../components/dialog/dialogTestSupport";
import { inputLabelled, type } from "../test/dom";
import { mountHost } from "../test/mountHost";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const workspace_ = workspaceOf("c-1", "Main");
const project = projectOf("p-1", workspace_.id, "Search API");
const owner = sessionOf("s-owner", workspace_.id, project.id, "Owner", "idle");
const account: Account = accountOf("a-1", "claude", "Work", "/home/dev/.claude-work");

/** Mounts the dialog for `dialog` over a store holding `sessions` and `accounts`. */
function mount(
  dialog: DialogRequest,
  sessions: Session[],
  accounts: Account[] = [],
  callbacks: { messageQueues?: State["messageQueues"]; projects?: Project[]; onClose?: () => void; request?: RequestHandler; onSwitchAccounts?: (sessionIds: string[], account: string | null, accountName: string) => void; strict?: boolean } = {},
): { container: HTMLElement; daemon: Daemon } {
  const daemon = testDaemon({
    state: {
      messageQueues: callbacks.messageQueues ?? null,
      sessions: new Map(sessions.map((s) => [s.id, s])),
      projects: new Map((callbacks.projects ?? []).map((p) => [p.id, p])),
      settings: { ...DEFAULT_SETTINGS, auto_pull_repositories: false, auto_delete_unresumable_archives: true, added_agents: [], default_clone_dir: "", git_workflow: DEFAULT_GIT_WORKFLOW, accounts },
    },
    request: vi.fn(withEmptyReplies(callbacks.request ?? (async () => ({ type: "ack", id: null })))) as never,
    showNotice: vi.fn(),
  });
  const content = <DaemonProvider value={daemon}>
    <RequestedDialog dialog={dialog} onClose={callbacks.onClose ?? (() => {})} onSessionOpened={() => {}} onSelectSession={() => {}} onResumeSession={async () => {}} onSwitchAccounts={callbacks.onSwitchAccounts ?? (() => {})} onChangeSessionModel={() => {}} />
  </DaemonProvider>;
  const container = mountForTooltip(callbacks.strict ? <StrictMode>{content}</StrictMode> : content);
  return { container, daemon };
}

/** The agent icon's tooltip trigger in the callout's first listed session. */
function agentIcon(): HTMLElement {
  return document.body.querySelector<SVGElement>("[role=alertdialog] li svg[fill-rule=evenodd]")!.parentElement!;
}

function hoverAgentIcon(): string | undefined {
  fakeTimers();
  enter(agentIcon());
  runOutTimers();
  const text = openTooltip()?.textContent ?? undefined;
  leave(agentIcon());
  runOutTimers();
  expect(openTooltip()).toBeNull();
  return text;
}

// Each of the confirmations that list sessions, over the session it lists.
const CONFIRMATIONS: Array<[string, DialogRequest, Session]> = [
  ["removing a project", { kind: "delete-project", project }, sessionOf("s-1", workspace_.id, project.id, "Running", "working")],
  [
    "archiving a session",
    { kind: "archive-session", session: owner },
    sessionOf("s-2", workspace_.id, project.id, "Stopped", "interrupted", { bound_to: owner.id }),
  ],
  [
    "opening a session in its agent's app",
    { kind: "open-session-in-app", session: owner, label: "Open in Claude app" },
    sessionOf("s-4", workspace_.id, project.id, "Stopped", "interrupted", { bound_to: owner.id }),
  ],
  [
    "deleting an archived session",
    { kind: "delete-session", session: { ...owner, status: "archived" } },
    sessionOf("s-3", workspace_.id, project.id, "Gone", "archived", { bound_to: owner.id }),
  ],
];

it.each(CONFIRMATIONS)("says which account a listed session runs under when %s", (_, dialog, listed) => {
  mount(dialog, [owner, listed]);
  expect(hoverAgentIcon()).toBe("Claude Code, Default");
});

it.each([
  ["a named account", { account_id: account.id }, "Claude Code, Work"],
  ["an account that is no longer stored", { account_id: "gone", config_dir: "/home/dev/.claude-old" }, "Claude Code, /home/dev/.claude-old"],
])("says the account of a session on %s", (_, extra, text) => {
  const listed = sessionOf("s-2", workspace_.id, project.id, "Stopped", "interrupted", { bound_to: owner.id, ...extra });
  mount({ kind: "archive-session", session: owner }, [owner, listed], [account]);
  expect(hoverAgentIcon()).toBe(text);
});

it("leaves the screen-reader-only name of the agent beside the icon as it was, set apart from the title by a comma", () => {
  const listed = sessionOf("s-2", workspace_.id, project.id, "Stopped", "interrupted", { bound_to: owner.id, account_id: account.id });
  mount({ kind: "archive-session", session: owner }, [owner, listed], [account]);
  const row = document.body.querySelector("[role=alertdialog] li")!;
  const name = row.querySelector(".sr-only")!;
  expect(name.textContent).toBe(`${isolate(`${isolate("Claude Code")} (${isolate("Work")})`)}, `);
  expect(name.childNodes).toHaveLength(1);
  expect(agentIcon().hasAttribute("aria-label")).toBe(false);
});

// The glyph and the icon sit a few pixels apart in one row: moving from one to the other inside
// the tooltip window's cooldown opens the second at once, and after the cooldown it waits again.
it.each([
  { pause: 100, opensAtOnce: true },
  { pause: 1000, opensAtOnce: false },
])("hands the glyph's tooltip over to the agent icon's after a pause of $pause ms: at once $opensAtOnce", ({ pause, opensAtOnce }) => {
  const listed = sessionOf("s-2", workspace_.id, project.id, "Stopped", "interrupted", { bound_to: owner.id });
  mount({ kind: "archive-session", session: owner }, [owner, listed]);
  fakeTimers();
  const glyph = document.body.querySelector("[role=alertdialog] li")!.children[0];

  enter(glyph);
  runOutTimers();
  expect(openTooltip()?.textContent).toBe("Interrupted");
  // As a real pointer does, it leaves the glyph before it reaches the icon.
  leave(glyph);
  act(() => void vi.advanceTimersByTime(pause));
  enter(agentIcon());

  expect(openTooltip()?.textContent ?? null).toBe(opensAtOnce ? "Claude Code, Default" : null);
  runOutTimers();
  expect(openTooltip()?.textContent).toBe("Claude Code, Default");

  leave(agentIcon());
  runOutTimers();
  expect(openTooltip()).toBeNull();
});


it.each([
  [undefined, ""],
  [owner.title, ""],
  ["Search API session", owner.title],
] as const)("edits only the session prefix for default %s and skips an unchanged save", async (default_title, prefix) => {
  const session = { ...owner, default_title, terminal_title: "Explain the gallery" };
  const onClose = vi.fn();
  const { daemon } = mount({ kind: "rename-session", session }, [session], [], { onClose });
  const field = inputLabelled("Name prefix");
  expect(field.value).toBe(prefix);
  expect(field.placeholder).toBe(format("en", "dialog.session.prefixPlaceholder"));
  await act(async () => document.querySelector<HTMLButtonElement>('button[type="submit"]')!.click());
  expect(daemon.request).not.toHaveBeenCalled();
  expect(onClose).toHaveBeenCalledOnce();
});

it.each([
  ["  ", "Search API session"],
  ["  Release  ", "Release"],
])("renames just the prefix with %j", async (value, title) => {
  const session = { ...owner, default_title: "Search API session", terminal_title: "Explain the gallery" };
  const { daemon } = mount({ kind: "rename-session", session }, [session]);
  type(inputLabelled("Name prefix"), value);
  await act(async () => document.querySelector<HTMLButtonElement>('button[type="submit"]')!.click());
  expect(daemon.request).toHaveBeenCalledExactlyOnceWith({ type: "rename_session", session: owner.id, title });
});

it.each([
  ["archive-session", "Archive session"],
  ["delete-session", "Delete session"],
  ["switch-account", "Switch account"],
] as const)("keeps the %s confirmation heading plain and names the session in its body as the terminal title changes", (kind, heading) => {
  const session = { ...owner, terminal_title: "First task" };
  const dialog: DialogRequest = kind === "switch-account"
    ? { kind, session, account: account.id, accountName: account.name }
    : { kind, session };
  const { daemon } = mount(dialog, [session]);
  const title = () => document.body.querySelector('[role="alertdialog"] h2')?.textContent;
  const body = () => document.body.querySelector('[role="alertdialog"] p')?.textContent;
  expect(title()).toBe(heading);
  expect(body()).toContain("First task");
  act(() => daemon.store.setState({ sessions: new Map([[session.id, { ...session, terminal_title: "Next task" }]]) }));
  expect(title()).toBe(heading);
  expect(body()).toContain(`${isolate("Next task")}｜${isolate(session.title)}`);
  expect(body()).not.toContain("First task");
});

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

/** The bodies of the requests of `type` the dialog sent. */
function sent(daemon: Daemon, type: string): unknown[] {
  return vi.mocked(daemon.request).mock.calls.map(([body]) => body).filter((body) => body.type === type);
}

async function submitDialog(): Promise<void> {
  // An inspection the confirmation holds Confirm for settles first.
  await act(async () => {});
  await act(async () => {
    document.body.querySelector("[role=alertdialog] form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
}

it("lists every bound descendant before archiving and refreshes the list while open", async () => {
  const hub = sessionOf("hub", workspace_.id, undefined, "Workspace", "idle", { kind: "hub" });
  const manual = sessionOf("manual", workspace_.id, project.id, "Manual session", "working", { bound_to: hub.id, origin: "user" });
  const coordinator = sessionOf("coordinator", workspace_.id, project.id, "Bound coordinator", "idle", { bound_to: hub.id });
  const nested = sessionOf("nested", workspace_.id, project.id, "Nested session", "waiting_user", { bound_to: coordinator.id });
  const archived = sessionOf("archived", workspace_.id, project.id, "Archived session", "archived", { bound_to: hub.id });
  const elsewhere = sessionOf("elsewhere", workspace_.id, project.id, "Unbound session", "working");
  const onClose = vi.fn();
  const { daemon } = mount({ kind: "archive-session", session: hub }, [hub, manual, coordinator, nested, archived, elsewhere], [], {
    onClose, request: async () => ({ type: "ack", id: null }),
  });
  const titles = () => [...document.querySelectorAll("[role=alertdialog] li")].map((row) => row.textContent);
  expect(titles()).toHaveLength(3);
  for (const title of [manual.title, coordinator.title, nested.title]) expect(titles().some((text) => text?.includes(title))).toBe(true);
  expect(sent(daemon, "archive_session")).toEqual([]);
  const late = sessionOf("late", workspace_.id, project.id, "New session", "starting", { bound_to: hub.id });
  act(() => daemon.store.setState({ sessions: new Map([...daemon.store.getState().sessions, [late.id, late]]) }));
  expect(titles()).toHaveLength(4);
  expect(document.querySelector("[role=alertdialog]")?.textContent).toContain("Archived with it (4)");
  await submitDialog();
  expect(sent(daemon, "archive_session")).toEqual([{ type: "archive_session", session: hub.id }]);
  expect(onClose).toHaveBeenCalledOnce();
});

function checkbox(): HTMLInputElement {
  return document.body.querySelector<HTMLInputElement>('[role=alertdialog] input[type="checkbox"]')!;
}

function checkAll(): void {
  act(() => checkbox().click());
}

it("moves the project folder to the Trash only when the checkbox is selected", async () => {
  const { daemon } = mount({ kind: "delete-project", project }, []);
  expect(checkbox().checked).toBe(false);
  await submitDialog();
  expect(daemon.request).toHaveBeenLastCalledWith({ type: "delete_project", project: project.id, expected_path: project.path, stop_sessions: false, trash_directory: false });
  act(() => checkbox().click());
  await submitDialog();
  expect(daemon.request).toHaveBeenLastCalledWith({ type: "delete_project", project: project.id, expected_path: project.path, stop_sessions: false, trash_directory: true });
});

it("moves the agent's records to the Trash only when the checkbox is selected", async () => {
  const archived = { ...owner, status: "archived" as const };
  const { daemon } = mount({ kind: "delete-session", session: archived }, [archived]);
  expect(checkbox().checked).toBe(false);
  await submitDialog();
  expect(daemon.request).toHaveBeenLastCalledWith({ type: "delete_session", session: archived.id, trash_agent_records: false });
  act(() => checkbox().click());
  await submitDialog();
  expect(daemon.request).toHaveBeenLastCalledWith({ type: "delete_session", session: archived.id, trash_agent_records: true });
});

it("moves the agents' records to the Trash only when the checkbox of deleting archived sessions is selected", async () => {
  const { daemon } = mount({ kind: "delete-archived", workspace: workspace_, project }, [{ ...owner, status: "archived" }]);
  expect(checkbox().checked).toBe(false);
  await submitDialog();
  expect(daemon.request).toHaveBeenLastCalledWith({ type: "delete_archived_sessions", workspace: workspace_.id, project: project.id, trash_agent_records: false });
  act(() => checkbox().click());
  await submitDialog();
  expect(daemon.request).toHaveBeenLastCalledWith({ type: "delete_archived_sessions", workspace: workspace_.id, project: project.id, trash_agent_records: true });
});

/** The confirm button. */
const confirmButton = () => document.body.querySelector(`${partSelector.dialogFooter} button:last-child`);
/** The confirm button's text. */
const confirmText = () => confirmButton()?.textContent;

const archivedOwner = { ...owner, status: "archived" as const };
// Each confirmation with a Trash option: its sessions, its confirm label before and after the option
// is ticked, and the request it sends.
const TRASH_CONFIRMATIONS: Array<[string, DialogRequest, Session[], string, string, string]> = [
  ["deleting a session", { kind: "delete-session", session: archivedOwner }, [archivedOwner], "Delete", "Delete all", "delete_session"],
  ["deleting all archived sessions", { kind: "delete-archived", workspace: workspace_, project }, [archivedOwner], "Delete all", "Delete all", "delete_archived_sessions"],
  ["removing a project", { kind: "delete-project", project }, [], "Remove", "Remove", "delete_project"],
  ["removing a project that has running sessions", { kind: "delete-project", project }, [{ ...owner, status: "working" }], "End and remove", "End and remove", "delete_project"],
];

it.each(TRASH_CONFIRMATIONS)("gives confirming %s its label for a ticked Trash option, and keeps it while it runs", async (_, dialog, sessions, plain, ticked, sentType) => {
  const { daemon } = mount(dialog, sessions, [], {
    // Inspections settle; the deletion itself never does, so the dialog stays busy.
    request: async (body) => {
      if (body.type === "inspect_session_branches") return { type: "session_branches_inspected", id: null, items: [] };
      if (body.type === "inspect_session_records") return { type: "session_records_inspected", id: null, presence: "present" };
      if (body.type === "inspect_project_removal") return { type: "project_removal_inspected", id: null, items: [], processes: [] };
      if (body.type === "list_processes") return { type: "processes_listed", id: null, trees: [] };
      return new Promise(() => {});
    },
  });
  await act(async () => {});
  expect(confirmText()).toBe(plain);
  checkAll();
  await act(async () => {});
  expect(checkbox().checked).toBe(true);
  expect(confirmText()).toBe(ticked);
  await submitDialog();
  expect(sent(daemon, sentType)).toHaveLength(1);
  expect(confirmText()).toBe(ticked);
});

it.each<[string, DialogRequest, Session[], string, string]>([
  ["archiving a session", { kind: "archive-session", session: owner }, [owner], "Archive", "Archive and delete"],
  ["deleting a session", { kind: "delete-session", session: archivedOwner }, [archivedOwner], "Delete", "Delete all"],
  ["deleting all archived sessions", { kind: "delete-archived", workspace: workspace_, project }, [archivedOwner], "Delete all", "Delete all"],
])("labels confirming %s for a ticked force option, and back once it is unticked", async (_, dialog, sessions, plain, ticked) => {
  mount(dialog, sessions, [], {
    request: async (body) => body.type === "inspect_session_branches"
      ? { type: "session_branches_inspected", id: null, items: [UNCOMMITTED, UNMERGED] }
      : { type: "session_records_inspected", id: null, presence: "absent" },
  });
  await act(async () => {});
  expect(confirmText()).toBe(plain);
  checkAll();
  expect(checkbox().checked).toBe(true);
  expect(confirmText()).toBe(ticked);
  checkAll();
  expect(confirmText()).toBe(plain);
});

it.each([
  ["nothing left running", [], "To continue the conversation, reopen the session from the archive."],
  ["only a task that stands, which the archive stops too", [{ id: "srv", standing: true }], "Its background work stops."],
  ["a task someone waits on", [{ id: "wait" }], "Its background work stops."],
  ["a task that stands beside one someone waits on", [{ id: "srv", standing: true }, { id: "wait" }], "Its background work stops."],
])("tells what archiving does to a session with %s", (_, tasks, message) => {
  const idle = sessionOf("s-bg", workspace_.id, project.id, "Serving", "idle", { background_tasks: tasks });
  mount({ kind: "archive-session", session: idle }, [idle]);
  const text = document.querySelector("[role=alertdialog]")?.textContent ?? "";
  expect(text).toContain(message);
  expect(text.includes("Its background work stops.")).toBe(tasks.length > 0);
});

it("draws the confirm button of archiving in the danger colour only while a deletion option is ticked", async () => {
  mount({ kind: "archive-session", session: owner }, [owner], [], {
    request: async () => ({ type: "session_branches_inspected", id: null, items: [UNCOMMITTED, UNMERGED] }),
  });
  await act(async () => {});
  const danger = () => confirmButton()!.className.includes("danger");
  expect(danger()).toBe(false);
  checkAll();
  expect(danger()).toBe(true);
  checkAll();
  expect(danger()).toBe(false);
});

it("labels archiving for deletion when only locked worktrees are ticked", async () => {
  mount({ kind: "archive-session", session: owner }, [owner], [], {
    request: async () => ({ type: "session_branches_inspected", id: null, items: [LOCKED] }),
  });
  await act(async () => {});
  checkAll();
  expect(confirmText()).toBe("Archive and delete");
});

const hub = sessionOf("s-hub", workspace_.id, undefined, "Hub", "idle", { kind: "hub" });
const coordinator = sessionOf("s-coordinator", workspace_.id, project.id, "Coordinator", "idle", { bound_to: hub.id });
const bound = sessionOf("s-bound", workspace_.id, project.id, "Bound", "idle", { bound_to: coordinator.id });
const unrelated = sessionOf("s-unrelated", workspace_.id, project.id, "Unrelated", "idle");
const excluded = [
  { ...owner, id: "already", account_id: account.id, bound_to: hub.id },
  { ...owner, id: "archived", status: "archived" as const, bound_to: hub.id },
  { ...owner, id: "other-agent", agent: "codex" as const, bound_to: hub.id },
  { ...owner, id: "other-workspace", workspace_id: "c-other" },
];

function chooseScope(label: RegExp): void {
  act(() => [...document.body.querySelectorAll<HTMLInputElement>('input[type="radio"]')].find((radio) => label.test(radio.closest("label")?.textContent ?? ""))!.click());
}

it("switches only the selected session, and closes at once, unless another scope is chosen", async () => {
  const selected = { ...owner, id: "s-sel", account_id: account.id };
  const onClose = vi.fn();
  const onSwitchAccounts = vi.fn();
  mount({ kind: "switch-account", session: selected, account: null, accountName: "Default" }, [selected, { ...selected, id: "s-other" }], [account], { onClose, onSwitchAccounts });
  const radios = [...document.body.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
  expect(radios.map((radio) => radio.checked)).toEqual([true, false]);
  expect(document.body.querySelector('[role="progressbar"]')).toBeNull();
  await submitDialog();
  expect(onSwitchAccounts).toHaveBeenCalledExactlyOnceWith([selected.id], null, "Default");
  expect(onClose).toHaveBeenCalledOnce();
});

it("switches the session with every session bound under it, however deep, and not the ones that cannot switch", async () => {
  const onClose = vi.fn();
  const onSwitchAccounts = vi.fn();
  const archivedCoordinator = { ...coordinator, id: "s-archived-coordinator", status: "archived" as const, bound_to: hub.id };
  const underArchived = { ...bound, id: "s-under-archived", bound_to: archivedCoordinator.id };
  mount({ kind: "switch-account", session: hub, account: account.id, accountName: account.name }, [hub, coordinator, bound, archivedCoordinator, underArchived, unrelated, ...excluded], [account], { onClose, onSwitchAccounts });
  expect(document.body.textContent).toContain("4 sessions can switch");
  await submitDialog();
  expect(onSwitchAccounts).toHaveBeenCalledOnce();
  const [ids, target] = onSwitchAccounts.mock.calls[0] as [string[], string, string];
  expect([...ids].sort()).toEqual([bound.id, hub.id, coordinator.id, underArchived.id].sort());
  expect(target).toBe(account.id);
  expect(onClose).toHaveBeenCalledOnce();
});

it("switches every eligible session of the agent in the workspace when that scope is chosen", async () => {
  const onSwitchAccounts = vi.fn();
  mount({ kind: "switch-account", session: coordinator, account: account.id, accountName: account.name }, [hub, coordinator, bound, unrelated, ...excluded], [account], { onSwitchAccounts });
  expect(document.body.textContent).toContain("2 sessions can switch");
  chooseScope(/Every session in this workspace/);
  await submitDialog();
  const [ids] = onSwitchAccounts.mock.calls[0] as [string[]];
  expect([...ids].sort()).toEqual([bound.id, hub.id, coordinator.id, unrelated.id].sort());
});

it.each(["claude", "codex", "grok"] as const)("deletes an unused %s session and its records without inspection or confirmation", async (agent) => {
  const unused = { ...owner, agent, has_conversation: false, agent_session_id: agent === "codex" ? null : owner.agent_session_id };
  const onClose = vi.fn();
  const { daemon } = mount({ kind: "delete-session", session: unused }, [unused], [], {
    onClose,
    strict: true,
    request: async () => ({ type: "ack", id: null }),
  });
  expect(document.querySelector("[role=alertdialog]")).toBeNull();
  await act(async () => {});
  expect(daemon.request).toHaveBeenCalledExactlyOnceWith({ type: "delete_session", session: unused.id, only_if_unused: true });
  expect(onClose).toHaveBeenCalledOnce();
  expect(document.querySelector("[role=alertdialog]")).toBeNull();
});

it.each(["cancel", "confirm", "drain then confirm"])("asks before deleting an unused session with queued messages: %s", async (action) => {
  const unused = { ...owner, has_conversation: false };
  const onClose = vi.fn();
  const queue = [queuedMessage({ id: "m1", text: "Review" })];
  const { daemon } = mount({ kind: "delete-session", session: unused }, [unused], [], {
    onClose, strict: true, messageQueues: new Map([[unused.id, queue]]),
  });
  const dialog = document.querySelector("[role=alertdialog]")!;
  expect(dialog.textContent).toContain("1 queued message will be discarded without being sent.");
  expect(dialog.querySelector("h3")?.textContent).toBe("Queued messages");
  expect([...dialog.querySelectorAll("li")].map((item) => item.textContent)).toEqual(["Review"]);
  if (action === "drain then confirm") {
    await act(async () => daemon.store.setState({ messageQueues: new Map() }));
    expect(dialog.isConnected).toBe(true);
    expect(dialog.querySelector("h3")).toBeNull();
    expect(dialog.querySelector("li")).toBeNull();
    expect(dialog.textContent).not.toContain("queued message");
  }
  expect(daemon.request).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
  if (action === "cancel") {
    await act(async () => dialog.querySelector<HTMLButtonElement>(`${partSelector.dialogFooter} button:first-child`)!.click());
    expect(daemon.request).not.toHaveBeenCalled();
    expect(daemon.store.getState().messageQueues?.get(unused.id)).toEqual(queue);
  } else {
    await submitDialog();
    expect(daemon.request).toHaveBeenCalledExactlyOnceWith({ type: "delete_session", session: unused.id, only_if_unused: true });
  }
  expect(onClose).toHaveBeenCalledOnce();
});

it("closes the queued unused-session confirmation when the first prompt reaches the agent", async () => {
  const unused = { ...owner, has_conversation: false };
  const onClose = vi.fn();
  const { daemon } = mount({ kind: "delete-session", session: unused }, [unused], [], {
    onClose, messageQueues: new Map([[unused.id, [queuedMessage({ id: "m1", text: "Review" })]]]),
  });
  const dialog = document.querySelector("[role=alertdialog]")!;
  expect(dialog.textContent).toContain("1 queued message will be discarded without being sent.");
  expect(dialog.querySelector('input[type="checkbox"]')).toBeNull();
  expect(onClose).not.toHaveBeenCalled();
  await act(async () => daemon.store.setState({
    sessions: new Map([[unused.id, { ...unused, has_conversation: true }]]),
    messageQueues: new Map(),
  }));
  expect(onClose).toHaveBeenCalledOnce();
  expect(document.querySelector("[role=alertdialog]")).toBeNull();
  expect(daemon.request).not.toHaveBeenCalled();
});

it("also deletes an archived unused session without confirmation", async () => {
  const unused = { ...owner, status: "archived" as const, has_conversation: false };
  const onClose = vi.fn();
  const { daemon } = mount({ kind: "delete-session", session: unused }, [unused], [], {
    onClose, request: async () => ({ type: "ack", id: null }),
  });
  await act(async () => {});
  expect(daemon.request).toHaveBeenCalledExactlyOnceWith({ type: "delete_session", session: unused.id, only_if_unused: true });
  expect(onClose).toHaveBeenCalledOnce();
  expect(document.querySelector("[role=alertdialog]")).toBeNull();
});

it("keeps the confirmation for a used archived session but hides cleanup when no files exist", async () => {
  const archived = { ...owner, status: "archived" as const };
  mount({ kind: "delete-session", session: archived }, [archived], [], {
    request: async () => ({ type: "session_records_inspected", id: null, presence: "absent" }),
  });
  await act(async () => {});
  expect(document.querySelector("[role=alertdialog]")).not.toBeNull();
  expect(document.querySelector("[role=alertdialog] input[type=checkbox]")).toBeNull();
});

it("reports a refused unused deletion without offering an unguarded confirmation", async () => {
  const unused = { ...owner, has_conversation: false };
  const onClose = vi.fn();
  const { daemon } = mount({ kind: "delete-session", session: unused }, [unused], [], {
    onClose,
    request: async () => { throw new Error("Session is now in use"); },
  });
  await act(async () => {});
  expect(document.querySelector("[role=alertdialog]")).toBeNull();
  expect(daemon.request).toHaveBeenCalledTimes(1);
  // The alert names the session it could not delete.
  expect(errorAlerts.getSnapshot()).toEqual([expect.objectContaining({ session: unused.id })]);
  expect(onClose).toHaveBeenCalledOnce();
});

it("checks the native records of archived children as well as their owner", async () => {
  const archived = { ...owner, status: "archived" as const };
  const child = sessionOf("s-child", workspace_.id, project.id, "Child", "archived", { bound_to: owner.id });
  const { daemon } = mount({ kind: "delete-session", session: archived }, [archived, child], [], {
    request: async () => ({ type: "session_records_inspected", id: null, presence: "present" }),
  });
  await act(async () => {});
  expect(daemon.request).toHaveBeenCalledWith({ type: "inspect_session_records", sessions: [child.id, owner.id].sort() });
  expect(document.querySelector("[role=alertdialog] input[type=checkbox]")).not.toBeNull();
});


it("keeps the bulk deletion confirmation but removes cleanup for a file-free scope", async () => {
  const archived = { ...owner, status: "archived" as const };
  const { daemon } = mount({ kind: "delete-archived", workspace: workspace_, project }, [archived], [], {
    request: async () => ({ type: "session_records_inspected", id: null, presence: "absent" }),
  });
  await act(async () => {});
  expect(daemon.request).toHaveBeenCalledWith({ type: "inspect_session_records", sessions: [archived.id] });
  expect(document.querySelector("[role=alertdialog]")).not.toBeNull();
  expect(document.querySelector("[role=alertdialog] input[type=checkbox]")).toBeNull();
});

it("retains confirmation and cleanup when inspecting records fails", async () => {
  const archived = { ...owner, status: "archived" as const };
  const { daemon } = mount({ kind: "delete-session", session: archived }, [archived], [], {
    request: async () => { throw new Error("Connection lost"); },
  });
  await act(async () => {});
  expect(document.querySelector("[role=alertdialog]")).not.toBeNull();
  expect(document.querySelector("[role=alertdialog] input[type=checkbox]")).not.toBeNull();
  expect(sent(daemon, "inspect_session_records")).toHaveLength(1);
});


it.each(["single", "bulk"] as const)("keeps keyboard focus in the %s confirmation when cleanup disappears", async (kind) => {
  const archived = { ...owner, status: "archived" as const };
  let resolve!: (value: { type: "session_records_inspected"; id: null; presence: "absent" }) => void;
  const waiting = new Promise<{ type: "session_records_inspected"; id: null; presence: "absent" }>((done) => { resolve = done; });
  mount(kind === "single"
    ? { kind: "delete-session", session: archived }
    : { kind: "delete-archived", workspace: workspace_, project }, [archived], [], {
    request: () => waiting,
  });
  const option = checkbox();
  act(() => option.focus());
  expect(document.activeElement).toBe(option);
  await act(async () => { resolve({ type: "session_records_inspected", id: null, presence: "absent" }); });
  expect(document.querySelector("[role=alertdialog] input[type=checkbox]")).toBeNull();
  expect(document.activeElement).toBe(document.querySelector("[role=alertdialog]"));
});

it("does not close a used session's confirmation when an earlier direct deletion finishes", async () => {
  const unused = { ...owner, has_conversation: false };
  const waiting = deferred();
  const onClose = vi.fn();
  const { daemon } = mount({ kind: "delete-session", session: unused }, [unused], [], {
    onClose,
    request: async (body) => {
      if (body.type === "delete_session") { await waiting.promise; return { type: "ack", id: null }; }
      return { type: "session_records_inspected", id: null, presence: "absent" };
    },
  });
  act(() => daemon.store.setState({ sessions: new Map([[owner.id, owner]]) }));
  await act(async () => waiting.resolve());
  expect(document.querySelector("[role=alertdialog]")).not.toBeNull();
  expect(sent(daemon, "delete_session")).toHaveLength(1);
  expect(sent(daemon, "inspect_session_records")).toHaveLength(1);
  expect(onClose).not.toHaveBeenCalled();
});

const UNCOMMITTED: SessionBranchItem = {
  kind: "worktree", repository: "/r/.git", branch: "feature", path: "/r-feature", project: project.id,
  session: owner.id, state: "uncommitted_changes", uncommitted: true, detail: null,
};
const UNMERGED: SessionBranchItem = { ...UNCOMMITTED, kind: "branch", path: null, state: "unmerged", uncommitted: false, tip: "0123abcd" };
const KEPT: SessionBranchItem = { ...UNMERGED, branch: "main", state: "checked_out" };
const LOCKED: SessionBranchItem = { ...UNCOMMITTED, branch: "pinned", path: "/r-pinned", state: "locked", uncommitted: false };
const PINNED: SessionBranchItem = { ...UNMERGED, branch: "pinned", state: "removable" };

/** `item` as a request names it back. */
function targetOf({ kind, repository, branch, path, state, uncommitted, tip }: SessionBranchItem) {
  return { kind, repository, branch, path, state, uncommitted, tip: tip ?? null };
}

/** A row's text as assistive technology reads it: what is hidden from it left out. */
function announced(row: Element): string {
  const copy = row.cloneNode(true) as Element;
  copy.querySelectorAll("[aria-hidden=true]").forEach((hidden) => hidden.remove());
  // Screen readers skip the bidi isolates around substituted values.
  return (copy.textContent ?? "").replace(/[\u2066-\u2069]/g, "");
}
const listed = () => [...document.querySelectorAll("[role=alertdialog] li")].map(announced);
const boxes = () => [...document.querySelectorAll<HTMLInputElement>('[role=alertdialog] input[type="checkbox"]')];

// Each confirmation that removes the bound branches of its sessions, with the request it sends.
const BRANCH_CONFIRMATIONS: Array<[string, DialogRequest, Record<string, unknown>]> = [
  ["archiving a session", { kind: "archive-session", session: owner }, { type: "archive_session", session: owner.id }],
  ["deleting an archived session", { kind: "delete-session", session: { ...owner, status: "archived" } },
    { type: "delete_session", session: owner.id, trash_agent_records: false }],
  ["deleting all archived sessions", { kind: "delete-archived", workspace: workspace_, project },
    { type: "delete_archived_sessions", workspace: workspace_.id, project: project.id, trash_agent_records: false }],
];

it.each(BRANCH_CONFIRMATIONS)("lists what git refuses to remove when %s and forces it only once the checkbox is selected", async (_, dialog, body) => {
  const archived = { ...owner, status: "archived" as const };
  const { daemon } = mount(dialog, [dialog.kind === "archive-session" ? owner : archived], [], {
    request: async (sentBody) => sentBody.type === "inspect_session_branches"
      ? { type: "session_branches_inspected", id: null, items: [UNCOMMITTED, UNMERGED, KEPT] }
      : { type: "session_records_inspected", id: null, presence: "absent" },
  });
  await act(async () => {});
  // Only an archive asks for the processes it would stop.
  expect(sent(daemon, "inspect_session_branches")).toEqual([{ type: "inspect_session_branches", sessions: [owner.id], ...(dialog.kind === "archive-session" ? { processes: true } : {}) }]);
  expect(listed()).toEqual(["/r-feature on branch feature", "feature"]);
  const text = document.querySelector("[role=alertdialog]")?.textContent;
  expect(text).toContain("This worktree has uncommitted changes:");
  expect(text).toContain("This branch is not merged:");
  expect(checkbox().checked).toBe(false);
  await submitDialog();
  expect(vi.mocked(daemon.request)).toHaveBeenLastCalledWith({ ...body, keep: [targetOf(UNCOMMITTED), targetOf(UNMERGED)] });
  checkAll();
  await submitDialog();
  expect(vi.mocked(daemon.request)).toHaveBeenLastCalledWith({ ...body, force_remove: [targetOf(UNCOMMITTED), targetOf(UNMERGED)] });
});

const TREE = {
  id: "4242:1", session_id: owner.id, command: "npm run dev", cwd: "/r-feature", cwd_missing: false, kept: false, keepable: true,
  started_at: 1_000, process_count: 1, memory_bytes: 1_000_000, ports: [],
};

it("lists the processes an archive stops, stops those ticked by default and keeps only unchecked ones running, and does not ask again for an inspection in hand", async () => {
  const { daemon } = mount({ kind: "archive-session", session: owner, inspection: { sessions: [owner.id], items: [], processes: [TREE, { ...TREE, id: "4300:2", command: "tail -f log" }] } }, [owner]);
  await act(async () => {});
  expect(sent(daemon, "inspect_session_branches")).toEqual([]);
  expect(document.querySelector("[role=alertdialog]")?.textContent).toContain("2 processes will be stopped.");
  expect(boxes().map((box) => box.checked)).toEqual([true, true]);
  await submitDialog();
  expect(vi.mocked(daemon.request)).toHaveBeenLastCalledWith({ type: "archive_session", session: owner.id });
  act(() => boxes()[1].click());
  await submitDialog();
  expect(vi.mocked(daemon.request)).toHaveBeenLastCalledWith({ type: "archive_session", session: owner.id, keep_process_ids: ["4300:2"] });
  act(() => boxes()[0].click());
  expect(document.querySelector("[role=alertdialog]")?.textContent).not.toContain("selected process");
  await submitDialog();
  expect(vi.mocked(daemon.request)).toHaveBeenLastCalledWith({ type: "archive_session", session: owner.id, keep_process_ids: [TREE.id, "4300:2"] });
  act(() => boxes()[1].click());
  await submitDialog();
  expect(vi.mocked(daemon.request)).toHaveBeenLastCalledWith({ type: "archive_session", session: owner.id, keep_process_ids: [TREE.id] });
});

it("heads each topic of an archive as a labelled group, with a divider only between the groups shown and a group's consequences inside it", async () => {
  const child = sessionOf("s-child", workspace_.id, project.id, "Child", "idle", { bound_to: owner.id });
  mount({ kind: "archive-session", session: owner, inspection: { sessions: [owner.id, child.id], items: [UNMERGED], processes: [TREE] } }, [owner, child]);
  await act(async () => {});
  act(() => boxes()[0].click());
  const dialog = document.querySelector("[role=alertdialog]")!;
  const groups = [...dialog.querySelectorAll("[role=group]")].filter((group) => group.querySelector(":scope > h3"));
  expect(groups.map((group) => group.querySelector("h3")?.textContent)).toEqual(["Archived with it (1)", format("en", "dialog.archiveSession.branchesHeading"), "Background processes"]);
  expect(dialog.querySelectorAll(".hairline-t")).toHaveLength(2);
  expect(groups[1].textContent).toContain("Also permanently deletes");
  expect(groups[2].textContent).toContain("1 process will be stopped.");
});

it("lists a hub session's trees as rows that are always stopped, with no checkbox, and counts them with the ticked ones", async () => {
  const hubSession = sessionOf("s-workspace", workspace_.id, undefined, "Main", "idle");
  const workspaceTree = { ...TREE, id: "4400:3", session_id: hubSession.id, command: "node workspace.js" };
  const bound = { ...owner, bound_to: hubSession.id };
  const { daemon } = mount({ kind: "archive-session", session: hubSession, inspection: { sessions: [hubSession.id, bound.id], items: [], processes: [workspaceTree, TREE] } }, [hubSession, bound]);
  await act(async () => {});
  const dialog = document.querySelector("[role=alertdialog]")!;
  expect(boxes()).toHaveLength(1);
  expect(dialog.textContent).toContain(format("en", "dialog.archiveSession.processesHubLead"));
  expect(dialog.textContent).toContain("node workspace.js");
  expect(dialog.textContent).toContain("2 processes will be stopped.");
  act(() => boxes()[0].click());
  expect(dialog.textContent).toContain("1 process will be stopped.");
  expect(dialog.textContent).toContain("The process you keep stays running.");
  await submitDialog();
  expect(vi.mocked(daemon.request)).toHaveBeenLastCalledWith({ type: "archive_session", session: hubSession.id, keep_process_ids: [TREE.id] });
});

it("offers no checkbox at all when every process of an archive is a hub session's", async () => {
  const hubSession = sessionOf("s-workspace", workspace_.id, undefined, "Main", "idle");
  mount({ kind: "archive-session", session: hubSession, inspection: { sessions: [hubSession.id], items: [], processes: [{ ...TREE, session_id: hubSession.id }] } }, [hubSession]);
  await act(async () => {});
  expect(boxes()).toHaveLength(0);
  const dialog = document.querySelector("[role=alertdialog]")!;
  expect(dialog.textContent).not.toContain("Uncheck any");
  expect(dialog.textContent).toContain("1 process will be stopped.");
});

it("lists a tree that cannot be kept as a checked, unavailable checkbox with the reason as its description, and never sends it to be kept", async () => {
  const unkeepable = { ...TREE, id: "4500:4", command: "node shared.js", keepable: false, unkeepable_reason: "agent_console" as const };
  const reason = "This process shares the agent's own conversation view, which closes when the session ends, so it cannot be kept.";
  const { daemon } = mount({ kind: "archive-session", session: owner, inspection: { sessions: [owner.id], items: [], processes: [unkeepable, TREE] } }, [owner]);
  await act(async () => {});
  const dialog = document.querySelector("[role=alertdialog]")!;
  expect(boxes()).toHaveLength(2);
  const [kept, fixed] = boxes();
  expect(dialog.textContent).toContain("node shared.js");
  expect(fixed.checked).toBe(true);
  expect(fixed.getAttribute("aria-disabled")).toBe("true");
  expect(fixed.disabled).toBe(false);
  expect(document.getElementById(fixed.getAttribute("aria-describedby")!)?.textContent).toBe(reason);
  expect(kept.hasAttribute("aria-disabled")).toBe(false);
  // The reason is not written under the command.
  expect([...dialog.querySelectorAll("p")].some((p) => p.textContent === reason)).toBe(false);
  expect(dialog.textContent).toContain("2 processes will be stopped.");
  act(() => fixed.click());
  expect(fixed.checked).toBe(true);
  expect(dialog.textContent).toContain("2 processes will be stopped.");
  act(() => kept.click());
  expect(dialog.textContent).toContain("1 process will be stopped.");
  await submitDialog();
  expect(vi.mocked(daemon.request)).toHaveBeenLastCalledWith({ type: "archive_session", session: owner.id, keep_process_ids: [TREE.id] });
});

it("shows no section, and no divider, for an archive with nothing to list", async () => {
  mount({ kind: "archive-session", session: owner, inspection: { sessions: [owner.id], items: [], processes: [TREE] } }, [owner]);
  await act(async () => {});
  const dialog = document.querySelector("[role=alertdialog]")!;
  expect([...dialog.querySelectorAll("h3")].map((h) => h.textContent)).toEqual(["Background processes"]);
  expect(dialog.querySelector(".hairline-t")).toBeNull();
});

it("preserves process choices through another inspection and selects newly found trees for stopping", async () => {
  const late = sessionOf("s-late", workspace_.id, project.id, "Late", "idle", { bound_to: owner.id });
  const answer = deferred();
  const { daemon } = mount({ kind: "archive-session", session: owner, inspection: { sessions: [owner.id], items: [], processes: [TREE] } }, [owner], [], {
    request: async (body) => {
      if (body.type !== "inspect_session_branches") return { type: "ack", id: null };
      await answer.promise;
      return { type: "session_branches_inspected", id: null, items: [], processes: [TREE, { ...TREE, id: "4300:2", command: "tail -f log" }] };
    },
  });
  await act(async () => {});
  act(() => boxes()[0].click());
  act(() => daemon.store.setState({ sessions: new Map([[owner.id, owner], [late.id, late]]) }));
  expect(boxes()[0].checked).toBe(false);
  await act(async () => answer.resolve());
  expect(boxes().map((box) => box.checked)).toEqual([false, true]);
  await submitDialog();
  expect(vi.mocked(daemon.request)).toHaveBeenLastCalledWith({ type: "archive_session", session: owner.id, keep_process_ids: [TREE.id] });
});

it.each(["rejection", "empty success"] as const)("preserves only in-scope keep choices after a reinspection %s, while a successful empty result clears them", async (outcome) => {
  const child = sessionOf("s-child", workspace_.id, project.id, "Child", "idle", { bound_to: owner.id });
  const childTree = { ...TREE, id: "4300:2", session_id: child.id, command: "node child.js" };
  const joined = sessionOf("s-joined", workspace_.id, project.id, "Joined", "idle", { bound_to: owner.id });
  const answer = deferred();
  const { daemon } = mount({ kind: "archive-session", session: owner, inspection: { sessions: [owner.id, child.id], items: [UNMERGED], processes: [TREE, childTree] } }, [owner, child], [], {
    request: async (body) => {
      if (body.type !== "inspect_session_branches") return { type: "ack", id: null };
      await answer.promise;
      if (outcome === "rejection") throw new Error("Inspection unavailable");
      return { type: "session_branches_inspected", id: null, items: [], processes: [] };
    },
  });
  await act(async () => {});
  act(() => boxes().forEach((box) => box.click()));
  expect(boxes().map((box) => box.checked)).toEqual([true, false, false]);
  act(() => daemon.store.setState({ sessions: new Map([[owner.id, owner], [joined.id, joined]]) }));
  await act(async () => answer.resolve());
  expect(sent(daemon, "inspect_session_branches")).toEqual([{ type: "inspect_session_branches", sessions: [joined.id, owner.id].sort(), processes: true }]);
  const dialog = document.querySelector("[role=alertdialog]")!;
  expect(dialog.querySelector('[data-pending="true"]')).toBeNull();
  expect(dialog.textContent).not.toContain("node child.js");
  expect(boxes().map((box) => box.checked)).toEqual(outcome === "empty success" ? [] : [false]);
  await submitDialog();
  expect(vi.mocked(daemon.request)).toHaveBeenLastCalledWith({
    type: "archive_session", session: owner.id,
    ...(outcome === "empty success" ? {} : { keep_process_ids: [TREE.id] }),
  });
});

it("states the consequences in the order of the controls, the branch cleanup first and the processes after", async () => {
  mount({ kind: "archive-session", session: owner, inspection: { sessions: [owner.id], items: [UNCOMMITTED, UNMERGED], processes: [TREE, { ...TREE, id: "4300:2", command: "tail -f log" }] } }, [owner]);
  await act(async () => {});
  expect(boxes()).toHaveLength(3);
  act(() => boxes()[0].click());
  act(() => boxes()[2].click());
  const text = document.querySelector("[role=alertdialog]")!.textContent!;
  const forced = text.indexOf("permanently deletes");
  const stopped = text.indexOf("1 process will be stopped.");
  const kept = text.indexOf("The process you keep stays running");
  expect(forced).toBeGreaterThan(-1);
  expect(stopped).toBeGreaterThan(forced);
  expect(kept).toBeGreaterThan(stopped);
});

it("keeps a process's working directory and facts, not its command, in a Details disclosure under its checkbox, collapsed until opened", async () => {
  const command = "node server.js ".concat("--flag=value ".repeat(20)).trim();
  mount({ kind: "archive-session", session: owner, inspection: { sessions: [owner.id], items: [], processes: [{ ...TREE, command }] } }, [owner]);
  await act(async () => {});
  const dialog = document.querySelector("[role=alertdialog]")!;
  const toggle = dialog.querySelector<HTMLButtonElement>("button[aria-expanded]")!;
  expect(toggle.textContent).toBe("Details");
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(toggle.getAttribute("aria-describedby")).toBeTruthy();
  expect(document.getElementById(toggle.getAttribute("aria-describedby")!)?.contains(boxes()[0])).toBe(true);
  // No custom tooltip or description for assistive technology stands in for it.
  expect(boxes()[0].getAttribute("aria-describedby")).toBeNull();
  act(() => toggle.click());
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  const text = dialog.textContent!.replace(/[\u2066-\u2069]/g, "");
  expect(text).toContain(command);
  const details = document.getElementById(toggle.getAttribute("aria-controls")!)!.textContent!.replace(/[\u2066-\u2069]/g, "");
  expect(details).toContain("/r-feature");
  expect(details).toContain("1 MB of memory");
  expect(details).not.toContain(command);
});

it("offers no choice of processes when the archive finds none", async () => {
  const { daemon } = mount({ kind: "archive-session", session: owner }, [owner], [], {
    request: async () => ({ type: "session_branches_inspected", id: null, items: [] }),
  });
  await act(async () => {});
  expect(document.querySelector("[role=alertdialog] input[type=checkbox]")).toBeNull();
  await submitDialog();
  expect(vi.mocked(daemon.request)).toHaveBeenLastCalledWith({ type: "archive_session", session: owner.id });
});

it("offers nothing to force when everything bound can go or has to stay", async () => {
  mount({ kind: "archive-session", session: owner }, [owner], [], {
    request: async () => ({ type: "session_branches_inspected", id: null, items: [{ ...UNMERGED, state: "removable" }, KEPT] }),
  });
  await act(async () => {});
  expect(document.querySelector("[role=alertdialog] input[type=checkbox]")).toBeNull();
});

it("lists locked worktrees apart, with their changes, under a checkbox of their own that forces them alone", async () => {
  const { daemon } = mount({ kind: "archive-session", session: owner }, [owner], [], {
    request: async () => ({ type: "session_branches_inspected", id: null, items: [UNMERGED, { ...LOCKED, uncommitted: true }] }),
  });
  await act(async () => {});
  expect(boxes()).toHaveLength(2);
  expect(listed()).toContain("/r-pinned on branch pinned, uncommitted changes");
  act(() => boxes()[1].click());
  await submitDialog();
  expect(vi.mocked(daemon.request)).toHaveBeenLastCalledWith({
    type: "archive_session", session: owner.id,
    force_remove: [targetOf({ ...LOCKED, uncommitted: true })], keep: [targetOf(UNMERGED)],
  });
});

it("unchecks a choice once the list it was made over changes, and keeps the list up while asking again", async () => {
  const late = sessionOf("s-late", workspace_.id, project.id, "Late", "idle", { bound_to: owner.id });
  const second = deferred();
  const { daemon } = mount({ kind: "archive-session", session: { ...owner, status: "working" } }, [owner], [], {
    request: async (body) => {
      if (body.type !== "inspect_session_branches") return { type: "ack", id: null };
      if (body.sessions.length === 1) return { type: "session_branches_inspected", id: null, items: [UNMERGED] };
      await second.promise;
      return { type: "session_branches_inspected", id: null, items: [UNMERGED, { ...UNMERGED, branch: "late" }] };
    },
  });
  await act(async () => {});
  checkAll();
  act(() => daemon.store.setState({ sessions: new Map([[owner.id, owner], [late.id, late]]) }));
  // The newer question is on its way: the list stands, and Confirm waits.
  expect(listed()).toContain("feature");
  expect(checkbox().checked).toBe(true);
  await act(async () => document.body.querySelector("[role=alertdialog] form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  expect(sent(daemon, "archive_session")).toEqual([]);
  await act(async () => second.resolve());
  expect(listed()).toContain("late");
  expect(checkbox().checked).toBe(false);
});

it("drops an answer that arrives after a newer question", async () => {
  const late = sessionOf("s-late", workspace_.id, project.id, "Late", "idle", { bound_to: owner.id });
  const first = deferred();
  const { daemon } = mount({ kind: "archive-session", session: { ...owner, status: "working" } }, [owner], [], {
    request: async (body) => {
      if (body.type !== "inspect_session_branches") return { type: "ack", id: null };
      if (body.sessions.length === 1) {
        await first.promise;
        return { type: "session_branches_inspected", id: null, items: [{ ...UNMERGED, branch: "stale" }] };
      }
      return { type: "session_branches_inspected", id: null, items: [UNMERGED] };
    },
  });
  act(() => daemon.store.setState({ sessions: new Map([[owner.id, owner], [late.id, late]]) }));
  await act(async () => {});
  await act(async () => first.resolve());
  expect(listed()).toContain("feature");
  expect(listed()).not.toContain("stale");
});

it("lists what goes along with a project's folder, asked afresh each time moving it to the Trash is chosen", async () => {
  const { daemon } = mount({ kind: "delete-project", project }, [], [], {
    request: async () => ({ type: "project_removal_inspected", id: null, items: [UNCOMMITTED, UNMERGED], processes: [] }),
  });
  await act(async () => {});
  expect(sent(daemon, "inspect_project_removal")).toEqual([]);
  checkAll();
  await act(async () => {});
  expect(listed()).toEqual(["/r-feature on branch feature", "feature"]);
  const text = document.querySelector("[role=alertdialog]")?.textContent;
  expect(text).toContain("Moved to the Trash with the folder:");
  expect(text).toContain("Deleted permanently:");
  checkAll();
  expect(listed()).toEqual([]);
  checkAll();
  await act(async () => {});
  expect(sent(daemon, "inspect_project_removal")).toHaveLength(2);
});

/** The confirmation's section headed "Project processes", if shown. */
const projectProcessesGroup = () => [...document.querySelectorAll("[role=alertdialog] [role=group]")].find((candidate) => candidate.querySelector(":scope > h3")?.textContent === "Project processes") ?? null;

it("lists the project processes a removal stops from the project's process list as rows under their own heading, and shows no section when there are none", async () => {
  const kept = { ...TREE, session_id: undefined, kept: true };
  const { daemon } = mount({ kind: "delete-project", project }, [], [], {
    request: async (body) => body.type === "list_processes" ? { type: "processes_listed", id: null, trees: [kept, { ...TREE, id: "4300:2", session_id: undefined }, TREE] } : { type: "ack", id: null },
  });
  await act(async () => {});
  expect(sent(daemon, "list_processes")).toEqual([{ type: "list_processes", project_id: project.id }]);
  expect(sent(daemon, "inspect_project_removal")).toEqual([]);
  const group = [...document.querySelectorAll("[role=group]")].find((candidate) => candidate.querySelector(":scope > h3")?.textContent === "Project processes")!;
  expect(group.querySelectorAll("button[aria-expanded]")).toHaveLength(2);
  expect(group.textContent).toContain("2 processes will be stopped.");
  expect(group.querySelector("input[type=checkbox]")).toBeNull();
});

it("lists the project processes a workspace's deletion stops, one request per project of the workspace, and none of another workspace's", async () => {
  const second = projectOf("p-2", workspace_.id, "Docs");
  const elsewhere = projectOf("p-3", "c-2", "Other");
  const stray = { ...TREE, id: "4300:2", session_id: undefined };
  const { daemon } = mount({ kind: "delete-workspace", workspace: workspace_ }, [], [], {
    projects: [project, second, elsewhere],
    request: async (body) => body.type === "list_processes" ? { type: "processes_listed", id: null, trees: "project_id" in body && body.project_id === second.id ? [{ ...stray, id: "4300:9" }, stray] : [stray, TREE] } : { type: "ack", id: null },
  });
  await act(async () => {});
  expect((sent(daemon, "list_processes") as { project_id: string }[]).map((body) => body.project_id).sort()).toEqual(["p-1", "p-2"]);
  const dialog = document.querySelector("[role=alertdialog]")!;
  const group = [...dialog.querySelectorAll("[role=group]")].find((candidate) => candidate.querySelector(":scope > h3")?.textContent === "Project processes")!;
  expect(group.querySelectorAll("button[aria-expanded]")).toHaveLength(3);
  expect(group.textContent).toContain("3 processes will be stopped.");
  expect(dialog.querySelectorAll(".hairline-t")).toHaveLength(0);
});

it("shows no project processes section in a workspace's deletion when none of its projects has any", async () => {
  mount({ kind: "delete-workspace", workspace: workspace_ }, [], [], {
    projects: [project, projectOf("p-2", workspace_.id, "Docs")],
    request: async (body) => body.type === "list_processes" ? { type: "processes_listed", id: null, trees: [TREE] } : { type: "ack", id: null },
  });
  await act(async () => {});
  expect(document.querySelector("[role=alertdialog] [role=group]")).toBeNull();
});

it("says in a workspace's deletion that a project's processes could not be listed, and still lists those of the others", async () => {
  const stray = { ...TREE, id: "4300:2", session_id: undefined };
  mount({ kind: "delete-workspace", workspace: workspace_ }, [], [], {
    projects: [project, projectOf("p-2", workspace_.id, "Docs")],
    request: async (body) => {
      if (body.type !== "list_processes") return { type: "ack", id: null };
      if ("project_id" in body && body.project_id === "p-2") throw new Error("gone");
      return { type: "processes_listed", id: null, trees: [stray] };
    },
  });
  await act(async () => {});
  const group = projectProcessesGroup()!;
  expect(group.textContent).toContain(format("en", "dialog.projectProcesses.listPartlyFailedTitle"));
  expect(group.textContent).toContain(format("en", "dialog.projectProcesses.listFailed"));
  expect(group.textContent).not.toContain("will be stopped");
});

it("says in a project's removal that its project processes could not be listed, in place of the section reading as none", async () => {
  mount({ kind: "delete-project", project }, [], [], {
    request: async (body) => { if (body.type === "list_processes") throw new Error("gone"); return { type: "ack", id: null }; },
  });
  await act(async () => {});
  const group = projectProcessesGroup()!;
  expect(group.querySelector(`[role=alert], ${partSelector.alertTitle}`)).not.toBeNull();
  expect(group.textContent).toContain(format("en", "dialog.projectProcesses.listFailedTitle"));
  expect(group.textContent).not.toContain("will be stopped");
  expect(group.querySelector(".font-mono")).toBeNull();
});

it("announces the failed project process list once the dialog's focus has settled, not as it mounts", async () => {
  fakeTimers();
  mount({ kind: "delete-project", project }, [], [], {
    request: async (body) => { if (body.type === "list_processes") throw new Error("gone"); return { type: "ack", id: null }; },
  });
  await act(async () => {});
  const group = projectProcessesGroup()!;
  expect(group.querySelector("[role=alert]")).toBeNull();
  await act(async () => void vi.advanceTimersByTime(AFTER_FOCUS_MOVE_DELAY_MS));
  expect(group.querySelector("[role=alert]")?.textContent).toContain(format("en", "dialog.projectProcesses.listFailedTitle"));
  runOutTimers();
});

it.each<[string, DialogRequest]>([
  ["a project's removal", { kind: "delete-project", project }],
  ["a workspace's deletion", { kind: "delete-workspace", workspace: workspace_ }],
])("holds %s until its project processes have been listed", async (_name, request) => {
  const answer = deferred();
  const { daemon } = mount(request, [], [], {
    projects: [project],
    request: async (body) => {
      if (body.type !== "list_processes") return { type: "ack", id: null };
      await answer.promise;
      return { type: "processes_listed", id: null, trees: [{ ...TREE, session_id: undefined }] };
    },
  });
  await act(async () => document.body.querySelector("[role=alertdialog] form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  expect(sent(daemon, "delete_project")).toEqual([]);
  expect(sent(daemon, "delete_workspace")).toEqual([]);
  await act(async () => answer.resolve());
  expect(projectProcessesGroup()).not.toBeNull();
});

it("heads a project's removal by its running sessions, its folder and its project processes, a divider only between the sections shown", async () => {
  const running = { ...owner, status: "working" as const };
  mount({ kind: "delete-project", project }, [running], [], {
    request: async (body) => body.type === "list_processes" ? { type: "processes_listed", id: null, trees: [{ ...TREE, session_id: undefined }] } : { type: "ack", id: null },
  });
  await act(async () => {});
  const dialog = document.querySelector("[role=alertdialog]")!;
  const headings = () => [...dialog.querySelectorAll("[role=group] > h3")].map((h) => h.textContent);
  expect(headings()).toEqual(["Sessions that will be ended (1)", "Project folder", "Project processes"]);
  expect(dialog.querySelectorAll(".hairline-t")).toHaveLength(2);
  expect(dialog.textContent).not.toContain("will also be stopped");
});

it("shows only the project folder section for a project with nothing running", async () => {
  mount({ kind: "delete-project", project }, [], [], { request: async () => ({ type: "processes_listed", id: null, trees: [] }) });
  await act(async () => {});
  const dialog = document.querySelector("[role=alertdialog]")!;
  expect([...dialog.querySelectorAll("[role=group] > h3")].map((h) => h.textContent)).toEqual(["Project folder"]);
  expect(dialog.querySelectorAll(".hairline-t")).toHaveLength(0);
});

it("shows no Project processes section when the project has none", async () => {
  mount({ kind: "delete-project", project }, [], [], {
    request: async (body) => body.type === "list_processes" ? { type: "processes_listed", id: null, trees: [TREE] } : { type: "ack", id: null },
  });
  await act(async () => {});
  expect(projectProcessesGroup()).toBeNull();
});

it("holds a project's removal while what goes along is asked, and says more may go when that fails", async () => {
  const answer = deferred();
  const { daemon } = mount({ kind: "delete-project", project }, [], [], {
    request: async (body) => {
      if (body.type !== "inspect_project_removal") return { type: "ack", id: null };
      await answer.promise;
      throw new Error("Connection lost");
    },
  });
  checkAll();
  await act(async () => document.body.querySelector("[role=alertdialog] form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  expect(sent(daemon, "delete_project")).toEqual([]);
  await act(async () => answer.resolve());
  await act(async () => unknownMark()!.click());
  expect(document.querySelector("[data-status-mark-popover]")?.textContent).toContain("its branches deleted permanently");
  await submitDialog();
  expect(sent(daemon, "delete_project")).toHaveLength(1);
});

it("says no Git is found in the mark beside the Trash option, with Download Git before Try again, which asks what goes along again", async () => {
  const { daemon } = mount({ kind: "delete-project", project }, [], [], {
    request: async (body) => {
      if (body.type === "inspect_project_removal") throw new CodedError("`git` was not found", "binary_not_found", { binary: "git" });
      return body.type === "list_processes" ? { type: "processes_listed", id: null, trees: [] } : { type: "ack", id: null };
    },
  });
  checkAll();
  await act(async () => {});
  await act(async () => unknownMark()!.click());
  const popover = document.querySelector<HTMLElement>("[data-status-mark-popover]")!;
  expect(popover.textContent).toContain("its branches deleted permanently");
  expect(popover.textContent).toContain(format("en", "daemon.binary_not_found.git", { git: "Git", pathVar: "PATH" }));
  expect(popover.textContent).toContain("Install Git in the environment where sessions run");
  const controls = [...popover.querySelectorAll("a, button")].map((control) => control.textContent).filter(Boolean);
  expect(controls).toEqual([expect.stringContaining("Download Git"), "Try again"]);
  expect(popover.querySelector("a")?.getAttribute("href")).toBe("https://git-scm.com/downloads");
  await act(async () => [...popover.querySelectorAll("button")].find((button) => button.textContent === "Try again")!.click());
  expect(sent(daemon, "inspect_project_removal")).toHaveLength(2);
});

const markRetry = () => [...document.querySelectorAll<HTMLElement>("[data-status-mark-popover] button")].find((button) => button.textContent === "Try again");

async function retryMissingGit(outcome: "success" | "connection_closed") {
  const answer = deferred();
  let asked = 0;
  mount({ kind: "delete-project", project }, [], [], {
    request: async (body) => {
      if (body.type === "inspect_project_removal") {
        if (asked++ === 0) throw new CodedError("`git` was not found", "binary_not_found", { binary: "git" });
        await answer.promise;
        if (outcome === "connection_closed") throw new CodedError("connection closed", "connection_closed", {});
        return { type: "project_removal_inspected", id: null, items: [], processes: [] };
      }
      return body.type === "list_processes" ? { type: "processes_listed", id: null, trees: [] } : { type: "ack", id: null };
    },
  });
  checkAll();
  await act(async () => {});
  await act(async () => unknownMark()!.click());
  await act(async () => markRetry()!.click());
  // Keep focus on the retry mark until the answer takes it away.
  act(() => unknownMark()!.focus());
  expect(document.activeElement).toBe(unknownMark());
  await act(async () => answer.resolve());
}

it("keeps focus on the Trash option when a retry of the missing-Git check succeeds and takes the mark away", async () => {
  await retryMissingGit("success");
  expect(unknownMark()).toBeNull();
  expect(document.activeElement).toBe(checkbox());
});

/** What the dialog's status regions hold; the popover's paragraph saying the same sentence is not one of them. */
const statusText = () => [...document.body.querySelectorAll('[role="status"]')].map((node) => node.textContent).join("");
/** Moves fake timers on by `ms`, letting what they set off settle. */
const passTime = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

it("keeps focus on the Trash option when a retry of the check ends in a lost connection", async () => {
  fakeTimers();
  await retryMissingGit("connection_closed");
  // Focus is not left on the mark that went; the mark that replaces it is the plain one, which has no Try again.
  expect(document.activeElement).toBe(checkbox());
  expect(unknownMark()).not.toBeNull();
  // The plain mark's sentence is spoken once the delay after that focus move has passed.
  await passTime(AFTER_FOCUS_MOVE_DELAY_MS);
  expect(statusText()).toContain("may be moved to the");
  await act(async () => unknownMark()!.click());
  expect(markRetry()).toBeUndefined();
});

it("speaks the missing-Git sentence once the delay after a focus move has passed, and again after a retry fails in the same words", async () => {
  fakeTimers();
  let release!: () => void;
  let asked = 0;
  mount({ kind: "delete-project", project }, [], [], {
    request: async (body) => {
      if (body.type === "inspect_project_removal") {
        if (asked++ === 1) await new Promise<void>((resolve) => { release = resolve; });
        throw new CodedError("`git` was not found", "binary_not_found", { binary: "git" });
      }
      return body.type === "list_processes" ? { type: "processes_listed", id: null, trees: [] } : { type: "ack", id: null };
    },
  });
  checkAll();
  await passTime(0);
  await passTime(AFTER_FOCUS_MOVE_DELAY_MS - 1);
  expect(unknownMark()).not.toBeNull();
  expect(statusText()).toBe("");
  await passTime(1);
  expect(statusText()).toContain("may be moved to the");
  // The retry empties the region while it is out, and writes the same words again once the delay has passed.
  await act(async () => unknownMark()!.click());
  await act(async () => markRetry()!.click());
  expect(statusText()).toBe("");
  await act(async () => release());
  await passTime(0);
  await passTime(AFTER_FOCUS_MOVE_DELAY_MS - 1);
  expect(statusText()).toBe("");
  await passTime(1);
  expect(statusText()).toContain("may be moved to the");
});

it("speaks the sentence of a lookup that failed for another reason once the delay after ticking the Trash option has passed", async () => {
  fakeTimers();
  mount({ kind: "delete-project", project }, [], [], {
    request: async (body) => {
      if (body.type === "inspect_project_removal") throw new Error("inspection failed");
      return body.type === "list_processes" ? { type: "processes_listed", id: null, trees: [] } : { type: "ack", id: null };
    },
  });
  checkAll();
  await passTime(0);
  await passTime(AFTER_FOCUS_MOVE_DELAY_MS - 1);
  expect(unknownMark()).not.toBeNull();
  expect(statusText()).toBe("");
  await passTime(1);
  expect(statusText()).toContain("may be moved to the");
  // Unticked, the mark and what was spoken go.
  checkAll();
  await passTime(0);
  expect(unknownMark()).toBeNull();
  expect(statusText()).toBe("");
});

it("takes a locked worktree, and the branch it has checked out, along with a project only when chosen, naming the branches back at their tips", async () => {
  const { daemon } = mount({ kind: "delete-project", project }, [], [], {
    request: async () => ({ type: "project_removal_inspected", id: null, items: [UNCOMMITTED, LOCKED, PINNED], processes: [] }),
  });
  checkAll();
  await act(async () => {});
  expect(listed()).toEqual(["/r-feature on branch feature", "/r-pinned on branch pinned"]);
  // Kept, the locked worktree keeps the branch it has checked out, which is then not named.
  await submitDialog();
  expect(vi.mocked(daemon.request)).toHaveBeenLastCalledWith({ type: "delete_project", project: project.id, expected_path: project.path, stop_sessions: false, trash_directory: true });
  act(() => boxes()[1].click());
  expect(listed()).toContain("pinned");
  await submitDialog();
  expect(vi.mocked(daemon.request)).toHaveBeenLastCalledWith({
    type: "delete_project", project: project.id, expected_path: project.path, stop_sessions: false, trash_directory: true,
    force_remove: [targetOf(LOCKED), targetOf(PINNED)],
  });
  // Without the folder nothing goes along, whatever was ticked for it.
  act(() => boxes()[0].click());
  await submitDialog();
  expect(vi.mocked(daemon.request)).toHaveBeenLastCalledWith({ type: "delete_project", project: project.id, expected_path: project.path, stop_sessions: false, trash_directory: false });
});

it("lists the worktrees an inspection held back as staying, and sends back its token, only with the folder", async () => {
  const held = { ...UNCOMMITTED, path: "/r-held", branch: "held", state: "failed" as const, uncommitted: false, detail: "could not be told", cause: "project_folder_unknown" as const };
  const { daemon } = mount({ kind: "delete-project", project }, [], [], {
    request: async (body) => body.type === "inspect_project_removal"
      ? { type: "project_removal_inspected", id: null, items: [UNCOMMITTED, held], processes: [], inspection: "token-2" }
      : { type: "ack", id: null },
  });
  checkAll();
  await act(async () => {});
  expect(listed()).toEqual(["/r-feature on branch feature", "/r-held on branch held"]);
  const dialog = document.querySelector("[role=alertdialog]")!;
  expect(dialog.textContent).toContain("What goes with it");
  expect(dialog.textContent).toContain("What stays");
  expect(dialog.textContent).toContain("This worktree stays, as whether it is or holds another project's folder could not be checked:");
  // Only the worktree that goes is counted among what goes.
  expect(dialog.textContent).toContain("Also moves the worktree outside the folder to the Trash.");
  expect(dialog.textContent).not.toContain("could not be told");
  await submitDialog();
  expect(sent(daemon, "delete_project")).toEqual([expect.objectContaining({ trash_directory: true, inspection: "token-2" })]);
  act(() => boxes()[0].click());
  await submitDialog();
  expect(vi.mocked(daemon.request)).toHaveBeenLastCalledWith({ type: "delete_project", project: project.id, expected_path: project.path, stop_sessions: false, trash_directory: false });
});

it("asks again what goes along once a project's removal with its folder is refused, holding Confirm for it, so that a retry carries out what is shown", async () => {
  const refusal = { path: "/work/p", detail: "it did not respond in time", cause: "unanswered" };
  const second = deferred();
  let inspections = 0;
  const { daemon } = mount({ kind: "delete-project", project }, [], [], {
    request: async (body) => {
      if (body.type === "inspect_project_removal") {
        inspections += 1;
        if (inspections === 1) throw new CodedError("refused", "project_directory_trash_failed", { ...refusal, inspection: "token-1" });
        await second.promise;
        return { type: "project_removal_inspected", id: null, items: [UNCOMMITTED], processes: [] };
      }
      if (body.type === "delete_project" && body.inspection) throw new CodedError("refused", "project_directory_trash_failed", refusal);
      return { type: "ack", id: null };
    },
  });
  checkAll();
  await act(async () => {});
  expect(listed()).toEqual([]);
  await submitDialog();
  expect(sent(daemon, "delete_project")).toEqual([expect.objectContaining({ trash_directory: true, inspection: "token-1" })]);
  expect(errorAlerts.getSnapshot()).toHaveLength(1);
  expect(sent(daemon, "inspect_project_removal")).toHaveLength(2);
  // Confirm waits on the new answer.
  await submitDialog();
  expect(sent(daemon, "delete_project")).toHaveLength(1);
  await act(async () => second.resolve());
  expect(listed()).toEqual(["/r-feature on branch feature"]);
  await submitDialog();
  const deletes = sent(daemon, "delete_project");
  expect(deletes).toHaveLength(2);
  expect(deletes[1]).toEqual({ type: "delete_project", project: project.id, expected_path: project.path, stop_sessions: false, trash_directory: true });
});

/** The mark after the Trash option's label that says what else may go, when the lookup failed. */
const unknownMark = () => document.querySelector<HTMLElement>("[role=alertdialog] button[data-status-mark][aria-label='Other worktrees unknown']");
/** The list of sessions the confirmation says it takes along. */
const sessionList = (text: string) => [...document.querySelectorAll("[role=alertdialog] ul")].find((ul) => ul.textContent?.includes(text))!;
const dialogParagraph = (text: string) => [...document.querySelectorAll("[role=alertdialog] p")].find((p) => p.textContent?.includes(text));

it("marks that more may go along with a project beside the Trash option, outside its label, with no alert", async () => {
  mount({ kind: "delete-project", project }, [], [], {
    request: async (body) => {
      if (body.type === "inspect_project_removal") throw new Error("Connection lost");
      return body.type === "list_processes" ? { type: "processes_listed", id: null, trees: [] } : { type: "ack", id: null };
    },
  });
  expect(unknownMark()).toBeNull();
  checkAll();
  await act(async () => {});
  const mark = unknownMark()!;
  // The checkbox is named by its label alone; the mark is no content of that label.
  expect(mark.closest("label")).toBeNull();
  expect(checkbox().labels?.[0]?.textContent).toBe("Also move the project folder to the Trash");
  expect(document.querySelector(`[role=alertdialog] ${partSelector.alert}`)).toBeNull();
  expect(dialogParagraph("deleted permanently")).toBeUndefined();
  // The mark's press leaves the option ticked.
  await act(async () => mark.click());
  expect(checkbox().checked).toBe(true);
  checkAll();
  expect(unknownMark()).toBeNull();
});

it("adds what a ticked option does as body text after the list, which holds no checkbox", async () => {
  const child = sessionOf("s-child", workspace_.id, project.id, "Child", "archived", { bound_to: owner.id });
  mount({ kind: "delete-session", session: { ...owner, status: "archived" } }, [owner, child], [], {
    request: async (body) => body.type === "inspect_session_branches"
      ? { type: "session_branches_inspected", id: null, items: [UNCOMMITTED, UNMERGED, LOCKED] }
      : { type: "session_records_inspected", id: null, presence: "absent" },
  });
  await act(async () => {});
  const dialog = document.querySelector("[role=alertdialog]")!;
  expect(dialog.querySelector(partSelector.alert)).toBeNull();
  // The sentence that introduces the list, then the list itself, as plain body text.
  const list = sessionList("Child");
  expect(list.parentElement!.querySelector("input[type=checkbox]")).toBeNull();
  expect(list.previousElementSibling?.tagName).toBe("P");
  act(() => boxes()[0].click());
  act(() => boxes()[1].click());
  const forced = dialogParagraph("Also permanently deletes 2 worktrees and branches Git keeps.")!;
  expect(forced).toBeDefined();
  // The list comes first and the lines after it, in the same block.
  expect(list.compareDocumentPosition(forced) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(list.parentElement).toBe(forced.parentElement!.parentElement);
  const described = boxes().flatMap((box) => (box.getAttribute("aria-describedby") ?? "").split(" ").filter(Boolean));
  for (const id of described) expect(document.getElementById(id)).not.toBeNull();
  expect(dialogParagraph("Also permanently deletes the locked worktree, uncommitted changes included.")).toBeDefined();
  act(() => boxes()[0].click());
  expect(dialogParagraph("worktrees and branches Git keeps")).toBeUndefined();
});

it("shows consequence text only once an option is ticked where the confirmation has none of its own", async () => {
  mount({ kind: "archive-session", session: owner }, [owner], [], {
    request: async () => ({ type: "session_branches_inspected", id: null, items: [UNMERGED] }),
  });
  await act(async () => {});
  expect(dialogParagraph("Also permanently deletes")).toBeUndefined();
  checkAll();
  expect(dialogParagraph("Also permanently deletes")).toBeDefined();
  expect(document.querySelector(`[role=alertdialog] ${partSelector.alert}`)).toBeNull();
  expect(document.querySelector("[role=alertdialog]")!.textContent).not.toContain("Additional consequences");
  checkAll();
  expect(dialogParagraph("Also permanently deletes")).toBeUndefined();
});

it.each(CONFIRMATIONS)("is a warning modal when %s: the warning icon in the header, the list as body text, the danger action trailing", (_, dialog, listed) => {
  // An earlier test's `click()` leaves react-aria's modality on virtual, where the dialog's opening focus waits a frame.
  act(() => setInteractionModality("pointer"));
  mount(dialog, [owner, listed]);
  const modal = document.querySelector("[role=alertdialog]")!;
  expect(modal.querySelector(`${partSelector.alertDialogHeader} ${partSelector.dialogIcon}`)).not.toBeNull();
  expect(modal.querySelector(partSelector.alert)).toBeNull();
  expect(sessionList(listed.title ?? "")?.closest(partSelector.dialogBody)).not.toBeNull();
  // Destructive confirmations keep focus on the dialog, and the secondary comes before the primary.
  if (modal.querySelector("button[type=submit]")?.className.includes("danger")) expect(document.activeElement?.matches("[role=alertdialog]")).toBe(true);
  const buttons = [...modal.querySelectorAll(`${partSelector.dialogFooter} button`)];
  expect(buttons.map((button) => button.textContent)).toEqual(["Cancel", confirmText()]);
  expect(buttons[1]).toBe(confirmButton());
});

it("forces no locked worktree once the Trash option is unticked after the locked one was ticked", async () => {
  const { daemon } = mount({ kind: "delete-project", project }, [], [], {
    request: async () => ({ type: "project_removal_inspected", id: null, items: [LOCKED], processes: [] }),
  });
  checkAll();
  await act(async () => {});
  act(() => boxes()[1].click());
  expect(boxes()[1].checked).toBe(true);
  act(() => boxes()[0].click());
  await submitDialog();
  expect(vi.mocked(daemon.request)).toHaveBeenLastCalledWith({ type: "delete_project", project: project.id, expected_path: project.path, stop_sessions: false, trash_directory: false });
});

it.each([
  ["project_directory_shared", { project: "p-2" }],
  ["project_directory_protected", { path: "/work/p" }],
  ["project_directory_trash_failed", { path: "/work/p", detail: "it could not be looked at" }],
])("warns of nothing going along with a project whose removal would be refused with %s", async (code, params) => {
  const { daemon } = mount({ kind: "delete-project", project }, [], [], {
    request: async (body) => {
      if (body.type === "inspect_project_removal") throw new CodedError("refused", code, params);
      return { type: "ack", id: null };
    },
  });
  checkAll();
  await act(async () => {});
  expect(document.querySelector("[role=alertdialog]")?.textContent).not.toContain("deleted permanently");
  expect(listed()).toEqual([]);
  expect(unknownMark()).toBeNull();
  await submitDialog();
  expect(sent(daemon, "delete_project")).toHaveLength(1);
});

/** The disclosure button under an option, by the words it shows. */
function disclosure(text: string): HTMLButtonElement {
  return [...document.querySelectorAll<HTMLButtonElement>("[role=alertdialog] button[aria-expanded]")].find((button) => button.textContent?.includes(text))!;
}

it("folds what an option covers under a Details button described by its option, left as the user leaves it", async () => {
  const late = sessionOf("s-late", workspace_.id, project.id, "Late", "idle", { bound_to: owner.id });
  const { daemon } = mount({ kind: "archive-session", session: { ...owner, status: "working" } }, [owner], [], {
    request: async (body) => {
      if (body.type !== "inspect_session_branches") return { type: "ack", id: null };
      return { type: "session_branches_inspected", id: null, items: body.sessions.length === 1 ? [UNMERGED, LOCKED] : [UNMERGED, LOCKED, { ...UNMERGED, branch: "late" }] };
    },
  });
  await act(async () => {});
  const details = () => [...document.querySelectorAll<HTMLButtonElement>("[role=alertdialog] button[aria-expanded]")];
  expect(details().map((button) => button.textContent)).toEqual(["Details", "Details"]);
  expect(details()[0].getAttribute("aria-expanded")).toBe("false");
  expect(details()[0].closest("h1, h2, h3, h4, h5, h6")).toBeNull();
  const description = document.getElementById(details()[0].getAttribute("aria-describedby")!)!;
  expect(description.textContent).toContain("Also force-remove the worktree or branch Git keeps");
  act(() => details()[0].click());
  // Ticking another option, or the list changing, leaves it open.
  act(() => boxes()[1].click());
  expect(details()[0].getAttribute("aria-expanded")).toBe("true");
  act(() => daemon.store.setState({ sessions: new Map([[owner.id, owner], [late.id, late]]) }));
  await act(async () => {});
  expect(document.querySelector("[role=alertdialog]")?.textContent).toContain("Also force-remove the worktrees and branches Git keeps (2)");
  expect(details()[0].getAttribute("aria-expanded")).toBe("true");
});

it("folds what goes with a project's folder under the Trash option, counting it", async () => {
  mount({ kind: "delete-project", project }, [], [], {
    request: async () => ({ type: "project_removal_inspected", id: null, items: [UNCOMMITTED, UNMERGED], processes: [] }),
  });
  checkAll();
  await act(async () => {});
  const along = disclosure("What goes with it (2)");
  expect(along.getAttribute("aria-expanded")).toBe("false");
  expect(document.getElementById(along.getAttribute("aria-describedby")!)?.textContent).toContain("Also move the project folder to the Trash");
  act(() => along.click());
  expect(disclosure("What goes with it (2)").getAttribute("aria-expanded")).toBe("true");
});

it("leaves what goes with a project's folder open when the locked option changes what it lists", async () => {
  mount({ kind: "delete-project", project }, [], [], {
    request: async () => ({ type: "project_removal_inspected", id: null, items: [UNCOMMITTED, LOCKED, PINNED], processes: [] }),
  });
  checkAll();
  await act(async () => {});
  act(() => disclosure("What goes with it").click());
  act(() => boxes()[1].click());
  expect(disclosure("What goes with it (2)").getAttribute("aria-expanded")).toBe("true");
});

it("puts the consequences under the options, so a line they gain moves no checkbox, and says what moving the records does", async () => {
  const child = sessionOf("s-child", workspace_.id, project.id, "Child", "archived", { bound_to: owner.id });
  mount({ kind: "delete-session", session: { ...owner, status: "archived" } }, [owner, child], [], {
    request: async (body) => body.type === "inspect_session_branches"
      ? { type: "session_branches_inspected", id: null, items: [UNMERGED] }
      : { type: "session_records_inspected", id: null, presence: "present" },
  });
  await act(async () => {});
  const list = sessionList("Child");
  for (const box of boxes()) expect(box.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  const tops = boxes().map((box) => box.closest("label"));
  act(() => boxes()[1].click());
  expect(boxes().map((box) => box.closest("label"))).toEqual(tops);
  expect(dialogParagraph("Also cleans up the agents’ own records of the sessions being deleted.")).toBeDefined();
});

it("validates a project rename before requesting it, retaining excess Unicode text", async () => {
  const { daemon } = mount({ kind: "rename-project", project }, []);
  const field = document.querySelector<HTMLInputElement>("input")!;
  const setName = (value: string) => act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const save = () => act(async () => document.querySelector<HTMLButtonElement>('button[type="submit"]')!.click());
  setName("😀".repeat(101));
  await save();
  expect(daemon.request).not.toHaveBeenCalled();
  expect(field.value).toBe("😀".repeat(101));
  expect(document.body.textContent).toContain("Name must be 100 characters or fewer.");
  setName("😀".repeat(100));
  await save();
  expect(daemon.request).toHaveBeenCalledWith({ type: "update_project", project: project.id, name: "😀".repeat(100) });
});

const unbindOwner = sessionOf("s-unbind-owner", workspace_.id, undefined, "Hub", "idle", { kind: "hub" });
const unbindable = sessionOf("s-unbindable", workspace_.id, project.id, "Worker", "idle", { bound_to: unbindOwner.id });
const cancelButton = () => document.body.querySelector(`${partSelector.dialogFooter} button:first-child`);

it("names the session and its owner in the unbind confirmation and releases only on confirm", async () => {
  const onClose = vi.fn();
  const { daemon } = mount({ kind: "unbind-session", session: unbindable }, [unbindOwner, unbindable], [], { onClose, request: async () => ({ type: "ack", id: null }) });
  const text = document.querySelector("[role=alertdialog]")!.textContent!.replace(/[\u2066-\u2069]/g, "");
  expect(text).toContain("Unbind session");
  expect(text).toContain("Worker will no longer report to Hub");
  expect(cancelButton()?.textContent).toBe("Cancel");
  expect(confirmText()).toBe("Unbind");
  expect(daemon.request).not.toHaveBeenCalled();
  await submitDialog();
  expect(daemon.request).toHaveBeenCalledExactlyOnceWith({ type: "release_session", session: unbindable.id });
  expect(onClose).toHaveBeenCalledOnce();
  expect(errorAlerts.getSnapshot()).toEqual([]);
});

it("is a warning confirmation when unbinding: the warning icon leads, the action is primary, the consequence is shown and each name appears once", () => {
  mount({ kind: "unbind-session", session: unbindable }, [unbindOwner, unbindable]);
  const modal = document.querySelector("[role=alertdialog]")!;
  const header = modal.querySelector(partSelector.alertDialogHeader)!;
  expect(header.firstElementChild?.matches(partSelector.dialogIcon)).toBe(true);
  expect(confirmButton()!.className).not.toContain("danger");
  const body = modal.querySelector(partSelector.dialogBody)!.textContent!.replace(/[\u2066-\u2069]/g, "");
  expect(body).toContain(format("en", "dialog.unbindSession.consequence"));
  expect(body.split("Worker")).toHaveLength(2);
  expect(body.split("Hub")).toHaveLength(2);
});

it("releases nothing when the unbind confirmation is cancelled", () => {
  const onClose = vi.fn();
  const { daemon } = mount({ kind: "unbind-session", session: unbindable }, [unbindOwner, unbindable], [], { onClose });
  act(() => (cancelButton() as HTMLButtonElement).click());
  expect(onClose).toHaveBeenCalledOnce();
  expect(daemon.request).not.toHaveBeenCalled();
});

it("keeps the unbind confirmation open when the release fails unexpectedly", async () => {
  const onClose = vi.fn();
  const { daemon } = mount({ kind: "unbind-session", session: unbindable }, [unbindOwner, unbindable], [], {
    onClose,
    request: async () => { throw new CodedError("internal error", "internal_error", {}); },
  });
  await submitDialog();
  expect(onClose).not.toHaveBeenCalled();
  expect(daemon.request).toHaveBeenCalledOnce();
  expect(document.querySelector("[role=alertdialog]")).not.toBeNull();
  expect(errorAlerts.getSnapshot()).toHaveLength(1);
});

it("closes the unbind confirmation silently when the daemon refuses with session_not_bound", async () => {
  const onClose = vi.fn();
  mount({ kind: "unbind-session", session: unbindable }, [unbindOwner, unbindable], [], {
    onClose,
    request: async () => { throw new CodedError("`s-unbindable` is not bound to any owner, so there is nothing to release", "session_not_bound", { session: unbindable.id }); },
  });
  await submitDialog();
  expect(onClose).toHaveBeenCalledOnce();
  expect(errorAlerts.getSnapshot()).toEqual([]);
  expect(errorAlerts.getSnapshot()).toEqual([]);
});

it("shows session_binding_changed and keeps the unbind confirmation open, naming the new owner once the store has it", async () => {
  const onClose = vi.fn();
  const newOwner = sessionOf("s-new-owner", workspace_.id, undefined, "Other hub", "idle", { kind: "hub" });
  const { daemon } = mount({ kind: "unbind-session", session: unbindable }, [unbindOwner, newOwner, unbindable], [], {
    onClose,
    request: async () => { throw new CodedError("raw daemon text", "session_binding_changed", { session: unbindable.id }); },
  });
  await submitDialog();
  expect(onClose).not.toHaveBeenCalled();
  const [alert] = errorAlerts.getSnapshot();
  expect(alert.error).toMatchObject({ code: "session_binding_changed" });
  expect(alert.title).toBe(format("en", "dialog.unbindSession.error"));
  expect(alert.classification).toEqual({ kind: "actionable", recovery: "ownerMoved" });
  await act(async () => {
    daemon.store.setState({ sessions: new Map([unbindOwner, newOwner, { ...unbindable, bound_to: newOwner.id }].map((s) => [s.id, s])) });
  });
  expect(document.querySelector("[role=alertdialog]")!.textContent).toContain("Other hub");
  expect(onClose).not.toHaveBeenCalled();
});

it("closes the unbind confirmation silently on session_binding_changed when the store shows the session unbound", async () => {
  const onClose = vi.fn();
  const { daemon } = mount({ kind: "unbind-session", session: unbindable }, [unbindOwner, unbindable], [], {
    onClose,
    request: async () => {
      daemon.store.setState({ sessions: new Map([unbindOwner, { ...unbindable, bound_to: null }].map((s) => [s.id, s])) });
      throw new CodedError("raw daemon text", "session_binding_changed", { session: unbindable.id });
    },
  });
  await submitDialog();
  expect(onClose).toHaveBeenCalledOnce();
  expect(errorAlerts.getSnapshot()).toEqual([]);
});

it.each([
  ["session_changing", { session: unbindable.id }],
  ["session_owner_changing", { session: unbindable.id, owner: unbindOwner.id }],
])("reports a %s refusal in the error alert and keeps the unbind confirmation open", async (code, params) => {
  const onClose = vi.fn();
  mount({ kind: "unbind-session", session: unbindable }, [unbindOwner, unbindable], [], {
    onClose,
    request: async () => { throw new CodedError("raw daemon text", code, params); },
  });
  await submitDialog();
  expect(onClose).not.toHaveBeenCalled();
  expect(document.querySelector("[role=alertdialog]")).not.toBeNull();
  const [alert] = errorAlerts.getSnapshot();
  expect(alert.error).toMatchObject({ code, params });
  expect(alert.title).toBe(format("en", "dialog.unbindSession.error"));
  expect(alert.classification).toEqual({ kind: "actionable", recovery: code === "session_changing" ? "wait" : "ownerChanging" });
});

it.each([
  ["released elsewhere", { ...unbindable, bound_to: null }],
  ["archived", { ...unbindable, status: "archived" as const }],
  ["deleted", undefined],
  ["left without its owner", "ownerGone" as const],
])("closes the unbind confirmation silently when the session is %s while it is open", async (_, now) => {
  const onClose = vi.fn();
  const { daemon } = mount({ kind: "unbind-session", session: unbindable }, [unbindOwner, unbindable], [], { onClose });
  expect(onClose).not.toHaveBeenCalled();
  await act(async () => {
    const rest = now === "ownerGone" ? [unbindable] : [unbindOwner, ...(now ? [now] : [])];
    daemon.store.setState({ sessions: new Map(rest.map((s) => [s.id, s])) });
  });
  expect(onClose).toHaveBeenCalledOnce();
  expect(errorAlerts.getSnapshot()).toEqual([]);
  expect(errorAlerts.getSnapshot()).toEqual([]);
});

it("counts the archived sessions it deletes as they are now, not as they were when it opened", () => {
  const archivedIn = (id: string) => sessionOf(id, workspace_.id, project.id, id, "archived");
  const { daemon } = mount({ kind: "delete-archived", workspace: workspace_, project }, [archivedIn("s-a"), archivedIn("s-b")]);
  const message = () => document.body.querySelector("[role=alertdialog] p")?.textContent;
  expect(message()).toContain("2 archived sessions will be deleted");
  // A hub session's agent archives another session while the confirmation is open.
  act(() => daemon.store.setState((state) => ({ sessions: new Map([...state.sessions, ["s-c", archivedIn("s-c")]]) })));
  expect(message()).toContain("3 archived sessions will be deleted");
});

// Nothing left to delete ends the confirmation's purpose: it closes rather than offering to delete nothing.
it("closes by itself once another client empties the archive it would delete", () => {
  const onClose = vi.fn();
  const archived = sessionOf("s-a", workspace_.id, project.id, "s-a", "archived");
  const { daemon } = mount({ kind: "delete-archived", workspace: workspace_, project }, [archived], [], { onClose });
  expect(onClose).not.toHaveBeenCalled();
  act(() => daemon.store.setState({ sessions: new Map() }));
  expect(onClose).toHaveBeenCalledOnce();
});

it.each(["succeeds", "fails"])("waits until its own deletion %s to close when the archive empties meanwhile", async (outcome) => {
  const onClose = vi.fn();
  const archived = sessionOf("s-a", workspace_.id, project.id, "s-a", "archived");
  const answer = deferred();
  const { daemon } = mount({ kind: "delete-archived", workspace: workspace_, project }, [archived], [], {
    onClose,
    request: async (body) => {
      if (body.type !== "delete_archived_sessions") return { type: "session_records_inspected", id: null, presence: "absent" };
      await answer.promise;
      if (outcome === "fails") throw new CodedError("project not found", "project_not_found", {});
      return { type: "ack", id: null };
    },
  });
  await act(async () => {});
  await submitDialog();
  expect(sent(daemon, "delete_archived_sessions")).toHaveLength(1);
  act(() => daemon.store.setState({ sessions: new Map() }));
  expect(onClose).not.toHaveBeenCalled();
  await act(async () => answer.resolve());
  expect(onClose).toHaveBeenCalledOnce();
  expect(errorAlerts.getSnapshot()).toHaveLength(outcome === "fails" ? 1 : 0);
});

// A confirmation about another project, or with other figures, is a new question: it never shows the failure form the
// merge confirmation before it turned into, and it is the same dialog that moves on (`resetKey`), not a remounted one.
it.each([
  ["the same project's other counts", { kind: "pull-merge-project-branch", project, ahead: 4, behind: 5 }],
  ["another project", { kind: "pull-merge-project-branch", project: projectOf("p-2", workspace_.id, "Other API"), ahead: 2, behind: 3 }],
] as const)("shows a merge confirmation for %s afresh, not as the failure form of the one before", async (_, next) => {
  withModality("pointer");
  fakeTimers();
  const daemon = testDaemon({
    state: snapshotState({ projects: [project, next.project] }),
    request: (async () => {
      throw new CodedError("Merging the upstream into this branch causes conflicts, so the merge was cancelled and nothing changed: src/a.ts", "pull_merge_conflict", { detail: "src/a.ts" });
    }) as never,
  });
  const showing = (dialog: DialogRequest) => <RequestedDialog dialog={dialog} onClose={() => {}} onSessionOpened={() => {}} onSelectSession={() => {}} onResumeSession={async () => {}} onSwitchAccounts={() => {}} onChangeSessionModel={() => {}} />;
  const host = mountHost(showing({ kind: "pull-merge-project-branch", project, ahead: 2, behind: 3 }), { daemon });
  await act(async () => document.querySelector('[role="alertdialog"] form')!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  const failed = [...document.querySelectorAll('[role="alertdialog"] button')].map((button) => button.textContent);
  expect(failed).not.toContain("Pull and merge");
  const before = document.querySelector('[role="alertdialog"]');
  host.render(showing(next));
  expect(document.querySelector('[role="alertdialog"]')).toBe(before);
  const buttons = [...document.querySelectorAll('[role="alertdialog"] button')].map((button) => button.textContent);
  expect(buttons).toContain("Pull and merge");
  expect(buttons).toContain("Cancel");
  expect(document.querySelector('[role="alertdialog"]')!.textContent).toContain(next.project.name);
});

it("opens the memory dialog of the workspace a workspace-memory request names", async () => {
  const request = vi.fn(async (body: Parameters<RequestHandler>[0]) =>
    body.type === "list_memories" ? { type: "memory_list", id: null, scope: { kind: "workspace", workspace_id: workspace_.id }, memories: [] } : defaultDaemonReply(body));
  mount({ kind: "workspace-memory", workspace: workspace_ }, [], [], { request: request as never });
  await act(async () => {});
  expect(request).toHaveBeenCalledWith({ type: "list_memories", workspace: workspace_.id });
  expect(document.body.querySelector('[role="dialog"] h2')?.textContent).toBe("Workspace memory");
  expect(document.body.textContent).toContain(workspace_.name);
  expect(document.body.textContent).toContain("No memory yet");
});

it("opens the memory dialog of the project a project-memory request names", async () => {
  const request = vi.fn(async (body: Parameters<RequestHandler>[0]) =>
    body.type === "list_memories" ? { type: "memory_list", id: null, scope: { kind: "place", host_id: project.host_id, path: project.path }, memories: [] } : defaultDaemonReply(body));
  mount({ kind: "project-memory", project }, [], [], { request: request as never });
  await act(async () => {});
  expect(request).toHaveBeenCalledWith({ type: "list_memories", project: project.id });
  expect(document.body.querySelector('[role="dialog"] h2')?.textContent).toBe("Project memory");
});

describe("removing a project whose place has memory", () => {
  const entry = { id: "m1", summary: "Port 5432", local: false, created_at: 1, updated_at: 2, updated_by: { kind: "user" }, version: 1 };
  /** Answers each request the removal confirmation sends with its own reply: the place's memory listing, what goes
   * along (nothing), the project's processes (none) and the removal itself; an ambient read gets its empty fixture. */
  const listing = (memories: unknown[]) => async (body: Parameters<RequestHandler>[0]) => {
    switch (body.type) {
      case "list_memories": return { type: "memory_list", id: null, scope: { kind: "place", host_id: project.host_id, path: project.path }, memories };
      case "inspect_project_removal": return { type: "project_removal_inspected", id: null, items: [], processes: [] };
      case "list_processes": return { type: "processes_listed", id: null, trees: [] };
      case "delete_project": return { type: "ack", id: null };
      default: return defaultDaemonReply(body);
    }
  };
  const memoryOption = () => [...document.querySelectorAll<HTMLInputElement>('[role=alertdialog] input[type="checkbox"]')].find((box) => box.labels?.[0]?.textContent === "Also delete this project\u2019s memory");
  /** Turns the memory setting on, which the option is offered under. */
  const memoryOn = (daemon: Daemon) => act(() => daemon.store.setState((state) => ({ settings: { ...state.settings, memory_enabled: true } })));

  it("offers deleting the memory, unchecked, and sends it only when chosen", async () => {
    const { daemon } = mount({ kind: "delete-project", project }, [], [], { request: listing([entry]) as never });
    memoryOn(daemon);
    await act(async () => {});
    expect(memoryOption()?.checked).toBe(false);
    expect(document.querySelector("[role=alertdialog]")?.textContent).toContain("1 entry is kept for this folder");
    // The place it can be deleted later is named as a path through Settings.
    expect(document.querySelector("[role=alertdialog]")?.textContent).toContain("can be deleted later in Settings > Memory.");
    await submitDialog();
    expect(sent(daemon, "delete_project")).toEqual([{ type: "delete_project", project: project.id, expected_path: project.path, stop_sessions: false, trash_directory: false }]);
    act(() => memoryOption()!.click());
    await submitDialog();
    expect(sent(daemon, "delete_project").at(-1)).toEqual({ type: "delete_project", project: project.id, expected_path: project.path, stop_sessions: false, trash_directory: false, delete_memory: true });
  });

  it("leaves the option out when the place has no memory", async () => {
    const { daemon } = mount({ kind: "delete-project", project }, [], [], { request: listing([]) as never });
    memoryOn(daemon);
    await act(async () => {});
    expect(memoryOption()).toBeUndefined();
  });

  it("says nothing of memory while the memory setting is off, neither listing it nor sending its deletion", async () => {
    const { daemon } = mount({ kind: "delete-project", project }, [], [], { request: listing([entry]) as never });
    await act(async () => {});
    // The place's memory is not even listed while the setting is off.
    expect(sent(daemon, "list_memories")).toEqual([]);
    expect(memoryOption()).toBeUndefined();
    expect(document.querySelector("[role=alertdialog]")?.textContent).not.toContain("memory");
    await submitDialog();
    expect(sent(daemon, "delete_project")).toEqual([{ type: "delete_project", project: project.id, expected_path: project.path, stop_sessions: false, trash_directory: false }]);
  });

  it("leaves the option out while another project, of any workspace, is at the same place", async () => {
    const twin = { ...projectOf("p-9", "c-2", "Twin"), host_id: project.host_id, path: project.path };
    const { daemon } = mount({ kind: "delete-project", project }, [], [], { request: listing([entry]) as never });
    memoryOn(daemon);
    act(() => daemon.store.setState({ projects: new Map([[project.id, project], [twin.id, twin]]) }));
    await act(async () => {});
    expect(memoryOption()).toBeUndefined();
  });
});
