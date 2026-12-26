import { expect, it } from "vitest";

import { accountOf, workspaceOf, projectOf, sessionOf } from "../fixtures/builders";
import { type Account, type AccountQuota, type Agent, type AgentAvailability, type Workspace, type Project } from "../protocol";
import { TEST_AGENTS, TEST_PROVIDERS } from "../test/testProviders";
import { translatorFor, type Translate } from "../i18n/catalog";
import type { NewSessionBinding } from "./dialogRequest";
import { defaultOpenSessionRequest, openSessionRequest, quickCreateRefusal } from "./openSessionRequest";
import { DEFAULT_SETTINGS } from "../store/defaultSettings";


const quick = (...[translate, parentWorkspace, project, binding, accounts, agentAvailability, added, accountQuotas = [], now = 0]: [
  Translate, Workspace, Project | undefined, NewSessionBinding, Account[], Map<Agent, AgentAvailability>, Agent[] | null, AccountQuota[]?, number?,
]) => defaultOpenSessionRequest(translate, parentWorkspace, project, binding, { settings: { ...DEFAULT_SETTINGS, accounts, added_agents: added }, agentAvailability, providers: TEST_PROVIDERS, accountQuotas }, now, "light");

/** The request a quick create sends, with no quota readings. */
const opened = (...args: Parameters<typeof quick>) => {
  const result = quick(...args);
  if (!("request" in result)) throw new Error("nothing to open");
  return result.request;
};

const t: Translate = translatorFor("en");

const parent = workspaceOf("c-1", "Main", { default_agent: "codex", accounts: { claude: "w" } });
const accounts: Account[] = [accountOf("w", "claude", "Work", "/w")];
const project = projectOf("p-1", parent.id, "Search API");
const available = (...unavailable: Agent[]): Map<Agent, AgentAvailability> =>
  new Map(TEST_AGENTS.map((agent) => [agent, { agent, availability: unavailable.includes(agent) ? "unavailable" : "available", default_account_dir: null }]));

it("opens untouched on the parent's agent and account, with the localized default name and no model, effort or owner", () => {
  expect(opened(t, parent, project, { kind: "choose" }, accounts, available(), null)).toEqual({
    type: "open_session",
    workspace_id: "c-1",
    project_id: "p-1",
    bound_to: undefined,
    agent: "codex",
    account: null,
    title: "Search API session",
    default_title: "Search API session",
    terminal_appearance: "light",
  });
});

it("opens a project session on the workspace's project session agent and a hub session on its hub session agent", () => {
  const split = workspaceOf("c-1", "Main", { default_agent: "codex", project_session_agent: "claude", accounts: { claude: "w" } });
  expect(opened(t, split, project, { kind: "choose" }, accounts, available(), null)).toMatchObject({ agent: "claude", account: "w" });
  expect(opened(t, split, undefined, { kind: "unbound" }, accounts, available(), null)).toMatchObject({ agent: "codex", account: null });
});

it("stays on the default agent and says why when it is not installed or not added, installation first", () => {
  const open = (unavailable: Agent[], added: Agent[] | null) => quick(t, parent, undefined, { kind: "unbound" }, accounts, available(...unavailable), added);
  expect(open(["codex"], null)).toEqual({ refusal: { code: "agent_not_installed", agent: "codex" } });
  expect(open([], ["claude"])).toEqual({ refusal: { code: "agent_not_added", agent: "codex" } });
  expect(open(["codex"], ["claude"])).toEqual({ refusal: { code: "agent_not_installed", agent: "codex" } });
  // An agent whose availability is not yet known is not missing.
  expect(quick(t, parent, undefined, { kind: "unbound" }, accounts, new Map(), null)).toMatchObject({ request: { agent: "codex" } });
});

it("binds to the hub session only when the binding fixes one", () => {
  const owner = sessionOf("s-hub", parent.id, undefined, "Hub", "idle");
  expect(opened(t, parent, project, { kind: "bound", to: owner }, accounts, available(), null)).toMatchObject({ bound_to: "s-hub" });
  expect(opened(t, parent, undefined, { kind: "bound", to: owner }, accounts, available(), null)).not.toHaveProperty("bound_to");
});

it("localizes default project and workspace names and preserves custom names", () => {
  const zh: Translate = translatorFor("zh-CN");
  expect(opened(zh, parent, project, { kind: "unbound" }, accounts, available(), null).title).toBe("Search API 会话");
  expect(opened(zh, parent, undefined, { kind: "unbound" }, accounts, available(), null).title).toBe("Main 会话");
  expect(openSessionRequest(zh, { workspace: parent, project, choice: { agent: "codex", account: null }, title: "  Custom  ", appearance: "dark" })).toMatchObject({ title: "Custom", default_title: "Search API 会话" });
  expect(openSessionRequest(zh, { workspace: parent, project, choice: { agent: "codex", account: null }, title: "   ", appearance: "dark" }).title).toBe("Search API 会话");
});

const usedUp = (account: string | null): AccountQuota => ({
  agent: "claude", account, fetched_at: 0, plan: null, unavailable: null,
  windows: [{ kind: "weekly", label: null, used_percent: 100, resets_at: null, window_minutes: null }], email: null,
});

it("opens on the account whose weekly quota resets soonest when automatic selection is on, and on the inherited account otherwise", () => {
  const onClaude = workspaceOf("c-1", "Main", { default_agent: "claude", accounts: { claude: "w" } });
  const stored: Account[] = [
    accountOf("w", "claude", "Work", "/w"),
    accountOf("w2", "claude", "Work 2", "/w2"),
  ];
  const now = 1_000_000;
  const weekly = (accountId: string, used: number, resetsAt: number): AccountQuota => ({
    agent: "claude", account: accountId, fetched_at: now, plan: null, unavailable: null,
    windows: [{ kind: "weekly", label: null, used_percent: used, resets_at: resetsAt, window_minutes: 7 * 24 * 60 }], email: null,
  });
  const open = (autoSelect: boolean | undefined) => defaultOpenSessionRequest(t, onClaude, undefined, { kind: "unbound" }, {
    settings: { ...DEFAULT_SETTINGS, accounts: stored, added_agents: null, ...(autoSelect !== undefined && { auto_select_account: autoSelect }) },
    agentAvailability: available(), providers: TEST_PROVIDERS,
    accountQuotas: [weekly("w", 10, now + 3 * 24 * 3_600_000), weekly("w2", 99, now + 3_600_000)],
  }, now, "light");
  expect(open(true)).toMatchObject({ request: { agent: "claude", account: "w2" } });
  expect(open(false)).toMatchObject({ request: { agent: "claude", account: "w" } });
  expect(open(undefined)).toMatchObject({ request: { agent: "claude", account: "w" } });
});

it("opens on another account of the agent when the inherited one is used up, and still opens when all are", () => {
  const onClaude = workspaceOf("c-1", "Main", { default_agent: "claude", accounts: { claude: "w" } });
  expect(quick(t, onClaude, undefined, { kind: "unbound" }, accounts, available(), null, [usedUp("w")], 1)).toMatchObject({ request: { agent: "claude", account: null } });
  const allUsedUp = quick(t, onClaude, undefined, { kind: "unbound" }, accounts, available(), null, [usedUp("w"), usedUp(null)], 1);
  expect(allUsedUp).toMatchObject({ request: { type: "open_session", agent: "claude" } });
  expect(allUsedUp).not.toHaveProperty("refusal");
});

it("opens on the used-up account when it is the inherited one and nothing else of the agent is added", () => {
  const onClaude = workspaceOf("c-1", "Main", { default_agent: "claude" });
  expect(quick(t, onClaude, undefined, { kind: "unbound" }, [], available(), ["claude"], [usedUp(null)], 1)).toMatchObject({ request: { agent: "claude", account: null } });
});

it("opens on another account of the agent when the inherited one is changing its sharing, and refuses when none is left", () => {
  const onClaude = workspaceOf("c-1", "Main", { default_agent: "claude", accounts: { claude: "w" } });
  const changing = new Map([["w", { account: "w", progress: { share: true, phase: "changing" as const, done: 0, total: 2 } }]]);
  const state = (accountQuotas: AccountQuota[]) => ({ settings: { ...DEFAULT_SETTINGS, accounts, added_agents: null }, agentAvailability: available(), providers: TEST_PROVIDERS, accountQuotas, accountSharing: changing });
  expect(defaultOpenSessionRequest(t, onClaude, undefined, { kind: "unbound" }, state([]), 1, "light")).toMatchObject({ request: { agent: "claude", account: null } });
  // The default account is used up, which does not keep a session off it; the changing one still does.
  expect(defaultOpenSessionRequest(t, onClaude, undefined, { kind: "unbound" }, state([usedUp(null)]), 1, "light")).toMatchObject({ request: { agent: "claude", account: null } });
  // The default account is off, so the changing one is all that is left.
  const noDefault = { ...state([]), settings: { ...DEFAULT_SETTINGS, accounts, added_agents: null, disabled_default_accounts: ["claude" as Agent] } };
  expect(defaultOpenSessionRequest(t, onClaude, undefined, { kind: "unbound" }, noDefault, 1, "light")).toEqual({ refusal: { code: "quick_create_unavailable" } });
});

it("opens on another account of the agent when the inherited one is disabled, and refuses when none is left", () => {
  const onClaude = workspaceOf("c-1", "Main", { default_agent: "claude", accounts: { claude: "w" } });
  const state = (stored: Account[], disabledDefaults: Agent[] = []) => ({ settings: { ...DEFAULT_SETTINGS, accounts: stored, added_agents: null, disabled_default_accounts: disabledDefaults, default_account_names: { claude: "Personal" } }, agentAvailability: available(), providers: TEST_PROVIDERS, accountQuotas: [] });
  const off = [{ ...accounts[0]!, disabled: true }];
  const open = (stored: Account[], disabledDefaults?: Agent[]) => defaultOpenSessionRequest(t, onClaude, undefined, { kind: "unbound" }, state(stored, disabledDefaults), 1, "light");
  expect(open(off)).toMatchObject({ request: { agent: "claude", account: null } });
  expect(open(off, ["claude"])).toEqual({ refusal: { code: "quick_create_unavailable" } });
  // Every account is off with the default account inherited.
  const onDefault = workspaceOf("c-2", "Main", { default_agent: "claude" });
  expect(defaultOpenSessionRequest(t, onDefault, undefined, { kind: "unbound" }, state(off, ["claude"]), 1, "light")).toEqual({ refusal: { code: "quick_create_unavailable" } });
});

it("opens on another account of the agent when the inherited one is not logged in, and refuses when none is left", () => {
  const onClaude = workspaceOf("c-1", "Main", { default_agent: "claude", accounts: { claude: "w" } });
  const signedOut = (account: string | null, code = "quota_not_signed_in"): AccountQuota => ({
    agent: "claude", account, fetched_at: 0, plan: null, windows: [], unavailable: { code, params: {}, message: "x" }, email: null,
  });
  const open = (accountQuotas: AccountQuota[]) => defaultOpenSessionRequest(t, onClaude, undefined, { kind: "unbound" }, { settings: { ...DEFAULT_SETTINGS, accounts, added_agents: null }, agentAvailability: available(), providers: TEST_PROVIDERS, accountQuotas }, 1, "light");
  expect(open([signedOut("w")])).toMatchObject({ request: { agent: "claude", account: null } });
  expect(open([signedOut("w"), signedOut(null, "quota_config_dir_missing")])).toEqual({ refusal: { code: "quick_create_unavailable" } });
  // A reading that failed for a passing reason keeps the inherited account.
  expect(open([signedOut("w", "quota_command_failed")])).toMatchObject({ request: { agent: "claude", account: "w" } });
  const target = { kind: "new-hub-session" as const, workspace: onClaude };
  const refusal = (accountQuotas: AccountQuota[]) => quickCreateRefusal(target, { settings: { ...DEFAULT_SETTINGS, accounts, added_agents: null }, agentAvailability: available(), providers: TEST_PROVIDERS, accountQuotas }, 1);
  expect(refusal([signedOut("w"), signedOut(null)])).toEqual({ code: "quick_create_unavailable" });
  expect(refusal([signedOut("w")])).toBeUndefined();
});

it("counts an agent whose every account is turned off as having nothing for a quick create, a used-up account not counting against it", () => {
  const onClaude = workspaceOf("c-1", "Main", { default_agent: "claude" });
  const target = { kind: "new-hub-session" as const, workspace: onClaude };
  const state = (stored: Account[], disabledDefaults: Agent[], accountQuotas: AccountQuota[]) => ({ settings: { ...DEFAULT_SETTINGS, accounts: stored, added_agents: null, disabled_default_accounts: disabledDefaults, default_account_names: undefined }, agentAvailability: available(), providers: TEST_PROVIDERS, accountQuotas });
  const off = { ...accounts[0]!, disabled: true };
  expect(quickCreateRefusal(target, state(accounts, [], []), 1)).toBeUndefined();
  expect(quickCreateRefusal(target, state([off], ["claude"], []), 1)).toEqual({ code: "quick_create_unavailable" });
  // The default account is used up and the stored one is off: a session may open on the used-up one.
  expect(quickCreateRefusal(target, state([off], [], [usedUp(null)]), 1)).toBeUndefined();
  // Every account is used up.
  expect(quickCreateRefusal(target, state(accounts, [], [usedUp(null), usedUp("w")]), 1)).toBeUndefined();
  // One free account is enough.
  expect(quickCreateRefusal(target, state([off], [], []), 1)).toBeUndefined();
});

it("keeps to the default agent when its accounts are used up, though another added agent has a usable one", () => {
  const onClaude = workspaceOf("c-1", "Main", { default_agent: "claude", accounts: { claude: "w" } });
  const state = {
    settings: { ...DEFAULT_SETTINGS, accounts, added_agents: ["claude", "grok", "codex"] as Agent[], auto_select_account: true },
    agentAvailability: available(), providers: TEST_PROVIDERS, accountQuotas: [usedUp(null), usedUp("w")],
  };
  const target = { kind: "new-hub-session" as const, workspace: onClaude };
  const open = () => defaultOpenSessionRequest(t, onClaude, undefined, { kind: "unbound" }, state, 1, "light");
  // Its used-up accounts are not refused.
  expect(open()).toMatchObject({ request: { type: "open_session", agent: "claude" } });
  expect(quickCreateRefusal(target, state, 1)).toBeUndefined();
  state.settings.auto_select_account = false;
  expect(open()).toMatchObject({ request: { type: "open_session", agent: "claude" } });
});

it("has nothing to create on when the default agent has no account to open on, though another added agent has one", () => {
  const onClaude = workspaceOf("c-1", "Main", { default_agent: "claude", accounts: { claude: "w" } });
  const state = {
    settings: { ...DEFAULT_SETTINGS, accounts, added_agents: ["claude", "codex", "grok"] as Agent[], auto_select_account: true, disabled_default_accounts: ["claude"] as Agent[] },
    agentAvailability: available(), providers: TEST_PROVIDERS,
    accountQuotas: [],
    accountSharing: new Map([["w", { account: "w", progress: { share: true, phase: "changing" as const, done: 0, total: 2 } }]]),
  };
  expect(defaultOpenSessionRequest(t, onClaude, undefined, { kind: "unbound" }, state, 1, "light")).toEqual({ refusal: { code: "quick_create_unavailable" } });
  expect(quickCreateRefusal({ kind: "new-hub-session", workspace: onClaude }, state, 1)).toEqual({ code: "quick_create_unavailable" });
});
