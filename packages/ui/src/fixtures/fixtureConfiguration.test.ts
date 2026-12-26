// @vitest-environment jsdom
import { describe, expect, it } from "vitest";

import { SETTINGS_SECTIONS } from "../configuration/settingsSections";
import { documentSettings } from "../configuration/testSupport";
import type { Agent, DocumentSettings, ImportedAccount, ImportedProject, ImportItem, InspectedAgentSettings, SettingsSection } from "../protocol";
import { imported, inspected, inspectedProject, REVIEW } from "./configurationReview";
import type { ImportProgressFixture } from "./fixture";
import { createFixtureDaemon } from "./fixtureDaemon";
import { handledImportItems, importDisagreement, importProgressDisagreement, withClientValuesEcho } from "./fixtureConfiguration";

it("answers the first inspection, then refuses later reads with the staged reinspection error", async () => {
  const inspection = inspected({ workspaces: [] });
  const reinspection = { code: "configuration_version_unsupported", params: { version: "3", oldest: "1", supported: "2" }, message: "unsupported configuration version" };
  const daemon = createFixtureDaemon({ configuration: { inspection, reinspection } });
  const request = { type: "inspect_configuration" as const, document: {} };
  await expect(daemon.request(request)).resolves.toMatchObject({ type: "configuration_inspected", ...inspection });
  await expect(daemon.request(request)).rejects.toMatchObject({ code: reinspection.code, params: reinspection.params });
  await expect(daemon.request(request)).rejects.toMatchObject({ code: reinspection.code, params: reinspection.params });
});

it("keeps answering repeated inspections when no reinspection refusal is staged", async () => {
  const inspection = inspected({ workspaces: [] });
  const daemon = createFixtureDaemon({ configuration: { inspection } });
  for (let read = 0; read < 2; read += 1) {
    await expect(daemon.request({ type: "inspect_configuration", document: {} })).resolves.toMatchObject({ type: "configuration_inspected", ...inspection });
  }
});

const project = (name: string, status: ImportedProject["status"], via: ImportedProject["via"] = null): ImportedProject => ({
  name,
  status,
  via,
  project: status === "created" ? "p-1" : null,
  error: null,
  account_fallbacks: [],
});
const result = (
  projects: ImportedProject[],
  settings?: { settings_applied?: Partial<DocumentSettings> },
  status: "created" | "failed" = "created",
) => ({
  id: null,
  settings_applied: settings?.settings_applied ? documentSettings(settings.settings_applied) : null,
  settings_error: null,
  accounts: null,
  workspaces: [{ name: "Work", status, workspace: status === "created" ? "c-1" : null, error: null, account_fallbacks: [], projects }],
});
const request = (resolutions: { project: number; kind: "exported_path" | "clone" }[], apply_settings?: SettingsSection[]) => ({
  type: "import_configuration" as const,
  document: {},
  resolutions: resolutions.map(({ project, kind }) => ({ workspace: 0, project, choice: { kind } })),
  apply_settings,
});

describe("importDisagreement", () => {
  it("finds none where the result follows from the request", () => {
    const projects = [project("A", "created", "exported_path"), project("B", "left_out"), project("C", "failed")];
    expect(importDisagreement(request([{ project: 0, kind: "exported_path" }, { project: 2, kind: "clone" }]), result(projects))).toBeUndefined();
  });

  it("looks into no project of a workspace that could not be created, whose projects are all not tried whatever was asked", () => {
    const projects = [project("A", "not_attempted"), project("B", "not_attempted")];
    expect(importDisagreement(request([{ project: 0, kind: "clone" }]), result(projects, undefined, "failed"))).toBeUndefined();
  });

  it("finds a project reported left out that the request resolves", () => {
    expect(importDisagreement(request([{ project: 0, kind: "clone" }]), result([project("A", "left_out")]))).toMatch(/A is reported left out/);
  });

  it("finds a project reported created, failed or not tried that the request resolves nothing for", () => {
    for (const status of ["created", "failed", "not_attempted"] as const) {
      expect(importDisagreement(request([]), result([project("A", status, status === "created" ? "clone" : null)])), status).toMatch(/A is reported/);
    }
  });

  it("finds a project reported placed another way than the request resolves it", () => {
    expect(importDisagreement(request([{ project: 0, kind: "clone" }]), result([project("A", "created", "exported_path")]))).toMatch(/placed as exported_path/);
  });

  it("finds settings reported that the request did not ask for", () => {
    expect(importDisagreement(request([], []), result([], { settings_applied: { auto_pull_repositories: true } }))).toMatch(/did not ask/);
  });

  it("finds settings sections asked for that the result does not report", () => {
    expect(importDisagreement(request([], ["git"]), result([]))).toMatch(/asked for settings sections/);
  });

  it("finds a clone directory reported written where the settings were not asked for or the machine's own is kept", () => {
    const written = { ...result([], { settings_applied: { auto_pull_repositories: true } }), clone_dir_applied: "/Users/dev/Code" };
    expect(importDisagreement({ ...request([], ["git"]), apply_clone_dir: true }, written)).toBeUndefined();
    expect(importDisagreement(request([], ["git"]), written)).toBeUndefined();
    expect(importDisagreement({ ...request([], ["git"]), apply_clone_dir: false }, written)).toMatch(/clone directory written/);
    const kept = { ...result([], { settings_applied: { default_clone_dir: "/Users/dev/Code" } }) };
    expect(importDisagreement({ ...request([], ["git"]), apply_clone_dir: false }, kept)).toMatch(/clone directory among the settings applied/);
    expect(importDisagreement(request([], []), { ...result([]), clone_dir_applied: "/Users/dev/Code" })).toMatch(/clone directory written/);
    const unwritten = result([], { settings_applied: { default_clone_dir: "/Users/dev/Code" } });
    expect(importDisagreement(request([], ["git"]), unwritten)).toMatch(/not as the one written/);
    expect(importDisagreement(request([], ["git"]), { ...unwritten, clone_dir_applied: "/Users/dev/Other" })).toMatch(/not as the one written/);
    expect(importDisagreement(request([], ["git"]), { ...unwritten, clone_dir_applied: "/Users/dev/Code" })).toBeUndefined();
  });
});

describe("importDisagreement over the workspaces", () => {
  it("finds workspaces reported that the request asked not to create", () => {
    const request = { type: "import_configuration" as const, document: {}, apply_workspaces: false };
    expect(importDisagreement(request, result([project("A", "created", "clone")]))).toMatch(/asked for none/);
  });

  it("finds none where the request asked for no workspaces and the result has none, or left the choice out", () => {
    expect(importDisagreement({ type: "import_configuration" as const, document: {}, apply_workspaces: false, resolutions: [{ workspace: 0, project: 0, choice: { kind: "clone" } }] }, { ...result([]), workspaces: [] })).toBeUndefined();
    expect(importDisagreement({ type: "import_configuration" as const, document: {} }, { ...result([]), workspaces: [] })).toBeUndefined();
  });
});

describe("importDisagreement over accounts", () => {
  const account = (name: string, status: ImportedAccount["status"]): ImportedAccount => ({ name, status, account: status === "created" || status === "existing" ? "a-1" : null, error: null });
  const accounts = (...list: ImportedAccount[]) => ({ agents_added: [], agents: [{ agent: "claude" as const, accounts: list, default_name_applied: false, default_disabled_applied: null }], agent_settings_applied: null, agent_settings_error: null });
  const asked = (resolutions: { account: number; leave_out?: boolean; directory?: string }[], apply_accounts?: boolean) => ({
    type: "import_configuration" as const,
    document: {},
    apply_accounts,
    account_resolutions: resolutions.map((resolution) => ({ agent: "claude" as const, ...resolution })),
  });

  it("finds none where the accounts left out are the ones the request leaves out", () => {
    const list = [account("A", "created"), account("B", "left_out"), account("C", "existing"), account("D", "failed")];
    expect(importDisagreement(asked([{ account: 1, leave_out: true }, { account: 3, directory: "~/d" }], true), { ...result([]), accounts: accounts(...list) })).toBeUndefined();
  });

  it("finds an account reported left out that the request does not leave out, and the other way about", () => {
    expect(importDisagreement(asked([], true), { ...result([]), accounts: accounts(account("A", "left_out")) })).toMatch(/A is reported left out/);
    expect(importDisagreement(asked([{ account: 0, leave_out: true }], true), { ...result([]), accounts: accounts(account("A", "created")) })).toMatch(/A is reported created, but the request leaves it out/);
  });

  it("finds accounts reported that the request did not ask for, or asked for and not reported", () => {
    expect(importDisagreement(asked([], false), { ...result([]), accounts: accounts() })).toMatch(/did not ask/);
    expect(importDisagreement(asked([], true), result([]))).toMatch(/asked for the accounts/);
  });
});

describe("importDisagreement over connectors", () => {
  const asked = (apply_connectors?: boolean) => ({ type: "import_configuration" as const, document: {}, apply_connectors });
  const connectors = [{ name: "linear", status: "created" as const, extension: "ext-1", error: null }];

  it("finds none where the connectors are reported exactly when they are asked for", () => {
    expect(importDisagreement(asked(true), { ...result([]), connectors })).toBeUndefined();
    expect(importDisagreement(asked(), result([]))).toBeUndefined();
  });

  it("finds connectors reported that the request did not ask for, or asked for and not reported", () => {
    expect(importDisagreement(asked(false), { ...result([]), connectors })).toMatch(/did not ask/);
    expect(importDisagreement(asked(true), result([]))).toMatch(/asked for the connectors/);
  });
});

describe("withClientValuesEcho", () => {
  const enterFocusMode = { code: "KeyK", primary: true, shift: true };
  const asked = (settings: unknown) => ({ type: "import_configuration" as const, document: { settings }, apply_settings: [...SETTINGS_SECTIONS] });
  const applied = result([], { settings_applied: { auto_pull_repositories: true } });

  it("hands back the document's shortcuts in what was applied, an empty object included", () => {
    expect(withClientValuesEcho(asked({ keyboard_shortcuts: { enterFocusMode } }), applied).settings_applied).toEqual({ ...documentSettings({ auto_pull_repositories: true }), keyboard_shortcuts: { enterFocusMode } });
    expect(withClientValuesEcho(asked({ keyboard_shortcuts: {} }), applied).settings_applied?.keyboard_shortcuts).toEqual({});
  });

  it("hands back the appearance, Markdown style, terminal font size, scroll speed, background running, menu bar icon and message composer choices the same way", () => {
    const echoed = withClientValuesEcho(
      asked({ appearance: "dark", markdown_style: "github", terminal_font_size: 18, terminal_scroll_speed: 1.5, run_in_background: false, show_menu_bar_icon: false, session_composer: true, interface_language: "ja" }),
      applied,
    ).settings_applied;
    expect(echoed).toEqual({
      ...documentSettings({ auto_pull_repositories: true }),
      appearance: "dark",
      markdown_style: "github",
      terminal_font_size: 18,
      terminal_scroll_speed: 1.5,
      run_in_background: false,
      show_menu_bar_icon: false,
      session_composer: true,
    });
  });

  it("hands back the session order, and only the values of the sections that were asked for", () => {
    const order = { sessions: "started", active_projects: "name", inactive_projects: "used" };
    const document = { session_order: order, appearance: "dark", accent_color: "future", keyboard_shortcuts: {} };
    expect(withClientValuesEcho({ ...asked(document), apply_settings: ["general"] }, applied).settings_applied).toEqual({
      ...documentSettings({ auto_pull_repositories: true }),
      session_order: order,
    });
    expect(withClientValuesEcho({ ...asked(document), apply_settings: ["appearance"] }, applied).settings_applied).toEqual({
      ...documentSettings({ auto_pull_repositories: true }),
      appearance: "dark",
      accent_color: "future",
    });
    expect(withClientValuesEcho({ ...asked(document), apply_settings: ["git"] }, applied)).toBe(applied);
  });

  it("echoes nothing for a document without them or a result that applied no settings", () => {
    expect(withClientValuesEcho(asked({}), applied)).toBe(applied);
    expect(withClientValuesEcho(asked({ keyboard_shortcuts: null }), applied)).toBe(applied);
    const none = result([]);
    expect(withClientValuesEcho(asked({ keyboard_shortcuts: { enterFocusMode } }), none)).toBe(none);
  });
});

describe("an import's language", () => {
  const importing = (settings_applied: DocumentSettings) => {
    const daemon = createFixtureDaemon({ configuration: { inspection: REVIEW, imported: { ...imported({ workspaces: [] }), settings_applied } } });
    const request = daemon.request({ type: "import_configuration", document: { settings: {} }, apply_workspaces: false, apply_settings: [...SETTINGS_SECTIONS] });
    return { daemon, request };
  };

  it("is held by the daemon from what the result says it applied, as every window then follows it", async () => {
    const { daemon, request } = importing(documentSettings({ interface_language: "ja" }));
    await request;
    expect(daemon.store.getState().settings.interface_language).toBe("ja");
  });

  it("leaves the language the daemon holds where the result applied none", async () => {
    const { daemon, request } = importing(documentSettings({ auto_pull_repositories: true }));
    await request;
    expect(daemon.store.getState().settings.interface_language).toBeNull();
  });
});

describe("handledImportItems", () => {
  const agentSettings: InspectedAgentSettings = {
    auto_select_account: true,
    current_auto_select_account: false,
    auto_switch_on_usage_limit: false,
    current_auto_switch_on_usage_limit: false,
    auto_start_quota_windows: false,
    current_auto_start_quota_windows: false,
    provider_settings: {},
    current_provider_settings: {},
    agent_tags: {},
    current_agent_tags: {},
  };
  const inspection = inspected({
    settings: REVIEW.settings,
    workspaces: [
      { name: "A", account_fallbacks: [], projects: [inspectedProject({ name: "A1", path: "/a1" }), inspectedProject({ name: "A2", path: "/a2" })] },
      { name: "B", account_fallbacks: [], projects: [] },
    ],
    accounts: {
      agents_to_add: [],
      agent_settings: agentSettings,
      agents: [{ agent: "claude", default_name: null, default_name_applies: false, default_disabled: false, default_disabled_applies: false, accounts: ["W", "X", "Y"].map((name) => ({ name, directory: `~/.${name}`, foreign_directory: false, proposed_directory: `/h/.${name}`, status: name === "Y" ? ("existing" as const) : ("new" as const), in_use_by: null, error: null, share_default_config: false, disabled: false })) }],
    },
  });
  const request = { type: "import_configuration" as const, document: {}, import_id: "i" };
  const accountItems: ImportItem[] = ["W", "X", "Y"].map((_, account) => ({ kind: "account", agent: "claude", account }));

  it("lists the clone directory, the accounts not left out (one that exists whatever was chosen for it), the Agent accounts settings, each workspace with the projects that have a resolution, then the settings, as the daemon announces them", () => {
    expect(
      handledImportItems(
        { ...request, apply_accounts: true, account_resolutions: [{ agent: "claude", account: 0, leave_out: true }, { agent: "claude", account: 2, leave_out: true }], resolutions: [{ workspace: 0, project: 1, choice: { kind: "clone" } }], apply_settings: ["git"] },
        inspection,
      ),
    ).toEqual<ImportItem[]>([
      { kind: "clone_dir" },
      { kind: "account", agent: "claude", account: 1 },
      { kind: "account", agent: "claude", account: 2 },
      { kind: "agent_settings" },
      { kind: "workspace", workspace: 0 },
      { kind: "project", workspace: 0, project: 1 },
      { kind: "workspace", workspace: 1 },
      { kind: "settings" },
    ]);
  });

  it("lists no clone directory where this machine's own is kept or the document has no usable one, and no Agent accounts settings the document does not carry", () => {
    const base = { ...request, apply_accounts: true, apply_workspaces: false, apply_settings: ["git"] as SettingsSection[] };
    expect(handledImportItems({ ...base, apply_clone_dir: false }, inspection)).toEqual([...accountItems, { kind: "agent_settings" }, { kind: "settings" }]);
    const without = { ...inspection, settings: { ...REVIEW.settings!, default_clone_dir: null }, accounts: { ...inspection.accounts!, agent_settings: null } };
    expect(handledImportItems(base, without)).toEqual([...accountItems, { kind: "settings" }]);
  });

  it("lists no workspace or project where the request asks for none, and no account or settings it does not ask for", () => {
    expect(handledImportItems({ ...request, apply_workspaces: false, resolutions: [{ workspace: 0, project: 0, choice: { kind: "clone" } }] }, inspection)).toEqual([]);
  });

  it("lists the accounts of the agents apply_agents lists alone, the Agent accounts settings staying whatever is listed", () => {
    const base = { ...request, apply_accounts: true, apply_workspaces: false };
    expect(handledImportItems({ ...base, apply_agents: ["codex"] }, inspection)).toEqual<ImportItem[]>([{ kind: "agent_settings" }]);
    expect(handledImportItems({ ...base, apply_agents: ["claude"] }, inspection)).toEqual([...accountItems, { kind: "agent_settings" }]);
  });
});

describe("the import of chosen agents", () => {
  const settings = (tags: Partial<Record<Agent, string[]>>, providers: Partial<Record<Agent, Record<string, boolean | string>>>) => ({
    auto_select_account: true,
    auto_switch_on_usage_limit: false,
    auto_start_quota_windows: false,
    agent_tags: tags,
    provider_settings: providers,
  });
  const entry = (agent: Agent, name: string) => ({
    agent,
    default_name: null,
    default_name_applies: false,
    default_disabled: null,
    default_disabled_applies: false,
    accounts: [{ name, directory: `~/.${name}`, foreign_directory: false, proposed_directory: `/h/.${name}`, status: "new" as const, in_use_by: null, error: null, share_default_config: false, disabled: false }],
  });
  const inspection = inspected({
    workspaces: [],
    accounts: {
      agents_to_add: ["grok"],
      agents: [entry("claude", "W"), entry("codex", "X")],
      agent_settings: {
        ...settings({ codex: ["t"] }, { claude: { mode: "a" } }),
        current_auto_select_account: false,
        current_auto_switch_on_usage_limit: false,
        current_auto_start_quota_windows: false,
        current_provider_settings: {},
        current_agent_tags: {},
      },
    },
  });
  const applied = (agent: Agent, name: string) => ({ agent, accounts: [{ name, status: "created" as const, account: `a-${name}`, error: null }], default_name_applied: false, default_disabled_applied: null });
  const result = imported({
    workspaces: [],
    accounts: {
      agents_added: ["grok"],
      agents: [applied("claude", "W"), applied("codex", "X")],
      agent_settings_applied: settings({ codex: ["t"] }, { claude: { mode: "a" } }),
      agent_settings_error: null,
    },
  });
  const importing = (apply_agents?: Agent[]) =>
    createFixtureDaemon({ configuration: { inspection, imported: result } }).request({ type: "import_configuration", document: {}, apply_accounts: true, apply_workspaces: false, apply_agents });

  it("reports every agent the document carries where apply_agents is absent", async () => {
    expect(await importing()).toMatchObject({ accounts: { agents_added: ["grok"], agents: [{ agent: "claude" }, { agent: "codex" }], agent_settings_applied: { agent_tags: { codex: ["t"] }, provider_settings: { claude: { mode: "a" } } } } });
  });

  it("reports the listed agents alone: their accounts, the agents added, the tags and provider settings, with the three switches kept", async () => {
    const reply = await importing(["codex"]);
    expect(reply).toMatchObject({ accounts: { agents_added: [], agents: [{ agent: "codex" }], agent_settings_applied: { auto_select_account: true, agent_tags: { codex: ["t"] }, provider_settings: {} } } });
    expect(await importing(["grok"])).toMatchObject({ accounts: { agents_added: ["grok"], agents: [], agent_settings_applied: { auto_select_account: true, agent_tags: {}, provider_settings: {} } } });
    expect(await importing([])).toMatchObject({ accounts: { agents_added: [], agents: [], agent_settings_applied: { agent_tags: {} } } });
  });

  it("refuses an agent the document carries nothing for, by its product name, before anything is done", async () => {
    const only = inspected({ workspaces: [], accounts: { ...inspection.accounts!, agents: [entry("codex", "X")], agents_to_add: [], agent_settings: { ...inspection.accounts!.agent_settings!, provider_settings: {}, agent_tags: {} } } });
    await expect(
      createFixtureDaemon({ configuration: { inspection: only, imported: result } }).request({ type: "import_configuration", document: {}, apply_accounts: true, apply_workspaces: false, apply_agents: ["claude"] }),
    ).rejects.toMatchObject({ code: "import_agent_missing", params: { agent: "Claude Code" } });
    const byTags = inspected({ workspaces: [], accounts: { ...inspection.accounts!, agents: [], agents_to_add: [], agent_settings: { ...inspection.accounts!.agent_settings!, provider_settings: {}, agent_tags: { codex: ["t"] } } } });
    const carried = createFixtureDaemon({ configuration: { inspection: byTags, imported: result } });
    await expect(carried.request({ type: "import_configuration", document: {}, apply_accounts: true, apply_workspaces: false, apply_agents: ["codex"] })).resolves.toMatchObject({ type: "configuration_imported" });
    await expect(carried.request({ type: "import_configuration", document: {}, apply_accounts: true, apply_workspaces: false, apply_agents: ["claude"] })).rejects.toMatchObject({ code: "import_agent_missing" });
  });
});

describe("importProgressDisagreement", () => {
  const settings: ImportItem = { kind: "settings" };
  const project = (p: number): ImportItem => ({ kind: "project", workspace: 0, project: p });
  const handled: ImportItem[] = [{ kind: "account", agent: "claude", account: 0 }, { kind: "workspace", workspace: 0 }, project(0), project(1), { kind: "workspace", workspace: 1 }, settings];
  const report = (item: ImportItem, state: "creating" | "cloning" | "done" | "not_attempted"): ImportProgressFixture => ({ item, state });
  const failed = (item: ImportItem): ImportProgressFixture => ({ item, state: "failed", error: { code: "internal_error", params: {}, message: "x" } });

  it("finds none for an import part-way: what is behind it settled, the workspace of the running project done as soon as it was created, the rest waiting", () => {
    expect(
      importProgressDisagreement(handled, [report(handled[0], "done"), report(handled[1], "done"), failed(project(0)), report(project(1), "cloning")]),
    ).toBeUndefined();
    expect(importProgressDisagreement(handled, [])).toBeUndefined();
  });

  it("finds none for a workspace being created, whose projects still wait", () => {
    expect(importProgressDisagreement(handled, [report(handled[0], "done"), report(handled[1], "creating")])).toBeUndefined();
  });

  it("finds none for a workspace that could not be created, whose projects were not tried", () => {
    expect(importProgressDisagreement(handled, [report(handled[0], "done"), failed(handled[1]), report(project(0), "not_attempted"), report(project(1), "not_attempted"), report(handled[4], "creating")])).toBeUndefined();
  });

  it("finds an item that is not handled, or reported twice", () => {
    expect(importProgressDisagreement(handled, [report({ kind: "workspace", workspace: 5 }, "done")])).toMatch(/does not handle/);
    expect(importProgressDisagreement(handled, [report(handled[0], "done"), report(handled[0], "creating")])).toMatch(/twice/);
  });

  it("finds an item that has moved on while one before it still waits", () => {
    expect(importProgressDisagreement(handled, [report(settings, "creating")])).toMatch(/after an item that still waits/);
    expect(importProgressDisagreement(handled, [report(project(0), "done")])).toMatch(/after an item that still waits/);
  });

  it("finds a project that moved on while its workspace is not done, or one not tried under a workspace that was created", () => {
    expect(importProgressDisagreement(handled, [report(handled[0], "done"), report(handled[1], "creating"), report(project(0), "creating")])).toMatch(/its workspace is creating/);
    expect(importProgressDisagreement(handled, [report(handled[0], "done"), report(handled[1], "done"), report(project(0), "not_attempted")])).toMatch(/its workspace is done/);
    expect(importProgressDisagreement(handled, [report(handled[0], "done"), failed(handled[1]), report(project(0), "done")])).toMatch(/its workspace is failed/);
    expect(importProgressDisagreement(handled, [report(handled[0], "done"), failed(handled[1]), report(project(0), "not_attempted")])).toMatch(/still waits though its workspace failed/);
  });

  it("finds a state only a project has on another item", () => {
    expect(importProgressDisagreement(handled, [report(handled[0], "cloning")])).toMatch(/cannot be cloning/);
    expect(importProgressDisagreement(handled, [report(handled[0], "done"), report(handled[1], "not_attempted")])).toMatch(/cannot be not_attempted/);
  });
});
