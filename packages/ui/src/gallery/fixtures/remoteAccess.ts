import { QR_ROWS_A, QR_ROWS_B } from "../../fixtures/connectionQr";
import type { Step } from "../../fixtures/interact";
import { MACOS_MACHINE, remoteAccessOf, SAMPLE, snapshotState, WINDOWS_MACHINE } from "../../fixtures/builders";
import type { Host, HostInfo } from "../../protocol";
import { MAC_HOST, WINDOWS_HOST } from "../../test/hosts";
import type { Scenario } from "../scenario";
import { buildServer, homeLab } from "./remoteDaemons";
import { REMOTE_WINDOW } from "./remoteWindow";

const GROUP = "Settings";

const { workspace: workspace_, web, api, sessions } = SAMPLE;

/** The connection details of the Mac as `octoboardd connection` prints them, with the QR code of the text, which the
 * section offers to copy and draws. The host is the first of the Mac's addresses, which the section's host token begins
 * with, so that the details need no request. */
const MAC_CONNECTION = {
  text: "octoboard+ssh://dev@Devs-MacBook.local:22?fingerprint=SHA256:Qm9vcHNjb25zdGFudGZpbmdlcnByaW50Zm9yZ2FsbGVyeQ&name=Studio%20Mac",
  qr: QR_ROWS_A,
};

/** The same for the Windows PC. */
const WINDOWS_CONNECTION = {
  text: "octoboard+ssh://dev@STUDIO-PC:22?fingerprint=SHA256:aGFsbGVyeWZpbmdlcnByaW50Zm9ycHJvZHVjdGlvbg&name=Studio%20PC",
  qr: QR_ROWS_B,
};

const baseState = { workspaces: [workspace_], projects: [web, api], sessions };

function localHost(name: string): Map<string, Host> {
  return new Map([["local", { id: "local", kind: "local", name, ssh_config: null }]]);
}

const KEY = "Zm9yLXRoZS1nYWxsZXJ5LW9ubHk";
const MAC_ADDRESSES = ["Devs-MacBook.local", "192.168.1.20", "100.101.102.103", "fd7a:115c:a1e0::1", "2400:4051:8e2:a00:1c3a:5f2b:9d4e:7a10"];
const PORT_ADDRESS = `http://127.0.0.1:3369/?key=${KEY}`;

/** The forward as the daemon words it (`forward.rs`): the bind and the remote end both 127.0.0.1, and the forward failing
 * outright where it cannot bind. */
const portForward = (port: number) => `ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:${port}:127.0.0.1:${port} dev@<server>`;

/** The Mac with remote access and browser access both on and serving: the socket and the browser port. */
const macServing = snapshotState({
  ...baseState,
  ...MACOS_MACHINE,
  remoteAccess: remoteAccessOf({
    allowed: true,
    state: "serving",
    browser_allowed: true,
    browser_state: "serving",
    browser_port: 3369,
    address: PORT_ADDRESS,
    forward_command: portForward(3369),
    server_addresses: MAC_ADDRESSES,
    connection: MAC_CONNECTION,
  }),
});

/** Remote access on and browser access off: only the socket serves, and the browser port is still the user's. */
const macRemoteOnly = snapshotState({
  ...baseState,
  ...MACOS_MACHINE,
  remoteAccess: remoteAccessOf({
    allowed: true,
    state: "serving",
    browser_port: 3369,
    server_addresses: MAC_ADDRESSES,
    connection: MAC_CONNECTION,
  }),
});

/** Both switches off. */
const macOff = snapshotState({ ...baseState, ...MACOS_MACHINE, remoteAccess: remoteAccessOf({ browser_port: 3369 }) });

/** Browser access on, the browser port taken by another program; remote access off. */
const macBrowserPortInUse = snapshotState({
  ...baseState,
  ...MACOS_MACHINE,
  remoteAccess: remoteAccessOf({
    browser_allowed: true,
    browser_state: "failed",
    browser_port: 3369,
    browser_failure: { reason: "port_in_use", detail: "listening on 127.0.0.1:3369: Address already in use (os error 48)" },
  }),
});

/** The Windows PC with both on: the owner pipe for another computer's app, and the browser port. */
const windowsServing = snapshotState({
  ...baseState,
  ...WINDOWS_MACHINE,
  remoteAccess: remoteAccessOf({
    allowed: true,
    state: "serving",
    browser_allowed: true,
    browser_state: "serving",
    browser_port: 3369,
    address: PORT_ADDRESS,
    forward_command: portForward(3369),
    server_addresses: ["STUDIO-PC", "192.168.1.31", "100.101.102.104"],
    connection: WINDOWS_CONNECTION,
  }),
});

/** Both off on Windows. */
const windowsOff = snapshotState({ ...baseState, ...WINDOWS_MACHINE, remoteAccess: remoteAccessOf({ browser_port: 3369 }) });
const windowsAccessConfirmation = {
  group: GROUP,
  category: "normal",
  state: windowsOff,
  host: WINDOWS_HOST,
  desktopApp: true,
  remoteLogin: "on",
} as const;

/** The named pipe, which another computer's app connects through, could not be opened. */
const windowsPipeFailed = snapshotState({
  ...baseState,
  ...WINDOWS_MACHINE,
  remoteAccess: remoteAccessOf({
    allowed: true,
    state: "failed",
    browser_port: 3369,
    failure: { reason: "pipe_failed", detail: "\\\\.\\pipe\\octoboard-owner: Access is denied. (os error 5)" },
  }),
});

/** The Mac a remote window is open on (Home lab), over its mDNS name: the window's SSH connection goes to `lab.local`, the
 * name its entry holds, while the Mac names itself by another, so that the host token's menu begins with the window's own. */
const LAB_ADDRESSES = ["Labs-Mac-Studio.local", "192.168.1.40", "100.101.102.110", "fd7a:115c:a1e0::2"];
/** An address of the Mac that the details cannot be made at, in the scenario that shows that. */
const LAB_UNREACHABLE_ADDRESS = LAB_ADDRESSES[1];
const LAB_CONNECTION = {
  text: "octoboard+ssh://dev@Labs-Mac-Studio.local:22?fingerprint=SHA256:aGFsbGVyeWZpbmdlcnByaW50Zm9ycHJvZHVjdGlvbg&name=Labs%20Mac%20Studio",
  qr: QR_ROWS_B,
};

/** The remote window's mocks: the daemon's access as it reports it, the same as for the application's own window
 * (`remoteAccessOf`) with the daemon on another computer. */
const labState = (parts: Parameters<typeof remoteAccessOf>[0], accessVia?: HostInfo["access_via"]) => snapshotState({
  ...baseState,
  ...MACOS_MACHINE,
  host: { ...MACOS_MACHINE.host, ...(accessVia && { access_via: accessVia }) },
  remoteAccess: remoteAccessOf({ browser_port: 3369, server_addresses: LAB_ADDRESSES, ...parts }),
});

/** Remote access and browser access on and serving. */
const labServing = labState({
  allowed: true,
  state: "serving",
  browser_allowed: true,
  browser_state: "serving",
  address: PORT_ADDRESS,
  forward_command: portForward(3369),
  connection: LAB_CONNECTION,
}, "ssh");

const labSshOnly = labState({
  allowed: true,
  state: "serving",
  connection: LAB_CONNECTION,
}, "ssh");

/** A legacy daemon that does not report the current connection. */
const labOff = labState({});

/** Remote access on but its socket could not be opened, browser access on and serving. */
const labSocketFailed = labState({
  allowed: true,
  state: "failed",
  failure: { reason: "socket_failed", detail: "bind /Users/dev/.octoboard/owner.sock: Address already in use (os error 48)" },
});

/** Browser access on but its port taken by another program, remote access off. */
const labBrowserPortInUse = labState({
  browser_allowed: true,
  browser_state: "failed",
  browser_failure: { reason: "port_in_use", detail: "listening on 127.0.0.1:3369: Address already in use (os error 48)" },
});

/** The server daemon always serves SSH through its owner socket and can serve the browser at a separate port. */
const BUILD_CONNECTION = {
  text: "octoboard+ssh://ci@build-01:22?fingerprint=SHA256:Qm9vcHNjb25zdGFudGZpbmdlcnByaW50Zm9yZ2FsbGVyeQ&name=Build%20server",
  qr: QR_ROWS_A,
};
const buildServerAlwaysOn = {
  ...snapshotState({
    ...baseState,
    host: { os: "linux", path_style: "unix", file_links: true, trash: "trash", settings: "settings", keep_awake: false, application: false, export_projects: true, access_via: "ssh" },
    homeDir: "/home/ci",
    remoteAccess: remoteAccessOf({
      remote_setting: false,
      browser_allowed: true,
      browser_state: "serving",
      browser_port: 3369,
      address: PORT_ADDRESS,
      forward_command: portForward(3369),
      server_addresses: ["build-01", "10.0.4.17", "172.16.8.3"],
      connection: BUILD_CONNECTION,
    }),
  }),
  hosts: localHost("build-01"),
};

/** The window of a remote device: Home lab (a Mac), its connection going to the host its entry holds. */
const LAB_WINDOW = { ...REMOTE_WINDOW, remoteWindow: { name: homeLab.name, target: { host: homeLab.host, port: homeLab.port ?? 22 } }, remoteDaemons: { entries: [homeLab, buildServer], status: [{ id: homeLab.id, state: "connected", via: "window" }] } } as const satisfies Partial<Scenario>;

/** The window of the Build server, whose SSH port is not the default one. */
const BUILD_WINDOW = { ...REMOTE_WINDOW, remoteWindow: { name: buildServer.name, target: { host: buildServer.host, port: buildServer.port ?? 22 } }, remoteDaemons: { entries: [homeLab, buildServer], status: [{ id: buildServer.id, state: "connected", via: "window" }] } } as const satisfies Partial<Scenario>;

export const OPEN_REMOTE_ACCESS: Step[] = [(ui) => ui.press(ui.t("rail.settings")), (ui) => ui.press(ui.t("settings.section.access"))];

export const remoteAccessScenarios: Scenario[] = [
  {
    id: "settings-remote-access-macos",
    group: GROUP,
    category: "normal",
    title: "Access on macOS, both serving",
    description: "Press the port number in the connection details to change the port shared in the address and QR code.",
    state: macServing,
    host: MAC_HOST,
    desktopApp: true,
    remoteLogin: "on",
    clipboard: { text: "" },
    steps: OPEN_REMOTE_ACCESS,
  },
  {
    id: "settings-remote-access-macos-browser",
    group: GROUP,
    category: "normal",
    title: "Access from the browser port",
    description: "The browser port stays on and its number is fixed while this page uses it. The app access switch remains available.",
    state: { ...macServing, host: { ...MACOS_MACHINE.host, access_via: "browser" }, hosts: localHost("Devs-MacBook.local") },
    clipboard: { text: "" },
    steps: OPEN_REMOTE_ACCESS,
  },
  {
    id: "settings-remote-access-macos-remote-only",
    group: GROUP,
    category: "normal",
    title: "Access on macOS, browser group while browser access is off",
    description: "App access is on. The browser switch and port remain available without addresses.",
    state: macRemoteOnly,
    host: MAC_HOST,
    desktopApp: true,
    remoteLogin: "on",
    steps: OPEN_REMOTE_ACCESS,
  },
  {
    id: "settings-remote-access-macos-off",
    group: GROUP,
    category: "normal",
    title: "Access on macOS, both off, Remote Login off",
    description: "Both switches are off. Remote Login can be enabled in System Settings.",
    state: macOff,
    host: MAC_HOST,
    desktopApp: true,
    remoteLogin: "off",
    steps: OPEN_REMOTE_ACCESS,
  },
  {
    id: "settings-remote-access-windows",
    group: GROUP,
    category: "normal",
    title: "Access on Windows, both serving",
    description: "Both switches are on. OpenSSH Server setup comes before app and browser access.",
    state: windowsServing,
    host: WINDOWS_HOST,
    desktopApp: true,
    remoteLogin: "off",
    clipboard: { text: "" },
    steps: OPEN_REMOTE_ACCESS,
  },
  {
    id: "settings-remote-access-forward-address-menu",
    group: GROUP,
    category: "normal",
    title: "Access, choosing the forward's address",
    description: "Choose another address for the SSH forwarding command.",
    state: macServing,
    host: MAC_HOST,
    desktopApp: true,
    remoteLogin: "on",
    clipboard: { text: "" },
    steps: [...OPEN_REMOTE_ACCESS, (ui) => ui.press(ui.t("settings.remoteAccess.forward.address.change", { address: "Devs-MacBook.local" }))],
  },
  {
    ...windowsAccessConfirmation,
    id: "settings-remote-access-ssh-allow-confirm",
    title: "Confirm app access over SSH",
    description: "An app with the access key can act as you, including running commands. The confirmation describes SSH sign-in and how long the key lasts.",
    steps: [...OPEN_REMOTE_ACCESS, (ui) => ui.press(ui.t("settings.remoteAccess.allow.label"))],
  },
  {
    ...windowsAccessConfirmation,
    id: "settings-remote-access-browser-allow-confirm",
    title: "Allow browser access, asking first",
    description: "Anyone with the browser address and its key can act as you, including running commands. The confirmation explains where the browser can retain the key.",
    steps: [...OPEN_REMOTE_ACCESS, (ui) => ui.press(ui.t("settings.remoteAccess.browserAccess.label"))],
  },
  {
    id: "settings-remote-access-port-dialog",
    group: GROUP,
    category: "normal",
    title: "Change the browser port",
    description: "Change the browser port without changing either switch.",
    state: windowsServing,
    host: WINDOWS_HOST,
    desktopApp: true,
    remoteLogin: "on",
    steps: [...OPEN_REMOTE_ACCESS, (ui) => ui.press(ui.t("settings.remoteAccess.port.change"))],
  },
  {
    id: "settings-remote-access-failed",
    group: GROUP,
    category: "exceptional",
    title: "App access on, the named pipe could not be opened",
    description: "The app switch is on but its named pipe could not open.",
    state: windowsPipeFailed,
    host: WINDOWS_HOST,
    desktopApp: true,
    remoteLogin: "on",
    steps: OPEN_REMOTE_ACCESS,
  },
  {
    id: "settings-remote-access-browser-failed",
    group: GROUP,
    category: "exceptional",
    title: "Browser access on, the browser port in use",
    description: "The browser port is in use. An alert replaces the connection instructions.",
    state: macBrowserPortInUse,
    host: MAC_HOST,
    desktopApp: true,
    remoteLogin: "on",
    steps: OPEN_REMOTE_ACCESS,
  },
  {
    id: "settings-remote-access-remote-window",
    group: GROUP,
    category: "normal",
    title: "Access in a remote window, a Mac",
    description: "The SSH connection stays on. The browser switch and port controls are available, with the saved SSH host in the forwarding instructions.",
    state: labServing,
    ...LAB_WINDOW,
    clipboard: { text: "" },
    steps: OPEN_REMOTE_ACCESS,
  },
  {
    id: "settings-remote-access-remote-window-browser",
    group: GROUP,
    category: "normal",
    title: "Access over SSH while the browser port is off",
    description: "SSH access stays on. The browser switch and port remain available while the port is off.",
    state: labSshOnly,
    ...LAB_WINDOW,
    clipboard: { text: "" },
    steps: OPEN_REMOTE_ACCESS,
  },
  {
    id: "settings-remote-access-remote-window-server",
    group: GROUP,
    category: "normal",
    title: "Access in a remote window, a Linux server",
    description: "The server always serves SSH. The browser has its own switch and port.",
    state: buildServerAlwaysOn,
    ...BUILD_WINDOW,
    clipboard: { text: "" },
    steps: OPEN_REMOTE_ACCESS,
  },
  {
    id: "settings-remote-access-remote-window-off",
    group: GROUP,
    category: "normal",
    title: "Access on an older daemon",
    description: "This daemon does not report which connection is in use. Both settings appear as status rows.",
    state: labOff,
    ...LAB_WINDOW,
    steps: OPEN_REMOTE_ACCESS,
  },
  {
    id: "settings-remote-access-remote-window-failed",
    group: GROUP,
    category: "exceptional",
    title: "Access in a remote window, app access not working",
    description: "The app connection could not be served. The state and failure are visible.",
    state: labSocketFailed,
    ...LAB_WINDOW,
    steps: OPEN_REMOTE_ACCESS,
  },
  {
    id: "settings-remote-access-remote-window-browser-failed",
    group: GROUP,
    category: "exceptional",
    title: "Access in a remote window, browser port in use",
    description: "The remote browser port is in use. The group shows a failure instead of steps.",
    state: labBrowserPortInUse,
    ...LAB_WINDOW,
    steps: OPEN_REMOTE_ACCESS,
  },
  {
    id: "settings-remote-access-remote-window-details-failed",
    group: GROUP,
    category: "exceptional",
    title: "Access in a remote window, connection details not available for a host",
    description: "Requesting connection details for another address failed.",
    state: labServing,
    ...LAB_WINDOW,
    connectionDetailsErrors: { [LAB_UNREACHABLE_ADDRESS]: { code: "internal_error", params: {}, message: "The daemon could not make the connection details." } },
    clipboard: { text: "" },
    steps: [
      ...OPEN_REMOTE_ACCESS,
      (ui) => ui.press(ui.t("settings.remoteAccess.connection.hostChange", { address: homeLab.host })),
      (ui) => ui.pressMenuItem(LAB_UNREACHABLE_ADDRESS),
    ],
  },
];
