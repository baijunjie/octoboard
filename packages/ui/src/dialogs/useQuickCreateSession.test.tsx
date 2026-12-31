// @vitest-environment jsdom
import { format } from "../i18n/catalog";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, onTestFinished, vi } from "vitest";

import { TEST_AGENTS } from "../test/testProviders";
import { CodedError } from "../errors/codedError";
import { workspaceOf, projectOf, sessionOf } from "../fixtures/builders";
import { errorAlerts } from "../components/alerts/errorAlerts";
import type { Account, Session } from "../protocol";
import { createStateStore, DaemonProvider, type Daemon, type State } from "../store";
import { testDaemon } from "../test/testDaemon";
import type { NewSessionRequest } from "./dialogRequest";
import { useConfirmIncompleteLaunch } from "./useConfirmIncompleteLaunch";
import { useQuickCreateSession } from "./useQuickCreateSession";

vi.mock("../preferences/theme", () => ({ useOctoboardTheme: () => ({ resolved: "light" }) }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const parent = workspaceOf("c-1", "Main");
const project = projectOf("p-1", parent.id, "Search API");
const hub = sessionOf("s-hub", parent.id, undefined, "Hub", "idle");

/** The error alerts raised so far, as the errors they were raised for. */
const raised = () => errorAlerts.getSnapshot().map((alert) => alert.error);

function mount(initial: Partial<State> = {}) {
  const daemon = testDaemon({
    state: initial,
    request: vi.fn(async () => ({ type: "session_opened", id: null, session: sessionOf("s-new", parent.id, project.id, "", "idle") })) as Daemon["request"],
    showNotice: vi.fn(),
  });
  const onOpened = vi.fn();
  let quickCreate!: (target: NewSessionRequest) => void;
  function Host({ workspaceId }: { workspaceId: string }) {
    const { confirmLaunch, confirmation } = useConfirmIncompleteLaunch();
    quickCreate = useQuickCreateSession(onOpened, workspaceId, confirmLaunch);
    return confirmation ?? null;
  }
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const showWorkspace = (workspaceId: string) => act(() => root.render(<DaemonProvider value={daemon}><Host workspaceId={workspaceId} /></DaemonProvider>));
  showWorkspace(parent.id);
  onTestFinished(() => {
    act(() => root.unmount());
    container.remove();
  });
  const run = (target: NewSessionRequest) => act(async () => quickCreate(target));
  return { daemon, onOpened, run, showWorkspace };
}

const stored = (...sessions: Session[]) => ({ sessions: new Map(sessions.map((s) => [s.id, s])) });

it("opens the session on the dialog's defaults without asking anything, and selects it", async () => {
  const { daemon, onOpened, run } = mount();
  await run({ kind: "new-session", workspace: parent, project, binding: { kind: "choose" } });
  expect(daemon.request).toHaveBeenCalledWith({
    type: "open_session",
    workspace_id: "c-1",
    project_id: "p-1",
    bound_to: undefined,
    agent: "claude",
    account: null,
    title: "Search API session",
    default_title: "Search API session",
    terminal_appearance: "light",
  });
  expect(onOpened).toHaveBeenCalledWith("s-new");
});

it("binds to the hub session whose focus mode it was pressed in", async () => {
  const { daemon, run } = mount(stored(hub));
  await run({ kind: "new-session", workspace: parent, project, binding: { kind: "bound", to: hub } });
  expect(daemon.request).toHaveBeenCalledWith(expect.objectContaining({ bound_to: "s-hub" }));
});

it("opens a hub session with no project", async () => {
  const { daemon, run } = mount();
  await run({ kind: "new-hub-session", workspace: parent });
  expect(daemon.request).toHaveBeenCalledWith(expect.not.objectContaining({ project_id: expect.anything() }));
});

it("reports a refusal as a notification and selects nothing", async () => {
  const { daemon, onOpened, run } = mount();
  const refusal = new CodedError("No such agent", "agent_unavailable", {});
  vi.mocked(daemon.request).mockRejectedValue(refusal);
  await run({ kind: "new-hub-session", workspace: parent });
  expect(raised()).toHaveLength(1);
  expect(onOpened).not.toHaveBeenCalled();
});

it("opens on an account whose quota is used up, as the dialog does, without an error", async () => {
  const spent = {
    agent: "claude" as const, account: null, fetched_at: 0, plan: null, unavailable: null,
    windows: [{ kind: "session" as const, label: null, used_percent: 100, resets_at: Date.now() + 3_600_000, window_minutes: 300 }], email: null,
  };
  const { daemon, onOpened, run } = mount({ accountQuotas: [spent] });
  await run({ kind: "new-hub-session", workspace: parent });
  expect(daemon.request).toHaveBeenCalledWith(expect.objectContaining({ type: "open_session", agent: "claude", account: null }));
  expect(raised()).toEqual([]);
  expect(onOpened).toHaveBeenCalledWith("s-new");
});

it("refuses a disabled account with the short unavailable message", async () => {
  const { daemon, run } = mount({ settings: { ...createStateStore({}).getState().settings, disabled_default_accounts: [parent.default_agent] } });
  await run({ kind: "new-hub-session", workspace: parent });
  expect(daemon.request).not.toHaveBeenCalled();
  expect(raised()).toHaveLength(1);
  const [error] = raised();
  expect(error).toMatchObject({ code: "quick_create_unavailable" });
  expect(errorAlerts.getSnapshot()[0].classification).toEqual({ kind: "actionable", recovery: "none" });
});

it("refuses a signed-out account with the short unavailable message", async () => {
  const signedOut = { agent: parent.default_agent, account: null, fetched_at: 0, plan: null, windows: [], unavailable: { code: "quota_not_signed_in", params: { agent: "Claude Code" }, message: "x" }, email: null };
  const { daemon, run } = mount({ accountQuotas: [signedOut] });
  await run({ kind: "new-hub-session", workspace: parent });
  expect(daemon.request).not.toHaveBeenCalled();
  expect(raised()).toHaveLength(1);
  const [error] = raised();
  expect(error).toMatchObject({ code: "quick_create_unavailable" });
  expect(errorAlerts.getSnapshot()[0].classification).toEqual({ kind: "actionable", recovery: "none" });
  expect((error as Error).message).toBe(format("en", "daemon.quick_create_unavailable"));
});

it.each([
  ["agent_not_installed", "is not installed.", "tool", { agentAvailability: new Map(TEST_AGENTS.map((value) => [value, { agent: value, availability: value === parent.default_agent ? ("unavailable" as const) : ("available" as const), default_account_dir: null }])) }],
  ["agent_not_added", "is not added.", "agentNotAdded", { settings: { ...createStateStore({}).getState().settings, added_agents: ["codex" as const] } }],
])("raises %s, naming the default agent, and moves to no other", async (code, sentence, recovery, state) => {
  const { daemon, run } = mount(state);
  await run({ kind: "new-hub-session", workspace: parent });
  expect(daemon.request).not.toHaveBeenCalled();
  const [error] = raised();
  expect(error).toMatchObject({ code });
  expect((error as Error).message.replace(/[\u2066-\u2069]/g, "")).toBe(`Claude Code ${sentence}`);
  expect(errorAlerts.getSnapshot()[0].classification).toEqual({ kind: "actionable", recovery });
});

it("refuses an owner that is no longer live, as the dialog does, and sends nothing", async () => {
  const { daemon, run } = mount(stored({ ...hub, status: "archived" }));
  await run({ kind: "new-session", workspace: parent, project, binding: { kind: "bound", to: hub } });
  expect(daemon.request).not.toHaveBeenCalled();
  expect(raised()).toHaveLength(1);
});

it("sends nothing with no agent available", async () => {
  const none = new Map(TEST_AGENTS.map((value) => [value, { agent: value, availability: "unavailable" as const, default_account_dir: null }]));
  const { daemon, run } = mount({ agentAvailability: none });
  await run({ kind: "new-hub-session", workspace: parent });
  expect(daemon.request).not.toHaveBeenCalled();
});

it("does not select the session when the window moved to another workspace while it was opening", async () => {
  const { daemon, onOpened, run, showWorkspace } = mount();
  let reply!: (value: unknown) => void;
  vi.mocked(daemon.request).mockReturnValue(new Promise((resolve) => (reply = resolve)) as never);
  await run({ kind: "new-hub-session", workspace: parent });
  showWorkspace("c-2");
  await act(async () => reply({ type: "session_opened", id: null, session: sessionOf("s-new", parent.id, undefined, "", "idle") }));
  expect(onOpened).not.toHaveBeenCalled();
});

const ASKING = '[role="alertdialog"]';
const half: Account = { id: "a-half", agent: "claude", name: "Half", config_dir: "/a/half", share_default_config: true, share_default_config_incomplete: true, disabled: false, versions: {} };
const target = (): NewSessionRequest => ({ kind: "new-hub-session", workspace: workspaceOf(parent.id, "Main", { accounts: { claude: half.id } }) });
const close = () => act(async () => (document.body.querySelector(`${ASKING} button[aria-label="Close"]`) as HTMLElement).click());

it("sends nothing when the question about an incomplete account is cancelled, and takes a new press afterwards", async () => {
  const base = mount();
  const state = base.daemon.store.getState();
  base.daemon.store.setState({
    workspaces: new Map([[parent.id, workspaceOf(parent.id, "Main", { accounts: { claude: half.id } })]]),
    settings: { ...state.settings, accounts: [half] },
  });
  await base.run(target());
  await close();
  expect(base.daemon.request).not.toHaveBeenCalled();
  expect(document.body.querySelector(ASKING)).toBeNull();
  await base.run(target());
  expect(document.body.querySelector(ASKING)).not.toBeNull();
});

it("says why nothing was created when the default agent has no account to open on, though another agent has one", async () => {
  const settings = { ...createStateStore({}).getState().settings, auto_select_account: true, added_agents: ["claude", "codex"] as const, disabled_default_accounts: ["claude" as const] };
  const { daemon, onOpened, run } = mount({ settings: { ...settings, added_agents: [...settings.added_agents] } });
  await run({ kind: "new-hub-session", workspace: parent });
  expect(daemon.request).not.toHaveBeenCalled();
  expect(raised()).toHaveLength(1);
  expect(onOpened).not.toHaveBeenCalled();
});
