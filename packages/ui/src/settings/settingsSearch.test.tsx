// @vitest-environment jsdom
import { act } from "react";
import { remoteAccessOffered } from "./remoteAccessOffered";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { translatorFor } from "../i18n/catalog";
import { LanguageProvider } from "../i18n/react";
import { click } from "../test/dom";
import type { PlatformAdapter } from "../platform";
import { ThemeProvider } from "../preferences/theme";
import type { ClientRequestBody, Event, RemoteAccess, Settings } from "../protocol";
import type { State } from "../store";
import { DEFAULT_SETTINGS } from "../store/defaultSettings";
import { flushPromises } from "../test/clock";
import { BROWSER_HOST, MAC_HOST } from "../test/hosts";
import { mountHost } from "../test/mountHost";
import { testDaemon } from "../test/testDaemon";
import { matchesWidthQuery } from "../test/viewport";
import { UpdatesProvider } from "../updates/UpdatesProvider";
import { SettingsDialog } from "./SettingsDialog";
import { SettingsReadsProvider } from "./SettingsReadsProvider";
import { SETTINGS_SECTION_IDS, type SettingsSectionId } from "./sections";
import { searchReads, useSettingsReads, type SettingsReads } from "./settingsReads";
import { SETTINGS_SEARCH_INDEX, type SettingsSearchContext, type SettingsSearchEntry } from "./settingsSearch";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The list is a chunk of its own, opened only from a button.
vi.mock("../about/ThirdPartyLicensesDialog", () => ({ ThirdPartyLicensesDialog: () => null }));

const t = translatorFor("en");
const worded = (text: SettingsSearchEntry["label"]) => (typeof text === "function" ? text(t) : t(text));
/** `text` without the isolates (`isolate`) a row puts around a value it substitutes, which the index words without. */
const withoutIsolates = (text: string) => text.replace(/[\u2068\u2069]/g, "");

// A wide window, so the sections are a column beside the panel.
beforeEach(() => {
  document.documentElement.style.setProperty("--breakpoint-tablet", "768px");
  document.documentElement.style.setProperty("--breakpoint-phone", "390px");
  vi.stubGlobal("matchMedia", (media: string) => ({ media, matches: matchesWidthQuery(media, 1440), addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
  onTestFinished(() => {
    vi.unstubAllGlobals();
    document.documentElement.style.removeProperty("--breakpoint-tablet");
    document.documentElement.style.removeProperty("--breakpoint-phone");
  });
});
const HOST = { os: "macos", path_style: "unix", file_links: true, trash: "trash", settings: "settings" } as const;

/** A desktop shell with every capability a section can show a row for, a host that can be held awake and the settings
 * that show every row that depends on one; and a browser with none of them, sessions working in place. */
const CASES: { name: string; platform: PlatformAdapter; state: Partial<State> }[] = [
  {
    name: "a desktop shell with every capability",
    platform: {
      kind: "tauri",
      host: MAC_HOST,
      launchAtLogin: { status: async () => "disabled", set: async () => "disabled", openSystemSettings: async () => {} },
      backgroundRun: { set: async () => {} },
      statusItem: { setMenu: async () => {}, setVisible: async () => {}, onSessionChosen: () => () => {}, onOpened: () => () => {} },
      macosPermissions: { status: async () => ({ screenRecording: false, accessibility: true }), request: async () => false, openSystemSettings: async () => {} },
      remoteLogin: { status: async () => false, openSystemSettings: async () => {} },
      configurationFile: { save: async () => undefined, open: async () => undefined },
      updater: { currentVersion: async () => "1.0.0", check: async () => undefined, install: async () => {} },
      appMenu: { onSettingsRequested: () => () => {}, setLabels: async () => {} },
    },
    state: {
      host: { ...HOST, keep_awake: true, application: true, export_projects: true },
      settings: { ...DEFAULT_SETTINGS, keep_awake: true, git_workflow: { ...DEFAULT_SETTINGS.git_workflow, development: "worktree" } },
      remoteAccess: { allowed: true, remote_setting: true, state: "serving", browser_allowed: false, browser_state: "off", browser_port: null, address: "http://127.0.0.1:3369/?key=k", forward_command: "ssh -N -L 127.0.0.1:3369:/s u@<server>", server_addresses: [], connection: null, failure: null, browser_failure: null },
    },
  },
  {
    name: "a browser",
    platform: { kind: "browser", host: BROWSER_HOST },
    // The daemon has said what host it is on and that it runs on its own, which a browser waits for before it words
    // the cleanup row.
    state: { host: { ...HOST, keep_awake: false, application: false, export_projects: true }, settings: { ...DEFAULT_SETTINGS, git_workflow: { ...DEFAULT_SETTINGS.git_workflow, development: "in_place" } } },
  },
];

/** What the search is told of the reads, worked out by the same function the dialog uses from a read of its own on
 * the same platform, so that these tests do not state the readiness the dialog is meant to compute. */
function ReadsProbe({ onReads }: { onReads: (reads: SettingsReads) => void }): null {
  onReads(useSettingsReads());
  return null;
}

async function mountSection(section: SettingsSectionId, platform: PlatformAdapter, state: Partial<State>): Promise<{ panel: Element; reads: SettingsSearchContext["reads"] }> {
  let dialogReads!: SettingsReads;
  // A listing is answered as the daemon answers it (the memory section lists what removed projects left behind, the
  // extensions section the library and its marketplaces); every other request is acknowledged.
  const request = async (body: ClientRequestBody): Promise<Event> =>
    body.type === "connection_details"
      ? { type: "connection_details", id: null, connection: { text: `octoboard+ssh://me@${body.host}:22`, qr: ["1"] } }
      : body.type === "list_orphaned_memories"
        ? { type: "orphaned_memory_list", id: null, places: [] }
        : body.type === "list_extensions"
          ? { type: "extension_list", id: null, extensions: [] }
          : body.type === "list_extension_marketplaces"
            ? { type: "extension_marketplace_list", id: null, marketplaces: [] }
            : { type: "ack", id: null };
  const daemon = testDaemon({ state: { connectionState: "open", ...state }, request: request as never });
  mountHost(
    <LanguageProvider>
      <ThemeProvider>
        <UpdatesProvider firstCheckDelayMs={null}>
          <SettingsDialog initialSection={section} onClose={() => {}} />
          <SettingsReadsProvider><ReadsProbe onReads={(reads) => { dialogReads = reads; }} /></SettingsReadsProvider>
        </UpdatesProvider>
      </ThemeProvider>
    </LanguageProvider>,
    { platform, daemon },
  );
  // The rows that wait on a read of the platform (launch at login, the macOS permissions, the running version).
  for (let turn = 0; turn < 3; turn += 1) await act(flushPromises);
  return { panel: document.querySelector('[role="tabpanel"]')!, reads: searchReads(dialogReads) };
}

describe.each(CASES)("in $name", ({ platform, state }) => {
  // The Permissions section is listed only where the system has privacy grants to give, the Updates one where the
  // platform updates itself (a daemon that does is the same section over another store).
  const sections = SETTINGS_SECTION_IDS.filter((id) => (id !== "permissions" || platform.host.os === "macos") && (id !== "remote-access" || remoteAccessOffered(platform, state.remoteAccess ?? null)) && (id !== "updates" || platform.updater !== undefined));

  it.each(sections)("the %s section renders exactly the entries the search index shows for it, each in its group and worded as indexed", async (section) => {
    const { panel, reads } = await mountSection(section, platform, state);
    const context: SettingsSearchContext = { platform, keepAwake: state.host?.keep_awake === true, applicationDaemon: state.host ? state.host.application === true : undefined, settings: state.settings as Settings, unsentSettings: state.unsentSettings ?? [], remoteAccess: state.remoteAccess ?? null, reads };
    const rendered = [...panel.querySelectorAll<HTMLElement>("[data-settings-search-id]")];
    const entries = SETTINGS_SEARCH_INDEX[section].filter((entry) => !entry.shown || entry.shown(context));
    expect(rendered.map((element) => element.dataset.settingsSearchId)).toEqual(entries.map((entry) => entry.id));
    for (const [index, entry] of entries.entries()) {
      const element = rendered[index]!;
      expect(element.closest<HTMLElement>("[data-settings-search-group]")?.dataset.settingsSearchGroup).toBe(typeof entry.group === "function" ? entry.group(context) : entry.group);
      // A row shows its entry's name and one of its description's wordings; a block is found by a name of the
      // section's own and is left out.
      if (element.hasAttribute("data-settings-search-block")) continue;
      expect(element.textContent).toContain(worded(entry.label));
      // An entry with no description searches none: what such a row says under its name is live status.
      if (!entry.description) continue;
      // A row can follow its description with live status on a line of its own (a permission not yet granted), which
      // is not searched, so the description starts with one of the wordings.
      const description = withoutIsolates(element.querySelector("[data-setting-description]")?.textContent ?? "");
      const wordings = entry.description.map(worded);
      expect(wordings.some((wording) => description.startsWith(wording)), `"${description}" is none of ${JSON.stringify(wordings)}`).toBe(true);
    }
  });
});

describe("in a remote device's window", () => {
  beforeEach(() => {
    vi.stubGlobal("__TAURI_INTERNALS__", {});
    window.history.replaceState({}, "", "/?remote=server");
  });
  afterEach(() => {
    window.history.replaceState({}, "", "/");
    vi.unstubAllGlobals();
  });
  const platform: PlatformAdapter = { kind: "tauri", host: MAC_HOST, remoteConnection: { retryNow: async () => {}, onUp: () => () => {}, target: async () => ({ host: "10.1.2.3", port: 22 }) } };
  const connection = { text: "octoboard+ssh://me@my-mac.local:22", qr: ["1"] };
  const remoteAccess = (parts: Partial<RemoteAccess>): RemoteAccess => ({ allowed: false, remote_setting: true, state: "off", browser_allowed: false, browser_state: "off", browser_port: null, address: null, forward_command: null, server_addresses: [], connection: null, failure: null, browser_failure: null, ...parts });

  it.each([
    ["an application's daemon with remote access serving", remoteAccess({ allowed: true, state: "serving", connection })],
    ["an application's daemon with remote access off", remoteAccess({})],
    ["an application's daemon whose remote access failed", remoteAccess({ allowed: true, state: "failed", failure: { reason: "pipe_failed", detail: "denied" } })],
    ["a server's daemon", remoteAccess({ remote_setting: false, connection })],
  ])("the Access section renders exactly the entries the search index shows for %s, each in its group and worded as indexed", async (_name, access) => {
    expect(remoteAccessOffered(platform, access)).toBe(true);
    const { panel, reads } = await mountSection("remote-access", platform, { host: { ...HOST, keep_awake: false, application: false, export_projects: true }, settings: DEFAULT_SETTINGS, remoteAccess: access });
    const context: SettingsSearchContext = { platform, keepAwake: false, settings: DEFAULT_SETTINGS, unsentSettings: [], remoteAccess: access, reads };
    const rendered = [...panel.querySelectorAll<HTMLElement>("[data-settings-search-id]")];
    const entries = SETTINGS_SEARCH_INDEX["remote-access"].filter((entry) => !entry.shown || entry.shown(context));
    expect(rendered.map((element) => element.dataset.settingsSearchId)).toEqual(entries.map((entry) => entry.id));
    for (const [index, entry] of entries.entries()) {
      const element = rendered[index]!;
      expect(element.closest<HTMLElement>("[data-settings-search-group]")?.dataset.settingsSearchGroup).toBe(typeof entry.group === "function" ? entry.group(context) : entry.group);
      if (element.hasAttribute("data-settings-search-block") || !entry.description) continue;
      // A row that says why the way in failed shows no description of its own, the alert under it does.
      const descriptionElement = element.querySelector("[data-setting-description]");
      if (descriptionElement === null && access.failure) continue;
      const description = withoutIsolates(descriptionElement?.textContent ?? "");
      expect(entry.description.map(worded).some((wording) => description.startsWith(wording)), `"${description}"`).toBe(true);
    }
  });
});

it("shows the choice of when to prevent sleep for a value this build does not know too, as an empty choice", () => {
  const entry = SETTINGS_SEARCH_INDEX.general.find((candidate) => candidate.id === "keep_awake_when")!;
  const shown = (keep_awake_when: string) => {
    const settings = { ...DEFAULT_SETTINGS, keep_awake: true, keep_awake_when } as Settings;
    return entry.shown!({ platform: CASES[0]!.platform, keepAwake: true, settings, unsentSettings: [], remoteAccess: null, reads: { launchAtLogin: false, macosPermissions: false, macosPermissionsUnreadable: false } });
  };
  expect(shown("always")).toBe(true);
  expect(shown("from_a_newer_daemon")).toBe(true);
});

/** Mounts `section` on the desktop shell with the reads of the system answering as given, and holds the section's
 * rendered entries to the index's under the readiness the dialog works out. */
async function renderedMatchesIndex(section: SettingsSectionId, overrides: Partial<PlatformAdapter>, state: Partial<State> = CASES[0]!.state): Promise<{ rendered: (string | undefined)[]; indexed: string[] }> {
  const platform: PlatformAdapter = { ...CASES[0]!.platform, ...overrides };
  const { panel, reads } = await mountSection(section, platform, state);
  const context: SettingsSearchContext = { platform, keepAwake: true, settings: state.settings as Settings, unsentSettings: state.unsentSettings ?? [], remoteAccess: state.remoteAccess ?? null, reads };
  return {
    rendered: [...panel.querySelectorAll<HTMLElement>("[data-settings-search-id]")].map((element) => element.dataset.settingsSearchId),
    indexed: SETTINGS_SEARCH_INDEX[section].filter((entry) => !entry.shown || entry.shown(context)).map((entry) => entry.id),
  };
}

describe("before the reads of the system have answered", () => {
  const pending = new Promise<never>(() => {});
  const waiting: Partial<PlatformAdapter> = {
    launchAtLogin: { status: () => pending, set: async () => "disabled", openSystemSettings: async () => {} },
    macosPermissions: { status: () => pending, request: async () => false, openSystemSettings: async () => {} },
  };

  it.each([
    ["general", "launch-at-login"],
    ["permissions", "permissions.screenRecording"],
  ] as const)("the %s section renders exactly the entries the index shows, without %s", async (section, waitingId) => {
    const { rendered, indexed } = await renderedMatchesIndex(section, waiting);
    expect(rendered).toEqual(indexed);
    expect(indexed).not.toContain(waitingId);
  });
});

describe("against a daemon released before the notification switches", () => {
  const NOTIFICATION_SWITCHES = ["notify_session_waiting", "notify_scheduled_task_failed", "notify_scheduled_task_condition_not_met", "notify_scheduled_task_started"] as const;

  it("the Notifications section renders and indexes none of the switches the daemon does not send, nor their groups", async () => {
    const { rendered, indexed } = await renderedMatchesIndex("notifications", {}, { ...CASES[0]!.state, unsentSettings: NOTIFICATION_SWITCHES });
    expect(rendered).toEqual(indexed);
    expect(indexed).toEqual(["notifications"]);
    expect(document.querySelector('[role="tabpanel"] [data-settings-search-group]')).toBeNull();
  });

  it("indexes a switch the daemon sends beside one it does not", async () => {
    const { rendered, indexed } = await renderedMatchesIndex("notifications", {}, { ...CASES[0]!.state, unsentSettings: ["notify_scheduled_task_started"] });
    expect(rendered).toEqual(indexed);
    expect(indexed).toEqual(["notifications", "notify_session_waiting", "notify_scheduled_task_failed", "notify_scheduled_task_condition_not_met"]);
  });
});

describe("when the permissions cannot be read", () => {
  it("the Permissions section renders exactly the entries the index shows, the alert in place of the rows", async () => {
    const { rendered, indexed } = await renderedMatchesIndex("permissions", {
      macosPermissions: { status: () => Promise.reject(new Error("no such command")), request: async () => false, openSystemSettings: async () => {} },
    });
    expect(rendered).toEqual(indexed);
    expect(indexed).toEqual(["permissions.unreadable"]);
  });
});

/** The desktop shell's daemon with a browser port, in the states that decide what the Access section shows. */
const BROWSER_PORT_STATES: [string, NonNullable<State["remoteAccess"]>][] = [
  ["nothing served", { ...CASES[0]!.state.remoteAccess!, state: "off", allowed: false, browser_port: 3369, address: null, forward_command: null }],
  ["browser access serving", { ...CASES[0]!.state.remoteAccess!, state: "off", allowed: false, browser_allowed: true, browser_state: "serving", browser_port: 3369, forward_command: "ssh -N -L 127.0.0.1:3369:127.0.0.1:3369 u@<server>" }],
  ["the browser port taken while remote access serves", { ...CASES[0]!.state.remoteAccess!, browser_allowed: true, browser_state: "failed", browser_port: 3369, browser_failure: { reason: "port_in_use", detail: "in use" } }],
  ["remote access failed", { ...CASES[0]!.state.remoteAccess!, state: "failed", browser_port: 3369, failure: { reason: "pipe_failed", detail: "denied" } }],
];
// The two ways in from another computer are tabs, so a render holds the selected one's rows beside the section's others.
const APP_TAB = ["remote-access.allow", "remote-access.failed", "remote-access.connection"];
const BROWSER_TAB = ["remote-access.browser-forward", "remote-access.browser-address", "remote-access.browser-closed", "remote-access.browser-off"];

/** The Access section on the desktop shell's platform over `remoteAccess`, and what the index shows for it. */
async function mountAccess(remoteAccess: NonNullable<State["remoteAccess"]>) {
  const state = { ...CASES[0]!.state, remoteAccess };
  const { panel, reads } = await mountSection("remote-access", CASES[0]!.platform, state);
  const context: SettingsSearchContext = { platform: CASES[0]!.platform, keepAwake: true, settings: state.settings as Settings, unsentSettings: [], remoteAccess, reads };
  const indexed = SETTINGS_SEARCH_INDEX["remote-access"].filter((entry) => !entry.shown || entry.shown(context)).map((entry) => entry.id);
  const tab = [...panel.querySelectorAll<HTMLElement>('[role="tab"]')].find((element) => element.textContent?.trim() === "Browser")!;
  const rendered = () => [...panel.querySelectorAll<HTMLElement>("[data-settings-search-id]")].map((element) => element.dataset.settingsSearchId);
  return { tab, indexed, rendered };
}

describe.each(BROWSER_PORT_STATES)("with a browser port: %s", (_name, remoteAccess) => {
  it("the remote-access section renders exactly the entries the index shows, with the application tab selected", async () => {
    const { indexed, rendered } = await mountAccess(remoteAccess);
    expect([...rendered()].sort()).toEqual(indexed.filter((id) => !BROWSER_TAB.includes(id)).sort());
  });

  it("the remote-access section renders exactly the entries the index shows, with the Browser tab selected", async () => {
    const { tab, indexed, rendered } = await mountAccess(remoteAccess);
    await click(tab);
    expect([...rendered()].sort()).toEqual(indexed.filter((id) => !APP_TAB.includes(id)).sort());
  });
});
