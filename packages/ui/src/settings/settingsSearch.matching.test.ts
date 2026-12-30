// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { booleanSetting } from "../configuration/booleanSettings";
import { remoteAccessOf } from "../fixtures/builders";
import { DEVELOPMENT_CHOICES } from "../git/gitWorkflow";
import { translatorFor } from "../i18n/catalog";
import type { PlatformAdapter } from "../platform";
import type { Settings } from "../protocol";
import { DEFAULT_SETTINGS } from "../store/defaultSettings";
import { ALL_COMMANDS } from "../shortcuts/commands";
import { BROWSER_HOST, MAC_HOST } from "../test/hosts";
import { queryWords, sectionMatches, SETTINGS_SEARCH_INDEX, type SettingsSearchContext } from "./settingsSearch";
import type { SettingsSectionId } from "./sections";

const t = translatorFor("en");

const BROWSER: PlatformAdapter = { kind: "browser", host: BROWSER_HOST };
const DESKTOP: PlatformAdapter = {
  kind: "tauri",
  host: MAC_HOST,
  remoteLogin: { status: async () => false, openSystemSettings: async () => {} },
  launchAtLogin: { status: async () => "disabled", set: async () => "disabled", openSystemSettings: async () => {} },
  appMenu: { onSettingsRequested: () => () => {}, setLabels: async () => {} },
};

const context = (overrides: Partial<SettingsSearchContext> = {}): SettingsSearchContext => ({ platform: BROWSER, keepAwake: false, settings: DEFAULT_SETTINGS, unsentSettings: [], remoteAccess: null, reads: { launchAtLogin: true, macosPermissions: true, macosPermissionsUnreadable: false }, ...overrides });
const withSettings = (changes: Partial<Settings>): Settings => ({ ...DEFAULT_SETTINGS, ...changes });

const SECTION_LABELS: Record<SettingsSectionId, Parameters<typeof sectionMatches>[1]> = {
  general: "settings.section.general",
  appearance: "settings.section.appearance",
  git: "settings.section.git",
  accounts: "settings.section.accounts",
  "agent-permissions": "settings.section.agentPermissions",
  memory: "settings.section.memory",
  extensions: "settings.section.extensions",
  "trusted-folders": "settings.section.trustedFolders",
  permissions: "settings.section.permissions",
  "remote-access": "settings.section.access",
  notifications: "settings.section.notifications",
  shortcuts: "settings.section.shortcuts",
  cleanup: "settings.section.cleanup",
  configuration: "settings.section.configuration",
  updates: "settings.section.updates",
  about: "settings.section.about",
};

/** What `query` finds in `section`, worded in English. */
function find(section: SettingsSectionId, query: string, given: SettingsSearchContext = context()) {
  return sectionMatches(section, SECTION_LABELS[section], queryWords(query, "en"), t, "en", given);
}

describe("queryWords", () => {
  it("folds the typographic apostrophe into the ASCII one, so that a query typed either way matches text written either way (the text is folded the same, see the Access cases)", () => {
    expect(queryWords("computer’s", "en")).toEqual(["computer's"]);
    expect(queryWords("computer's", "en")).toEqual(["computer's"]);
  });

  it("trims the query, folds its case and splits it into words", () => {
    expect(queryWords("  Git   WORKFLOW\t", "en")).toEqual(["git", "workflow"]);
  });

  it("gives no words for an empty or blank query", () => {
    expect(queryWords("", "en")).toEqual([]);
    expect(queryWords(" \t\n ", "en")).toEqual([]);
  });

  it("folds the case by the rules of the given language", () => {
    expect(queryWords("I", "tr")).toEqual(["ı"]);
    expect(queryWords("I", "en")).toEqual(["i"]);
  });
});

describe("sectionMatches", () => {
  it("finds an entry by its name, whatever the case of either side", () => {
    // "Markdown style" is worded with a capital in the catalog; the query is folded by `queryWords`.
    expect([...find("appearance", "accent colour").ids]).toEqual(["accent-color"]);
    expect([...find("appearance", "markdown style").ids]).toEqual(["markdown-style"]);
    expect([...find("appearance", "MARKDOWN STYLE").ids]).toEqual(["markdown-style"]);
  });

  it("finds an entry by a word of its description", () => {
    expect(find("appearance", "operating system").ids.has("theme")).toBe(true);
  });

  it("finds the terminal font size row by font or size, alone or together, and no other Appearance row by them", () => {
    for (const query of ["font", "size", "terminal font size", "FONT SIZE"]) {
      expect([...find("appearance", query).ids], query).toEqual(["terminal-font-size"]);
    }
  });

  it("finds the terminal scroll speed row by scroll, speed or trackpad, alone or together, and no other Appearance row by them", () => {
    for (const query of ["scroll", "speed", "trackpad", "scroll speed", "SCROLL SPEED"]) {
      expect([...find("appearance", query).ids], query).toEqual(["terminal-scroll-speed"]);
    }
  });

  it("finds both terminal rows by the word terminal", () => {
    expect([...find("appearance", "terminal").ids]).toEqual(["terminal-font-size", "terminal-scroll-speed"]);
  });

  it("finds every entry of a section by the section's name", () => {
    // The rows the context shows: a browser has no launch at login, background run or menu bar icon.
    expect(find("general", "general").ids.size).toBe(SETTINGS_SEARCH_INDEX.general.filter((entry) => !entry.shown || entry.shown(context())).length);
  });

  it("finds the entries of a group by its heading, and reports the group", () => {
    const { ids, groups } = find("general", "sorting");
    expect([...ids]).toEqual(["session-order.sessions", "session-order.activeProjects", "session-order.inactiveProjects"]);
    expect([...groups]).toEqual(["settings.sort.group"]);
  });

  it("reports no group for an entry that sits in none", () => {
    expect(find("appearance", "markdown").groups.size).toBe(0);
  });

  it("matches only an entry that has every word, wherever each is found in its text", () => {
    // Section name and group heading together.
    expect(find("general", "general sorting").ids.size).toBe(3);
    // A word of the name and one of the description.
    expect(find("appearance", "appearance light").ids.has("theme")).toBe(true);
    // The Appearance row has no group, so it cannot have "sorting" in its text.
    expect(find("appearance", "appearance sorting").ids.size).toBe(0);
    expect(find("appearance", "appearance zzzznope").ids.size).toBe(0);
  });

  it("finds nothing for a word that is nowhere in the section", () => {
    const { ids, groups } = find("general", "zzzznope");
    expect(ids.size).toBe(0);
    expect(groups.size).toBe(0);
  });

  describe("an entry that is shown only on some platforms or conditions", () => {
    it("is counted only where the platform gives it", () => {
      expect(find("general", "launch at login", context({ platform: BROWSER })).ids.has("launch-at-login")).toBe(false);
      expect(find("general", "launch at login", context({ platform: DESKTOP })).ids.has("launch-at-login")).toBe(true);
      // Nor is it counted before the system has said what it is (the row is not on screen until then).
      const unread = { launchAtLogin: false, macosPermissions: false, macosPermissionsUnreadable: false };
      expect(find("general", "launch at login", context({ platform: DESKTOP, reads: unread })).ids.has("launch-at-login")).toBe(false);
    });

    it("counts the command-line row, and finds it by its name or its heading, only where the platform offers the tool", () => {
      const commandLine = { status: async () => ({ state: "notInstalled" as const }), install: async () => ({ state: "notInstalled" as const }), remove: async () => ({ state: "notInstalled" as const }) };
      const offered = context({ platform: { ...DESKTOP, commandLine } });
      for (const query of ["command-line tool", "command line", "octoboardd"]) {
        expect(find("general", query, offered).ids.has("command-line"), query).toBe(true);
      }
      expect([...find("general", "command line", offered).groups]).toContain("settings.general.group.commandLine");
      for (const given of [context({ platform: DESKTOP }), context({ platform: BROWSER })]) {
        expect(find("general", "command line", given).ids.has("command-line")).toBe(false);
      }
    });

    describe("the macOS permissions", () => {
      const MAC_PERMISSIONS: PlatformAdapter = { ...DESKTOP, macosPermissions: { status: async () => ({ screenRecording: true, accessibility: true }), request: async () => false, openSystemSettings: async () => {} } };
      const reads = (changes: Partial<SettingsSearchContext["reads"]>): SettingsSearchContext["reads"] => ({ launchAtLogin: true, macosPermissions: false, macosPermissionsUnreadable: false, ...changes });

      it("counts the rows only once the read has reported the grants, and only where the platform has the capability", () => {
        const rows = (given: SettingsSearchContext) => [...find("permissions", "permissions", given).ids].sort();
        expect(rows(context({ platform: MAC_PERMISSIONS, reads: reads({ macosPermissions: true }) }))).toEqual(["permissions.accessibility", "permissions.screenRecording"]);
        expect(rows(context({ platform: MAC_PERMISSIONS, reads: reads({ macosPermissions: false }) }))).toEqual([]);
        expect(rows(context({ platform: BROWSER, reads: reads({ macosPermissions: true }) }))).toEqual([]);
      });

      it("counts the alert in place of the rows only while the read has failed, and only where the platform has the capability", () => {
        const counted = (given: SettingsSearchContext) => [...find("permissions", "could not read the permissions", given).ids];
        expect(counted(context({ platform: MAC_PERMISSIONS, reads: reads({ macosPermissionsUnreadable: true }) }))).toEqual(["permissions.unreadable"]);
        // Pending, or answered with the grants: no alert.
        expect(counted(context({ platform: MAC_PERMISSIONS, reads: reads({}) }))).toEqual([]);
        expect(counted(context({ platform: MAC_PERMISSIONS, reads: reads({ macosPermissions: true }) }))).toEqual([]);
        expect(counted(context({ platform: BROWSER, reads: reads({ macosPermissionsUnreadable: true }) }))).toEqual([]);
      });

      it("finds the alert by the permissions the rows would have been, and not by a word that neither has", () => {
        const unreadable = context({ platform: MAC_PERMISSIONS, reads: reads({ macosPermissionsUnreadable: true }) });
        for (const query of ["screen recording", "accessibility", "permissions"]) expect([...find("permissions", query, unreadable).ids]).toEqual(["permissions.unreadable"]);
        expect(find("permissions", "zzzznope", unreadable).ids.size).toBe(0);
      });
    });

    it("does not count a section's whole set by its name where the platform has none of it", () => {
      expect(find("configuration", "configuration", context({ platform: BROWSER })).ids.size).toBe(0);
      expect(find("configuration", "configuration", context({ platform: { ...DESKTOP, configurationFile: { save: async () => undefined, open: async () => undefined } } })).ids.size).toBe(2);
    });

    it("counts the sleep switch only on a host that can be held awake, and its choice only while it is on", () => {
      expect(find("general", "prevent sleep", context({ keepAwake: false })).ids.has("keep_awake")).toBe(false);
      expect(find("general", "prevent sleep", context({ keepAwake: true })).ids.has("keep_awake")).toBe(true);
      expect(find("general", "when to prevent sleep", context({ keepAwake: true, settings: withSettings({ keep_awake: false }) })).ids.has("keep_awake_when")).toBe(false);
      expect(find("general", "when to prevent sleep", context({ keepAwake: true, settings: withSettings({ keep_awake: true }) })).ids.has("keep_awake_when")).toBe(true);
    });

    it("counts the git items that shape a branch only while sessions work on a branch of their own", () => {
      const inPlace = context({ settings: withSettings({ git_workflow: { ...DEFAULT_SETTINGS.git_workflow, development: "in_place" } }) });
      const worktree = context({ settings: withSettings({ git_workflow: { ...DEFAULT_SETTINGS.git_workflow, development: "worktree" } }) });
      for (const id of ["git_workflow.squash_before_delivery", "git_workflow.rebase_before_delivery", "git_workflow.delivery"] as const) {
        expect(find("git", "development", inPlace).ids.has(id)).toBe(false);
        expect(find("git", "development", worktree).ids.has(id)).toBe(true);
      }
      expect(find("git", "development", inPlace).ids.has("git_workflow.development")).toBe(true);
    });

    it("counts a shortcut only where the client has it", () => {
      const desktopOnly = ALL_COMMANDS.find((command) => command.availability === "app")!;
      const query = t(desktopOnly.label);
      expect([...find("shortcuts", query, context({ platform: BROWSER })).ids]).not.toContain(`shortcut.${desktopOnly.id}`);
      expect([...find("shortcuts", query, context({ platform: DESKTOP })).ids]).toContain(`shortcut.${desktopOnly.id}`);
    });
  });

  describe("an entry whose wording depends on a value", () => {
    // Changing the value while searching must not take the row out from under the user, so every wording counts.
    it("is found by the description of either position of a Git workflow switch, whichever it is in", () => {
      const gateOn = context({ settings: withSettings({ git_workflow: { ...DEFAULT_SETTINGS.git_workflow, revert_gate: true } }) });
      const gateOff = context({ settings: withSettings({ git_workflow: { ...DEFAULT_SETTINGS.git_workflow, revert_gate: false } }) });
      for (const wording of [t("settings.gitWorkflow.revertGate.description.on"), t("settings.gitWorkflow.revertGate.description.off")]) {
        expect(find("git", wording, gateOn).ids.has("git_workflow.revert_gate")).toBe(true);
        expect(find("git", wording, gateOff).ids.has("git_workflow.revert_gate")).toBe(true);
      }
    });

    it("is found by the description of either position of a daemon switch, whichever it is in", () => {
      const { description } = booleanSetting("resume_sessions_on_start");
      for (const value of [true, false]) {
        const given = context({ settings: withSettings({ resume_sessions_on_start: value }) });
        expect(find("general", t(description.on), given).ids.has("resume_sessions_on_start")).toBe(true);
        expect(find("general", t(description.off), given).ids.has("resume_sessions_on_start")).toBe(true);
      }
    });

    it("finds the scheduled task approval switch by its name and by either position's description, under Agent permissions", () => {
      const { label, description } = booleanSetting("auto_approve_scheduled_task_changes");
      expect([...find("agent-permissions", "scheduled task changes").ids]).toEqual(["auto_approve_scheduled_task_changes"]);
      for (const value of [true, false]) {
        const given = context({ settings: withSettings({ auto_approve_scheduled_task_changes: value }) });
        for (const wording of [t(label), t(description.on), t(description.off)]) expect(find("agent-permissions", wording, given).ids.has("auto_approve_scheduled_task_changes")).toBe(true);
      }
    });

    it("is found by the description of every sleep choice, whichever is made", () => {
      for (const when of ["always", "working"] as const) {
        const given = context({ keepAwake: true, settings: withSettings({ keep_awake: true, keep_awake_when: when }) });
        expect(find("general", t("settings.keepAwake.when.description.always"), given).ids.has("keep_awake_when")).toBe(true);
        expect(find("general", t("settings.keepAwake.when.description.working"), given).ids.has("keep_awake_when")).toBe(true);
      }
    });

    it("is found by the description of every place to develop, whichever is chosen", () => {
      for (const development of DEVELOPMENT_CHOICES.map(({ value }) => value)) {
        const given = context({ settings: withSettings({ git_workflow: { ...DEFAULT_SETTINGS.git_workflow, development } }) });
        for (const choice of DEVELOPMENT_CHOICES) expect(find("git", t(choice.description), given).ids.has("git_workflow.development")).toBe(true);
      }
    });

    it("is not found by the text of its help tip, which the row does not show", () => {
      const { help } = booleanSetting("auto_pull_repositories");
      expect(help).toBeDefined();
      expect(find("git", t(help!.text)).ids.has("auto_pull_repositories")).toBe(false);
    });
  });

  describe("lists of the user's own things", () => {
    it("finds the agent accounts as one block, by the section's name and by Agents", () => {
      for (const query of ["agent accounts", "agents", "accounts agents"]) {
        expect([...find("accounts", query).ids]).toContain("accounts.agents");
      }
    });

    it("finds the trusted folders as one block, by the section's name and by its intro", () => {
      const intro = t("settings.trusted.description");
      expect([...find("trusted-folders", "trusted folders").ids]).toEqual(["trusted-folders.list"]);
      expect([...find("trusted-folders", intro).ids]).toEqual(["trusted-folders.list"]);
    });
  });

  describe("an entry whose description is live status", () => {
    it("finds the system notifications row by its name, with no group, and not by the Sessions switch's words", () => {
      const { ids, groups } = find("notifications", "system notifications");
      expect([...ids]).toEqual(["notifications"]);
      expect(groups.size).toBe(0);
      expect([...find("notifications", "waiting").ids]).toEqual(["notify_session_waiting"]);
    });

    it("finds none of the notification switches a daemon released before them does not send", () => {
      const older = context({ unsentSettings: ["notify_session_waiting", "notify_scheduled_task_failed", "notify_scheduled_task_condition_not_met", "notify_scheduled_task_started"] });
      expect([...find("notifications", "waiting", older).ids]).toEqual([]);
      expect([...find("notifications", "scheduled tasks", older).ids]).toEqual([]);
      expect([...find("notifications", "scheduled tasks").ids].length).toBeGreaterThan(0);
    });

    it("finds the updates version row by its name and by its section, and not by a word that is not its name", () => {
      expect(find("updates", "version").ids.has("updates.version")).toBe(true);
      expect(find("updates", "updates").ids.has("updates.version")).toBe(true);
      expect(find("updates", "updates zzzznope").ids.has("updates.version")).toBe(false);
    });

    it("finds the automatic check by either wording of its description", () => {
      expect(find("updates", "in the background").ids.has("updates.autoCheck")).toBe(true);
      expect(find("updates", "automatically").ids.has("updates.autoCheck")).toBe(true);
    });
  });

  describe("the keyboard shortcuts", () => {
    it("finds a shortcut by its command's name", () => {
      const command = ALL_COMMANDS.find((candidate) => candidate.availability === "always")!;
      const found = find("shortcuts", t(command.label), context({ platform: DESKTOP }));
      expect([...found.ids]).toContain(`shortcut.${command.id}`);
      // Only commands that carry every word of the name are found, not the whole section.
      expect(found.ids.size).toBeLessThan(SETTINGS_SEARCH_INDEX.shortcuts.length);
    });

    it("finds the commands of a group by its heading", () => {
      const available = ALL_COMMANDS.filter((command) => command.group === "navigation" && (command.availability === "always" || command.availability === "app"));
      const found = find("shortcuts", t("settings.shortcuts.group.navigation"), context({ platform: DESKTOP }));
      for (const command of available) expect([...found.ids]).toContain(`shortcut.${command.id}`);
      expect([...found.groups]).toContain("settings.shortcuts.group.navigation");
    });

    it("finds the three font size commands under the Conversation view group, by its heading and by their names", () => {
      const ids = ["increaseTerminalFontSize", "decreaseTerminalFontSize", "resetTerminalFontSize"] as const;
      const byHeading = find("shortcuts", t("settings.shortcuts.group.terminal"), context({ platform: BROWSER }));
      expect([...byHeading.ids].sort()).toEqual(ids.map((id) => `shortcut.${id}`).sort());
      expect([...byHeading.groups]).toEqual(["settings.shortcuts.group.terminal"]);
      const byName = find("shortcuts", "conversation view font size", context({ platform: BROWSER }));
      for (const id of ids) expect([...byName.ids]).toContain(`shortcut.${id}`);
    });
  });
});

describe("the Updates section in a remote device's window", () => {
  const inRemoteWindow = () => {
    vi.stubGlobal("__TAURI_INTERNALS__", {});
    window.history.replaceState({}, "", "/?remote=server");
    onTestFinished(() => {
      window.history.replaceState({}, "", "/");
      vi.unstubAllGlobals();
    });
  };

  it("finds the version row there as in the application's own window, since that window draws it for the daemon's version", () => {
    expect(find("updates", "updates").ids.has("updates.version")).toBe(true);
    inRemoteWindow();
    expect(find("updates", "updates").ids.has("updates.version")).toBe(true);
    expect(find("updates", "version").ids.has("updates.version")).toBe(true);
  });

  it("finds the automatic check only by the wording the window shows", () => {
    expect(find("updates", "daemon checks").ids.has("updates.autoCheck")).toBe(false);
    expect(find("updates", "app checks").ids.has("updates.autoCheck")).toBe(true);
    inRemoteWindow();
    expect(find("updates", "daemon checks").ids.has("updates.autoCheck")).toBe(true);
    expect(find("updates", "app checks").ids.has("updates.autoCheck")).toBe(false);
  });
});

describe("which section each row is indexed under", () => {
  const ids = (section: SettingsSectionId) => SETTINGS_SEARCH_INDEX[section].map((entry) => entry.id);

  it("lists the theme, accent colour, the Markdown style, the terminal font size and the terminal scroll speed under Appearance, in no group, and nothing else", () => {
    expect(ids("appearance")).toEqual(["theme", "accent-color", "markdown-style", "terminal-font-size", "terminal-scroll-speed"]);
    expect(SETTINGS_SEARCH_INDEX.appearance.every((entry) => entry.group === undefined)).toBe(true);
  });

  it("lists the language row and the sorting, message composer, send key, terminal, power, window, startup and command-line rows under General, in the order the page shows them, and not the theme or the Markdown style", () => {
    expect(ids("general")).toEqual([
      "language",
      "session-order.sessions",
      "session-order.activeProjects",
      "session-order.inactiveProjects",
      "session-composer",
      "composer-send-key",
      "auto_close_idle_shell_terminals",
      "keep_awake",
      "keep_awake_when",
      "run-in-background",
      "menu-bar-icon",
      "launch-at-login",
      "resume_sessions_on_start",
      "command-line",
    ]);
  });

  it("finds the message composer and send key rows by the Conversation group's heading and not by the Terminals one, and the font size row by the conversation view", () => {
    const given = context({ platform: DESKTOP, keepAwake: true });
    const conversation = find("general", "conversation", given);
    expect([...conversation.ids]).toEqual(["session-composer", "composer-send-key"]);
    expect([...conversation.groups]).toEqual(["settings.general.group.conversation"]);
    expect(find("general", "terminals", given).ids.has("session-composer")).toBe(false);
    expect(find("general", "terminals", given).ids.has("composer-send-key")).toBe(false);
    // Both terminal rows are about the conversation views.
    expect([...find("appearance", "conversation view", given).ids]).toEqual(["terminal-font-size", "terminal-scroll-speed"]);
  });

  it("finds the idle terminals row from General and not from Appearance, and the theme and the Markdown style from Appearance and not from General", () => {
    const given = context({ platform: DESKTOP, keepAwake: true });
    expect(find("general", "idle terminals", given).ids.has("auto_close_idle_shell_terminals")).toBe(true);
    expect(find("appearance", "idle terminals", given).ids.size).toBe(0);
    expect(find("appearance", "markdown", given).ids.has("markdown-style")).toBe(true);
    expect(find("general", "markdown", given).ids.size).toBe(0);
  });

  it("names the General section's groups by its own headings", () => {
    const groups = new Set(SETTINGS_SEARCH_INDEX.general.map((entry) => entry.group));
    expect(groups).toEqual(new Set([undefined, "settings.general.group.startup", "settings.general.group.window", "settings.general.group.commandLine", "settings.general.group.power", "settings.general.group.conversation", "settings.general.group.terminals", "settings.sort.group"]));
  });
});

describe("the Access section", () => {
  const serving = remoteAccessOf({
    allowed: true,
    state: "serving",
    browser_allowed: true,
    browser_state: "serving",
    browser_port: 3369,
    address: "http://127.0.0.1:3369/?key=k",
    forward_command: "ssh -N -L 127.0.0.1:3369:127.0.0.1:3369 u@<server>",
    connection: { text: "octoboard+ssh://u@h", qr: ["1"] },
  });
  const idsOf = (query: string, remoteAccess = serving) => [...find("remote-access", query, context({ platform: DESKTOP, remoteAccess })).ids];
  const shownIds = (remoteAccess: typeof serving) => SETTINGS_SEARCH_INDEX["remote-access"].filter((entry) => !entry.shown || entry.shown(context({ platform: DESKTOP, remoteAccess }))).map((entry) => entry.id);

  it("finds the browser's rows, the app's rows and the steps in the one section, each row by its own words", () => {
    expect(idsOf("browser port")).toEqual(expect.arrayContaining(["remote-access.browser-port"]));
    expect(idsOf("allow browser access")).toContain("remote-access.browser-allow");
    expect(idsOf("ssh command")).toContain("remote-access.browser-forward");
    // Step 2 names the local address it points at.
    expect(idsOf("local address")).toContain("remote-access.browser-forward");
    expect(idsOf("allow apps to connect over SSH")).toContain("remote-access.allow");
    expect(idsOf("connection details")).toEqual(["remote-access.connection"]);
  });

  it("finds the password sign-in row by its words while connection details are shown, and not otherwise", () => {
    expect(idsOf("password sign-in")).toContain("remote-access.password");
    expect(idsOf("account password")).toContain("remote-access.password");
    expect(idsOf("password sign-in", remoteAccessOf({ allowed: true, state: "serving", browser_port: 3369 }))).not.toContain("remote-access.password");
    expect(idsOf("password sign-in", remoteAccessOf())).not.toContain("remote-access.password");
  });

  it("matches the visible group headings and limits a browser on an older daemon to Direct", () => {
    expect(idsOf("browser")).toEqual(expect.arrayContaining(["remote-access.browser-allow", "remote-access.browser-port", "remote-access.browser-local"]));
    expect(idsOf("SSH sign-in")).toEqual(expect.arrayContaining(["remote-access.remote-login", "remote-access.password"]));
    const browser = context({ platform: BROWSER, remoteAccess: serving, direct: true });
    expect([...find("remote-access", "paired devices", browser).ids]).toEqual(["remote-access.direct"]);
    expect(find("remote-access", "browser port", browser).ids.size).toBe(0);
    expect(idsOf("paired devices")).toEqual([]);
    const desktop = context({ platform: DESKTOP, remoteAccess: serving, direct: true });
    expect([...find("remote-access", "paired devices", desktop).ids]).toEqual(["remote-access.direct"]);
    expect(find("remote-access", "rotate key", desktop).groups).toContain("settings.remoteAccess.group.key");
  });

  it("finds the direct access switch in the local app for an older daemon", () => {
    const desktop = context({ platform: DESKTOP, remoteAccess: serving, direct: true });
    const browser = context({ platform: BROWSER, remoteAccess: serving, direct: true });
    expect([...find("remote-access", "Allow direct connections", desktop).ids]).toEqual(["remote-access.direct"]);
    expect(find("remote-access", "Allow direct connections", browser).ids.size).toBe(0);
  });

  it.each([undefined, "browser", "direct"] as const)("finds the Direct roster by its permission and recovery explanations via %s", (accessVia) => {
    const given = context({ platform: BROWSER, remoteAccess: serving, direct: true, accessVia });
    expect(find("remote-access", "access files and run commands", given).ids).toEqual(new Set(["remote-access.direct"]));
    expect(find("remote-access", "devices you have not revoked can reconnect", given).ids).toEqual(new Set(["remote-access.direct"]));
  });

  it("finds Rotate key, by the words that say the key is shared, under its own group", () => {
    expect(idsOf("rotate key")).toEqual(["remote-access.rotate"]);
    expect(idsOf("share one key")).toEqual(["remote-access.rotate"]);
    expect(find("remote-access", "key", context({ platform: DESKTOP, remoteAccess: serving })).groups).toContain("settings.remoteAccess.group.key");
  });

  it("lists the forward, the local address and step 2 only while the browser port serves, the line to turn browser access on only while it is off, the line about the closed port only while it failed, and Rotate key while either way in serves", () => {
    const taken = remoteAccessOf({ ...serving, browser_state: "failed", browser_failure: { reason: "port_in_use", detail: "d" } });
    const off = remoteAccessOf({ browser_port: 3369 });
    expect(shownIds(serving)).toEqual([
      "remote-access.remote-login",
      "remote-access.password",
      "remote-access.allow",
      "remote-access.connection",
      "remote-access.browser-allow",
      "remote-access.browser-port",
      "remote-access.browser-local",
      "remote-access.browser-forward",
      "remote-access.rotate",
    ]);
    expect(shownIds(taken)).toEqual(["remote-access.remote-login", "remote-access.password", "remote-access.allow", "remote-access.connection", "remote-access.browser-allow", "remote-access.browser-failed", "remote-access.browser-port", "remote-access.rotate"]);
    expect(shownIds(off)).toEqual(["remote-access.remote-login", "remote-access.allow", "remote-access.browser-allow", "remote-access.browser-port"]);
  });

  it("lists nothing of the browser where the daemon has no browser port", () => {
    expect(shownIds(remoteAccessOf())).toEqual(["remote-access.remote-login", "remote-access.allow"]);
  });
});

describe("the Access section in a remote device's window", () => {
  const REMOTE: PlatformAdapter = { ...DESKTOP, remoteConnection: { retryNow: async () => {}, onUp: () => () => {}, target: async () => ({ host: "h", port: 22 }) } };
  const serving = remoteAccessOf({
    allowed: true,
    state: "serving",
    browser_allowed: true,
    browser_state: "serving",
    browser_port: 3369,
    address: "http://127.0.0.1:3369/?key=k",
    forward_command: "ssh -N -L 127.0.0.1:3369:127.0.0.1:3369 u@<server>",
    connection: { text: "octoboard+ssh://u@h", qr: ["1"] },
  });
  beforeEach(() => {
    vi.stubGlobal("__TAURI_INTERNALS__", {});
    window.history.replaceState({}, "", "/?remote=server");
  });
  afterEach(() => {
    window.history.replaceState({}, "", "/");
    vi.unstubAllGlobals();
  });
  const given = (remoteAccess: typeof serving) => context({ platform: REMOTE, remoteAccess });
  const shownIds = (remoteAccess: typeof serving) => SETTINGS_SEARCH_INDEX["remote-access"].filter((entry) => !entry.shown || entry.shown(given(remoteAccess))).map((entry) => entry.id);
  const idsOf = (query: string, remoteAccess = serving) => [...find("remote-access", query, given(remoteAccess)).ids];

  it("finds paired devices in a remote window for an older daemon and omits the direct access switch", () => {
    const remote = context({ platform: REMOTE, remoteAccess: serving, direct: true });
    expect([...find("remote-access", "paired devices", remote).ids]).toEqual(["remote-access.direct"]);
    expect(find("remote-access", "Allow direct connections", remote).ids.size).toBe(0);
  });

  it("lists the states of the ways in, the connection details and the steps, and none of the rows that change the access or the computer's own SSH server", () => {
    expect(shownIds(serving)).toEqual([
      "remote-access.password",
      "remote-access.remote-state",
      "remote-access.connection",
      "remote-access.browser-state",
      "remote-access.browser-forward",
    ]);
    for (const hidden of ["remote-access.browser-allow", "remote-access.browser-port", "remote-access.browser-local", "remote-access.remote-login", "remote-access.allow", "remote-access.rotate"]) {
      expect(shownIds(serving)).not.toContain(hidden);
    }
  });

  it("lists the state of remote access alone where the daemon has no browser port and nothing serves", () => {
    expect(shownIds(remoteAccessOf())).toEqual(["remote-access.remote-state"]);
    expect(shownIds(remoteAccessOf({ browser_port: 3369 }))).toEqual(["remote-access.remote-state", "remote-access.browser-state"]);
  });

  it("finds the state rows by their names and words, and not the rows a remote window does not show", () => {
    expect(idsOf("app connections over SSH")).toContain("remote-access.remote-state");
    expect(idsOf("allow apps to connect over SSH")).toEqual([]);
    expect(idsOf("browser access")).toContain("remote-access.browser-state");
    expect(idsOf("can do everything you can there")).toEqual(expect.arrayContaining(["remote-access.remote-state", "remote-access.browser-state"]));
    expect(idsOf("browser port")).not.toContain("remote-access.browser-port");
    expect(idsOf("rotate key")).toEqual([]);
    expect(idsOf("remote login")).toEqual([]);
  });

  it("finds a server's remote access by what is said of it always being reachable", () => {
    const server = remoteAccessOf({ remote_setting: false, browser_port: 3369, connection: { text: "octoboard+ssh://u@h", qr: ["1"] } });
    expect(idsOf("always connect there over ssh", server)).toEqual(["remote-access.remote-state"]);
    // Every wording of a row is searched, whatever the daemon's state, so that a state change never takes it out from under the user.
    expect(idsOf("always connect there over ssh")).toEqual(["remote-access.remote-state"]);
  });

  it("finds the connection details row by the sentence about pressing the host or port, and the step for the address as it is said in a remote window", () => {
    expect(idsOf("press the host or port to change it")).toEqual(["remote-access.connection"]);
    expect(idsOf("key signs you in")).toContain("remote-access.browser-forward");
    const off = remoteAccessOf({ browser_port: 3369 });
    expect(idsOf("until browser access is enabled on that computer", off)).toEqual(["remote-access.browser-state"]);
    expect(idsOf("turn on allow browser access above", off)).toEqual([]);
  });

  it("puts the failure of the browser port in the group it renders in: Browser in both windows", () => {
    const failed = remoteAccessOf({ browser_port: 3369, browser_allowed: true, browser_state: "failed", browser_failure: { reason: "port_failed", detail: "denied" } });
    expect(find("remote-access", "could not listen on the browser port", given(failed)).groups).toEqual(new Set(["settings.remoteAccess.group.browsers"]));
    vi.unstubAllGlobals();
    expect(find("remote-access", "could not listen on the browser port", context({ platform: DESKTOP, remoteAccess: failed })).groups).toEqual(new Set(["settings.remoteAccess.group.browsers"]));
  });

  it("is found by the group of the ways in from other devices", () => {
    expect(idsOf("app")).toEqual(expect.arrayContaining(["remote-access.remote-state", "remote-access.connection"]));
    expect(find("remote-access", "this computer's browser", given(serving)).groups).not.toContain("settings.remoteAccess.group.browsers");
  });
});

describe("the clean-up row", () => {
  const SHELL: PlatformAdapter = { ...DESKTOP, systemChanges: { list: async () => ({ changes: [], failed: [] }), clearAll: async () => ({ results: [], failed: [] }) } };
  const found = (query: string, given: SettingsSearchContext) => find("cleanup", query, given).ids.has("cleanup.uninstall");

  it.each([
    { window: "the desktop app's own window", given: context({ platform: SHELL }), shown: "to undo just one" },
    { window: "a remote device's window", given: context({ platform: DESKTOP }), shown: "this window shows a remote device" },
    { window: "a browser on a desktop app's daemon", given: context({ applicationDaemon: true }), shown: "open settings in the app’s own window" },
    { window: "a browser on a server's daemon", given: context({ applicationDaemon: false }), shown: "run this on the server itself" },
  ])("is found in $window by the sentence shown there alone", ({ given, shown }) => {
    const sentences = ["to undo just one", "this window shows a remote device", "open settings in the app’s own window", "run this on the server itself"];
    for (const sentence of sentences) expect(found(sentence, given), sentence).toBe(sentence === shown);
    expect(found("clean up before uninstalling", given)).toBe(true);
  });

  it("is not found in a browser before the daemon has said which it is, when the row shows nothing", () => {
    expect(found("clean up before uninstalling", context())).toBe(false);
  });
});
