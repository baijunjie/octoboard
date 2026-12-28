import { appConfig } from "../../appConfig";
import type { RemoteDaemonConnectOutcome, RemoteDaemonEntry } from "../../platform";
import { SAMPLE, workspaceOf, snapshotState } from "../../fixtures/builders";
import type { Step, Ui } from "../../fixtures/interact";
import { scheduledTaskOf } from "../../fixtures/scheduledTaskBuilders";
import type { Scenario } from "../scenario";

const RAIL_GROUP = "Window layout";
const GROUP = "Remote devices";

const { workspace: workspace_, web, api, sessions } = SAMPLE;

/** The rail has the workspaces above its Remote devices button; one workspace is enough to see the button under them. */
const state = snapshotState({ workspaces: [workspace_], projects: [web, api], sessions });

/** Three scheduled tasks, Morning report off, so the rail's badge counts the other two. */
const enabledTasks = {
  tasks: [
    scheduledTaskOf("t-deps", workspace_.id, { project_id: web.id, launch: { title: "Weekly dependency review", compatibility: {} }, schedule: { kind: "weekdays", time: { hour: 9, minute: 30 } } }),
    scheduledTaskOf("t-report", workspace_.id, { launch: { title: "Morning report", compatibility: {} }, enabled: false }),
    scheduledTaskOf("t-index", workspace_.id, { project_id: api.id, launch: { title: "Check the search index health", compatibility: {} }, schedule: { kind: "hourly", minute: 15 } }),
  ],
};

/** No workspace at all, which the Remote devices page is still reachable from. */
const noWorkspaceState = snapshotState({ workspaces: [], projects: [], sessions: [] });

/** Enough workspaces (about 40px each) that the rail's strip of them scrolls up to a window about 1300px tall, so the
 * Remote devices button meets the bottom group, which is where the groove under the button is drawn. */
const CROWD_NAMES = ["Main", "Website", "Search API", "Billing", "Docs", "Mobile app", "Data pipeline", "Infrastructure", "Design system", "Analytics", "Support tools", "Release train", "Internal wiki", "Prototypes", ...Array.from({ length: 10 }, (_, i) => `Archive ${i + 1}`)];
const crowdedState = snapshotState({
  workspaces: CROWD_NAMES.map((name, i) => (i === 0 ? workspace_ : workspaceOf(`c-crowd-${i}`, name))),
  projects: [web, api],
  sessions,
});

/** Where this computer's key was installed on a server, and the mark of its line, for an entry that signs in with it. */
const KEY_FILE = "~/.ssh/authorized_keys";
const KEY_MARK = "Octoboard on Ann’s MacBook Pro";

const entryOf = (id: string, name: string, host: string, auth: RemoteDaemonEntry["auth"], overrides: Partial<RemoteDaemonEntry> = {}): RemoteDaemonEntry => ({
  id,
  name,
  host,
  port: 22,
  user: "deploy",
  auth,
  keyPath: auth === "key" ? "~/.ssh/id_ed25519" : null,
  fingerprint: null,
  octoboarddPath: null,
  deviceKey: auth === "device" ? { declined: false, file: KEY_FILE, mark: KEY_MARK } : { declined: false, file: null, mark: null },
  ...overrides,
});

export const staging = entryOf("staging", "Staging", "staging.example.com", "device", { fingerprint: "SHA256:Qm9vcHNjb25zdGFudGZpbmdlcnByaW50Zm9yZ2FsbGVyeQ" });
export const production = entryOf("production", "Production", "prod.example.com", "device", { fingerprint: "SHA256:aGFsbGVyeWZpbmdlcnByaW50Zm9ycHJvZHVjdGlvbg" });
export const buildServer = entryOf("build", "Build server", "10.0.4.17", "password", { port: 2222, user: "ci" });
export const homeLab = entryOf("home-lab", "Home lab", "lab.local", "key");
/** Signs in with a password and has said no to this computer's key, so its page offers to turn the key on. */
export const workstation = entryOf("workstation", "Office workstation", "ws-12.corp.example.com", "password", { deviceKey: { declined: true, file: null, mark: null } });
/** A host name with a typo in it, which cannot be looked up. */
const misspelled = entryOf("misspelled", "Staging", "stagging.example.com", "device");
/** Signs in automatically to a host name of the user's SSH config, which names the user and the port itself, so both are blank here. */
export const gateway = entryOf("gateway", "Lab gateway", "lab-gw", "auto", { user: "", port: null });
/** Signs in with a private key pasted at each connection, so there is no key path and nothing of the key is saved. */
export const bastion = entryOf("bastion", "Bastion", "bastion.example.com", "keyText");
export const relay = entryOf("relay", "Edge relay in the Frankfurt data centre", "relay-fra-02.edge.example.net", "key", { user: "octoboard" });

/** What the Remote devices page lists: every state a saved daemon can be in. */
const SAVED = [staging, production, buildServer, homeLab, relay];
const CONNECTED = [
  { id: staging.id, state: "connected", via: "window" },
  { id: production.id, state: "connected", via: "browser" },
  { id: buildServer.id, state: "reconnecting", via: "window" },
] as const;

/** The line `octoboardd connection` prints on a server, as it is copied from there. */
const CONNECTION_LINE = "octoboard+ssh://deploy@staging.example.com:22?fingerprint=SHA256:Qm9vcHNjb25zdGFudGZpbmdlcnByaW50Zm9yZ2FsbGVyeQ&name=Staging";

/** A made-up private key text, long enough (more than the 12 lines the key area grows to) to fill it and scroll: the
 * body lines are the base64 of "fake key for the gallery only" repeated, so it is no key of anyone's. */
const FAKE_KEY_TEXT = [
  "-----BEGIN OPENSSH PRIVATE KEY-----",
  ...Array.from({ length: 20 }, () => "ZmFrZSBrZXkgZm9yIHRoZSBnYWxsZXJ5IG9ubHlmYWtlIGtleSBmb3IgdGhlIGdhbGxlcnkgb25seQ"),
  "-----END OPENSSH PRIVATE KEY-----",
].join("\n");

/** Presses the rail's Remote devices button, which shows the page; its name counts the connections held, when there are any. */
const showPage = (ui: Ui) => ui.press((name) => name.startsWith(ui.t("remoteDevices.label")));

/** The Connect button in the header of the selected device's page, as it names itself. */
const connectOf = (ui: Ui, entry: RemoteDaemonEntry) => ui.t("remoteDaemons.connectLabel", { name: entry.name });

/** Staging with its key known to have signed in, so the key can be chosen for a new device's first sign-in. */
const provenStaging: RemoteDaemonEntry = { ...staging, deviceKey: { ...staging.deviceKey, place: { host: staging.host, port: staging.port, user: staging.user, fingerprint: staging.fingerprint, signedIn: true } } };

/** What `octoboardd connection` prints for another address of Staging's server. */
const VPN_LINE = "octoboard+ssh://deploy@100.64.12.7:22?name=Staging%20over%20VPN";

/** The id the scenario gives the first device saved from a new device's form. */
const ADDED = "remote-new-1";

/** A new device's form filled in from the connection details, with Key of a saved device selected. */
const fillLentKeyForm: Step[] = [
  showPage,
  (ui) => ui.press(ui.t("remoteDaemons.add")), (ui) => ui.pressTab(ui.t("remoteDaemons.direct.ssh")),
  (ui) => ui.press(ui.t("remoteDaemons.form.details.fill")),
  (ui) => ui.press(ui.t("common.paste")),
  (ui) => ui.press(ui.t("remoteDaemons.form.details.submit")),
  (ui) => ui.press((name) => name.startsWith(ui.t("remoteDaemons.lentKey.option"))),
];

/** That form with Staging chosen, saved, and the device connected to. */
const connectWithLentKey: Step[] = [
  ...fillLentKeyForm,
  (ui) => ui.press((name) => name.includes(ui.t("remoteDaemons.lentKey.device.placeholder"))),
  (ui) => ui.press((name) => name.startsWith(provenStaging.name) && name.includes(provenStaging.host)),
  (ui) => ui.press(ui.t("common.save")),
  (ui) => ui.press((name) => name.startsWith(ui.t("remoteDaemons.connect"))),
];

/** The daemon on the server is behind this application and updates itself, so the version mismatch dialog offers to update it. */
const behind: Extract<RemoteDaemonConnectOutcome, { outcome: "generation_mismatch" }> = { outcome: "generation_mismatch", remoteGeneration: 1, localGeneration: 2, remoteVersion: "1.4.0", localVersion: "2.0.0", updateOffered: true };

/** What restarting the daemon into the version just installed would interrupt: more sessions than the dialog names (one
 * title too long for its line), of two agents, several statuses and named and default accounts, and shell terminals,
 * one of which could not be asked. */
const restartInterrupts: Extract<RemoteDaemonConnectOutcome, { outcome: "restart_would_interrupt" }> = {
  outcome: "restart_would_interrupt",
  version: "2.0.0",
  remoteVersion: "1.4.0",
  uncertain: false,
  sessions: [
    { id: "r1", title: "Migrate the billing tables to the new schema", status: "working", agent: "claude", account: { name: "", path: false } },
    { id: "r2", title: "Fix flaky checkout tests that only fail in CI when the whole suite runs in parallel on the shared runner", status: "waiting_user", agent: "codex", account: { name: "Work", path: false } },
    { id: "r3", title: "Review the search index pull request", status: "idle", agent: "claude", account: { name: "Personal", path: false } },
    { id: "r4", title: "Draft the release notes", status: "dormant", agent: "claude", account: { name: "", path: false } },
    { id: "r5", title: "Profile the nightly import", status: "working", agent: "codex", account: { name: "", path: false } },
    { id: "r6", title: "Rotate the staging credentials", status: "working", agent: "claude", account: { name: "", path: false } },
    { id: "r7", title: "Clean up stale feature flags", status: "idle", agent: "claude", account: { name: "", path: false } },
  ],
  shellTerminals: ["deploy", "tail -f logs"],
  unreachedShellTerminals: 1,
};

/** Presses Connect on the entry and then the Update daemon the dialog of its version mismatch offers. */
const pressUpdate = [showPage, (ui: Ui) => ui.press(connectOf(ui, staging)), (ui: Ui) => ui.press(ui.t("remoteDaemons.mismatch.update.confirm"))];

/** Matches the sidebar row of `entry`, whose name is the device's name followed by its connection state. */
const rowOf = (ui: Ui, entry: RemoteDaemonEntry) => {
  const prefix = ui.t("session.status.named", { name: entry.name, status: "" });
  return (name: string) => name.startsWith(prefix);
};

/** Selects a device in the sidebar by pressing its row, which the page shows the form of; the first one saved is
 * selected already. */
const selectDevice = (ui: Ui, entry: RemoteDaemonEntry) => ui.press(rowOf(ui, entry));

const bothRoutes = { ...staging, direct: true };
const directOnly = entryOf("direct", "Studio Mac", "", "auto", { direct: true, port: null, user: "" });
const addDirect: Step[] = [showPage, (ui) => ui.press(ui.t("remoteDaemons.add"))];

const showRoutes: Step[] = [showPage, (ui) => ui.closeDrawer()];

export const remoteDaemonsScenarios: Scenario[] = [
  ...(["sending", "failed", "official"] as const).map((pairing): Scenario => ({
    id: `remote-devices-direct-${pairing}`, group: GROUP, category: pairing === "failed" ? "exceptional" : "normal", title: `Pairing request (${pairing})`,
    description: "The official service needs no address. A pending request shows no code until the other computer receives it. A refusal opens an alert.",
    state, desktopApp: true, clipboard: { text: "sample" }, remoteDaemons: { entries: [staging], pairing },
    steps: [...addDirect, (ui) => ui.press(ui.t("common.paste")), ...(pairing === "official" ? [] : [(ui: Ui) => ui.press(ui.t("remoteDaemons.direct.send"))])],
  })),
  ...([
    ["rename", "sidebar.project.rename", directOnly],
    ["ssh", "remoteDaemons.direct.addSsh", directOnly],
    ["repair", "remoteDaemons.direct.again", bothRoutes],
    ["remove", "remoteDaemons.direct.remove", bothRoutes],
  ] as const).map(([action, label, entry]): Scenario => ({
    id: `remote-devices-direct-${action}`, group: GROUP, category: "normal", title: `Manage a paired device (${action})`,
    description: "A paired computer can be renamed, given an SSH route, paired again or disconnected from Direct.",
    state, desktopApp: true, remoteDaemons: { entries: [entry] }, steps: [...showRoutes, (ui) => ui.press(ui.t(label))],
  })),
  {
    id: "remote-devices-direct-repair-wait", group: GROUP, category: "normal", title: "Compare the code while pairing again",
    description: "The same six digits are visible in the dialog and on the computer approving the pairing.",
    state, desktopApp: true, clipboard: { text: "sample" }, remoteDaemons: { entries: [bothRoutes] },
    steps: [...showRoutes, (ui) => ui.press(ui.t("remoteDaemons.direct.again")), (ui) => ui.press(ui.t("common.paste")), (ui) => ui.press(ui.t("remoteDaemons.direct.send"))],
  },
  {
    id: "remote-devices-direct-forget", group: GROUP, category: "normal", title: "Remove the paired device",
    description: "The removal confirmation includes the local pairing and private keys.",
    state, desktopApp: true, remoteDaemons: { entries: [directOnly] },
    steps: [...showRoutes, (ui) => ui.press(ui.t("remoteDaemons.removeLabel", { name: directOnly.name }))],
  },
  {
    id: "remote-devices-direct-generation", group: GROUP, category: "exceptional", title: "An older daemon reachable by SSH",
    description: "A generation mismatch offers an update through SSH only by explicit choice.",
    state, desktopApp: true, remoteDaemons: { entries: [bothRoutes], outcomes: { [bothRoutes.id]: behind } },
    steps: [...showRoutes, (ui) => ui.press(connectOf(ui, bothRoutes))],
  },
  {
    id: "remote-devices-direct-reconnecting", group: GROUP, category: "exceptional", title: "Direct connection recovering",
    description: "The window remains open with retry and SSH actions available.",
    state, desktopApp: true, remoteDaemons: { entries: [bothRoutes], status: [{ id: bothRoutes.id, state: "reconnecting", via: "direct", sshFallback: true }] }, steps: showRoutes,
  },
  {
    id: "remote-devices-direct-required", group: GROUP, category: "exceptional", title: "Pairing required",
    description: "The card marks the lost pairing, with a way to pair again.",
    state, desktopApp: true, remoteDaemons: { entries: [{ ...bothRoutes, needsPairing: true }] }, steps: showRoutes,
  },
  {
    id: "remote-devices-direct-add", group: GROUP, category: "normal", title: "Add a device by pairing",
    description: "The masked pairing field opens first. The SSH tab opens the existing sign-in form.",
    state, desktopApp: true, clipboard: { text: "sample" }, remoteDaemons: { entries: [staging] }, steps: addDirect,
  },
  {
    id: "remote-devices-direct-target", group: GROUP, category: "normal", title: "Review the computer and connection service",
    description: "A locally verified invitation names the peer and the service before any connection is made.",
    state, desktopApp: true, clipboard: { text: "sample" }, remoteDaemons: { entries: [staging] },
    steps: [...addDirect, (ui) => ui.press(ui.t("common.paste"))],
  },
  {
    id: "remote-devices-direct-wait", group: GROUP, category: "normal", title: "Waiting for approval on the other computer",
    description: "The target name and comparison code are visible. Only the target can approve.",
    state, desktopApp: true, clipboard: { text: "sample" }, remoteDaemons: { entries: [staging] },
    steps: [...addDirect, (ui) => ui.press(ui.t("common.paste")), (ui) => ui.press(ui.t("remoteDaemons.direct.send"))],
  },
  {
    id: "remote-devices-direct-attach", group: GROUP, category: "normal", title: "Add direct connection to a saved SSH device",
    description: "Pairing on the same page keeps the SSH settings.", state, desktopApp: true, remoteDaemons: { entries: [staging] },
    steps: [...showRoutes, (ui) => ui.press(ui.t("remoteDaemons.direct.add"))],
  },
  {
    id: "remote-devices-direct-active", group: GROUP, category: "normal", title: "Direct connection in use",
    description: "The paired device uses direct connection and keeps SSH as a backup.", state, desktopApp: true,
    remoteDaemons: { entries: [bothRoutes], status: [{ id: bothRoutes.id, state: "connected", via: "direct" }] }, steps: showRoutes,
  },
  ...(["offline", "revoked", "incompatible"] as const).map((reason): Scenario => ({
    id: `remote-devices-direct-${reason}`, group: GROUP, category: "exceptional", title: `Direct connection failure (${reason})`,
    description: "Reachability and service failures can offer SSH. Trust failures never do.", state, desktopApp: true,
    remoteDaemons: { entries: [bothRoutes], outcomes: { [bothRoutes.id]: { outcome: "direct_failed", reason, sshFallback: reason === "offline" } } },
    steps: [...showRoutes, (ui) => ui.press(connectOf(ui, bothRoutes))],
  })),
  {
    id: "remote-devices-direct-only", group: GROUP, category: "exceptional", title: "Offline device without SSH",
    description: "The page offers retry and has no SSH settings.", state, desktopApp: true,
    remoteDaemons: { entries: [directOnly], outcomes: { [directOnly.id]: { outcome: "direct_failed", reason: "offline", sshFallback: false } } },
    steps: [...showRoutes, (ui) => ui.press(connectOf(ui, directOnly))],
  },
  {
    id: "rail-remote-devices",
    group: RAIL_GROUP,
    category: "normal",
    title: "Rail with the Scheduled tasks and Remote devices buttons, both counting",
    description:
      "Under the workspaces and a groove, the rail's two page buttons: Scheduled tasks above and the Remote devices button (the Server glyph) of the main window, each with a green badge at its top right corner. Scheduled tasks counts the tasks that are enabled, 2 here (Weekly dependency review and Check the search index health; Morning report is off and does not count), and its tooltip and name say so. Remote devices counts the connections held: 3 here (Staging in a window, Production for the browser, Build server reconnecting). Pressing Remote devices only opens the Remote devices page (in the main area, in place of the workspace's sessions), which the scenarios below draw.",
    state,
    desktopApp: true,
    remoteDaemons: { entries: SAVED, status: [...CONNECTED] },
    scheduledTasks: enabledTasks,
  },

  {
    id: "rail-remote-devices-none-held",
    group: RAIL_GROUP,
    category: "normal",
    title: "Rail with the Remote devices button, nothing connected",
    description: "Remote devices are saved but none is connected: the button is there all the same, under the Scheduled tasks button, the workspaces and a groove, with no badge, and the Scheduled tasks button has none either, since no task is enabled.",
    state,
    desktopApp: true,
    remoteDaemons: { entries: SAVED },
  },

  {
    id: "rail-remote-devices-crowded",
    group: RAIL_GROUP,
    category: "normal",
    title: "Rail with the Remote devices button, workspaces filling the rail",
    description:
      "So many workspaces that the rail's list of them scrolls, fading at its edge, and the two page buttons (Scheduled tasks and Remote devices) meet the group at the bottom (the waiting count, notifications, usage and settings). A groove is drawn above the buttons, and another between them and the bottom group, with equal spacing around both; nothing overlaps. Making the frame taller until the workspaces fit leaves free space under the button, and the lower groove disappears.",
    state: crowdedState,
    desktopApp: true,
    remoteDaemons: { entries: SAVED, status: [...CONNECTED] },
  },

  {
    id: "remote-devices-list",
    group: GROUP,
    category: "normal",
    title: "Remote devices page with saved remote devices",
    description:
      "The Remote devices page, a page of the main window like a workspace's sessions: the rail's button is drawn as the current item, a filled circle (a workspace button shows the current one the same way, behind its avatar), and the top bar's breadcrumb reads Remote devices, then the selected device. The sidebar lists the saved remote devices as session-style rows: a leading glyph that shows the device's connection state, with the state's words in a tooltip (a green server for Connected and for Opened in browser, a grey spinner for Reconnecting, a grey crossed-out server for Home lab and the relay, which are not connected), then the name; Production, opened in the browser, also has a small grey browser window at the row's end, and no other row has anything there. As in a session row, the row's menu button slides in on hover, focus or the selected row and pushes the window to its left; the long-named relay is cut off at the row's end. `remote-devices-row-states` draws every state together. The first, Staging, is selected, with its settings form in the content area: the header with its name, badge, address in monospace and Open (it is connected), the form in cards, Connection (details, name, then user, host and SSH port on one row), Sign-in (a line saying connections sign in with this computer's key, in place of the sign-in choice, since this computer's key is added to Staging's server) and Advanced (the path of octoboardd, the pinned host key with Clear), then Save and Revert, which stay disabled until something is changed, and under them the cards of This computer's key (its switch on, with the line saying it is added for the user and host) and Remove. Choose a narrow width to see the sidebar become a drawer that the top bar's toggle opens.",
    state,
    desktopApp: true,
    remoteDaemons: { entries: SAVED, status: [...CONNECTED] },
    steps: [showPage],
  },

  {
    id: "remote-devices-row-states",
    group: GROUP,
    category: "normal",
    title: "Remote device rows in every connection state",
    description:
      "One list with a row for each connection state, each led by its glyph in the same 16px place, so the names start in one column whatever the state: Staging Connected and Production Opened in browser (both a green server, Production with a small grey browser window at the row's end, its tooltip reading Opened in browser), Build server Reconnecting (a grey spinner), Home lab Connecting (a grey spinner: Connect was pressed on it and has not ended), the relay Versions do not match (an amber server with a lightning bolt: a launch left it unconnected), and Office workstation Not connected (a grey crossed-out server, the quiet look of an ordinary row, not an error). Home lab is selected, its row filled and its glyph keeping the spinner. Rest the pointer on a glyph to see its state's words; the row's accessible name gives them too.",
    state,
    desktopApp: true,
    remoteDaemons: {
      entries: [staging, production, buildServer, homeLab, relay, workstation],
      status: [...CONNECTED],
      outcomes: { relay: behind },
      leftBehind: [{ id: relay.id, outcome: behind }],
    },
    steps: [showPage, (ui) => selectDevice(ui, homeLab), (ui) => ui.press(connectOf(ui, homeLab))],
  },

  {
    id: "remote-devices-status-tooltip",
    group: GROUP,
    category: "normal",
    title: "Remote device connection status tooltip",
    description: "The pointer rests on Production's leading green server glyph, showing its Opened in browser tooltip; the small grey browser window at the row's end says the same in its own tooltip. The selected device's page header still shows its connection as a text badge.",
    state,
    desktopApp: true,
    remoteDaemons: { entries: SAVED, status: [...CONNECTED] },
    steps: [showPage, (ui) => ui.hoverRemoteDeviceStatus((name) => name.startsWith(production.name), ui.t("remoteDaemons.state.browser"))],
  },

  {
    id: "remote-devices-long-name",
    group: GROUP,
    category: "normal",
    title: "Connected remote device with a name that wraps",
    description:
      "The long-named relay, connected, first in the sidebar and so selected. Choose a narrow width: the header's name wraps and the Connected badge stands on a line of its own under it, as far from the name as from the host under it, with Open in its place at the end of the header.",
    state,
    desktopApp: true,
    remoteDaemons: { entries: [relay, staging, production], status: [{ id: relay.id, state: "connected", via: "window" }] },
    steps: [showPage, (ui) => ui.closeDrawer()],
  },

  {
    id: "remote-devices-unsaved",
    group: GROUP,
    category: "normal",
    title: "Remote device with unsaved changes",
    description:
      "The long-named relay, which is not connected, selected, with its SSH port changed in the form: the header offers Connect (choose a narrow width to see its long name and host wrap), the selected row stays in the sidebar, and Save and Revert, under the cards and above the Remove card, are enabled. Revert drops the change without asking; selecting another device, New device or any other way of leaving the page asks first, in the same Discard changes confirmation that Scheduled tasks shows.",
    state,
    desktopApp: true,
    remoteDaemons: { entries: SAVED, status: [...CONNECTED] },
    steps: [showPage, (ui) => selectDevice(ui, relay), (ui) => ui.focus(ui.t("remoteDaemons.form.port")), (ui) => ui.type("2200")],
  },

  {
    id: "remote-devices-device-key",
    group: GROUP,
    category: "normal",
    title: "Remote device with this computer's key turned off",
    description:
      "Office workstation, which has said no to this computer's key, selected: its Sign-in card still offers the sign-in choice (Automatic, Password, Private key file and Private key text, each with a one-line description; choosing Private key file shows its path field with the Browse button), and the This computer's key card under the form has its switch off, with the line saying what turning it on does. Staging, which has the key added, and Build server, which has not been asked yet, are in the list: selecting them shows the switch on, with the line saying it is added for the user and host (and the Sign-in card then only says connections sign in with the key), or on with the line saying it is not added yet and the next connection asks first.",
    state,
    desktopApp: true,
    systemPickers: true,
    remoteDaemons: { entries: [staging, workstation, buildServer] },
    steps: [showPage, (ui) => selectDevice(ui, workstation)],
  },

  {
    id: "remote-devices-key-file",
    group: GROUP,
    category: "normal",
    title: "Remote device signing in with a key file",
    description:
      "Home lab, which signs in with a key file, selected, in the desktop application's local window: the Private key file path field in the Sign-in card has the secondary Browse button as its trailing control, with no description of its own (the Private key file option says what it is) and the default key as its placeholder, with no “Ex.” prefix. Browse opens the system's open dialog and shows its pending state until the dialog answers. A browser, or a window of a remote device, has no Browse button. The page has no This computer's key card under the form, as for an automatic entry: a key file is a key the host already accepts, so this computer's key is never offered for it.",
    state,
    desktopApp: true,
    systemPickers: true,
    remoteDaemons: { entries: [staging, homeLab] },
    steps: [showPage, (ui) => selectDevice(ui, homeLab)],
  },

  {
    id: "remote-devices-auto",
    group: GROUP,
    category: "normal",
    title: "Remote device signing in automatically, with no user or port",
    description:
      "Lab gateway, whose host is a name from the SSH config and whose user and port are left blank, selected: the page header shows only the host, with no user or port, and the form has the User and SSH port fields empty under their placeholders (the user's says it is the same as ssh, the port's is the default, 22, neither with an “Ex.” prefix), and the Host field's help tip says that a blank user or port is taken from the SSH config. The sign-in choice (its label is hidden, the card's title naming it) has Automatic selected, with its one-line description, and no Private key file path field (choosing Private key file shows it with the Browse button). Only the form, Remove and the header's Connect follow: an automatic entry has no This computer's key card.",
    state,
    desktopApp: true,
    systemPickers: true,
    remoteDaemons: { entries: [staging, gateway] },
    steps: [showPage, (ui) => selectDevice(ui, gateway)],
  },

  {
    id: "remote-devices-no-workspace",
    group: GROUP,
    category: "normal",
    title: "Remote devices page with no workspace",
    description:
      "Nothing but the Remote devices page to show, as before a first workspace exists: it still has its device sidebar listing the saved remote devices, with the first one selected and its form in the content area, as it does beside workspaces.",
    state: noWorkspaceState,
    desktopApp: true,
    remoteDaemons: { entries: SAVED, status: [...CONNECTED] },
    steps: [showPage],
  },

  {
    id: "remote-devices-row-menu",
    group: GROUP,
    category: "normal",
    title: "Remote device row's menu",
    description: "The menu a device row opens (by its button or a right-click), here on Home lab, which is not connected: Connect, then Remove in the destructive style under a separator. A connected device offers Open in place of Connect.",
    state,
    desktopApp: true,
    remoteDaemons: { entries: SAVED, status: [...CONNECTED] },
    steps: [showPage, (ui) => ui.contextMenu(rowOf(ui, homeLab))],
  },

  {
    id: "remote-devices-empty",
    group: GROUP,
    category: "normal",
    title: "Remote devices page with no remote devices",
    description:
      "With nothing saved the content area shows the empty state alone, centred in it: the glyph, No remote devices yet, the line saying what a remote device is, and Add remote device as the panel's action with the SSH connection guide link beside it. The sidebar keeps its header with the add button and holds one compact empty row in the list's place, whose press starts Add remote device too. The breadcrumb has no device after Remote devices.",
    state,
    desktopApp: true,
    remoteDaemons: { entries: [] },
    steps: [showPage],
  },

  {
    id: "remote-devices-add-blank",
    group: GROUP,
    category: "normal",
    title: "Add remote device form, blank",
    description:
      "The blank form Add remote device opens in the content area, titled Add remote device, with none of the saved devices selected in the sidebar: the Connection heading has the small Fill in from connection details… button at its trailing end, and the card holds the Name field, which has focus, and the User, Host and SSH port row, and then the cards for the sign-in and the advanced settings (in the Connection card's User, Host and SSH port row, the Host field carries a one-line description under it, saying that it may be a name from the SSH config, and a help tip beside its label whose popover holds how to reach the host (naming SSH port as a chip, closed by the Connecting from another network guide link) and what a blank user or port stands for; the Sign-in card has Automatic selected, with its one-line description, and no Private key file path field until Private key file is chosen, which shows it with the Browse button), Save and Cancel and no Remove card. The connection details are not a field of the form: the button opens a dialog for them (see the dialog's own scenario).",
    state,
    desktopApp: true,
    systemPickers: true,
    clipboard: { text: CONNECTION_LINE },
    remoteDaemons: { entries: [buildServer, homeLab] },
    steps: [showPage, (ui) => ui.press(ui.t("remoteDaemons.add")), (ui) => ui.pressTab(ui.t("remoteDaemons.direct.ssh"))],
  },

  {
    id: "remote-devices-add-details",
    group: GROUP,
    category: "normal",
    title: "Connection details dialog after Paste",
    description:
      "Fill in from connection details… was pressed on the blank form, and Paste in the dialog it opens with the line `octoboardd connection` prints on the clipboard: the dialog, titled Connection details, says to run octoboardd connection on the server (the command as a monospace reference) and paste what it prints; its one field, a monospace text area whose label is hidden because the title names it, has focus, holds the line, and has the icon-only Paste button as its trailing control (its brief Pasted state is over by the time the view settles); the buttons are Cancel and Fill in. The form behind it is still blank. A clipboard that cannot be read opens an error alert titled Could not paste the connection details, laid out as any other error alert; where the platform cannot read the clipboard the Paste button is not drawn.",
    state,
    desktopApp: true,
    systemPickers: true,
    clipboard: { text: CONNECTION_LINE },
    remoteDaemons: { entries: [buildServer, homeLab] },
    steps: [showPage, (ui) => ui.press(ui.t("remoteDaemons.add")), (ui) => ui.pressTab(ui.t("remoteDaemons.direct.ssh")), (ui) => ui.press(ui.t("remoteDaemons.form.details.fill")), (ui) => ui.press(ui.t("common.paste"))],
  },

  {
    id: "remote-devices-add",
    group: GROUP,
    category: "normal",
    title: "Add remote device form after Fill in",
    description:
      "Fill in was pressed in the connection details dialog holding the line `octoboardd connection` prints: the dialog has closed and the form shows the name, user, host and port the line carries, and the host key to pin kept for the first connection (shown as pinned, with Clear). The form holds no field for the details themselves, and the form is not saved yet.",
    state,
    desktopApp: true,
    systemPickers: true,
    clipboard: { text: CONNECTION_LINE },
    remoteDaemons: { entries: [buildServer, homeLab] },
    steps: [showPage, (ui) => ui.press(ui.t("remoteDaemons.add")), (ui) => ui.pressTab(ui.t("remoteDaemons.direct.ssh")), (ui) => ui.press(ui.t("remoteDaemons.form.details.fill")), (ui) => ui.press(ui.t("common.paste")), (ui) => ui.press(ui.t("remoteDaemons.form.details.submit"))],
  },

  {
    id: "remote-devices-connecting",
    group: GROUP,
    category: "normal",
    title: "Remote devices page while a connection is being made",
    description:
      "Connect was pressed on Staging and the connection has not ended: the Connect button in the page's header shows its spinner, and so does Staging's row in the leading glyph's place, its tooltip reading Connecting. Selecting another device shows its Connect disabled until the connection ends, so a second one cannot be started; Remove stays available.",
    state,
    desktopApp: true,
    remoteDaemons: { entries: [staging, homeLab, buildServer] },
    steps: [showPage, (ui) => ui.press(connectOf(ui, staging))],
  },

  {
    id: "remote-devices-password",
    group: GROUP,
    category: "normal",
    title: "Remote devices page asking for the password",
    description: "Connect on an entry that signs in with a password asks for it first, in a dialog over the page: a sentence saying who is being signed in to (the entry's name and the user as chips), then the Password field (its label hidden, the title naming it) with its placeholder; the password is used for this connection only and is not stored.",
    state,
    desktopApp: true,
    remoteDaemons: { entries: [buildServer, homeLab] },
    steps: [showPage, (ui) => ui.press(connectOf(ui, buildServer))],
  },

  {
    id: "remote-devices-key-text",
    group: GROUP,
    category: "normal",
    title: "Remote devices page asking for the private key",
    description: "Connect on an entry that signs in with the private key text asks for the key first, in a dialog over the page: a sentence saying who is being signed in to (the entry's name and the user as chips), then the empty Private key text area, monospace and four lines tall, with instructions to paste the entire key and a three-line OpenSSH placeholder showing the original header and footer (the title serves as the visible label), and beside it a column of two icon-only buttons: Paste on top, level with the top of the area, and the eye button that shows the key directly below it, in a dialog one size wider than the password's; the key is used for this connection only and is not stored.",
    state,
    desktopApp: true,
    remoteDaemons: { entries: [bastion, homeLab] },
    steps: [showPage, (ui) => ui.press(connectOf(ui, bastion))],
  },

  {
    id: "remote-devices-key-text-pasted",
    group: GROUP,
    category: "normal",
    title: "Private key dialog with a long key pasted",
    description: "A key longer than the area is pasted with Paste: the text area has grown from its four lines to its twelve-line cap and scrolls beyond it, the key drawn as dots (the eye button beside it shows it), and the Paste button beside the area stays level with its top, with the eye button below it.",
    state,
    desktopApp: true,
    clipboard: { text: FAKE_KEY_TEXT },
    remoteDaemons: { entries: [bastion, homeLab] },
    steps: [showPage, (ui) => ui.press(connectOf(ui, bastion)), (ui) => ui.press(ui.t("common.paste"))],
  },

  {
    id: "remote-devices-device-key-offer",
    group: GROUP,
    category: "normal",
    title: "Remote devices page asking to add this computer's key",
    description:
      "A password sign-in that worked on a server that has none of this computer's key: the Add this computer's key dialog stands over the page, saying what is written (one line to the authorized keys file, for the user and host as chips, marked with this computer's name, which is drawn as a monospace literal), that the private key is kept in this computer's credential store and removed again with the remote device or the key's switch, and that declining means no further asking. The footer has no Cancel; the close button ends the connection. Add key is the primary action, with Do not add beside it.",
    state,
    desktopApp: true,
    remoteDaemons: {
      entries: [buildServer, homeLab],
      outcomes: { build: { outcome: "device_key_offered", mark: KEY_MARK, file: KEY_FILE } },
    },
    steps: [showPage, (ui) => ui.press(connectOf(ui, buildServer)), (ui) => ui.type("hunter2"), (ui) => ui.press(ui.t("remoteDaemons.connect"))],
  },

  {
    id: "remote-devices-add-lent-key",
    group: GROUP,
    category: "normal",
    title: "Add remote device form choosing the device whose key signs in",
    description:
      "Key of a saved device, the last sign-in choice, which only a new device's form has and only where a saved one has this computer's key added, is selected on the form the connection details filled in, and its Saved device field is open: Staging, whose key has signed in, has its destination under its name, and Production, whose key is not known to have signed in, is dimmed and says to connect to it once with its key first. Nothing is chosen for the user.",
    state,
    desktopApp: true,
    systemPickers: true,
    clipboard: { text: VPN_LINE },
    remoteDaemons: { entries: [provenStaging, production, buildServer] },
    steps: [...fillLentKeyForm, (ui) => ui.press((name) => name.includes(ui.t("remoteDaemons.lentKey.device.placeholder")))],
  },

  {
    id: "remote-devices-lent-key-offer",
    group: GROUP,
    category: "normal",
    title: "Remote devices page asking to add a separate key after another device's key signed in",
    description:
      "A new device saved with the key of Staging chosen for its first sign-in was connected to: the question about this computer's key says that this connection signed in with the key of Staging and that a separate key is added to the new device, and, in sight, that without it the connection lasts until it drops and the next one asks for the password. Add key is the primary action, with Do not add beside it; the close button ends the connection.",
    state,
    desktopApp: true,
    systemPickers: true,
    clipboard: { text: VPN_LINE },
    remoteDaemons: { entries: [provenStaging, buildServer], outcomes: { [ADDED]: { outcome: "device_key_offered", mark: KEY_MARK, file: KEY_FILE } } },
    steps: connectWithLentKey,
  },

  {
    id: "remote-devices-lent-key-host-key",
    group: GROUP,
    category: "exceptional",
    title: "Remote devices page after a server with another host key was met with a saved device's key",
    description:
      "The address of the new device led to a server whose host key is not the one Staging's key signed in under: the alert titled Could not use the saved device's key says that the key was not used and to check the host and the port, with both fingerprints behind Error details. The new device stays saved, and connecting again uses the same choice.",
    state,
    desktopApp: true,
    systemPickers: true,
    clipboard: { text: VPN_LINE },
    remoteDaemons: {
      entries: [provenStaging, buildServer],
      outcomes: { [ADDED]: { outcome: "lent_key_unavailable", problem: { reason: "host_key", expected: provenStaging.fingerprint!, actual: production.fingerprint! } } },
    },
    steps: connectWithLentKey,
  },

  {
    id: "remote-devices-own-key-locked",
    group: GROUP,
    category: "exceptional",
    title: "Remote devices page after a separate key was not added because another change held the server's keys",
    description:
      "Another change to the server's authorized keys went on for as long as the application tries: the alert titled Could not add a separate key says that the connection was ended and the chosen device's key stays the same, then that nothing was changed, and that, where this keeps happening, an interrupted change may have left the lock folder (a monospace chip) on the server, to make sure first that nobody is changing a key there, and to wait a moment before trying again.",
    state,
    desktopApp: true,
    systemPickers: true,
    clipboard: { text: VPN_LINE },
    remoteDaemons: {
      entries: [provenStaging, buildServer],
      outcomes: { [ADDED]: { outcome: "own_key_not_installed", detail: "another change to the authorized keys was under way for 15 seconds", lineLeft: null, locked: { folder: "~/.ssh/authorized_keys.octoboard-lock" } } },
    },
    steps: connectWithLentKey,
  },

  {
    id: "remote-devices-fingerprint",
    group: GROUP,
    category: "normal",
    title: "Remote devices page confirming a host key",
    description: "The first connection to a host whose key is not pinned: the dialog's opening sentence names the entry and carries its fingerprint as a monospace chip, then says to compare it with the server's, with the command to run as a chip, before connecting.",
    state,
    desktopApp: true,
    remoteDaemons: {
      entries: [staging],
      outcomes: { staging: { outcome: "host_key_unknown", fingerprint: "SHA256:Qm9vcHNjb25zdGFudGZpbmdlcnByaW50Zm9yZ2FsbGVyeQ" } },
    },
    steps: [showPage, (ui) => ui.press(connectOf(ui, staging))],
  },

  {
    id: "remote-devices-remove",
    group: GROUP,
    category: "normal",
    title: "Remove device",
    description: "Remove at the bottom of Home lab's page opens a destructive confirmation that names the device and says that Octoboard keeps running on the remote computer.",
    state,
    desktopApp: true,
    remoteDaemons: { entries: [staging, homeLab] },
    steps: [showPage, (ui) => selectDevice(ui, homeLab), (ui) => ui.press(ui.t("remoteDaemons.removeLabel", { name: homeLab.name }))],
  },

  {
    id: "remote-devices-remove-device-key",
    group: GROUP,
    category: "normal",
    title: "Remove a device with this app's key",
    description: "Remove at the bottom of Staging's page opens a destructive confirmation that names the device and explains that the app's key is removed from the server and its private key from this app after confirmation.",
    state,
    desktopApp: true,
    remoteDaemons: { entries: [staging, homeLab] },
    steps: [showPage, (ui) => ui.press(ui.t("remoteDaemons.removeLabel", { name: staging.name }))],
  },

  {
    id: "remote-devices-device-key-give-up",
    group: GROUP,
    category: "normal",
    title: "Save a device with this computer's key as another user",
    description:
      "Staging's User was changed and Save pressed: the destructive confirmation titled Remove this computer’s key stands over the form. Its subject says saving removes the key from the user and host it is added for (one chip, with the old user), and the text under it what is removed, that later connections ask for the password, why the key does not serve another user, and that keeping it means cancelling and adding a new remote device. Cancel keeps the edited form and changes nothing; the confirming button is Remove and save. Saving only another host or SSH port asks nothing.",
    state,
    desktopApp: true,
    remoteDaemons: { entries: [staging, homeLab] },
    steps: [showPage, (ui) => ui.focus(ui.t("remoteDaemons.form.user")), (ui) => ui.type("release"), (ui) => ui.press(ui.t("common.save"))],
  },

  {
    id: "remote-devices-start-daemon",
    group: GROUP,
    category: "normal",
    title: "Remote devices page offering to start the daemon",
    description: "The server answers but no daemon of Octoboard is running on it: a confirmation titled Start the daemon names the entry and offers Start daemon, which starts it on the server and connects.",
    state,
    desktopApp: true,
    remoteDaemons: { entries: [staging], outcomes: { staging: { outcome: "no_daemon" } } },
    steps: [showPage, (ui) => ui.press(connectOf(ui, staging))],
  },

  {
    id: "remote-devices-locate-daemon",
    group: GROUP,
    category: "normal",
    title: "Remote devices page asking where octoboardd is",
    description: "octoboardd was not found where the shell looks on the server: a dialog lists the places it looked in, as plain monospace text, not chips, and asks for the path in a field with an example as its placeholder, with Save and connect.",
    state,
    desktopApp: true,
    remoteDaemons: { entries: [staging], outcomes: { staging: { outcome: "octoboardd_not_found", tried: ["/usr/local/bin/octoboardd", "/home/deploy/.octoboard/bin/octoboardd", "/opt/octoboard/bin/octoboardd"] } } },
    steps: [showPage, (ui) => ui.press(connectOf(ui, staging))],
  },

  {
    id: "remote-devices-update-restart",
    group: GROUP,
    category: "normal",
    title: "Remote devices page asking before an update restarts the daemon",
    description:
      "Update daemon was pressed and the new version is installed on the server, but restarting the daemon into it would interrupt work: the Restart Octoboard on the remote device dialog names the server and both versions as chips, says that restarting interrupts the sessions below and the shell terminals, and lists the sessions one to a line as the app's own restart confirmation does, each with its status glyph and its agent's mark, the long title cut off at its end, the last line counting those it does not name. A further line says that terminals it could not ask may end too. Restart (destructive) restarts it all the same; Later, the close button and Escape leave the version installed. Focus starts on the dialog, not on Restart.",
    state,
    desktopApp: true,
    remoteDaemons: { entries: [staging], outcomes: { staging: behind }, updates: { staging: restartInterrupts } },
    steps: pressUpdate,
  },

  {
    id: "remote-devices-offline",
    group: GROUP,
    category: "exceptional",
    title: "Remote devices page while the local daemon is unavailable",
    description:
      "The rail's Remote devices button, the only one in the rail while the local daemon is not answering, opens the full page: the device sidebar and the selected device's form, with the connection banner along the bottom. Back returns to the status screen.",
    desktopApp: true,
    remoteDaemons: { entries: SAVED, status: [...CONNECTED] },
    state: { connectionState: "closed" },
    steps: [showPage],
  },

  {
    id: "remote-devices-invalid",
    group: GROUP,
    category: "exceptional",
    title: "Remote device form with invalid fields",
    description:
      "Home lab's form after its host was given a port (lab.local:2222) and its SSH port set out of range, and Save was pressed: every invalid field shows its own error under it (under Host, the line saying to put the port in the SSH port field, with SSH port as a chip, in place of its description with the guide link) and focus is on the first of them, the Host. Save stays enabled, since it is the press that reports what is wrong; Revert drops the changes. A field that is only edited shows its error when it is left.",
    state,
    desktopApp: true,
    remoteDaemons: { entries: [staging, homeLab] },
    steps: [
      showPage,
      (ui) => selectDevice(ui, homeLab),
      (ui) => ui.focus(ui.t("remoteDaemons.form.host")),
      (ui) => ui.type("lab.local:2222"),
      (ui) => ui.focus(ui.t("remoteDaemons.form.port")),
      (ui) => ui.type("99999"),
      (ui) => ui.press(ui.t("common.save")),
    ],
  },

  {
    id: "remote-devices-failure",
    group: GROUP,
    category: "exceptional",
    title: "Remote devices page after a failed connection",
    description: "A connection that fails for a known reason ends in an alert titled Could not find the host, here a host name that could not be looked up (the entry's host, misspelled, shown as a chip in its sentence) and the resolver's own words behind Error details; the list stays as it was. There is no Report issue: this is not an unexpected failure. A server that does not answer (Could not reach the server, with its address as a chip) is laid out the same.",
    state,
    desktopApp: true,
    remoteDaemons: {
      entries: [misspelled],
      outcomes: { misspelled: { outcome: "host_not_found", detail: "failed to lookup address information: nodename nor servname provided, or not known" } },
    },
    steps: [showPage, (ui) => ui.press(connectOf(ui, misspelled))],
  },

  {
    id: "remote-devices-key-left-on-server",
    group: GROUP,
    category: "exceptional",
    title: "Remote devices page after this computer's key could not be removed from a server",
    description:
      "The key of Staging was turned off (the Turn off this computer's key confirmation was answered) but the server could not be reached to take its line out: the alert titled Could not remove this computer’s key from the server says the key could not be removed from the host, so the line marked with the mark (a monospace literal) may still be in the file for the user, and to delete it on the server if it is; the host and the user are chips and so is the file, and the sentence that the private key was removed from this computer ends the body; the shell's own words are behind Error details. Staging has gone back to the sign-in choice, with the key's switch off.",
    state,
    desktopApp: true,
    remoteDaemons: {
      entries: [staging, production],
      keyRemovals: {
        staging: {
          line: { result: "left_on_host", mark: KEY_MARK, file: KEY_FILE, host: staging.host, user: staging.user, detail: "ssh: connect to host staging.example.com port 22: Connection timed out" },
          privateKeyLeft: null,
        },
      },
    },
    steps: [showPage, (ui) => ui.press(ui.t("remoteDaemons.form.auth.device")), (ui) => ui.press(ui.t("remoteDaemons.deviceKey.turnOff.confirm"))],
  },

  {
    id: "remote-devices-private-key-left",
    group: GROUP,
    category: "exceptional",
    title: "Remote devices page after this computer's private key could not be removed",
    description:
      "The key of Staging was turned off and its line was taken out of the server, but the system's credential store would not remove the private key: one alert, titled Could not remove this computer’s private key, says the store did not remove the key kept for the user on the host (both chips) and that the owner removes it there, naming the item and the account as chips; the store's own words are behind Error details. No alert about the server follows, since its line is gone. Staging has gone back to the sign-in choice, with the key's switch off.",
    state,
    desktopApp: true,
    remoteDaemons: {
      entries: [staging, production],
      keyRemovals: {
        staging: {
          line: { result: "removed" },
          privateKeyLeft: { service: "dev.octoboard.desktop.remote-daemon-key", account: staging.id, host: staging.host, user: staging.user, detail: "The keychain is locked: User interaction is not allowed." },
        },
      },
    },
    steps: [showPage, (ui) => ui.press(ui.t("remoteDaemons.form.auth.device")), (ui) => ui.press(ui.t("remoteDaemons.deviceKey.turnOff.confirm"))],
  },

  {
    id: "remote-devices-version-mismatch",
    group: GROUP,
    category: "exceptional",
    title: "Remote devices page with a daemon of another version",
    description:
      "The daemon on the server is older than this application and cannot update itself from here (an update is not offered, as when this version has no build for servers): the dialog names both versions, says the daemon has to be updated on the server itself, and offers Open in browser (the primary action), which has the shell open the daemon's own web interface in the system browser, besides Cancel. A daemon that can update itself, and one newer than the application, have a different footer, in their own scenarios.",
    state,
    desktopApp: true,
    remoteDaemons: {
      entries: [staging],
      outcomes: { staging: { outcome: "generation_mismatch", remoteGeneration: 1, localGeneration: 2, remoteVersion: "1.4.0", localVersion: "2.0.0", updateOffered: false } },
    },
    steps: [showPage, (ui) => ui.press(connectOf(ui, staging))],
  },

  {
    id: "remote-devices-version-mismatch-update",
    group: GROUP,
    category: "exceptional",
    title: "Remote devices page offering to update a daemon behind the application",
    description:
      "The daemon on the server is older than this application and can update itself: the dialog's footer holds Open in browser and Update daemon (the primary action), with no Cancel; the close button is the way out. Read the copy for what is updated: the daemon on the named server, to the application's version, not the application itself.",
    state,
    desktopApp: true,
    remoteDaemons: { entries: [staging], outcomes: { staging: behind } },
    steps: [showPage, (ui) => ui.press(connectOf(ui, staging))],
  },

  {
    id: "remote-devices-version-mismatch-updating",
    group: GROUP,
    category: "exceptional",
    title: "Remote daemon update without a known download size",
    description:
      "The version mismatch dialog stays open during an update with no progress reports. An animated progress bar sits above the busy footer.",
    state,
    desktopApp: true,
    remoteDaemons: { entries: [staging], outcomes: { staging: behind } },
    steps: pressUpdate,
  },

  {
    id: "remote-devices-version-mismatch-downloading",
    group: GROUP,
    category: "exceptional",
    title: "Remote daemon download with a known total size",
    description:
      "The download fills the bar to 42%, and the percentage is displayed beside it while the dialog stays busy.",
    state,
    desktopApp: true,
    remoteDaemons: {
      entries: [staging],
      outcomes: { staging: behind },
      updateProgress: { staging: { phase: "downloading", downloaded: 44_040_192, total: 104_857_600 } },
    },
    steps: pressUpdate,
  },

  {
    id: "remote-devices-version-mismatch-installed",
    group: GROUP,
    category: "exceptional",
    title: "Remote devices page with the new version installed, waiting for a restart",
    description:
      "Later was chosen on the restart question: the version mismatch dialog is back, saying the version is installed and the daemon uses it once it restarts, with Restart daemon as its primary action beside Open in browser. Restart daemon asks the same restart question again while work would be interrupted.",
    state,
    desktopApp: true,
    remoteDaemons: { entries: [staging], outcomes: { staging: behind }, updates: { staging: restartInterrupts } },
    steps: [...pressUpdate, (ui) => ui.press(ui.t("updates.notice.later"))],
  },

  {
    id: "remote-devices-update-failed",
    group: GROUP,
    category: "exceptional",
    title: "Remote devices page after a failed update of a daemon",
    description:
      "Update daemon was pressed and the server could not install the version: the alert titled Could not update Octoboard on the remote device stands over the version mismatch dialog, saying that this user cannot replace the server's octoboardd and that the owner of the folder it is installed in updates it with the command under Error details; the server's name, octoboardd and Error details are chips. Error details holds the daemon's message with the install command on a line of its own. There is no Report issue. The dialog stays as it was, with Update daemon to try again.",
    state,
    desktopApp: true,
    remoteDaemons: {
      entries: [staging],
      outcomes: { staging: behind },
      updates: { staging: { outcome: "update_failed", version: "2.0.0", remoteVersion: "1.4.0", code: "not_writable", detail: `/usr/local/bin/octoboardd cannot be replaced by this user; have the owner of its folder upgrade it with:\n  curl --proto '=https' --tlsv1.2 -fsSL ${appConfig.websiteUrl}/install.sh | sh -s -- --bin-dir /usr/local/bin` } },
    },
    steps: pressUpdate,
  },

  {
    id: "remote-devices-left-behind",
    group: GROUP,
    category: "exceptional",
    title: "Remote devices page with a daemon a launch left behind",
    description:
      "At launch Staging's window could not be brought back because its daemon is of another version, and nothing holds a connection to it: its page header carries the warning badge Versions do not match, and its sidebar row leads with an amber server glyph with a lightning bolt, whose tooltip (the pointer rests on it) reads the same. Production, which is connected (opened in the browser), leads with the green server glyph, with the grey browser window at its end and no warning. Connect shows the version mismatch dialog again.",
    state,
    desktopApp: true,
    remoteDaemons: {
      entries: [staging, production],
      status: [{ id: production.id, state: "connected", via: "browser" }],
      outcomes: { staging: behind },
      leftBehind: [{ id: staging.id, outcome: behind }],
    },
    steps: [showPage, (ui) => ui.hoverRemoteDeviceStatus((name) => name.startsWith(staging.name), ui.t("remoteDaemons.state.versionMismatch"))],
  },

  {
    id: "remote-devices-version-mismatch-newer",
    group: GROUP,
    category: "exceptional",
    title: "Remote devices page with a daemon newer than the application",
    description:
      "The daemon on the server is newer than this application: the dialog names both versions and says they cannot work together until this app is updated, then that the daemon's own web interface can be opened in the browser. Its footer holds Go to Updates and Open in browser (the primary one) and no Cancel; the close button in the header is the way out. Go to Updates is the shell's to answer, which this gallery does not draw, so nothing visible follows.",
    state,
    desktopApp: true,
    remoteDaemons: {
      entries: [staging],
      outcomes: { staging: { outcome: "generation_mismatch", remoteGeneration: 3, localGeneration: 2, remoteVersion: "2.1.0", localVersion: "2.0.0", updateOffered: false } },
    },
    steps: [showPage, (ui) => ui.press(connectOf(ui, staging))],
  },

  {
    id: "remote-devices-application-not-running",
    group: GROUP,
    category: "exceptional",
    title: "Remote devices page, the application is not running on the server",
    description:
      "The octoboardd on the server is the desktop application's, whose daemon runs only while the application does, and the application is closed there: a confirmation titled The app is not running on the server explains in a sentence naming the entry that its daemon there runs only while the app does, tells to open the app on that computer, and offers Try again besides Cancel. The shell's own words are in a block behind an Error details disclosure, open here.",
    state,
    desktopApp: true,
    remoteDaemons: { entries: [staging], outcomes: { staging: { outcome: "application_not_running", detail: "octoboardd: the owner endpoint /Users/dev/.octoboard/browser.sock does not exist" } } },
    steps: [showPage, (ui) => ui.press(connectOf(ui, staging)), (ui) => ui.press(ui.t("error.diagnostics"))],
  },

  {
    id: "remote-devices-failure-unexpected",
    group: GROUP,
    category: "exceptional",
    title: "Remote devices page after a connection failed unexpectedly",
    description:
      "The shell ended the connection with a failure the application has no wording for: the alert is the unexpected-failure one, titled Could not connect to the remote device, saying only that something unexpected went wrong with the Report issue guidance, and the shell's own words behind Error details, closed here. Report issue sits before OK in the footer.",
    state,
    desktopApp: true,
    remoteDaemons: { entries: [staging], outcomes: { staging: { outcome: "failed", detail: "ssh: unexpected packet type 97 in the key exchange" } } },
    steps: [showPage, (ui) => ui.press(connectOf(ui, staging))],
  },

  {
    id: "remote-devices-host-key-changed",
    group: GROUP,
    category: "exceptional",
    title: "Remote devices page after a changed host key",
    description:
      "The server presented a different host key than the one pinned, so the connection was refused: an alert with a two-sentence body, the second telling to edit the entry and clear the pinned key, and its Error details open on the pinned and the presented fingerprint, one to a line. Unlike a plain failure it has a remedy in the entry's own form.",
    state,
    desktopApp: true,
    remoteDaemons: {
      entries: [staging],
      outcomes: { staging: { outcome: "host_key_mismatch", expected: "SHA256:Qm9vcHNjb25zdGFudGZpbmdlcnByaW50Zm9yZ2FsbGVyeQ", actual: "SHA256:b3RoZXJob3N0a2V5ZmluZ2VycHJpbnRvZmF0aGlyZHNlcnZlcg" } },
    },
    steps: [showPage, (ui) => ui.press(connectOf(ui, staging)), (ui) => ui.press(ui.t("error.diagnostics"))],
  },

  {
    id: "remote-device-reconnecting",
    group: GROUP,
    category: "exceptional",
    title: "Reconnecting remote device",
    description: "Build server is selected. Its page header pairs a spinner in the badge's text colour with Reconnecting in the soft status badge. The sidebar row shows a grey spinner with a status tooltip. Both spinners hold still with reduced motion.",
    state,
    desktopApp: true,
    remoteDaemons: { entries: SAVED, status: [...CONNECTED] },
    steps: [showPage, (ui) => ui.press((name) => name.startsWith(buildServer.name))],
  },
];
