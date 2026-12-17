import { QR_ROWS_A, QR_ROWS_B } from "../../fixtures/connectionQr";
import type { Step } from "../../fixtures/interact";
import { MACOS_MACHINE, remoteAccessOf, SAMPLE, snapshotState, WINDOWS_MACHINE } from "../../fixtures/builders";
import { MAC_HOST, WINDOWS_HOST } from "../../test/hosts";
import type { Scenario } from "../scenario";
import { buildServer, homeLab } from "./remoteDaemons";
import { REMOTE_WINDOW } from "./remoteWindow";

const GROUP = "Settings";

const { console: console_, web, api, sessions } = SAMPLE;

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

const baseState = { consoles: [console_], projects: [web, api], sessions };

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
const labState = (parts: Parameters<typeof remoteAccessOf>[0]) => snapshotState({ ...baseState, ...MACOS_MACHINE, remoteAccess: remoteAccessOf({ browser_port: 3369, server_addresses: LAB_ADDRESSES, ...parts }) });

/** Remote access and browser access on and serving. */
const labServing = labState({
  allowed: true,
  state: "serving",
  browser_allowed: true,
  browser_state: "serving",
  address: PORT_ADDRESS,
  forward_command: portForward(3369),
  connection: LAB_CONNECTION,
});

/** Both off. */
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

/** The Linux server's daemon in the form without a setting of remote access (`remote_setting` false): its owner socket
 * always serves, and the connection details are sent while it holds the owner key; the browser is the daemon's own
 * command's (`octoboardd browser on`), so it has no browser port. */
const BUILD_CONNECTION = {
  text: "octoboard+ssh://ci@build-01:22?fingerprint=SHA256:Qm9vcHNjb25zdGFudGZpbmdlcnByaW50Zm9yZ2FsbGVyeQ&name=Build%20server",
  qr: QR_ROWS_A,
};
const buildServerAlwaysOn = snapshotState({
  ...baseState,
  host: { os: "linux", path_style: "unix", file_links: true, trash: "trash", settings: "settings", keep_awake: false, application: false, export_projects: true },
  homeDir: "/home/ci",
  remoteAccess: remoteAccessOf({ remote_setting: false, server_addresses: ["build-01", "10.0.4.17", "172.16.8.3"], connection: BUILD_CONNECTION }),
});

/** The window of a remote device: Home lab (a Mac), its connection going to the host its entry holds. */
const LAB_WINDOW = { ...REMOTE_WINDOW, remoteWindow: { name: homeLab.name, target: { host: homeLab.host, port: homeLab.port ?? 22 } }, remoteDaemons: { entries: [homeLab, buildServer], status: [{ id: homeLab.id, state: "connected", via: "window" }] } } as const satisfies Partial<Scenario>;

/** The window of the Build server, whose SSH port is not the default one. */
const BUILD_WINDOW = { ...REMOTE_WINDOW, remoteWindow: { name: buildServer.name, target: { host: buildServer.host, port: buildServer.port ?? 22 } }, remoteDaemons: { entries: [homeLab, buildServer], status: [{ id: buildServer.id, state: "connected", via: "window" }] } } as const satisfies Partial<Scenario>;

const OPEN_REMOTE_ACCESS: Step[] = [(ui) => ui.press(ui.t("rail.settings")), (ui) => ui.press(ui.t("settings.section.access"))];

/** The section with the Browser tab of Other computers chosen, the other of its two ways in. */
const OPEN_BROWSER_TAB: Step[] = [...OPEN_REMOTE_ACCESS, (ui) => ui.pressTab(ui.t("settings.remoteAccess.tabs.browser"))];

export const remoteAccessScenarios: Scenario[] = [
  {
    id: "settings-remote-access-macos",
    group: GROUP,
    category: "normal",
    title: "Access on macOS, both serving",
    description:
      "The Access section of the Mac application with both switches on, under its lead, in three groups. This computer's browser: the Allow browser access switch, on; the Browser port row (Port 3369, Change port); the Local address field, its address with Open in browser and Copy icon buttons at the field's end. Other computers: Remote Login, with its On badge, since the Mac's SSH server is running and the way in logs in through it, above a strip of two tabs, the App tab (selected) and Browser (the next scenario); the App tab holds the Allow remote access switch, on, and the connection details, whose short description names the Add remote device button and Fill in from connection details… as chips and says to press the host in the details to choose an address or enter one, the details as one line of text whose host is a pressable dotted-underline token (its menu lists this computer's name first, then its addresses, an IPv6 one among them, and a last item, Enter the address yourself, which asks for one in a small dialog; choosing another has the details name it), with Copy connection details and, beneath it, their QR code on a white square (it stays black on white in the dark theme) and the Connecting from another network guide link under the code; SSH password sign-in, its description warning that anyone who can reach this computer's SSH can try its password, with the How to turn off password sign-in guide link as a button at the row's end. Key: Rotate key, whose description says the key is shared by browser and remote access. The page is long: Other computers and Key are below the fold of a short window.",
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
    title: "Access on macOS, Browser tab",
    description:
      "The Browser tab of Other computers, with browser access on and its port open: Step 1: SSH forward, whose description says to run it on the other computer, to keep it running and what it does, with the command (forwarding 127.0.0.1:3369 to the same on the Mac) and the address in it as a dotted-underlined token on a faint fill, showing the Mac's Bonjour name (Devs-MacBook.local) so the command is ready to copy, and Step 2: Open the address, which names the Local address above (a chip) as the one to open in a browser on the other computer. Remote Login stays above the tab strip.",
    state: macServing,
    host: MAC_HOST,
    desktopApp: true,
    remoteLogin: "on",
    clipboard: { text: "" },
    steps: OPEN_BROWSER_TAB,
  },
  {
    id: "settings-remote-access-macos-remote-only",
    group: GROUP,
    category: "normal",
    title: "Access on macOS, Browser tab while browser access is off",
    description:
      "Remote access on and browser access off: This computer's browser has the Allow browser access switch, off, and the Browser port row (Port 3369, Change port), the user's setting whether or not the daemon serves; no local address. In Other computers the Browser tab, selected, holds one line, Browser access is off, saying to turn on Allow browser access above to open the app in a browser on another computer (the switch's name is a chip), in place of the SSH steps. Key: Rotate key follows, as remote access serves.",
    state: macRemoteOnly,
    host: MAC_HOST,
    desktopApp: true,
    remoteLogin: "on",
    steps: OPEN_BROWSER_TAB,
  },
  {
    id: "settings-remote-access-macos-off",
    group: GROUP,
    category: "normal",
    title: "Access on macOS, both off, Remote Login off",
    description:
      "Both switches off: This computer's browser has the Allow browser access switch, off, and the Browser port row. In Other computers, Remote Login has no On badge but says it is off and where to switch it on, with an Open System Settings button; below it the tab strip, the App tab selected and holding only the Allow remote access switch, off, which says that once it is on another computer's app can use the app through an SSH connection to this one. No connection details, and there is no Key group, as nothing serves.",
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
    description:
      "The section of the Windows application with both switches on, laid out as on macOS but in Windows' words: in Other computers OpenSSH Server comes first, which is not running, so its row says where to add and start it, with an Open Settings button in place of the On badge, above the tab strip with the App tab selected.",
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
    description:
      "Pressing the address token in the SSH forward command of the Browser tab opens the standard dropdown menu under it, listing this computer's names and addresses (Devs-MacBook.local with its check, then 192.168.1.20, 100.101.102.103 and two IPv6 addresses, the longer fading out at the menu's edge, each with a network glyph) and a last item, Enter the address yourself, with a pencil, which opens a small dialog for typing an address (a single Address field and Save, Cancel); once saved the typed address is in the command and takes the check. Choosing an item closes the menu and the token and the command show it.",
    state: macServing,
    host: MAC_HOST,
    desktopApp: true,
    remoteLogin: "on",
    clipboard: { text: "" },
    steps: [...OPEN_BROWSER_TAB, (ui) => ui.press(ui.t("settings.remoteAccess.forward.address.change", { address: "Devs-MacBook.local" }))],
  },
  {
    id: "settings-remote-access-allow-confirm",
    group: GROUP,
    category: "normal",
    title: "Allow remote access, asking first",
    description:
      "Turning Allow remote access on, in the App tab, opens a destructive confirmation, titled Allow remote access?, with four paragraphs: what whoever has the address can do, that the key lasts until it is rotated, that another computer logs in over SSH, and the warning about password sign-in. It says nothing of the browser port, which Allow browser access is for. The switch stays off behind it until Allow is chosen.",
    state: windowsOff,
    host: WINDOWS_HOST,
    desktopApp: true,
    remoteLogin: "on",
    steps: [...OPEN_REMOTE_ACCESS, (ui) => ui.press(ui.t("settings.remoteAccess.allow.label"))],
  },
  {
    id: "settings-remote-access-browser-allow-confirm",
    group: GROUP,
    category: "normal",
    title: "Allow browser access, asking first",
    description:
      "Turning Allow browser access on, the first row of This computer's browser, opens a destructive confirmation, titled Allow browser access?, with four paragraphs: what whoever has the address can do, how long the key lasts and where it travels (the browser's history, bookmarks and sync), and the two about the browser port: that another user of the computer can take it while the app is not holding it, and that a browser that reconnects then sends them the key. It does not mention SSH. The switch stays off behind it until Allow is chosen.",
    state: windowsOff,
    host: WINDOWS_HOST,
    desktopApp: true,
    remoteLogin: "on",
    steps: [...OPEN_REMOTE_ACCESS, (ui) => ui.press(ui.t("settings.remoteAccess.browserAccess.label"))],
  },
  {
    id: "settings-remote-access-port-dialog",
    group: GROUP,
    category: "normal",
    title: "Change the browser port",
    description: "Change port, on the Browser port row of This computer's browser, opens a small dialog with one Port field, filled with the current port, a line saying what a valid one is and, when the field is emptied, an example port as its placeholder, and Save. Shown on Windows, where the section and the dialog read the same.",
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
    title: "Remote access on, the named pipe could not be opened",
    description:
      "Allow remote access is on but the daemon could not serve another computer's app: in the App tab of Other computers an error alert under the switch, titled Remote access is on, but this computer cannot be reached, says the named pipe could not be opened, with the system's own words (os error 5) behind its Details button. There are no connection details and no Key group; This computer's browser, above, is unaffected (switch off, Browser port). Every other failure reason (the socket, the key) is the same alert with its own sentence.",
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
    description:
      "Browser access is on but another program holds the browser port: in This computer's browser an error alert under the Allow browser access switch, titled Browser access is on, but the browser port is not open, says the port is in use and to change it, with the system's own words (os error 48) behind its Details button. The Browser port row (Port 3369, Change port) follows, there to choose a free port, and there is no local address. In Other computers the Browser tab, selected, holds one line, The browser port is not open, pointing at the alert under Allow browser access above (its name is a chip), in place of the SSH steps. There is no Key group as nothing serves. Other reasons the port is not open (another failure to listen, the port being the one the app itself uses) are the same alert with their own sentence.",
    state: macBrowserPortInUse,
    host: MAC_HOST,
    desktopApp: true,
    remoteLogin: "on",
    steps: OPEN_BROWSER_TAB,
  },
  {
    id: "settings-remote-access-remote-window",
    group: GROUP,
    category: "normal",
    title: "Access in a remote window, a Mac",
    description:
      "The Access section of the window opened on another computer (Home lab, a Mac), where it is read-only: the lead says this is that computer's access, shown for reading, and that it is changed there, in its app's Settings. Other computers has no SSH server row and no switch; its App tab (selected, beside Browser) opens with Remote access as a row with an On badge at its end and what it allows (another computer's app can do everything you can there), then the connection details, the details as one line whose host is a pressable token (its menu lists the address this window's SSH connection goes to, lab.local, chosen first, then the computer's own name and addresses, then Enter the address yourself), with Copy connection details, their QR code and the Connecting from another network guide link, then the SSH password sign-in row. There is no This computer's browser group and no Key group.",
    state: labServing,
    ...LAB_WINDOW,
    clipboard: { text: "" },
    steps: OPEN_REMOTE_ACCESS,
  },
  {
    id: "settings-remote-access-remote-window-browser",
    group: GROUP,
    category: "normal",
    title: "Access in a remote window, Browser tab",
    description:
      "The Browser tab of Other computers in the window of a Mac, read-only: Browser access as a row with an On badge and what it allows, with the port in use (Port 3369) under it; then Step 1: SSH forward with its command (the address in it a token whose menu, as the connection details' host does, lists the address this window's SSH connection goes to first, then the computer's own names and addresses; an SSH port other than 22 is in the command as -p) and Step 2: Open the address, which here gives the address itself with a Copy address button, there being no Local address field in this window to point at.",
    state: labServing,
    ...LAB_WINDOW,
    clipboard: { text: "" },
    steps: OPEN_BROWSER_TAB,
  },
  {
    id: "settings-remote-access-remote-window-server",
    group: GROUP,
    category: "normal",
    title: "Access in a remote window, a Linux server",
    description:
      "The window of a Linux server, whose daemon has no setting of remote access: the lead says this is the access of the computer the window is connected to, shown for reading, and that browser access is changed on it with octoboardd browser on or off in a terminal (both as code). There are no tabs and no switch: Remote access is a row with no badge, saying another computer’s app can always connect there over SSH, and that remote access is not a setting on that computer (said here and not in the lead), then the connection details, the details' host a pressable token that begins with this window's address and port (10.0.4.17, whose SSH port is 2222, which the details carry; its menu then lists the computer's name and addresses and Enter the address yourself), the details' QR code and the SSH password sign-in row.",
    state: buildServerAlwaysOn,
    ...BUILD_WINDOW,
    clipboard: { text: "" },
    steps: OPEN_REMOTE_ACCESS,
  },
  {
    id: "settings-remote-access-remote-window-off",
    group: GROUP,
    category: "normal",
    title: "Access in a remote window, Browser tab while both are off",
    description:
      "Remote access and browser access both off on a Mac, in its window: the Browser tab (selected) has Browser access as a row with an Off badge and a sentence saying a browser cannot open the app there at its browser port until browser access is enabled on that computer, and no separate line in place of the SSH steps. The App tab holds only Remote access with an Off badge, and no connection details.",
    state: labOff,
    ...LAB_WINDOW,
    steps: OPEN_BROWSER_TAB,
  },
  {
    id: "settings-remote-access-remote-window-failed",
    group: GROUP,
    category: "exceptional",
    title: "Access in a remote window, remote access not working",
    description:
      "The window of a Mac whose remote access is on but could not be served: in the App tab Remote access has a red Not working badge (no sentence of what it allows) with an error alert under it, titled Remote access is on, but other computers’ apps cannot connect there, whose Details button holds the system's words (os error 48). There are no connection details; the Browser tab's own failure is its own scenario. Nothing in the window offers to retry or change it.",
    state: labSocketFailed,
    ...LAB_WINDOW,
    steps: OPEN_REMOTE_ACCESS,
  },
  {
    id: "settings-remote-access-remote-window-browser-failed",
    group: GROUP,
    category: "exceptional",
    title: "Access in a remote window, browser port in use",
    description:
      "The Browser tab of the window of a Mac whose browser access is on but whose port another program holds: Browser access has a red Not working badge (no sentence of what it allows) with an error alert under it, titled Browser access is on, but the browser port is not open, which says the port is in use on that computer and offers no remedy (changing the port is done there), with the system's words (os error 48) behind its Details button. There are no SSH steps, no address and no line pointing at the Allow browser access switch, which this window does not have.",
    state: labBrowserPortInUse,
    ...LAB_WINDOW,
    steps: OPEN_BROWSER_TAB,
  },
  {
    id: "settings-remote-access-remote-window-details-failed",
    group: GROUP,
    category: "exceptional",
    title: "Access in a remote window, connection details not available for a host",
    description:
      "The App tab of the window of a Mac after the host in the connection details was changed to 192.168.1.40, which the computer could not make the details at: an error alert under the details' QR code, titled Could not get the connection details for 192.168.1.40, and the host token and the details back on lab.local, the host they were last given at (the window's own, chosen first). Pressing the host again offers the same hosts; the alert goes once another is chosen.",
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
