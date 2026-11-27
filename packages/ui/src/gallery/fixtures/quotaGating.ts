import { DEFAULT_SETTINGS } from "../../store/defaultSettings";
import { type Account, type AccountQuota, type Agent, type AgentAvailability, type Console, type Project, type Settings } from "../../protocol";
import { FIXTURE_AGENTS, NO_QUOTA_PROVIDER } from "../../fixtures/fixtureProviders";
import type { Scenario } from "../scenario";
import { describing, type Ui } from "../../fixtures/interact";
import { accountOf, SAMPLE, accountSharingOf, projectOf, projectWith, sessionOf, snapshotState, switchingAccount } from "../../fixtures/builders";
import { quotaFailure, quotaOf, quotaWindow } from "../../fixtures/quotas";

import { settingsUpdated } from "./liveChanges";
import { NO_QUOTA_AGENT, withNoQuotaProvider } from "./noQuotaProvider";

const GROUP = "Sidebar sessions";
const FOCUS_GROUP = "Focus mode";

const { console: console_, web, consoleSession: hub } = SAMPLE;

/** Claude Code's accounts: Work (spent), Personal (nearly), Client (no reading) beside the default account, which has
 * plenty left. Codex has a second account, Team; Grok Build only its default one. */
const accounts: Account[] = [
  accountOf("a-work", "claude", "Work", "/Users/dev/.claude-work"),
  accountOf("a-personal", "claude", "Personal", "/Users/dev/.claude-personal"),
  accountOf("a-client", "claude", "Client", "/Users/dev/.claude-client"),
  accountOf("a-team", "codex", "Team", "/Users/dev/.codex-team"),
];

const settings: Settings = {
  ...DEFAULT_SETTINGS,
  added_agents: [...FIXTURE_AGENTS],
  default_clone_dir: "/Users/dev/Projects",
  accounts,
};

/** The name of Work in the one menu that shows a disabled account's label clipped by the menu's width. */
const longWorkName = "Work account for the Acme Corporation engagement";
const longWorkNameSettings: Settings = {
  ...settings,
  accounts: accounts.map((account) => (account.id === "a-work" ? { ...account, name: longWorkName } : account)),
};

const available = new Map<Agent, AgentAvailability>(
  FIXTURE_AGENTS.map((agent) => [agent, { agent, availability: "available", default_account_dir: `/Users/dev/.${agent}` }]),
);

/** Claude Code's readings: the default account with plenty left in both windows, Work's session window spent (it resets
 * in two hours), Personal with 4% and 12% left, and none for Client, which has not been read yet. */
const claudeQuotas: AccountQuota[] = [
  quotaOf("claude", null, "max", [quotaWindow("session", 22, 190), quotaWindow("weekly", 41, 3 * 24 * 60 + 4 * 60)]),
  quotaOf("claude", "a-work", "pro", [quotaWindow("session", 100, 125), quotaWindow("weekly", 63, 2 * 24 * 60 + 5 * 60)]),
  quotaOf("claude", "a-personal", "pro", [quotaWindow("session", 96, 40), quotaWindow("weekly", 88, 24 * 60 + 90)]),
];

/** Codex with both its accounts spent: the default one in its 5h window, Team in its weekly one. */
const codexSpent: AccountQuota[] = [
  quotaOf("codex", null, "plus", [quotaWindow("session", 100, 95), quotaWindow("weekly", 52, 5 * 24 * 60)]),
  quotaOf("codex", "a-team", "pro", [quotaWindow("session", 30, 200), quotaWindow("weekly", 100, 3 * 24 * 60 + 60)]),
];

const website = { ...web, default_agent: "claude" as const };
const searchApi = projectOf("p-api", console_.id, "Search API", { default_agent: "codex" });
const chat = projectOf("p-chat", console_.id, "Chat Bot", { default_agent: "grok" });
/** A project whose Claude Code sessions name Work, the spent account, to run under. */
/** A project whose Claude Code sessions name Client to run under. */
const onClient = projectWith(website, { accounts: { claude: { kind: "account", id: "a-client" } } });
const onWork = projectWith(website, { accounts: { claude: { kind: "account", id: "a-work" } } });

/** The console whose sessions run on Codex, for the buttons that create one. */
const codexConsole: Console = { ...console_, default_agent: "codex" };

/** A window with `projects` and the readings `accountQuotas`, whose one console is `owner`: Hub, and an idle session of
 * each project's default agent beside it. */
function launchState(projects: Project[], accountQuotas: AccountQuota[], owner: Console = console_) {
  return {
    ...snapshotState({
      consoles: [owner],
      projects,
      sessions: [hub, ...projects.map((project) => sessionOf(`s-${project.id}`, console_.id, project.id, `${project.name} work`, "idle", { agent: project.default_agent ?? "claude" }))],
      settings,
      accountQuotas,
    }),
    agentAvailability: available,
  } satisfies Scenario["state"];
}

const openSessionDialog = (ui: Ui) => ui.press(ui.t("sidebar.project.openSession"));
const accountField = (ui: Ui, agent: string) => ui.t("dialog.agentSettings.account", { agent });

/** A Claude Code session that can be switched, with its sibling, on the default account. */
const switchState = (accountQuotas: AccountQuota[], onAccount?: Account) => ({
  ...snapshotState({
    consoles: [console_],
    projects: [website],
    sessions: [
      sessionOf("s-switch-hub", console_.id, undefined, "Release coordinator", "idle"),
      sessionOf("s-switch-work", console_.id, website.id, "Review the release checklist", "idle", onAccount && { account_id: onAccount.id, config_dir: onAccount.config_dir }),
      sessionOf("s-switch-bound", console_.id, website.id, "Verify the migration", "waiting_user", { bound_to: "s-switch-hub" }),
    ],
    settings,
    accountQuotas,
  }),
  agentAvailability: available,
}) satisfies Scenario["state"];
const openSwitchTo = (account: string) => [
  (ui: Ui) => ui.press(ui.t("sidebar.session.actions", { title: "Review the release checklist" })),
  (ui: Ui) => ui.press(ui.t("sidebar.session.switchAccount")),
  (ui: Ui) => ui.press(account),
];

/** A window whose project's sessions run on the provider that reports no plan quota, with its default account, Work and
 * Client (`withNoQuotaProvider`). */
const onNoQuotaProvider = withNoQuotaProvider(launchState([projectWith(website, { default_agent: NO_QUOTA_AGENT })], []));

/** `switchState` whose session to switch runs on that provider's default account. */
const noQuotaSwitchState = (() => {
  const base = switchState([]);
  const sessions = new Map(base.sessions);
  sessions.set("s-switch-work", { ...sessions.get("s-switch-work")!, agent: NO_QUOTA_AGENT });
  return withNoQuotaProvider({ ...base, sessions });
})();

/** Client is turning sharing of the default configuration on, 2 entries of 9 done: while that runs the daemon refuses a
 * session on it, whatever its quota. */
const clientChangingSharing = accountSharingOf([{ account: "a-client", progress: { share: true, phase: "changing", done: 2, total: 9, item: "skills/" } }]);

/** Work and Claude Code's default account turned off, Personal and Client left on: a session on Work, or one that would
 * inherit it, has two accounts to pass over. */
const claudeTurnedOff: Settings = {
  ...settings,
  disabled_default_accounts: ["claude"],
  accounts: accounts.map((account) => (account.id === "a-work" ? { ...account, disabled: true } : account)),
};

/** Codex's Team turned off, its default account left on: with the default account's own window used up, no Codex account
 * can open a session, for two different reasons. */
const codexTeamOff: Settings = {
  ...settings,
  accounts: accounts.map((account) => (account.id === "a-team" ? { ...account, disabled: true } : account)),
};

/** Client turned off as well as the default account and Work: the session's own account, Work, is off too, which only
 * stops new work on it. */
const claudeOnlyPersonalOn: Settings = {
  ...claudeTurnedOff,
  accounts: claudeTurnedOff.accounts.map((account) => (account.id === "a-client" ? { ...account, disabled: true } : account)),
};

/** Every Codex account turned off, the default one and Team. */
const codexTurnedOff: Settings = {
  ...settings,
  disabled_default_accounts: ["codex"],
  accounts: accounts.map((account) => (account.id === "a-team" ? { ...account, disabled: true } : account)),
};

/** Client's last sharing change did not finish and none runs now, so starting a session on it asks first. */
const clientIncomplete: Settings = {
  ...settings,
  accounts: accounts.map((account) => (account.id === "a-client" ? { ...account, share_default_config_incomplete: true } : account)),
};

/** Team's, Codex's second account, instead: the account whose sharing switch Settings is asked to show, on a tab other
 * than the first. */
const teamIncomplete: Settings = {
  ...settings,
  accounts: accounts.map((account) => (account.id === "a-team" ? { ...account, share_default_config_incomplete: true } : account)),
};
const onTeam = projectWith(searchApi, { accounts: { codex: { kind: "account", id: "a-team" } } });

/** The daemon refusing a session on Work, which it turned off since the window last heard. */
const refusedDisabled = {
  code: "account_disabled",
  params: { agent: "Claude Code", account: "Work" },
  message: "Work is disabled for Claude Code. Choose another account, or turn it back on in Settings → Agent accounts.",
};

/** Claude Code's readings with two accounts not logged in: Work, which never was, and Client, whose config directory
 * does not exist yet. The default account and Personal have theirs as `claudeQuotas` has them. The daemon refuses a session
 * on either, and the pickers list them but do not offer them. */
const signedOutQuotas: AccountQuota[] = [
  claudeQuotas[0],
  quotaOf("claude", "a-work", null, [], { unavailable: quotaFailure("quota_not_signed_in", { agent: "Claude Code" }, "Claude Code is not signed in: Error: not logged in") }),
  claudeQuotas[2],
  quotaOf("claude", "a-client", null, [], { unavailable: quotaFailure("quota_config_dir_missing", { agent: "Claude Code", dir: "/Users/dev/.claude-client" }, "The config directory does not exist") }),
];

/** Grok Build's one account, not logged in. */
const grokSignedOut: AccountQuota[] = [quotaOf("grok", null, null, [], { unavailable: quotaFailure("quota_not_signed_in", { agent: "Grok Build" }, "Grok Build is not signed in") })];

/** Codex with both its accounts not logged in. */
const codexSignedOut: AccountQuota[] = [
  quotaOf("codex", null, null, [], { unavailable: quotaFailure("quota_not_signed_in", { agent: "Codex" }, "Codex is not signed in") }),
  quotaOf("codex", "a-team", null, [], { unavailable: quotaFailure("quota_not_signed_in", { agent: "Codex" }, "Codex is not signed in") }),
];

/** Hub's own Codex handoff: the default account is spent and Team is not. */
const handoffQuotas: AccountQuota[] = [
  codexSpent[0],
  quotaOf("codex", "a-team", "pro", [quotaWindow("session", 30, 200), quotaWindow("weekly", 44, 3 * 24 * 60 + 60)]),
];

export const quotaGatingScenarios: Scenario[] = [
  {
    id: "dialog-new-session-quota-picker",
    group: GROUP,
    category: "normal",
    title: "New session, account picker with usage bars",
    description: "Website would run on Work, whose usage limit is reached, so the Claude Code account field opens on Default, the first account with usage left, and the open picker lists every account with a compact usage bar before its name: the session window's bar with the weekly window's thin one right under it. Default has plenty left and is selected; Work, at its limit, can still be chosen for a new session: its bars are grey instead of the agent's colour, its name is in the normal text colour and its reason sits under the name on two lines, \"Limit reached\" and when it resets; Personal is nearly empty; Client has no reading yet and shows an empty track.",
    state: launchState([onWork], claudeQuotas),
    steps: [openSessionDialog, (ui) => ui.press(accountField(ui, "Claude Code"))],
  },
  {
    id: "dialog-new-session-disabled-picker",
    group: GROUP,
    category: "normal",
    title: "New session, account picker with accounts turned off",
    description: "Website would run on Work, which is turned off, so the Claude Code account field opens on Personal, the first account that is on, with no alert. The open picker lists only the accounts that are on, Personal (selected) and Client, each with an empty usage track, none having a reading yet: Default and Work, turned off, are not listed at all.",
    state: { ...launchState([onWork], []), settings: claudeTurnedOff },
    steps: [openSessionDialog, (ui) => ui.press(accountField(ui, "Claude Code"))],
  },
  {
    id: "dialog-new-session-disabled-agents",
    group: GROUP,
    category: "normal",
    title: "New session, agents with every account turned off are hidden",
    description: "Chat Bot would run on Grok Build, whose only account is turned off. Codex's Default and Team accounts are also off. The dialog falls back to Claude Code, with no alert, and the open Agent list offers only Claude Code: both agents with no enabled account are absent.",
    state: {
      ...launchState([chat], []),
      settings: { ...codexTurnedOff, disabled_default_accounts: ["codex", "grok"] },
    },
    steps: [openSessionDialog, (ui) => ui.press(ui.t("dialog.session.agent"))],
  },
  {
    id: "dialog-new-session-all-accounts-disabled",
    group: GROUP,
    category: "exceptional",
    title: "New session, every agent's accounts are turned off",
    description: "Every added agent has all its accounts turned off. Opening a new session shows a failure modal saying no agent is available to open a session, with OK as its only footer button and a close button in the header that does what OK does (Escape and a click outside do nothing), instead of offering a disabled account.",
    state: {
      ...launchState([website], []),
      settings: { ...settings, disabled_default_accounts: [...FIXTURE_AGENTS], accounts: accounts.map((account) => ({ ...account, disabled: true })) },
    },
    steps: [openSessionDialog],
  },
  {
    id: "dialog-new-session-signed-out-picker",
    group: GROUP,
    category: "normal",
    title: "New session, account picker with accounts not logged in",
    description: "Website would run on Work, which is not logged in, so the Claude Code account field opens on Default, the first account that can run a session, with no alert. The open picker lists Default (selected), Work, Personal and Client, every one of them choosable: a session the user opens may be started on an account last read as logged out. Work and Client, whose last reading found them not logged in, keep the short reason \"Not logged in\" under their names, styled like the reason of an account at its limit, with a description saying the session may ask for a login; Personal has its usage reading.",
    state: launchState([onWork], signedOutQuotas),
    steps: [openSessionDialog, (ui) => ui.press(accountField(ui, "Claude Code"))],
  },
  {
    id: "dialog-new-session-signed-out-chosen",
    group: GROUP,
    category: "exceptional",
    title: "New session, an account not logged in chosen",
    description: "Work, whose last reading found it not logged in, has been picked in the Claude Code account field of the New conversation tab: it stays chosen and marked \"Not logged in\", the field is not marked invalid, and a warning Alert directly under it, titled \"Account Work was last read as logged out\", says the session opens all the same and its agent may ask for a login, then suggests logging in in the conversation view or choosing another account. Open is enabled.",
    state: launchState([website], signedOutQuotas),
    steps: [
      openSessionDialog,
      (ui) => ui.press(accountField(ui, "Claude Code")),
      (ui) => ui.press(describing("the Work account option, with its Not logged in reason", (name) => name.startsWith("Work") && name.includes(ui.t("accountChoice.signedOut.reason")))),
    ],
  },
  {
    id: "dialog-new-session-without-plan-quota-picker",
    group: GROUP,
    category: "normal",
    title: "New session, account picker of a provider with no plan quota",
    description: "Website would run on Terminal Agent, a provider that reports no plan quota, so the account field opens on Default and the open picker lists Default (selected), Work and Client with no usage bar or empty track before the names, which start at the left edge of each row. Client, whose last reading found it not logged in, can be chosen all the same and keeps the short reason \"Not logged in\" under its name; Work, whose sign-in cannot be told, has no reason.",
    state: onNoQuotaProvider,
    steps: [openSessionDialog, (ui) => ui.press(accountField(ui, NO_QUOTA_PROVIDER.label))],
  },
  {
    id: "dialog-new-session-quota-all-used-up",
    group: GROUP,
    category: "normal",
    title: "New session, every account of the agent has reached its limit",
    description: "Both of Codex's accounts have reached their limit (Default in its 5h window, Team in its weekly one), and the dialog still opens on Default: the account field shows its grey usage bar and no error, no Alert stands above the form and Open is enabled, since a session may be opened on an account at its limit.",
    state: launchState([searchApi], codexSpent),
    steps: [openSessionDialog],
  },
  {
    id: "dialog-new-session-incomplete-launch",
    group: GROUP,
    category: "exceptional",
    title: "New session, the account's last sharing change did not finish",
    description: "Website runs on Client, whose last sharing change did not finish, so Open asks first: a confirmation titled \"Start on this account\" opens over the session dialog, which stays behind it. It names Client and says its last sharing change did not finish, so the configuration and conversations may be incomplete and offers two buttons, View in Settings and, last, the primary Start anyway, which is not destructive and holds the focus; there is no Cancel, and the dialog's close button is the way to dismiss it. Switching a session's account, or resuming an interrupted session, onto such an account asks the same question.",
    state: { ...launchState([onClient], []), settings: clientIncomplete },
    steps: [openSessionDialog, (ui) => ui.confirm()],
  },
  {
    id: "terminal-not-running-bar",
    group: "Terminal",
    category: "normal",
    title: "Interrupted session selected and left not running",
    description: "The question about starting on Client was closed without answering, so nothing was resumed: the selected session keeps its last output on screen, with a \"Not running\" bar and a primary Resume button floating at the bottom, and its row and the title bar show the interrupted pause sign. Pressing Resume starts the session.",
    state: {
      ...snapshotState({
        consoles: [console_],
        projects: [website],
        sessions: [
          sessionOf("s-resume-incomplete", console_.id, website.id, "Port the importer to the new parser", "interrupted", { account_id: "a-client", config_dir: "/Users/dev/.claude-client" }),
        ],
        settings: clientIncomplete,
      }),
      agentAvailability: available,
    },
    steps: [
      (ui) => ui.press(ui.session("Port the importer to the new parser")),
      (ui) => ui.press(ui.t("common.close")),
      // The question's dialog holds the toggle inert, so the drawer a pick leaves up while the sidebar floats is
      // closed after it.
      (ui) => ui.closeDrawer(),
    ],
  },
  {
    id: "settings-accounts-from-incomplete-launch",
    group: "Settings",
    category: "exceptional",
    title: "Settings opened from the question about an account's unfinished sharing change",
    description: "Search API runs on Team, a Codex account whose last sharing change did not finish. Open asked first, and View in Settings was pressed: the launch is cancelled, the question and the session dialog beneath it are gone, and Settings is open on Agent accounts with the Codex tab selected and Team's Account settings in front. Team's Share default configuration switch, shown on, its position before the change, has the focus ring on it (as when View in Settings was pressed from the keyboard; after a mouse press or a tap there is no ring), and a warning triangle named \"Last sharing change\", for the last attempt to turn sharing off that did not finish, sits after it.",
    state: { ...launchState([onTeam], []), settings: teamIncomplete },
    steps: [
      openSessionDialog,
      (ui) => ui.confirm(),
      // A scripted press is no keyboard input, so the automatic move to the switch would draw no ring.
      (ui) => ui.focusControl(ui.t("dialog.incompleteLaunch.viewSettings")),
      (ui) => ui.key("Enter"),
    ],
  },
  {
    id: "dialog-new-session-disabled-refused",
    group: GROUP,
    category: "exceptional",
    title: "Session launch refused, the account was turned off",
    description: "Work was turned off elsewhere after this window last heard, so it still looks usable and the dialog opened on it. Opening is refused by the daemon: an error dialog opens over the session dialog, which stays behind it, names the account and the agent and says it is disabled so a session cannot be opened on it, then advises choosing another account or enabling this account again; a Manage accounts button beside OK opens Settings on Agent accounts. An account found not logged in is not refused here: the session opens on it all the same and says so in its terminal.",
    state: launchState([onWork], []),
    sessionOpenError: refusedDisabled,
    steps: [openSessionDialog, (ui) => ui.confirm()],
  },
  {
    id: "sidebar-session-switch-account-quota-menu",
    group: GROUP,
    category: "normal",
    title: "Switch account menu, an account at its limit",
    description: "The row's Switch account submenu lists Default (current), Work, Personal and Client; each account shows its compact usage bar in place of the key icon, as in the account picker. Work, whose session limit is reached, is greyed out and cannot be chosen, with its reason on two lines under its name, \"Limit reached\" and when it resets (arrow keys still reach it, and its accessible name carries the reason); Personal, nearly spent, and Client, not read yet (an empty track), can be chosen. Work's name is long enough to be clipped at the menu's edge, and with the pointer resting on it a tooltip (drawn over the Default row) carries the full name while the greyed-out row stays unlit. An account whose sharing change is running is greyed out the same way, without a reason.",
    state: { ...switchState(claudeQuotas), settings: longWorkNameSettings },
    steps: [
      (ui) => ui.press(ui.t("sidebar.session.actions", { title: "Review the release checklist" })),
      (ui) => ui.press(ui.t("sidebar.session.switchAccount")),
      (ui) => ui.hoverMenuLabel(longWorkName, longWorkName),
    ],
  },
  {
    id: "sidebar-session-switch-account-quota-plain-menu",
    group: GROUP,
    category: "normal",
    title: "Switch account menu, an account at its limit, nothing hovered",
    description: "The row's Switch account submenu lists Default (current), Work, Personal and Client, each with its compact usage bar. Work, whose session limit is reached, is greyed out and cannot be chosen, with \"Limit reached\" and when it resets under its name; Personal, nearly spent, and Client, not read yet, can be chosen. Unlike \"Switch account menu, an account at its limit\", whose Work name is clipped and shows a tooltip over the list, every name here is plain and the pointer rests on no row, so no tooltip is drawn.",
    state: switchState(claudeQuotas),
    steps: [
      (ui) => ui.press(ui.t("sidebar.session.actions", { title: "Review the release checklist" })),
      (ui) => ui.press(ui.t("sidebar.session.switchAccount")),
    ],
  },
  {
    id: "sidebar-session-switch-account-signed-out-menu",
    group: GROUP,
    category: "normal",
    title: "Switch account menu, accounts not logged in",
    description: "The row's Switch account submenu lists Default (current), Work, Personal and Client. Work and Client, whose last reading found them not logged in, are greyed out and cannot be chosen, with the short reason \"Not logged in\" under each name, in the style of an account at its limit (arrow keys still reach them; the accessible name stays the account's name and its description reads \"Unavailable until it is logged in\"); Personal can be chosen.",
    state: switchState(signedOutQuotas),
    steps: [
      (ui) => ui.press(ui.t("sidebar.session.actions", { title: "Review the release checklist" })),
      (ui) => ui.press(ui.t("sidebar.session.switchAccount")),
    ],
  },
  {
    id: "sidebar-session-switch-account-without-plan-quota-menu",
    group: GROUP,
    category: "normal",
    title: "Switch account menu, a provider with no plan quota",
    description: "The row's Switch account submenu of a Terminal Agent session, a provider that reports no plan quota, lists Default (current), Work and Client with a blank space where the other menus draw the usage bar, so the names line up with them and no bar or key icon is drawn. Client, whose last reading found it not logged in, is greyed out and cannot be chosen, with the short reason \"Not logged in\" under its name; Work can be chosen.",
    state: noQuotaSwitchState,
    steps: [
      (ui) => ui.press(ui.t("sidebar.session.actions", { title: "Review the release checklist" })),
      (ui) => ui.press(ui.t("sidebar.session.switchAccount")),
    ],
  },
  {
    id: "sidebar-session-switching-menu",
    group: GROUP,
    category: "normal",
    title: "Menu of a session switching its account",
    description: "Verify the migration, bound to Release coordinator, reads interrupted while the daemon holds it for its account switch. In its menu, Hand off and Unbind are greyed out with no reason under their names, since the switch ends on its own; in the Switch account submenu, Default stays marked as current and Work, Personal and Client are greyed out the same way and cannot be chosen.",
    state: (() => {
      const base = switchState([]);
      const sessions = new Map(base.sessions);
      sessions.set("s-switch-bound", { ...sessions.get("s-switch-bound")!, status: "interrupted" });
      return switchingAccount({ ...base, sessions }, ["s-switch-bound"]);
    })(),
    steps: [
      (ui) => ui.press(ui.t("sidebar.session.actions", { title: "Verify the migration" })),
      (ui) => ui.press(ui.t("sidebar.session.switchAccount")),
    ],
  },
  {
    id: "sidebar-session-switch-account-sharing-own-menu",
    group: GROUP,
    category: "exceptional",
    title: "Switch account menu, the session's own account is changing its sharing",
    description: "The row's session is on Client, whose sharing change is running, so the daemon would refuse to move it away or hand it off. Every other entry in the Switch account submenu, Default, Work and Personal, is greyed out with no reason under its name and cannot be chosen; Client stays marked as current. In the menu behind it, Hand off is disabled the same way.",
    state: { ...switchState([], accounts[2]), accountSharing: clientChangingSharing },
    steps: [
      (ui) => ui.press(ui.t("sidebar.session.actions", { title: "Review the release checklist" })),
      (ui) => ui.press(ui.t("sidebar.session.switchAccount")),
    ],
  },
  {
    id: "sidebar-session-switch-account-disabled-menu",
    group: GROUP,
    category: "normal",
    title: "Switch account menu, accounts turned off",
    description: "The session runs on Work, which is turned off, and keeps running: Work stays in the Switch account submenu, marked as current and neither greyed out nor labelled, since turning an account off does not touch the sessions already on it. Personal, which is on, is listed and can be chosen; Default and Client, turned off, are not listed at all.",
    state: { ...switchState([], accounts[0]), settings: claudeOnlyPersonalOn },
    steps: [
      (ui) => ui.press(ui.t("sidebar.session.actions", { title: "Review the release checklist" })),
      (ui) => ui.press(ui.t("sidebar.session.switchAccount")),
    ],
  },
  {
    id: "dialog-switch-account-disabled",
    group: GROUP,
    category: "exceptional",
    title: "Switch account, the account turned out disabled",
    description: "The menu offered Client, and it was turned off after the menu was built (here by the steps, as another window would). The dialog shows no Alert and Switch is enabled; pressing it is refused here, and the refusal is an error alert dialog over the switch dialog, saying Account Client is disabled so a session cannot use it, then advising to choose another account or enable this account again; a Manage accounts button beside OK opens Settings on Agent accounts. The switch dialog stays open behind it. An account found not logged in is refused in the same dialog, with the same button.",
    state: switchState([]),
    steps: [...openSwitchTo("Client"), settingsUpdated((settings) => ({ ...settings, accounts: settings.accounts.map((account) => account.id === "a-client" ? { ...account, disabled: true } : account) })), (ui) => ui.confirm()],
  },
  {
    id: "dialog-switch-account-quota-used-up",
    group: GROUP,
    category: "exceptional",
    title: "Switch account, the account turned out to be at its limit",
    description: "The menu offered Work, and its reading landed after: the dialog shows no Alert and Switch is enabled. Pressing it is refused here, and the refusal is an error alert dialog over the switch dialog, saying Work cannot be used for now, with the limit reason and reset time. The switch dialog stays open behind it.",
    state: switchState([]),
    steps: [...openSwitchTo("Work"), (ui) => ui.setAccountQuotas(claudeQuotas), (ui) => ui.confirm()],
  },
  {
    id: "dialog-handoff-quota-picker",
    group: GROUP,
    category: "normal",
    title: "Hand off, the inherited Codex account has reached its limit",
    description: "Hub hands off to Codex, whose default account has reached its limit: the field opens on Team, the account with usage left, and the open picker lists the default account unselectable, its name in the secondary text colour, its bars grey and its reason under the name on two lines, \"Limit reached\" and when it resets.",
    state: launchState([], handoffQuotas),
    steps: [
      (ui) => ui.press(ui.t("sidebar.session.actions", { title: hub.title })),
      (ui) => ui.press(ui.t("sidebar.session.handoff")),
      (ui) => ui.press(accountField(ui, "Codex")),
    ],
  },
  {
    id: "dialog-handoff-quota-all-used-up",
    group: GROUP,
    category: "exceptional",
    title: "Hand off, the only Codex account has reached its limit",
    description: "Hub hands off to Codex, which has only its default account, and that has reached its limit: Hand off is disabled and the Hand off to field is marked invalid, with its own error under the pair naming the unavailable account and giving the limit reason and reset time. The account picker beside the agent select holds that one account, Default, with its two-layer usage bar drawn grey, the 5h bar empty over the part-filled weekly one, and the picker stays closed.",
    state: { ...launchState([], [codexSpent[0]]), settings: { ...settings, accounts: accounts.filter((account) => account.agent === "claude") } },
    steps: [
      (ui) => ui.press(ui.t("sidebar.session.actions", { title: hub.title })),
      (ui) => ui.press(ui.t("sidebar.session.handoff")),
    ],
  },
  {
    id: "sidebar-quick-create-no-account",
    group: GROUP,
    category: "exceptional",
    held: true,
    title: "Quick create, the default agent's accounts not logged in or turned off",
    description: "With the modifier held the new-session buttons are bolts. The console's sessions run on Codex, the default agent: its default account is not logged in and Team is turned off, so no Codex account can open a session. The bolt in the sidebar header looks disabled but can be focused and hovered: the pointer rests on it and its tooltip is the short reason \"No available account\", while its accessible name stays \"New console session with defaults\"; pressing it does nothing. Search API's project row has the same disabled bolt, whose tooltip shows the same reason on hover.",
    state: { ...launchState([searchApi], [codexSignedOut[0]], codexConsole), settings: codexTeamOff },
    // The "+" is still plain while the steps run: the modifier is pressed after them, and the open tooltip then reads the reason.
    steps: [(ui) => ui.hoverTooltip(ui.t("sidebar.consoleSessions.new"))],
  },
  {
    id: "sidebar-quick-create-unavailable",
    group: GROUP,
    category: "exceptional",
    title: "Quick create refused, no agent has an available account",
    description: "Automatic account selection is on, but none of the added agents can open a session. Pressing New console session with the modifier opens a short error dialog: \"No account is currently available to open a session.\" It offers OK, with no recovery advice or account-management action.",
    state: {
      ...launchState([searchApi], [...codexSignedOut, ...grokSignedOut, { ...signedOutQuotas[1], account: "a-personal" }], codexConsole),
      settings: {
        ...settings,
        auto_select_account: true,
        disabled_default_accounts: ["claude"],
        accounts: accounts.map((account) => account.agent === "claude" && account.id !== "a-client" && account.id !== "a-personal" ? { ...account, disabled: true } : account),
      },
      accountSharing: clientChangingSharing,
    },
    steps: [(ui) => ui.pressWithModifier(ui.t("sidebar.consoleSessions.new"))],
  },
  {
    id: "focus-console-session-quota-quick-menu",
    group: FOCUS_GROUP,
    category: "exceptional",
    held: "from-start",
    title: "Quick create menu with accounts at their limit and not logged in",
    description: "With the modifier held, the project chooser opened from the focus header is in its quick form. Search API, whose default agent (Codex) has all its accounts at their limit, is offered like Website, since a session may be opened on an account at its limit. Chat Bot, whose default agent (Grok Build) has its only account not logged in, is greyed out and cannot be chosen, with the short reason \"No available account\" under its name.",
    state: launchState([onWork, searchApi, chat], [...claudeQuotas, ...codexSpent, ...grokSignedOut]),
    preferences: { sidebarConsole: console_.id, sidebarFocus: `consoleSession:${hub.id}` },
    // Named plain or quick: the viewer's Released choice leaves the modifier up, which names it plain.
    steps: [(ui) => ui.press(describing("The focus header's new-session button, plain or quick", (name) => name === ui.t("sidebar.focus.newSession") || name === ui.t("sidebar.focus.newSessionQuick")))],
  },
];
