import { describe, expect, it } from "vitest";

import { agentOpeningChoice, avoidUnavailableAccount, currentChoice, settledInitialChoice } from "./openingChoice";
import { choiceGroups, choiceKey } from "./choiceEntries";
import { workspaceOf, projectOf } from "../fixtures/builders";
import type { AccountQuota, Agent, QuotaWindow } from "../protocol";
import { availability, account, accounts, initialChoice, NOW, HOUR, DAY, windowOf, reading, signedOut } from "./accountChoicesTestSupport";
import { BASELINE_AGENTS, BASELINE_PROVIDERS } from "../test/testProviders";

describe("settledInitialChoice", () => {
  const owner = workspaceOf("c-1", "Main", { accounts: { codex: "c" } });
  const project = (agent?: Agent) => projectOf("p-1", "c-1", "App", { default_agent: agent });

  it.each([
    ["the workspace's default agent, on the default account when it pins nothing", undefined, {}, { agent: "claude", account: null }],
    ["the project's agent over the workspace's, on the account the workspace holds for it", "codex", {}, { agent: "codex", account: "c" }],
    ["the first agent that may be picked when the resolved one is known to be missing", "claude", { claude: "unavailable" }, { agent: "codex", account: "c" }],
    ["the resolved agent while availability is not determined", "claude", {}, { agent: "claude", account: null }],
    ["the resolved agent when none may be picked", "claude", Object.fromEntries(BASELINE_AGENTS.map((agent) => [agent, "unavailable" as const])), { agent: "claude", account: null }],
  ] as const)("opens on %s", (_, projectAgent, states, expected) => {
    expect(initialChoice(owner, project(projectAgent), accounts, availability(states), null)).toEqual(expected);
  });

  it("opens on the first added agent that may be picked when the resolved one is not added", () => {
    expect(initialChoice(owner, project(), accounts, availability({}), ["codex", "grok"])).toEqual({ agent: "codex", account: "c" });
  });

  it("opens a project session on the workspace's project session agent when the project names none", () => {
    const split = workspaceOf("c-1", "Main", { project_session_agent: "codex", accounts: { codex: "c" } });
    expect(initialChoice(split, project(), accounts, availability({}), null)).toEqual({ agent: "codex", account: "c" });
    expect(initialChoice(split, project("grok"), accounts, availability({}), null)).toEqual({ agent: "grok", account: null });
  });

  it("opens a hub session on the hub session agent, whatever the project session agent is", () => {
    const split = workspaceOf("c-1", "Main", { project_session_agent: "codex" });
    expect(initialChoice(split, undefined, accounts, availability({}), null)).toEqual({ agent: "claude", account: null });
  });

  it("opens a project session on the hub session agent for a workspace stored without the setting", () => {
    const legacy = workspaceOf("c-1", "Main", { default_agent: "codex" });
    expect(initialChoice(legacy, project(), accounts, availability({}), null)).toEqual({ agent: "codex", account: null });
  });

  it("opens on the project's account for the agent it moved to when the first is missing", () => {
    const moved = projectOf("p-1", "c-1", "App", { accounts: { codex: { kind: "account", id: "c2" } } });
    const stored = [...accounts, account("c2", "codex", "Codex 2")];
    expect(initialChoice(owner, moved, stored, availability({ claude: "unavailable" }), null)).toEqual({ agent: "codex", account: "c2" });
  });
});

describe("settledInitialChoice when no account can be used", () => {
  const owner = workspaceOf("c-1", "Main", { default_agent: "claude", accounts: { claude: "w" } });
  const stored = [account("w", "claude", "Work"), account("b", "claude", "B")];
  const settleAuto = (quotas: AccountQuota[], accountList = stored) =>
    settledInitialChoice(owner, undefined, accountList, availability({}), ["claude"], BASELINE_PROVIDERS, choiceGroups(accountList, availability({}), ["claude"], BASELINE_PROVIDERS, () => "Default", { quotas, now: NOW }), { now: NOW });
  const used = (account: string | null, kind: QuotaWindow["kind"], resetsAt: number | null) =>
    reading(account, [windowOf({ kind, used_percent: 100, resets_at: resetsAt, window_minutes: kind === "session" ? 300 : 7 * 24 * 60 })]);

  it("opens on the account whose blocking window resets soonest", () => {
    const quotas = [used(null, "weekly", NOW + 6 * DAY), used("w", "weekly", NOW + 5 * DAY), reading("b", [windowOf({ resets_at: NOW + 6 * DAY }), windowOf({ kind: "session", used_percent: 100, resets_at: NOW + 30 * 60_000, window_minutes: 300 })])];
    expect(settleAuto(quotas).choice).toEqual({ agent: "claude", account: "b" });
  });

  it("goes by the window that resets last when an account has several used up, and counts one without a reset as never", () => {
    const both = reading("w", [windowOf({ used_percent: 100, resets_at: NOW + 4 * DAY }), windowOf({ kind: "session", used_percent: 100, resets_at: NOW + HOUR, window_minutes: 300 })]);
    expect(settleAuto([used(null, "weekly", null), both, used("b", "weekly", NOW + 5 * DAY)]).choice.account).toBe("w");
    expect(settleAuto([used(null, "weekly", null), used("w", "weekly", null), used("b", "weekly", NOW + 5 * DAY)]).choice.account).toBe("b");
  });

  it("keeps the candidate order on equal times, the default account first", () => {
    expect(settleAuto([used(null, "weekly", NOW + DAY), used("w", "weekly", NOW + DAY), used("b", "weekly", NOW + DAY)]).choice.account).toBeNull();
  });

  it("passes over an account that is not logged in, even when it would be usable sooner", () => {
    const quotas = [signedOut("claude", null), used("w", "weekly", NOW + 5 * DAY), used("b", "weekly", NOW + 6 * DAY)];
    expect(settleAuto(quotas).choice.account).toBe("w");
  });

  it("keeps the inherited account when automatic selection is off", () => {
    const quotas = [used(null, "weekly", NOW + 6 * DAY), used("w", "weekly", NOW + 5 * DAY), used("b", "weekly", NOW + DAY)];
    const groups = choiceGroups(stored, availability({}), ["claude"], BASELINE_PROVIDERS, () => "Default", { quotas, now: NOW });
    expect(settledInitialChoice(owner, undefined, stored, availability({}), ["claude"], BASELINE_PROVIDERS, groups).choice.account).toBe("w");
  });

  it("stays on its agent though another agent has a usable account", () => {
    const quotas = [used(null, "weekly", NOW + 6 * DAY), used("w", "weekly", NOW + 5 * DAY), used("b", "weekly", NOW + DAY)];
    const both = [...stored, account("c", "codex", "Codex work")];
    const groups = choiceGroups(both, availability({}), null, BASELINE_PROVIDERS, () => "Default", { quotas, now: NOW });
    expect(settledInitialChoice(owner, undefined, both, availability({}), null, BASELINE_PROVIDERS, groups, { now: NOW }).choice).toEqual({ agent: "claude", account: "b" });
  });

  it("opens a re-picked agent on the account that becomes usable soonest, as the dialog's first choice does", () => {
    const quotas = [used(null, "weekly", NOW + 6 * DAY), used("w", "weekly", NOW + 5 * DAY), used("b", "weekly", NOW + DAY)];
    const groups = choiceGroups(stored, availability({}), ["claude"], BASELINE_PROVIDERS, () => "Default", { quotas, now: NOW });
    expect(agentOpeningChoice(owner, undefined, "claude", stored, groups, { now: NOW })).toEqual({ agent: "claude", account: "b" });
    expect(agentOpeningChoice(owner, undefined, "claude", stored, groups)).toEqual({ agent: "claude", account: "w" });
  });

  it("keeps the inherited account when none is kept off by a used-up quota alone", () => {
    expect(settleAuto([signedOut("claude", null), signedOut("claude", "w"), signedOut("claude", "b")]).choice.account).toBe("w");
  });
});

describe("settledInitialChoice with automatic account selection", () => {
  const owner = workspaceOf("c-1", "Main", { default_agent: "claude", accounts: { claude: "w" } });
  const stored = [account("w", "claude", "Work"), account("soon", "claude", "Soon")];
  const quotas = [
    reading("w", [windowOf({ used_percent: 10, resets_at: NOW + 3 * DAY })]),
    reading("soon", [windowOf({ used_percent: 99, resets_at: NOW + HOUR })]),
  ];
  const groups = (listed: AccountQuota[] = quotas) => choiceGroups(stored, availability({}), null, BASELINE_PROVIDERS, () => "", { quotas: listed, now: NOW });

  it("breaks automatic selection ties in the saved account order, as the daemon does", () => {
    const readings = [reading(null, [windowOf()]), reading("w", [windowOf()]), reading("soon", [windowOf()])];
    const reordered = choiceGroups(stored, availability({}), null, BASELINE_PROVIDERS, () => "", { quotas: readings, now: NOW }, undefined, undefined, { claude: ["soon", "w", null] });
    expect(reordered.find((group) => group.agent === "claude")!.entries.map((entry) => entry.account)).toEqual(["soon", "w", null]);
    expect(settledInitialChoice(owner, undefined, stored, availability({}), null, BASELINE_PROVIDERS, reordered, { now: NOW }).choice).toEqual({ agent: "claude", account: "soon" });
    const defaultFirst = choiceGroups(stored, availability({}), null, BASELINE_PROVIDERS, () => "", { quotas: readings, now: NOW }, undefined, undefined, { claude: [null, "w", "soon"] });
    expect(settledInitialChoice(owner, undefined, stored, availability({}), null, BASELINE_PROVIDERS, defaultFirst, { now: NOW }).choice).toEqual({ agent: "claude", account: null });
  });

  it("keeps the inherited account when automatic selection is not asked for", () => {
    expect(settledInitialChoice(owner, undefined, stored, availability({}), null, BASELINE_PROVIDERS, groups()).choice).toEqual({ agent: "claude", account: "w" });
  });

  it("keeps the inherited account when nothing ranks", () => {
    expect(settledInitialChoice(owner, undefined, stored, availability({}), null, BASELINE_PROVIDERS, groups([]), { now: NOW }).choice).toEqual({ agent: "claude", account: "w" });
  });

  it("opens on the preferred account even when the inherited one is not used up", () => {
    expect(settledInitialChoice(owner, undefined, stored, availability({}), null, BASELINE_PROVIDERS, groups(), { now: NOW }).choice).toEqual({ agent: "claude", account: "soon" });
  });
});

describe("currentChoice", () => {
  const initial = { agent: "claude", account: null } as const;
  const picked = { agent: "codex", account: "c" } as const;

  it.each([
    ["the user's pick", {}, picked],
    ["the initial entry when the pick's agent has since been found missing", { codex: "unavailable" }, initial],
  ] as const)("shows %s", (_, states, expected) => {
    expect(currentChoice(picked, initial, choiceGroups(accounts, availability(states), null, BASELINE_PROVIDERS, () => "Default"))).toEqual(expected);
  });

  it("shows the initial entry when the pick's account is no longer stored, or there is no pick", () => {
    const groups = choiceGroups([], availability({}), null, BASELINE_PROVIDERS, () => "Default");
    expect(currentChoice(picked, initial, groups)).toEqual(initial);
    expect(currentChoice(undefined, initial, groups)).toEqual(initial);
  });
});

it("gives each agent's entries keys no other agent's can share", () => {
  expect(choiceKey({ agent: "claude", account: null })).not.toBe(choiceKey({ agent: "codex", account: null }));
});

describe("avoidUnavailableAccount with only used-up accounts left", () => {
  const stored = [account("w", "claude", "Work"), account("b", "claude", "B")];
  const sharing = (...ids: string[]) => new Map(ids.map((id) => [id, { account: id, progress: { share: true, phase: "changing" as const, done: 0, total: 2 } }]));
  const spent = (id: string | null) => reading(id, [windowOf({ used_percent: 100, resets_at: NOW + HOUR, window_minutes: 7 * 24 * 60 })]);
  const groupsOf = (quotas: AccountQuota[], changing: string[] = [], disabledDefaults: Agent[] = []) =>
    choiceGroups(stored, availability({}), null, BASELINE_PROVIDERS, () => "Default", { quotas, now: NOW }, sharing(...changing), disabledDefaults);
  const avoid = (account: string | null, groups: ReturnType<typeof groupsOf>) => avoidUnavailableAccount({ agent: "claude", account }, groups).account;

  it("moves a choice whose sharing change runs onto the first account that is only used up", () => {
    expect(avoid("w", groupsOf([spent(null), spent("b")], ["w"]))).toBeNull();
    expect(avoid("w", groupsOf([spent("b")], ["w"], ["claude"]))).toBe("b");
  });

  it("moves a disabled or logged-out choice onto an account that is only used up", () => {
    const disabled = [{ ...stored[0]!, disabled: true }, stored[1]!];
    const groups = choiceGroups(disabled, availability({}), null, BASELINE_PROVIDERS, () => "Default", { quotas: [signedOut("claude", null), spent("b")], now: NOW });
    expect(avoidUnavailableAccount({ agent: "claude", account: "w" }, groups).account).toBe("b");
    expect(avoidUnavailableAccount({ agent: "claude", account: null }, groups).account).toBe("b");
  });

  it("prefers a fully usable account to a used-up one", () => {
    expect(avoid("w", groupsOf([spent(null)], ["w"]))).toBe("b");
  });

  it("keeps a choice that is itself only used up, though another account is used up earlier in the order", () => {
    const groups = groupsOf([spent(null), spent("w"), spent("b")]);
    expect(avoid("w", groups)).toBe("w");
    expect(avoid("b", groups)).toBe("b");
  });

  it("moves a choice that is used up and also changing its sharing", () => {
    expect(avoid("w", groupsOf([spent(null), spent("w"), spent("b")], ["w"]))).toBeNull();
  });

  it("keeps the choice when every other account is kept off by something besides its quota", () => {
    expect(avoid("w", groupsOf([], ["w", "b"], ["claude"]))).toBe("w");
  });

  it("settles the initial choice on the used-up account, flagged by nothing else", () => {
    const owner = workspaceOf("c-1", "Main", { default_agent: "claude", accounts: { claude: "w" } });
    const groups = groupsOf([spent(null)], ["w", "b"]);
    const settled = settledInitialChoice(owner, undefined, stored, availability({}), null, BASELINE_PROVIDERS, groups);
    expect(settled.choice).toEqual({ agent: "claude", account: null });
    expect(settled.changingSharing).toBe(false);
  });
});
