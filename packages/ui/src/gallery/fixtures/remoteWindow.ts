import type { HostFacts } from "../../platform";
import { PROTOCOL_GENERATION, type HostInfo } from "../../protocol";
import { DEFAULT_SETTINGS } from "../../store/defaultSettings";
import { daemonUpdateOf, FIXTURE_DAEMON_INSTALL_STARTED_AT, minutesAgo, processTreeOf, SAMPLE, snapshotState } from "../../fixtures/builders";
import type { Step } from "../../fixtures/interact";
import { MAC_HOST, WINDOWS_HOST } from "../../test/hosts";
import type { Scenario } from "../scenario";
import { daemonUpdateStatusUpdated } from "./liveChanges";
import { PATH_LINK_FIXTURE, PATH_LINKS, TEMP_IMAGE_PATH } from "./pathLinkFiles";
import { buildServer, relay, staging } from "./remoteDaemons";
import { callbackConnectorLibrary, openConnectors, signInToNotion, waitForPasteAddress } from "./extensions";
import { callbackLoginState, CLAUDE_CALLBACK } from "./settings";
import { callbackSignInKey } from "../../remoteDaemons/callbackSignInKey";

const { workspace: workspace_, web, api, sessions } = SAMPLE;

/** What the shell reports to the window of a remote daemon (`for_remote_window` in `host_facts.rs`): the system's own
 * facts, `host`, less what is the application's rather than a daemon's (running in the background, launching at login,
 * the privacy grants and the updater). */
function remoteWindowHost(host: HostFacts): HostFacts {
  return { ...host, runInBackground: false, launchAtLogin: false, commandLine: false, permissionsPane: false, updater: "none" };
}

/** A remote window's host on macOS. */
export const REMOTE_WINDOW_HOST = remoteWindowHost(MAC_HOST);

/** The title bar's own host: the Windows application's, less what a remote window is not given. */
const WINDOWS_REMOTE_HOST = remoteWindowHost(WINDOWS_HOST);

/** The host of a remote daemon: a Linux server, which cannot be held awake, with a daemon that runs on its own. */
const LINUX_MACHINE = {
  host: { os: "linux", path_style: "unix", file_links: true, trash: "trash", settings: "settings", keep_awake: false, application: false, export_projects: true },
  homeDir: "/home/deploy",
} as const satisfies { host: HostInfo; homeDir: string };

/** The remote daemons the window's shell keeps, with the one the window is open on connected. */
const REMOTE_DAEMONS: NonNullable<Scenario["remoteDaemons"]> = { entries: [staging, buildServer], status: [{ id: staging.id, state: "connected", via: "window" }] };

/** Staging's daemon: a Linux server. It holds no language, so it is given the one the window shows, as the app asks
 * it to: a window follows its daemon's language, so one that held another would turn the window into it whatever
 * language the gallery was opened in. */
const remoteState = snapshotState({
  workspaces: [workspace_],
  projects: [web, api],
  sessions,
  ...LINUX_MACHINE,
  settings: { ...DEFAULT_SETTINGS, default_clone_dir: "/home/deploy/projects" },
});

/** What the title bar shows in a remote window, which has no state of its own to set up. */
const titleBarState = snapshotState({ workspaces: [workspace_], projects: [web, api], sessions, ...LINUX_MACHINE });

/** What every scenario of a remote daemon's window says of the window: the shell's facts of such a window, the desktop
 * platform kind, and the daemon it is open on (Staging, unless a scenario gives another `remoteWindow` and `remoteDaemons`). */
export const REMOTE_WINDOW = {
  host: REMOTE_WINDOW_HOST,
  desktopApp: true,
  remoteWindow: { name: staging.name },
  remoteDaemons: REMOTE_DAEMONS,
} as const satisfies Partial<Scenario>;

/** The sample terminal output naming files, in a remote window: the same paths as the local path link scenarios, found
 * on the daemon's machine, and the folder `docs/plans/summary-layout` with no README or index file, which a remote window
 * has no file manager for and so leaves as text. */
const REMOTE_PATH_LINKS = {
  ...PATH_LINK_FIXTURE,
  pathLinks: { ...PATH_LINKS, "/Users/dev/code/website/docs/plans/summary-layout": "directory" },
  state: titleBarState,
  ...REMOTE_WINDOW,
} satisfies Partial<Scenario>;

/** Selects the session whose terminal the scenarios look at, then closes the drawer a pick leaves up when the sidebar
 * floats, where it would cover the terminal's left side. */
const pickSession: Step = async (ui) => {
  await ui.press(ui.session("Fix the summary layout"));
  await ui.closeDrawer();
};

/** A dev server on the daemon's machine, whose port the window forwards. */
const devServer = processTreeOf("700:1", SAMPLE.sessions[1], "node server.js --port 3000", 8, { ports: [3000], memory_bytes: 96_000_000 });

/** The window of a remote daemon that is older than this application, which can bring it to its own version. */
const DAEMON_VERSION = "2.0.0";
const APP_VERSION = "2.1.0";
const DAEMON_OFFER = { version: APP_VERSION, channel: "beta", holder_floor: "2.0.0" } as const;
const REMOTE_UPDATES_WINDOW = { ...REMOTE_WINDOW, appVersion: APP_VERSION } as const satisfies Partial<Scenario>;

/** The daemon's status with the application's own version on offer, and the same once it is downloading it. */
const OFFERED = daemonUpdateOf({ available: DAEMON_OFFER, last_check: { outcome: "available", at: minutesAgo(5), error: null, detail: null } });
const DOWNLOADING = daemonUpdateOf({
  phase: "downloading",
  available: DAEMON_OFFER,
  progress: { downloaded: 18_555_000, total: 41_234_567 },
  install: { state: "running", started_at: FIXTURE_DAEMON_INSTALL_STARTED_AT, finished_at: null, error: null, detail: null },
});
/** Presses the button that has the daemon install this application's own version, which the fixture daemon answers by
 * starting the download; the status of its progress comes after. */
const pressUpdateTo: Step = (ui) => ui.press(ui.t("settings.updates.remote.sync", { version: APP_VERSION }));

/** Staging's daemon at `DAEMON_VERSION`, following the beta channel, over the update status `daemonUpdate`. */
function remoteUpdatesState(daemonUpdate: ReturnType<typeof daemonUpdateOf>) {
  return snapshotState({
    workspaces: [workspace_],
    projects: [web, api],
    sessions,
    ...LINUX_MACHINE,
    daemon: { version: DAEMON_VERSION, generation: PROTOCOL_GENERATION },
    settings: { ...DEFAULT_SETTINGS, daemon_update_channel: "beta" },
    daemonUpdate,
  });
}

/** Settings on its Updates section. */
const openUpdates: Step[] = [(ui) => ui.press(ui.t("rail.settings")), (ui) => ui.press(ui.t("settings.section.updates"))];

const claudeCallbackAddress = `${CLAUDE_CALLBACK.scheme}://${CLAUDE_CALLBACK.host}:${CLAUDE_CALLBACK.port}${CLAUDE_CALLBACK.path}`;

/** The windows of the daemons of another computer, which the desktop shell opens on a loopback address. */
export const remoteWindowScenarios: Scenario[] = [
  {
    id: "settings-general-remote-window",
    group: "Settings",
    category: "normal",
    title: "General settings in a remote device's window",
    description:
      "Settings of the window opened on Staging, a Linux server. The section opens on the Language row, which is the remote device's own setting: a remote window shows the language its daemon holds and changes that daemon's. Under it come Sorting, Conversation (the Message composer switch and the Send key select, this device's own choices), Terminals and Startup (only Resume sessions on start), the daemon's own settings apart from that switch. The application's own groups (Launch at login, Window, Command line, and Power, which a Linux server cannot offer) are absent, and so are the Permissions and Updates sections in the list on the left; Access is absent too, as this daemon reports no remote access.",
    state: remoteState,
    host: REMOTE_WINDOW_HOST,
    desktopApp: true,
    remoteWindow: { name: staging.name },
    remoteDaemons: REMOTE_DAEMONS,
    steps: [(ui) => ui.press(ui.t("rail.settings"))],
  },
  {
    id: "settings-cleanup-remote-window",
    group: "Settings",
    category: "normal",
    title: "Cleanup in a remote device's window",
    description:
      "Settings > Cleanup of the window opened on Staging. Under the automatic-deletion row (the remote device's own setting), the \"Clean up before uninstalling\" row holds only its label and one sentence saying this window shows a remote device, that the cleanup before uninstalling the app from this computer is run in Settings of its own window here, and that a daemon on a server is cleaned up when it is uninstalled, on that server. It has no status line, no Remove all, and the daemon is asked nothing.",
    state: remoteState,
    ...REMOTE_WINDOW,
    steps: [(ui) => ui.press(ui.t("rail.settings")), (ui) => ui.press(ui.t("settings.section.cleanup"))],
  },
  {
    id: "settings-account-login-callback-forwarded",
    group: "Settings",
    category: "normal",
    title: "Account login in a remote device's window, callback forwarded",
    description:
      "Work's login on Staging waits at a loopback address whose port this window forwards to this computer, so the browser's redirect is expected to come through: the modal shows no field, only the closed disclosure \"Page did not open after authorizing?\" under the waiting line, opened here, with the field and Send inside it and the line to paste the address if the page did not open.",
    state: {
      ...callbackLoginState,
      ...LINUX_MACHINE,
      callbackForwards: new Map([[
        callbackSignInKey({ kind: "account_login", agent: "claude", account: "a-work" }),
        { signIn: { kind: "account_login", agent: "claude", account: "a-work" }, port: CLAUDE_CALLBACK.port, status: "forwarded", lease: 1 },
      ]]),
    },
    ...REMOTE_WINDOW,
    remoteForwards: [
      { remotePort: CLAUDE_CALLBACK.port, localPort: CLAUDE_CALLBACK.port, address: claudeCallbackAddress, localAddress: claudeCallbackAddress },
    ],
    steps: [
      (ui) => ui.press(ui.t("rail.settings")),
      (ui) => ui.press(ui.t("settings.section.accounts")),
      (ui) => ui.press(ui.t("settings.signInCallback.disclosure")),
    ],
  },
  {
    id: "settings-extensions-connector-paste-address-forwarded",
    group: "Settings",
    category: "normal",
    title: "Connector sign-in in a remote device's window, callback forwarded",
    description:
      "Sign in was pressed on notion in the window opened on Staging, and the sign-in's loopback port was forwarded to this computer, so the redirect is expected to come through: Paste address stands before Cancel as the quieter tertiary button, in place of the secondary one of a window where the callback is not forwarded.",
    state: remoteState,
    ...REMOTE_WINDOW,
    remoteForwards: [],
    extensions: callbackConnectorLibrary,
    steps: [...openConnectors, signInToNotion, waitForPasteAddress],
  },
  {
    id: "remote-window-title-bar",
    group: "Window layout",
    category: "normal",
    title: "Remote device's window, title bar",
    description:
      "The window opened on Staging on Windows. The title bar names the daemon in a small green chip with the Server glyph (a success-tinted fill, green text and a hairline edge, as the bordered success status badge is, in both themes), in the start segment, at its end against the sidebar's edge, so windows of several daemons can be told apart; the breadcrumb (workspace, project, selected session) starts directly over the main area. It has no Remote menu button, as the Remote items are in the window's system menu (the title bar icon's, or Alt+Space), which the shell draws. The rail has no Remote devices button, and none of the application's own settings are offered. Hide the sidebar to see Back, Forward, the sidebar toggle, the chip and the breadcrumb follow one another, the chip at its whole width, with the breadcrumb moving over to make room.",
    state: titleBarState,
    host: WINDOWS_REMOTE_HOST,
    desktopApp: true,
    steps: [(ui) => ui.press(ui.session("Update the dependencies"))],
    remoteWindow: { name: staging.name },
    remoteDaemons: REMOTE_DAEMONS,
  },
  {
    id: "remote-window-title-bar-long-name",
    group: "Window layout",
    category: "normal",
    title: "Remote device's window, title bar with a long name",
    description:
      "The window opened on a daemon with a long name: the chip sits at the end of the start segment, against the sidebar's edge, and shows the whole name while the room allows. Narrow the docked sidebar until the name no longer fits: the chip shrinks and the name fades at its end instead of being cut off. Rest the mouse on it to see the name run as a marquee and, after a moment, in full in a tooltip. Hide the sidebar and the chip follows the buttons at its whole width, never truncated, with the breadcrumb moving over.",
    state: titleBarState,
    host: WINDOWS_REMOTE_HOST,
    desktopApp: true,
    steps: [(ui) => ui.press(ui.session("Update the dependencies"))],
    remoteWindow: { name: relay.name },
    remoteDaemons: { entries: [relay], status: [{ id: relay.id, state: "connected", via: "window" }] },
  },
  {
    id: "remote-window-settings-updates",
    group: "Settings",
    category: "normal",
    title: "Updates settings in a remote device's window",
    description:
      "Settings of the window opened on Staging, whose daemon updates itself, runs an older version than this application and has found the application's own version. The Updates section has three rows. Version says that the version is available and which the daemon is running, and that it can also be installed by running the update command on the daemon's computer, since the button beside it installs the same version. Under the sentence is a group labelled Update command holding a copy box with octoboardd update. At the row's end are the What is new link button, pointing to that version, and the primary Update to button, which has the daemon install this application's own version. Then come the daemon's two settings of its updates, Check for updates automatically (described as the daemon checking in the background) and Update channel, which stay editable here. There is no Check for updates button, and the window shows no update notice: checking is done on the server itself.",
    state: remoteUpdatesState(OFFERED),
    ...REMOTE_UPDATES_WINDOW,
    steps: openUpdates,
  },
  {
    id: "remote-window-settings-updates-downloading",
    group: "Settings",
    category: "normal",
    title: "Updates settings in a remote device's window while the daemon downloads",
    description:
      "Update to 2.1.0 was pressed and the daemon began downloading: the Version row's sentence says the daemon is downloading version 2.1.0, and under it a progress bar named by the sentence is filled to 45% with the percentage at its end. What is new stays, and the Update to button stays beside it, showing its pending spinner; the command group is gone, and the preference rows below stay editable.",
    state: remoteUpdatesState(OFFERED),
    ...REMOTE_UPDATES_WINDOW,
    steps: [...openUpdates, pressUpdateTo, daemonUpdateStatusUpdated(() => DOWNLOADING)],
  },
  {
    id: "remote-window-settings-updates-installed",
    group: "Settings",
    category: "normal",
    title: "Updates settings in a remote device's window after the daemon installed the version",
    description:
      "The daemon installed the version and waits for a restart: the Version row says the version takes effect after the daemon restarts, and has What is new, for the installed version, and the primary Restart now at its end. After an install this window asked for, the daemon restarts by itself, asking first in the restart confirmation titled Restart Octoboard on the remote device when it would interrupt sessions or terminals; choosing Later there leaves the row as here.",
    state: remoteUpdatesState(daemonUpdateOf({ phase: "installed", installed: { version: APP_VERSION, holder_floor: "2.0.0" } })),
    ...REMOTE_UPDATES_WINDOW,
    steps: openUpdates,
  },
  {
    id: "remote-window-terminal-path-links",
    group: "Terminal",
    category: "normal",
    title: "File paths in a remote device's terminal",
    description:
      "The conversation view of the window opened on Staging names the same paths as on this computer, found on the daemon's machine: the project's files and the temp-folder image are in the accent text colour, and so is the address on the last line. docs/plans/summary-layout is plain text here, since it has no README or index file to show and the window has no file manager for the daemon's machine. " +
      "The right-click was made on src/summary/Summary.tsx:42:7: the menu is only Copy, Paste and Select all, with no Open in, since the daemon's file manager and applications are not this computer's. A click on a path opens it in the viewer: see the next scenario.",
    ...REMOTE_PATH_LINKS,
    clipboard: { text: "echo hello" },
    steps: [pickSession, (ui) => ui.wait(800), (ui) => ui.terminalContextMenu("src/summary/Summary.tsx:42:7")],
  },
  {
    id: "remote-window-path-link-viewer",
    group: "Terminal",
    category: "normal",
    title: "A file of the daemon's machine opened from its terminal",
    description:
      "Clicking /private/tmp/octoboard/scratchpad/icon/sheet3.png in the conversation view of the window opened on Staging opened the viewer on it, read through the daemon: the screenshot is drawn as an image, and the header names the path on the daemon's machine. " +
      "The header ends with Download and open alone, where this computer's window has File manager and Default application: they act on the daemon's machine, so they are not offered.",
    ...REMOTE_PATH_LINKS,
    remoteFiles: true,
    steps: [pickSession, (ui) => ui.wait(800), (ui) => ui.clickTerminalLink(TEMP_IMAGE_PATH)],
  },
  {
    id: "remote-window-forwarded-ports",
    group: "Window layout",
    category: "normal",
    title: "Forwarded ports of a remote device's window",
    description:
      "The window opened on Staging holds two forwards, so its rail has a Forwarded ports button, a plug glyph with a green count of 2, directly below the Processes button with the same even gap to its neighbours. Its popover is open, with the Forwarded ports heading and a line saying what the ports are, then a row for each: localhost:3000 over Port 3000 on Staging, and localhost:52871 over Port 8080 on Staging, which another program of this computer held at 8080. Each row has a danger-toned Stop at its end, and the first row has focus, its tooltip naming the address as written on the daemon's machine. Pressing a row opens its address again; Stop lets the port go and takes the row out, and stopping the last one takes the button and the popover with it.",
    state: titleBarState,
    ...REMOTE_WINDOW,
    processes: { trees: [devServer] },
    remoteForwards: [
      { remotePort: 3000, localPort: 3000, address: "http://localhost:3000/", localAddress: "http://localhost:3000/" },
      { remotePort: 8080, localPort: 52871, address: "http://localhost:8080/docs", localAddress: "http://localhost:52871/docs" },
    ],
    steps: [(ui) => ui.press(ui.t("rail.forwards", { count: 2 }))],
  },
  {
    id: "remote-window-forward-nothing-listening",
    group: "Terminal",
    category: "exceptional",
    title: "An address in a remote device's terminal that nothing serves",
    description:
      "Clicking http://localhost:5176/gallery.html in the conversation view of the window opened on Staging, where nothing listens on port 5176, opened the error alert titled \"Could not open the link\" and saying nothing is listening on that port on Staging. The browser stays shut, and there is no address to open by hand: as written it would lead to this computer. The sentence has no remedy line.",
    ...REMOTE_PATH_LINKS,
    forwardFailure: "nothing_listening",
    steps: [pickSession, (ui) => ui.wait(800), (ui) => ui.clickTerminalLink("http://localhost:5176/gallery.html")],
  },
  {
    id: "remote-window-forward-refused",
    group: "Terminal",
    category: "exceptional",
    title: "An address in a remote device's terminal whose server forbids forwarding",
    description:
      "Clicking http://localhost:5176/gallery.html in the conversation view of the window opened on Staging, whose SSH server does not allow port forwarding, opened the error alert titled \"Could not open the link\" and saying so, with the remedy line under it: allow TCP forwarding in that server's settings or open the address on that computer. " +
      "The alert for a connection that is down is laid out the same, with its own sentence (the connection to Staging is down) and the connection remedy.",
    ...REMOTE_PATH_LINKS,
    forwardFailure: "forwarding_refused",
    steps: [pickSession, (ui) => ui.wait(800), (ui) => ui.clickTerminalLink("http://localhost:5176/gallery.html")],
  },
  {
    id: "remote-window-reconnecting",
    group: "Startup and connection",
    category: "exceptional",
    title: "Remote device's window reconnecting after a drop",
    description:
      "The window opened on Staging lost its connection to the daemon and keeps the last known sessions on screen. The banner along the bottom says it is disconnected and reconnecting, with Try again beside the line: a remote window retries without end, so Try again is there all the while, not only once attempts are spent as in a local window (`daemon-reconnecting`, `daemon-lost`).",
    ...REMOTE_WINDOW,
    state: { ...remoteState, connectionState: "reconnecting" },
    steps: [pickSession],
  },
  {
    id: "remote-window-reconnecting-before-snapshot",
    group: "Startup and connection",
    category: "exceptional",
    title: "Remote device's window that has not connected yet",
    description:
      "The window opened on Staging has never received a snapshot and its first connection keeps failing. Nothing to show yet, so the content area holds only the line saying the daemon is not answering, as a local window's does once its attempts are spent (`daemon-closed-before-snapshot`), with the title bar naming Staging, and the banner along the bottom offers Try again beside the reconnecting line. A local window has neither until its attempts are spent.",
    ...REMOTE_WINDOW,
    state: { connectionState: "reconnecting" },
  },
];
