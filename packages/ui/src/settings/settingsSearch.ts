import { booleanSetting, type BooleanField } from "../configuration/booleanSettings";
import { KEEP_AWAKE_WHEN, KEEP_AWAKE_WHEN_DESCRIPTION } from "../configuration/keepAwakeWhen";
import { appConfig } from "../appConfig";
import { DEVELOPMENT_CHOICES, GIT_WORKFLOW_ITEMS } from "../git/gitWorkflow";
import type { PlainMessageKey, Translate } from "../i18n/catalog";
import { sendKeyDescription } from "../composer/sendKeyNames";
import { daemonOs } from "../i18n/platformTerms";
import type { Language } from "../i18n/languages";
import { windowKind, type PlatformAdapter } from "../platform";
import { accessControls } from "./remoteAccessOffered";
import type { HostInfo, RemoteAccess, Settings } from "../protocol";
import { SESSION_ORDER_WORDS } from "../sessions/orderWording";
import { ALL_COMMANDS, clientCapabilities, isAvailable, SHORTCUT_GROUPS } from "../shortcuts/commands";
import { anyServing, hasBrowserPort, servedBrowserAddress, servedConnection, servedForwardCommand } from "./accessState";
import { COMMAND_LINE_DIRECTORIES, COMMAND_LINE_TOOL } from "./commandLineTool";
import type { SettingsSectionId } from "./sections";
import { sshServerWords } from "./sshServerWords";

/** What decides which settings a section shows: the platform's capabilities, whether the daemon's host can be held
 * awake, whether the daemon is a desktop application's own, the daemon's settings, and what the reads of the system
 * that some of them wait on have answered. */
export interface SettingsSearchContext {
  platform: PlatformAdapter;
  keepAwake: boolean;
  /** Whether the daemon is a desktop application's own, as it says of itself in its snapshot (`host.application`);
   * absent until it has said. */
  applicationDaemon?: boolean;
  settings: Settings;
  /** The settings the daemon did not send (`State.unsentSettings`), whose controls are not offered. */
  unsentSettings: readonly (keyof Settings)[];
  /** Where remote access and browser access stand, which decides what the Access section shows
   * beyond its switches (null where the daemon offers none, when the section is not listed at all). */
  remoteAccess: RemoteAccess | null;
  accessVia?: HostInfo["access_via"];
  direct?: boolean;
  externalMcp?: boolean;
  /** What each read says of the settings that wait on it, as the section decides it (see `searchReads`): a row with
   * no capability to read from is never counted, and one with it is counted from the answer on. */
  reads: {
    /** The launch-at-login row is on screen. */
    launchAtLogin: boolean;
    /** The permission rows are on screen. */
    macosPermissions: boolean;
    /** The permissions could not be read, so the section shows an alert in place of the rows. */
    macosPermissionsUnreadable: boolean;
  };
}

/** A part of an entry's text: a message, or one worded with parameters that are not the user's to change. */
type SearchText = PlainMessageKey | ((t: Translate) => string);

/** One thing a search can find in a section: a row (`SettingRow` given the same `searchId`) or a block of the
 * section's own (`SettingsSearchBlock`). Its text is its name and every wording its description can take, together
 * with the heading of its group (the `title` of the `SettingsGroup` it sits in, which the row inherits) and its
 * section's name. A description that follows the row's value (a switch's position, a choice) is searched in all its
 * wordings, so that changing the value while searching never takes the row out from under the user. A block's
 * `description` lists the words it is found by, whether or not the block shows them. `shown` says
 * whether the section renders it in this context; one it renders in every context has none. */
export interface SettingsSearchEntry<Id extends string = string> {
  id: Id;
  label: SearchText;
  description?: readonly SearchText[];
  /** The heading of the group the entry sits in, or the one its context puts it in. */
  group?: PlainMessageKey | ((context: SettingsSearchContext) => PlainMessageKey);
  shown?: (context: SettingsSearchContext) => boolean;
}

/** The entry of a switch the daemon holds, worded as `DaemonSwitchSetting` words it: its id is the field. Its help tip's
 * text is not shown on the row, so it is not searched. Like the row, it is shown only where the daemon sends the
 * setting, and then where `shown` says. */
function daemonSwitch<F extends BooleanField>(field: F, group?: PlainMessageKey, shown?: (context: SettingsSearchContext) => boolean): SettingsSearchEntry<F> {
  const { label, description } = booleanSetting(field);
  return { id: field, label, description: [description.on, description.off], group, shown: (context) => !context.unsentSettings.includes(field) && (shown?.(context) ?? true) };
}

/** The entry of an item of the Git workflow that is a switch, worded in either position as `GitSection` words it. */
function gitWorkflowSwitch<I extends "squash_before_delivery" | "rebase_before_delivery" | "revert_gate">(item: I, group: PlainMessageKey, shown?: (context: SettingsSearchContext) => boolean): SettingsSearchEntry<`git_workflow.${I}`> {
  const { label, description } = GIT_WORKFLOW_ITEMS[item];
  return { id: `git_workflow.${item}`, label, description: [description.on, description.off], group, shown };
}

const STARTUP: PlainMessageKey = "settings.general.group.startup";
const WINDOW: PlainMessageKey = "settings.general.group.window";
const COMMAND_LINE: PlainMessageKey = "settings.general.group.commandLine";
const POWER: PlainMessageKey = "settings.general.group.power";
const CONVERSATION: PlainMessageKey = "settings.general.group.conversation";
const TERMINALS: PlainMessageKey = "settings.general.group.terminals";
const SESSIONS_NOTIFICATIONS: PlainMessageKey = "sidebar.sessions";
const SCHEDULED_TASKS_NOTIFICATIONS: PlainMessageKey = "scheduledTasks.label";
const REPOSITORY: PlainMessageKey = "settings.git.group.repository";
const DEVELOPMENT: PlainMessageKey = "settings.git.group.development";
const PROTECTION: PlainMessageKey = "settings.git.group.protection";
const SORTING: PlainMessageKey = "settings.sort.group";
const browsers: PlainMessageKey = "settings.remoteAccess.group.browsers";
const appGroup: PlainMessageKey = "settings.remoteAccess.group.app";
const loginGroup: PlainMessageKey = "settings.remoteAccess.group.login";

function networkAccess<const Id extends string>(entries: SettingsSearchEntry<Id>[]): SettingsSearchEntry<Id>[] {
  return entries.map((entry) => ({
    ...entry,
    shown: (context) => accessControls(context).network && (entry.shown?.(context) ?? true),
  }));
}

/** Whether sessions work on a branch of their own, without which the Git section hides the items that shape it. */
const ownBranch = ({ settings }: SettingsSearchContext) => settings.git_workflow.development !== "in_place";

/** The entry of the "Clean up before uninstalling" row under one of its wordings, in the windows that word it so. */
function uninstallCleanup(description: PlainMessageKey, shown: (context: SettingsSearchContext) => boolean): SettingsSearchEntry<"cleanup.uninstall"> {
  return { id: "cleanup.uninstall", label: "settings.uninstall.row.label", description: [description], shown };
}

/** The wordings of the send key's description: Enter sends, or the primary modifier and Enter does, which a Mac names
 * ⌘ and another keyboard Ctrl. */
const SEND_KEY_WORDINGS = [["enter", "control"], ["primary_enter", "meta"], ["primary_enter", "control"]] as const;

/**
 * What a search can find in each section, in the order the section shows it. The rows a section renders carry the
 * same ids (`searchId`), so a section that is not rendered is still counted from here; `settingsSearch.test.tsx`
 * renders every section and holds the two to each other. A list whose entries are the user's own data (the accounts
 * of each agent, the trusted folders) is one block, found by its section's name and its own heading or lead rather
 * than by its contents.
 */
const INDEX = {
  general: [
    { id: "language", label: "settings.language.label", description: ["settings.language.sharedDescription"] },
    ...(["sessions", "activeProjects", "inactiveProjects"] as const).map((part): SettingsSearchEntry<`session-order.${typeof part}`> => ({
      id: `session-order.${part}`,
      label: SESSION_ORDER_WORDS[part].label,
      description: [SESSION_ORDER_WORDS[part].description],
      group: SORTING,
    })),
    { id: "session-composer", label: "settings.composer.label", description: ["settings.composer.description"], group: CONVERSATION },
    {
      id: "composer-send-key",
      label: "settings.composerSendKey.label",
      // Worded by each key and modifier the row can name, since the entry does not know which keyboard it is read on.
      description: SEND_KEY_WORDINGS.map(([sendKey, modifier]) => (t: Translate) => sendKeyDescription(sendKey, t, { modifier }, false)),
      group: CONVERSATION,
    },
    daemonSwitch("auto_close_idle_shell_terminals", TERMINALS),
    daemonSwitch("keep_awake", POWER, ({ keepAwake }) => keepAwake),
    {
      id: "keep_awake_when",
      label: "settings.keepAwake.when.label",
      description: KEEP_AWAKE_WHEN.map((when) => KEEP_AWAKE_WHEN_DESCRIPTION[when]),
      group: POWER,
      shown: ({ keepAwake, settings }) => keepAwake && settings.keep_awake,
    },
    {
      id: "run-in-background",
      label: "settings.background.label",
      description: ["settings.background.description.on", "settings.background.description.off", "settings.background.description.onIconHidden", "settings.background.description.offIconHidden"],
      group: WINDOW,
      shown: ({ platform }) => platform.backgroundRun !== undefined,
    },
    {
      id: "menu-bar-icon",
      label: "settings.menuBarIcon.label",
      description: ["settings.menuBarIcon.description.on", "settings.menuBarIcon.description.off", "settings.menuBarIcon.description.offInBackground"],
      group: WINDOW,
      shown: ({ platform }) => platform.statusItem?.setVisible !== undefined,
    },
    {
      id: "launch-at-login",
      label: "settings.launchAtLogin.label",
      description: [
        "settings.launchAtLogin.description.on",
        "settings.launchAtLogin.description.off",
        "settings.launchAtLogin.description.entry.on",
        "settings.launchAtLogin.description.entry.off",
        "settings.launchAtLogin.description.requiresApproval",
      ],
      group: STARTUP,
      shown: ({ platform, reads }) => platform.launchAtLogin !== undefined && reads.launchAtLogin,
    },
    daemonSwitch("resume_sessions_on_start", STARTUP),
    {
      id: "command-line",
      label: "settings.commandLine.label",
      description: [
        (t) => t("settings.commandLine.description", { command: COMMAND_LINE_TOOL }),
        (t) =>
          t("settings.commandLine.state.installAdds", {
            command: COMMAND_LINE_TOOL,
            systemDirectory: COMMAND_LINE_DIRECTORIES.system,
            userDirectory: COMMAND_LINE_DIRECTORIES.user,
          }),
      ],
      group: COMMAND_LINE,
      shown: ({ platform }) => platform.commandLine !== undefined,
    },
  ],
  appearance: [
    { id: "theme", label: "settings.theme.label", description: ["settings.theme.description"] },
    { id: "accent-color", label: "settings.accentColor.label", description: ["settings.accentColor.description"] },
    { id: "markdown-style", label: "settings.markdownStyle.label", description: ["settings.markdownStyle.description"] },
    { id: "terminal-font-size", label: "settings.terminalFontSize.label", description: ["settings.terminalFontSize.description"] },
    { id: "terminal-scroll-speed", label: "settings.terminalScrollSpeed.label", description: ["settings.terminalScrollSpeed.description"] },
  ],
  git: [
    { id: "clone-dir", label: "settings.cloneDir.label", description: ["settings.cloneDir.description.gitUrl"], group: REPOSITORY },
    daemonSwitch("auto_pull_repositories", REPOSITORY),
    {
      id: "git_workflow.development",
      label: GIT_WORKFLOW_ITEMS.development.label,
      description: DEVELOPMENT_CHOICES.map((choice) => choice.description),
      group: DEVELOPMENT,
    },
    gitWorkflowSwitch("squash_before_delivery", DEVELOPMENT, ownBranch),
    gitWorkflowSwitch("rebase_before_delivery", DEVELOPMENT, ownBranch),
    { id: "git_workflow.delivery", label: GIT_WORKFLOW_ITEMS.delivery.label, description: [GIT_WORKFLOW_ITEMS.delivery.description], group: DEVELOPMENT, shown: ownBranch },
    gitWorkflowSwitch("revert_gate", PROTECTION),
  ],
  accounts: [
    daemonSwitch("auto_select_account"),
    daemonSwitch("auto_switch_on_usage_limit"),
    daemonSwitch("auto_start_quota_windows"),
    // The agents' tabs and each one's accounts: the user's own, so found by name only as a whole.
    { id: "accounts.agents", label: "settings.accounts.agents" },
  ],
  "agent-permissions": [
    daemonSwitch("auto_approve_session_requests"),
    daemonSwitch("auto_approve_resume_requests"),
    daemonSwitch("auto_approve_branch_claims"),
    daemonSwitch("auto_approve_extension_changes"),
    daemonSwitch("auto_approve_account_switches"),
    daemonSwitch("auto_approve_handoffs"),
    daemonSwitch("auto_approve_scheduled_task_changes"),
    daemonSwitch("ask_questions_as_choices"),
    daemonSwitch("keep_sessions_in_own_project"),
  ],
  // The folders are the user's own, so the list is found as a whole, by the section's name and its lead.
  "trusted-folders": [{ id: "trusted-folders.list", label: "settings.section.trustedFolders", description: ["settings.trusted.description"] }],
  permissions: [
    {
      id: "permissions.screenRecording",
      label: "settings.permissions.screenRecording.label",
      description: ["settings.permissions.screenRecording.description"],
      shown: ({ platform, reads }) => platform.macosPermissions !== undefined && reads.macosPermissions,
    },
    {
      id: "permissions.accessibility",
      label: "settings.permissions.accessibility.label",
      description: ["settings.permissions.accessibility.description"],
      shown: ({ platform, reads }) => platform.macosPermissions !== undefined && reads.macosPermissions,
    },
    // What the section shows in place of the rows when the read failed, found by what the rows would have been.
    {
      id: "permissions.unreadable",
      label: "settings.permissions.unreadable.title",
      description: [
        "settings.permissions.unreadable",
        "settings.permissions.screenRecording.label",
        "settings.permissions.screenRecording.description",
        "settings.permissions.accessibility.label",
        "settings.permissions.accessibility.description",
      ],
      shown: ({ platform, reads }) => platform.macosPermissions !== undefined && reads.macosPermissionsUnreadable,
    },
  ],
  // Index the same switches, states and device actions as the authenticated connection can use.
  "remote-access": [
    {
      id: "remote-access.mcp", group: "settings.externalMcp.label", label: "settings.externalMcp.allow",
      description: ["settings.externalMcp.portLabel", "settings.externalMcp.portChange", "settings.remoteAccess.port.change", "settings.externalMcp.lead", "settings.externalMcp.access", "settings.externalMcp.on", "settings.externalMcp.off", "settings.externalMcp.address", "settings.externalMcp.issue", "settings.externalMcp.copyConfig", "settings.externalMcp.tokens",
        "settings.externalMcp.local", "settings.externalMcp.internet", "settings.externalMcp.refresh", "settings.externalMcp.setup", "settings.externalMcp.first", "settings.externalMcp.secure", "settings.externalMcp.internetRisk", "settings.externalMcp.invalidTitle", "settings.externalMcp.invalid", "settings.externalMcp.refusedTitle", "settings.externalMcp.refused", "settings.externalMcp.replacedTitle", "settings.externalMcp.replaced", "settings.externalMcp.signingTitle", "settings.externalMcp.signing", "settings.externalMcp.changedTitle", "settings.externalMcp.changed", "settings.externalMcp.publicAddress", "settings.externalMcp.allowInternet", "settings.externalMcp.shareOff", "settings.externalMcp.share", "settings.externalMcp.previous"],
      shown: ({ externalMcp, platform }) => externalMcp === true && platform.kind !== "browser" && windowKind() !== "remote",
    },
    {
      id: "remote-access.direct", group: "settings.direct.label", label: "settings.direct.allow",
      description: ["settings.direct.off", "settings.direct.on", "settings.direct.service", "settings.direct.pair", "settings.direct.devices", "settings.direct.authorityUnnamed", "settings.direct.restore"],
      shown: (context) => context.direct === true && accessControls(context).directSwitch,
    },
    {
      id: "remote-access.direct", group: "settings.direct.label", label: "settings.direct.label",
      description: ["settings.direct.service", "settings.direct.devices", "settings.direct.authorityUnnamed", "settings.direct.restore"],
      shown: (context) => context.direct === true && !accessControls(context).direct,
    },
    {
      id: "remote-access.direct", group: "settings.direct.label", label: "settings.direct.label",
      description: ["settings.direct.service", "settings.direct.pair", "settings.direct.devices", "settings.direct.authorityUnnamed", "settings.direct.restore"],
      shown: (context) => context.direct === true && context.accessVia === "direct",
    },
    ...networkAccess([
      {
        id: "remote-access.remote-login",
        label: (t) => t(sshServerWords(daemonOs()).label),
        // Said for the application alone, or for the application and a browser where the daemon has a browser port.
        description: ["settings.remoteAccess.sshBoth", "settings.remoteAccess.sshApp"],
        group: loginGroup,
        shown: (context) => accessControls(context).local,
      },
      {
        id: "remote-access.password",
        label: "settings.remoteAccess.password.label",
        description: ["settings.remoteAccess.password.description", "settings.remoteAccess.password.descriptionThere"],
        group: loginGroup,
        shown: ({ remoteAccess }) => servedConnection(remoteAccess) !== null,
      },
      { id: "remote-access.allow", label: "settings.remoteAccess.allow.label", description: ["settings.remoteAccess.allow.ways.on", "settings.remoteAccess.allow.ways.off", "settings.remoteAccess.readOnly.remote.on", "settings.remoteAccess.allow.there"], group: appGroup, shown: (context) => accessControls(context).ssh },
      // The state of remote access in a remote window, in place of the switch.
      {
        id: "remote-access.remote-state",
        label: "settings.remoteAccess.readOnly.remote.label",
        description: ["settings.remoteAccess.readOnly.remote.on", "settings.remoteAccess.readOnly.remote.off", "settings.remoteAccess.readOnly.remote.always"],
        group: appGroup,
        shown: (context) => !accessControls(context).ssh,
      },
      // What the section says in place of the connection details when remote access could not serve, found by its reasons.
      {
        id: "remote-access.failed",
        label: "settings.remoteAccess.failed.titleWays",
        description: [
          "settings.remoteAccess.failed.titleWaysThere",
          "settings.remoteAccess.failed.noUi",
          "settings.remoteAccess.failed.notPrivateApp",
          "settings.remoteAccess.failed.notPrivateThere",
          "settings.remoteAccess.failed.socketFailedApp",
          "settings.remoteAccess.failed.ownerKeyFailedApp",
          "settings.remoteAccess.failed.pipeFailed",
          "settings.remoteAccess.failed.pipeFailedThere",
        ],
        group: appGroup,
        shown: ({ remoteAccess }) => remoteAccess?.failure != null,
      },
      {
        id: "remote-access.connection",
        label: "settings.remoteAccess.connection.label",
        // Said with the host as a token to press, and without it for a daemon that cannot give the details at another host.
        description: ["remoteDaemons.form.port", ...(["description", "descriptionPick"] as const).map((wording) => (t: Translate) => t(`settings.remoteAccess.connection.${wording}`, { addRemoteDaemon: t("remoteDaemons.add"), ssh: t("remoteDaemons.direct.ssh"), fillIn: t("remoteDaemons.form.details.fill") }))],
        group: appGroup,
        shown: ({ remoteAccess }) => servedConnection(remoteAccess) !== null,
      },
      // The state of browser access in a remote window, in place of its switch and port.
      {
        id: "remote-access.browser-state",
        label: "settings.remoteAccess.readOnly.browser.label",
        description: ["settings.remoteAccess.readOnly.browser.on", "settings.remoteAccess.readOnly.browser.off"],
        group: browsers,
        shown: (context) => !accessControls(context).browser && hasBrowserPort(context.remoteAccess),
      },
      { id: "remote-access.browser-allow", label: "settings.remoteAccess.browserAccess.label", description: ["settings.remoteAccess.browserScopeOn", "settings.remoteAccess.browserScope", "settings.remoteAccess.browser.there", "settings.remoteAccess.readOnly.browser.on"], group: browsers, shown: (context) => accessControls(context).browser && hasBrowserPort(context.remoteAccess) },
      // What the section says in place of the address when the browser port could not be served, found by its reasons.
      {
        id: "remote-access.browser-failed",
        label: "settings.remoteAccess.failed.titleBrowser",
        description: [
          "settings.remoteAccess.failed.noUi",
          "settings.remoteAccess.failed.ownerKeyFailed",
          "settings.remoteAccess.failed.portInUse",
          "settings.remoteAccess.failed.portIsDaemons",
          "settings.remoteAccess.failed.portInUseThere",
          "settings.remoteAccess.failed.portIsDaemonsThere",
          "settings.remoteAccess.failed.portFailed",
          "settings.remoteAccess.failed.changePort",
        ],
        group: browsers,
        shown: ({ remoteAccess }) => remoteAccess?.browser_failure != null,
      },
      // The current port is the row's value, not searched.
      { id: "remote-access.browser-port", label: "settings.remoteAccess.port.label", description: ["settings.remoteAccess.portChange", "settings.remoteAccess.port.label"], group: browsers, shown: (context) => accessControls(context).browser && hasBrowserPort(context.remoteAccess) },
      // The address for a browser on this computer, shown where the daemon serves the browser at its own port.
      {
        id: "remote-access.browser-local",
        label: "settings.remoteAccess.openHere",
        description: ["settings.remoteAccess.local.description"],
        group: browsers,
        shown: (context) => accessControls(context).local && servedBrowserAddress(context.remoteAccess) !== null,
      },
      {
        id: "remote-access.browser-forward",
        label: "settings.remoteAccess.openOther",
        // Said with another address to press, and where there is none listed, with `<server>` to press.
        description: ["settings.remoteAccess.forwardStep", "settings.remoteAccess.forward.copy", "settings.remoteAccess.stepTwoRemote", "settings.remoteAccess.stepTwo", (t) => t("settings.remoteAccess.forward.descriptionNone", { server: "<server>" })],
        group: browsers,
        shown: ({ remoteAccess }) => servedForwardCommand(remoteAccess) !== null,
      },
      // Step 2 points at the local address above rather than repeating it.
      {
        id: "remote-access.browser-address",
        label: "settings.remoteAccess.address.labelAbove",
        // A remote window has no Local address row to point at, so it words the step with the address itself.
        description: [(t) => t("settings.remoteAccess.address.descriptionAbove", { localAddress: t("settings.remoteAccess.openHere") }), "settings.remoteAccess.address.descriptionHere"],
        group: browsers,
        shown: ({ remoteAccess }) => servedBrowserAddress(remoteAccess) !== null && servedForwardCommand(remoteAccess) === null,
      },
      // The owner key is shared by the two ways in, so the row is there while either serves.
      {
        id: "remote-access.rotate",
        label: "settings.remoteAccess.rotate.label",
        // Said for another computer's app alone where the daemon has no browser port.
        description: ["settings.remoteAccess.rotate.descriptionShared", "settings.remoteAccess.rotate.descriptionApp"],
        group: ({ remoteAccess }) => hasBrowserPort(remoteAccess) ? "settings.remoteAccess.group.key" : "settings.remoteAccess.group.sshKey",
        shown: (context) => accessControls(context).rotate && anyServing(context.remoteAccess),
      },
    ]),
  ],
  // Its description is where notifications stand, not what the setting does, so it is not searched.
  notifications: [
    { id: "notifications", label: "settings.notifications.label" },
    daemonSwitch("notify_session_waiting", SESSIONS_NOTIFICATIONS),
    daemonSwitch("notify_scheduled_task_failed", SCHEDULED_TASKS_NOTIFICATIONS),
    daemonSwitch("notify_scheduled_task_condition_not_met", SCHEDULED_TASKS_NOTIFICATIONS),
    daemonSwitch("notify_scheduled_task_started", SCHEDULED_TASKS_NOTIFICATIONS),
  ],
  // One entry per command the client has, in the list's order by group, found by its name and its group's.
  shortcuts: SHORTCUT_GROUPS.flatMap((group) => ALL_COMMANDS.filter((command) => command.group === group).map((command): SettingsSearchEntry<`shortcut.${typeof command.id}`> => ({
    id: `shortcut.${command.id}`,
    label: command.label,
    group: `settings.shortcuts.group.${group}`,
    shown: ({ platform }) => isAvailable(command.availability, clientCapabilities(platform)),
  }))),
  cleanup: [
    daemonSwitch("auto_delete_unresumable_archives"),
    // The cleanup before an uninstall: one row, worded by which installation the window speaks for, so one entry per
    // wording, each shown in its own window alone (`UninstallCleanup` decides the same way). A browser shows none until
    // the daemon has said which it is.
    uninstallCleanup("settings.uninstall.row.description", ({ platform }) => platform.systemChanges !== undefined),
    uninstallCleanup("settings.uninstall.elsewhere.remote", ({ platform }) => platform.systemChanges === undefined && platform.kind !== "browser"),
    uninstallCleanup("settings.uninstall.elsewhere", ({ platform, applicationDaemon }) => platform.systemChanges === undefined && platform.kind === "browser" && applicationDaemon === true),
    uninstallCleanup("settings.uninstall.elsewhere.server", ({ platform, applicationDaemon }) => platform.systemChanges === undefined && platform.kind === "browser" && applicationDaemon === false),
  ],
  memory: [
    daemonSwitch("memory_enabled"),
    { id: "memory.leftBehind", label: "settings.memory.leftBehind.title", description: ["settings.memory.leftBehind.description"] },
  ],
  // The tab strip with its actions (adding, Update all, the help on what each agent supports) and the lists
  // under it, of the user's own skills, plugins and marketplaces, are found as one block by what they hold.
  extensions: [
    { id: "extensions.library", label: "settings.section.extensions", description: ["settings.extensions.tab.skills", "settings.extensions.tab.plugins", "settings.extensions.tab.connectors", "settings.extensions.connector.newTitle", "settings.extensions.tab.marketplace", "settings.extensions.add.import", "settings.extensions.marketplace.add.title", "settings.extensions.group.addedMarketplaces", "settings.extensions.updates.all", "settings.extensions.group.support", "settings.extensions.support.skills", "settings.extensions.support.mcpServers", "settings.extensions.support.plugins", "settings.extensions.support.native.note", "settings.extensions.support.fallback.note", "settings.extensions.support.overridesYes.note", "settings.extensions.support.overridesNo.note", "settings.extensions.rules.button", "settings.extensions.autoUpdate.label"] },
  ],
  configuration: [
    {
      id: "configuration.export",
      label: "settings.configuration.export.label",
      description: ["settings.configuration.export.description"],
      shown: ({ platform }) => platform.configurationFile !== undefined,
    },
    {
      id: "configuration.import",
      label: "settings.configuration.import.label",
      description: ["settings.configuration.import.description"],
      shown: ({ platform }) => platform.configurationFile !== undefined,
    },
  ],
  // Listed only where something updates (`SettingsDialog`). A remote window's section has the daemon's version, with
  // what brings it to this app's version, and its own two settings of its updates, the automatic check worded for the
  // daemon.
  updates: [
    // Its description is where updates stand, not what the row does, so it is not searched.
    { id: "updates.version", label: "settings.updates.status.label" },
    {
      id: "updates.autoCheck",
      label: "settings.updates.autoCheck.label",
      description: [
        (t) => t(windowKind() === "remote" ? "settings.updates.autoCheck.description.remote.on" : "settings.updates.autoCheck.description.on"),
        (t) => t(windowKind() === "remote" ? "settings.updates.autoCheck.description.remote.off" : "settings.updates.autoCheck.description.off"),
      ],
    },
    { id: "updates.channel", label: "settings.updates.channel.label", description: ["settings.updates.channel.description"] },
  ],
  about: [
    { id: "about.website", label: "settings.about.website.label" },
    { id: "about.repository", label: "settings.about.repository.label" },
    { id: "about.issues", label: "settings.about.issues.label" },
    { id: "about.license", label: "settings.about.license.label", description: [(t) => t("settings.about.license.description", { license: appConfig.license })] },
    { id: "about.third-party", label: "settings.about.thirdParty.label", description: ["settings.about.thirdParty.description"] },
    {
      id: "about.copyright",
      label: "settings.about.copyright.label",
      description: [(t) => t("settings.about.copyright.description", { year: String(appConfig.copyrightYear), author: appConfig.author.name })],
    },
  ],
} as const satisfies Record<SettingsSectionId, readonly SettingsSearchEntry[]>;

/** The id of any entry of the index: a row's `searchId` or a block's `id`, so that one naming no entry does not compile. */
export type SettingsSearchId = (typeof INDEX)[SettingsSectionId][number]["id"];

/** `INDEX`, each entry read as a whole entry, whatever fields its own literal leaves out. */
export const SETTINGS_SEARCH_INDEX: Record<SettingsSectionId, readonly SettingsSearchEntry<SettingsSearchId>[]> = INDEX;

/** What a section has that matches a query: the ids of its entries that do, and the headings of the groups they sit in. */
export interface SectionMatches {
  ids: ReadonlySet<SettingsSearchId>;
  groups: ReadonlySet<PlainMessageKey>;
}

/** `text` with the typographic apostrophe as the ASCII one, so that a query typed either way finds either. */
function foldApostrophes(text: string): string {
  return text.replaceAll("’", "'");
}

/** The words of a query, folded for comparison: every one must be found in an entry's text for it to match. */
export function queryWords(query: string, language: Language): string[] {
  return foldApostrophes(query.trim().toLocaleLowerCase(language)).split(/\s+/).filter((word) => word !== "");
}

/** The entries of `section` that are shown in `context` and match every one of `words` (see `queryWords`), with the
 * groups they sit in. The text of an entry is its section's name (`sectionLabel`), its group's heading, its name and its
 * description's wordings, in the current language of `t`, folded for `language`. */
export function sectionMatches(section: SettingsSectionId, sectionLabel: PlainMessageKey, words: readonly string[], t: Translate, language: Language, context: SettingsSearchContext): SectionMatches {
  const word = (text: SearchText) => (typeof text === "function" ? text(t) : t(text));
  const ids = new Set<SettingsSearchId>();
  const groups = new Set<PlainMessageKey>();
  for (const entry of SETTINGS_SEARCH_INDEX[section]) {
    if (entry.shown && !entry.shown(context)) continue;
    const group = typeof entry.group === "function" ? entry.group(context) : entry.group;
    const parts = [t(sectionLabel), group ? t(group) : "", word(entry.label), ...(entry.description ?? []).map(word)];
    const text = foldApostrophes(parts.join("\n").toLocaleLowerCase(language));
    if (!words.every((query) => text.includes(query))) continue;
    ids.add(entry.id);
    if (group) groups.add(group);
  }
  return { ids, groups };
}
