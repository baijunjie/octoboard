import { browserPlatform } from "./browser";
import { type HostFacts, inTauri } from "./host";
import { tauriPlatform } from "./tauri";
import type { Agent } from "../protocol";

export { CommandLineError } from "./commandLineError";
export { ConfigurationFileError } from "./configurationFileError";
export { UpdaterError } from "./updaterError";
export { LinkForwardError } from "./linkForwardError";
export { RemoteFileError } from "./remoteFileError";
export { readHost, type HostFacts } from "./host";
export { daemonIdentity, remoteDaemonName, windowKind, type WindowKind } from "./windowKind";

/**
 * The only route from the UI to anything native. Every capability is optional: a member that is
 * absent means the environment has no such thing, and the feature built on it is absent too — not
 * an error. Code reads a member, checks it is there, and otherwise does nothing.
 *
 * Every direct use of a Tauri API in the UI lives behind this interface, in `./tauri.ts`; nothing
 * else may import `@tauri-apps/*`.
 */
export interface PlatformAdapter {
  readonly kind: "tauri" | "browser";
  /** What the machine the window runs on is: declared by the shell, or for a browser derived from the platform it
   * names (`browserHost`). Where a behaviour or a word differs by system, it reads this and nothing else; what a
   * capability below is there to do is not repeated here. */
  readonly host: HostFacts;
  /** The application's own lifetime: present only where a shell owns the process and must be told
   * when it may end. */
  readonly exit?: ExitCapability;
  readonly notifications?: NotificationCapability;
  readonly badge?: BadgeCapability;
  /** The native window itself — its appearance (the controls and any native chrome), which CSS
   * cannot reach, and its own visibility and place in front of other apps; present only where a
   * shell owns a native window — a browser tab has neither an appearance to match nor a window to
   * reveal. */
  readonly nativeWindow?: NativeWindowCapability;
  /** Present only where the window draws no titlebar of its own, so the UI's top bar is the
   * window's titlebar: it then carries the drag region and keeps `leftInset` clear for the
   * window controls the shell floats over it. */
  readonly windowChrome?: WindowChromeCapability;
  /** True only where the shell puts a translucent native material behind a transparent webview, so
   * the UI leaves the window chrome's own background clear and paints the content panel opaquely
   * (`--window-background` in `style.css`). */
  readonly translucentWindow?: boolean;
  /** The shell's native menu bar: the items that ask the UI to do something, and the labels the
   * UI gives every item. */
  readonly appMenu?: AppMenuCapability;
  /** The taskbar's jump list on Windows, whose lines read the labels the UI hands it: Remote devices, the local
   * window and, under the Remote menu's name, the saved remote daemons. The shell gives every window's system menu the
   * same items from the same labels, with a line saying there is no saved daemon. Absent where there is none. */
  readonly jumpList?: JumpListCapability;
  /** The shell's menu bar icon, which keeps the app reachable while its window is closed: its menu
   * lists the sessions the UI hands it, and choosing one comes back here. */
  readonly statusItem?: StatusItemCapability;
  /** The notification-area flyout's own page (`?flyout=1`, see `windowKind`): the model it draws and the answers it
   * gives the shell. Present only there, in the one window that has no daemon and is not a window of any. */
  readonly trayFlyout?: TrayFlyoutCapability;
  /** The system clipboard, for text the UI puts there on the user's say-so. */
  readonly clipboard?: ClipboardCapability;
  /** Files the user drags from the system's file manager over the page, with the absolute paths they have on this
   * computer; present only in the local daemon's window of the desktop application, whose shell takes the drag itself
   * (a page never sees one there as a `drop` event) and whose daemon runs on the same computer, so the paths mean
   * something to it. Elsewhere the page receives the files as `File` objects and reads them. */
  readonly fileDrop?: FileDropCapability;
  /** Saving the configuration document as a file the user names and opening one the user picks,
   * each through the system's own dialog. Present wherever the environment offers a way to
   * do both. */
  readonly configurationFile?: ConfigurationFileCapability;
  /** Choosing a directory on the machine running the shell, through the system's own dialog. */
  readonly directoryPicker?: DirectoryPickerCapability;
  /** Choosing a zip archive on the machine running the shell, through the system's own open dialog; present only in
   * the local daemon's window, whose daemon reads the same files. */
  readonly archivePicker?: ArchivePickerCapability;
  /** Choosing any file on the machine running the shell, through the system's own open dialog; present only in the
   * local daemon's window, as `archivePicker` is. */
  readonly filePicker?: FilePickerCapability;
  /** Opening an address in the user's own browser (or mail client), for a link the UI shows but
   * must not navigate its own window to. */
  readonly links?: LinkCapability;
  /** The macOS privacy permissions an agent's child process can need, which the UI lets the user
   * grant on purpose; present only under a desktop shell, which answers `undefined` from `status`
   * when it is not running on macOS. */
  readonly macosPermissions?: MacosPermissionsCapability;
  /** Whether this computer's SSH server (the service another computer reaches this one through: Remote Login on macOS,
   * OpenSSH Server on Windows) is on, and the way to the system settings that turn it on; present only in the local
   * daemon's window of the desktop shell, which answers `undefined` from `status` where it cannot tell. Also what tells
   * that window from a browser, whose adapter has none of the shell's capabilities. */
  readonly remoteLogin?: RemoteLoginCapability;
  /** The list of Octoboard daemons on other computers that the shell reaches over SSH, and connecting to one, which
   * opens a window of its own on it: present in the local daemon's window of the desktop application only, which has the
   * rail's Remote devices button and the page it shows (`remoteDaemonsOffered`), and in no browser or remote daemon's
   * window. No command of it hands a secret to the page. */
  readonly remoteDaemons?: RemoteDaemonsCapability;
  /** The ports of this computer that forward to loopback ports of the remote daemon's machine, for the addresses the
   * window opens there (`links`); present only in a remote window of the desktop shell, whose own connection carries
   * them. */
  readonly remoteForwards?: RemoteForwardsCapability;
  /** The SSH connection the window's daemon is reached over; present only in a remote window of the desktop shell,
   * which holds that connection. */
  readonly remoteConnection?: RemoteConnectionCapability;
  /** Storing a copy of a file of the remote daemon's machine on this computer and opening it, which the viewer's
   * Download and open does; present only in a remote window of the desktop shell, whose commands these are. */
  readonly remoteFiles?: RemoteFilesCapability;
  /** Whether closing the window keeps the app running in the background: present only where a
   * shell answers the window's close button and can do either, so the Settings switch for it
   * exists only there. */
  readonly backgroundRun?: BackgroundRunCapability;
  /** Showing on the menu bar icon that the daemon is keeping the computer awake, present only where a shell has such
   * an icon. */
  readonly keepAwake?: KeepAwakeCapability;
  /** Opening the application when the user logs in, present only where the system lets the shell register it. */
  readonly launchAtLogin?: LaunchAtLoginCapability;
  /** Linking the application's `octoboardd` into the PATH, present only where the shell offers it (the macOS application). */
  readonly commandLine?: CommandLineCapability;
  /** What the application's features have in effect outside its own directories, and clearing all of it before the
   * application is uninstalled: present only in the local daemon's window of the desktop application, whose
   * installation it is about. A remote daemon's window and a browser have none. */
  readonly systemChanges?: SystemChangesCapability;
  /** Looking for, downloading and installing a new version of the application: present only where a shell
   * can replace itself, so the update notices and Settings rows exist only there. */
  readonly updater?: UpdaterCapability;
  /** The version of the running application, the one source of it: present wherever there is an application to name, a
   * window of a daemon elsewhere included, which has no `updater`, whose `currentVersion` is this same reading. A browser
   * has none. */
  readonly appVersion?: () => Promise<string>;
}

export interface ExitHandlers {
  /** The user asked to quit by any gesture the shell reports: Cmd+Q, the app menu, the menu bar
   * icon's Quit, the Dock icon's own Quit, a system-initiated logout/restart/shutdown. The window's
   * close button is one only while the user has not chosen to run in the background (see
   * `BackgroundRunCapability`): the shell then takes it as a quit gesture. */
  onQuitRequested: () => void;
  /** The user chose Restart App (the app menu, the menu bar icon's menu or the Windows tray's): relaunch the application
   * keeping the sessions, as a restart into an update does. The shell restarts without the page where none answers. */
  onRestartRequested: () => void;
  /** The shell's daemon sidecar exited on its own and is not started again; `detail` says how. Called at most once
   * per registration, also when the daemon was given up on before this registration. */
  onDaemonExited: (detail: string) => void;
}

export interface ExitCapability {
  /**
   * Registers this webview as the one handling the exit flow and subscribes to the shell's quit
   * gestures, returning the function that undoes the subscriptions. The shell only starts asking
   * before letting an exit through once this has run, and it never stops: it has no unregister, so
   * a page that replaces one that registered (the crash fallback) must register itself, or quits
   * and window closes would wait on a page that no longer answers. A page shown before anything
   * registered (the daemon-failed and no-address screens) must not, and is quit by the shell
   * directly.
   */
  register(handlers: ExitHandlers): () => void;
  /** Proof this webview is alive and answering; see `useAppExit` for when it is sent. */
  heartbeat(): Promise<void>;
  /** Ends the process, or with `restart` relaunches the application in its place (how an installed update
   * takes effect). Only after the daemon has been told to stop. */
  confirmQuit(options?: { restart?: boolean }): Promise<void>;
  /** Records that the user is quitting the application, before the daemon is told to shut down: the shell keeps the
   * intent until the quit completes, so that the stop is finished at the next start if this one is cut short. Only
   * for a plain quit, never a restart. */
  beginQuit(): Promise<void>;
}

export type NotificationPermissionStatus = "granted" | "denied" | "undecided";

/** Which notifications `NotificationCapability.withdraw` takes back: those carrying one of `targets`, or those whose
 * target starts with `prefix` except those carrying one of `except`. */
export type NotificationWithdrawal =
  | { readonly kind: "targets"; readonly targets: readonly string[] }
  | { readonly kind: "allBut"; readonly prefix: string; readonly except: readonly string[] };

export interface NotificationCapability {
  /** Whether notifications may be shown. Where `permissionPrompt` is present this only reads the
   * answer and never asks; otherwise it asks the user if that has not happened yet. */
  ensurePermission(): Promise<boolean>;
  /** Present only where asking for permission needs a user gesture, as in a browser, which ignores
   * or denies a request made from anywhere else. The UI offers a control that calls `request`. */
  readonly permissionPrompt?: {
    status(): NotificationPermissionStatus;
    request(): Promise<void>;
  };
  /** Shows a notification. `target` is what choosing it should open, as the window spells it; a click on one that
   * carries a target brings the window forward and hands the target to the `onChosen` listeners. Where the platform
   * can, it takes the place of the window's earlier notification with the same target rather than adding another. */
  notify(notification: { title: string; body: string; target?: string }): Promise<void>;
  /** Takes back the notifications that `which` covers by their target, on screen or left in the system's list: those
   * of this window, and where the desktop shell shows them, those an earlier window on the same daemon left. Does
   * nothing where the system cannot take one back. Absent where no notification can be taken back. */
  withdraw?(which: NotificationWithdrawal): Promise<void>;
  /** Calls `listener` with the target of each notification of this window's the user chooses (clicks), until the
   * returned unsubscribe is called. Absent where a click on a notification cannot be heard. */
  onChosen?(listener: (target: string) => void): () => void;
  /** Opens the app's own pane in the system's notification settings. Present only where the system
   * manages the app's notifications and the app keeps no switch of its own (the macOS app), so the
   * UI links there instead. Rejects when the system did not open the pane. */
  openSystemSettings?(): Promise<void>;
}

export interface BadgeCapability {
  /** Reports `count` as this window's share of the badge on the application's icon, which shows the sum of every
   * window's share; 0 gives up the share. */
  set(count: number): Promise<void>;
}

export interface NativeWindowCapability {
  /** Pins this window's appearance to `theme`; `undefined` hands control back to the OS, so the
   * window keeps following a live system appearance change instead of being pinned to whatever
   * it happened to resolve to at the moment of the call. On macOS only this window changes, and
   * the web view's `prefers-color-scheme` follows it; the appearance the menu bar
   * icon's menu is drawn in stays what it is (`StatusItemCapability.onMenuAppearance`). On Linux
   * the toolkit's dark preference is the application's, so a pinned window pins the others too. */
  setTheme(theme: "light" | "dark" | undefined): Promise<void>;
  /** Shows a window the shell created hidden (`open_main_window` in
   * `apps/desktop/src-tauri/src/lib.rs`), once this process has pushed the native theme and
   * painted the page — showing it any earlier is exactly the white/dark flash of the OS's own
   * appearance that creating it hidden exists to avoid. Idempotent: showing an already-visible
   * window, or the shell's own timeout-driven fallback racing this call, is a no-op either way.
   * After a launch the system made at login, while the user keeps the app running in the background (which the
   * shell holds itself), the shell leaves the window hidden, as if it had been closed into the background. */
  reveal(): Promise<void>;
  /** Activates the app and brings the window to the front, restoring it first if minimized or
   * hidden in the background. */
  bringToFront(): Promise<void>;
  /** Whether the window is on screen; false while it is hidden in the background. */
  isVisible(): Promise<boolean>;
}

export interface WindowChromeCapability {
  /** The width, in CSS pixels, at the window's left edge, whatever the direction, that the window
   * controls cover right now: none while they are hidden, as in fullscreen. */
  leftInset(): number;
  /** Subscribes to changes of `leftInset`, returning the function that undoes it. */
  subscribe(callback: () => void): () => void;
}

export interface JumpListCapability {
  /** Hands the shell the jump list's labels, keyed as the menu's (`menu.*`) and already in the UI's language. */
  setLabels(labels: Record<string, string>): Promise<void>;
}

export interface AppMenuCapability {
  /** Subscribes to the menu's Settings item (Cmd+, unless rebound), returning the function that undoes it. */
  onSettingsRequested(handler: () => void): () => void;
  /** Subscribes to the menu's About item, which the UI answers by opening Settings on its About section (the
   * shell shows no panel of its own), returning the function that undoes it. Absent in a shell whose menu has no
   * such item. */
  onAboutRequested?(handler: () => void): () => void;
  /** Hands the shell the menu's labels, keyed by `menu.*` message key and already in the UI's
   * language, and the accelerator of the Settings item as a Tauri accelerator string (the user can
   * rebind it); the shell rebuilds the menu with them, keeps its English text for any label
   * missing, and its own accelerator for one that is missing or that it cannot parse. */
  setLabels(labels: Record<string, string>, settingsAccelerator?: string): Promise<void>;
}

/** What this window's daemon shows in the menu bar icon's menu, its tab (a submenu on Windows), already in the UI's
 * language; it also decides the icon's picture, through `attention` (the dot is up while any daemon raises a hand) and
 * the selected session’s quota (shown while this is the window focused last). */
export interface StatusItemMenu {
  sections: StatusItemSection[];
  /** Submenus after the sessions and before Open, such as an agent's quota; none until the UI has
   * what they list. */
  submenus: StatusItemSubmenu[];
  /** Each picture the lines name, once, by the key a line's `icon` gives. */
  icons: Record<string, StatusItemIcon>;
  open: string;
  /** Opens the update controls in Settings; names a known update even when its notice is hidden. */
  updates?: string;
  /** Restarts the application keeping the sessions, above Quit. */
  restart: string;
  /** Quits the application, below every tab. */
  quit: string;
  /** Ends the connection to a remote daemon (closing its window), in its tab; the application and the local daemon's
   * window run on. */
  disconnect: string;
  /** The labels of what the shell's one menu bar icon shows for the application rather than for this window's daemon:
   * the local daemon's tab and the line that opens a daemon held for the browser. The shell takes them from the local
   * daemon's window. */
  app: StatusItemAppLabels;
  /** Whether the icon shows its attention dot: a live session is waiting for the user. */
  attention: boolean;
  /** Remaining quota of the selected session's account, 0–100: its 5-hour window's when it has a weekly
   * one too, else its one window's. Absent hides the icon's bar. */
  quota_remaining?: number;
  /** The weekly window's remaining quota, 0–100, drawn as a thin bar beneath the main one; present only
   * with a 5-hour window in `quota_remaining`. */
  quota_weekly_remaining?: number;
  /** Localized account, window and remaining quota for the icon's accessible name. */
  quota_label?: string;
  /** The icon's whole accessible name while the shell holds the computer awake: `quota_label`, when there is one,
   * and that the app is keeping the computer awake. The shell, which knows when it holds, uses it in place of the
   * name. */
  keep_awake_label: string;
}

/** The labels the menu bar icon's menu takes from the application rather than from one daemon. Connecting to a remote
 * daemon is not offered there: that is the Remote menu's, the Dock menu's and the jump list's. */
export interface StatusItemAppLabels {
  /** The local daemon's tab: "This Mac", "This PC". */
  this_computer: string;
  /** Opens a remote daemon held for the browser there, in its tab. */
  open_in_browser: string;
}

export interface StatusItemIcon {
  /** A base64 PNG, at twice the size it shows at. */
  png: string;
  /** Drawn in black for its alpha alone, so the system tints it to suit a light or dark menu. */
  template: boolean;
}

export interface StatusItemSection {
  heading: string;
  /** A key of `StatusItemMenu.icons`. */
  icon?: string;
  items: StatusItemEntry[];
}

export interface StatusItemEntry {
  label: string;
  /** A key of `StatusItemMenu.icons`. */
  icon?: string;
  /** Absent for a line that cannot be chosen. */
  session?: string;
}

/** A submenu, opened from a line of the menu itself, whose lines cannot be chosen. */
export interface StatusItemSubmenu {
  title: string;
  /** The key of the picture beside the title, such as the agent's mark; none for no picture. It is
   * decoration: the title is what is read. */
  icon?: string;
  /** Remaining quota of this agent's configured account in the current workspace, 0–100. */
  quota_remaining?: number;
  /** Weekly remainder, drawn beneath the 5-hour bar when both windows are available. */
  quota_weekly_remaining?: number;
  /** Account, quota window and remainder announced with the submenu's opening row. */
  quota_label?: string;
  items: StatusItemSubmenuItem[];
}

/** What a submenu holds. The shell draws a window's bar, so the menu carries what it needs to,
 * and a line cannot be chosen. */
export type StatusItemSubmenuItem =
  /** An account's line: `title` at the left and, right-aligned, `detail` (when its reading was taken) when
   * there is one. `status` is a separate coloured tag after the title. `label`, when given, is the whole line as one
   * phrase, for assistive technology. */
  | { kind: "header"; title: string; detail?: string; label?: string; suffix?: string; status?: { label: string; foreground_colour?: [number, number, number]; background_colour?: [number, number, number, number] } }
  /** A window's name and, right-aligned, its detail, with a bar of `fraction` (0 to 1) beneath, and across it a tick
   * at `time_left` (0 to 1), how much of the window's time is left until it resets (none when that is unknown), drawn in
   * `fill_colour`, the agent's bar colour from the UI stylesheet as sRGB bytes (the text colour when absent).
   * `used_up` marks the window of an account whose quota is used up, whose bar is drawn in `used_up_colour`
   * instead, the stylesheet's used-up grey in the same form (the secondary text colour when absent). `label` is the
   * whole line as one phrase, for assistive technology. */
  | (StatusItemWindow & StatusItemBarColours)
  /** The 5-hour window and the account-wide weekly one as one item: the 5-hour name and detail with
   * its bar of `session.fraction`, a thinner bar of `weekly.fraction` directly beneath, then the weekly name
   * and detail in the secondary colour. `used_up`, `fill_colour` and `used_up_colour` are a window's, for both
   * bars. `label` is both phrases as one, for assistive technology. */
  | (StatusItemMeter & StatusItemBarColours)
  | { kind: "note"; text: string }
  | { kind: "separator" };

export type StatusItemWindow = { kind: "window"; name: string; detail: string; label: string; fraction: number; time_left?: number; used_up?: boolean };
/** One window of a `StatusItemMeter`: its name, detail, bar and the tick across it, as a `StatusItemWindow`'s. */
export type StatusItemMeterLayer = { name: string; detail: string; fraction: number; time_left?: number };
export type StatusItemMeter = { kind: "meter"; session: StatusItemMeterLayer; weekly: StatusItemMeterLayer; label: string; used_up?: boolean };
export interface StatusItemBarColours {
  fill_colour?: [number, number, number];
  used_up_colour?: [number, number, number];
}

/** A line of a submenu before its bars are coloured: a window or a meter names its `agent`, whose colour
 * `withIcons` (`statusItem/statusItemIcons.ts`) takes from the stylesheet; the agent itself is not sent. */
export type StatusItemSubmenuDraftItem =
  | Exclude<StatusItemSubmenuItem, { kind: "window" | "meter" }>
  | ((StatusItemWindow | StatusItemMeter) & { agent: Agent });

/** A submenu with its lines as drafted. */
export type StatusItemSubmenuDraft = Omit<StatusItemSubmenu, "items"> & { items: StatusItemSubmenuDraftItem[] };

export interface StatusItemCapability {
  /** Shows or hides every icon, which is the user's Settings switch. The shell shows them from launch, so the UI
   * sends its choice at startup; hiding keeps the menus, which are there again when the icons are shown. The switch is
   * the application's, so only the local daemon's window has it; another daemon's window has an icon of its own but
   * not this. */
  setVisible?(visible: boolean): Promise<void>;
  /** Replaces the menu of this window's own menu bar icon (each daemon's window has one), and with it whether the icon
   * shows its attention dot. */
  setMenu(menu: StatusItemMenu): Promise<void>;
  /** Subscribes to a session being chosen in that menu, returning the function that undoes it. The
   * shell has already brought the window to the front. */
  onSessionChosen(handler: (sessionId: string) => void): () => void;
  /** Opens update settings, checking manually when no newer version is already known. */
  onUpdatesRequested?(handler: () => void): () => void;
  /** Subscribes to the menu beginning to open, returning the function that undoes it. A menu sent
   * while it is open is held until it closes, so what the handler asks for lands on the next one. */
  onOpened(handler: () => void): () => void;
  /** Reports the appearance the native menu is drawn in, whatever each window is pinned to (the system's on macOS,
   * where a window pins its own; elsewhere the local window's, which the flyout follows), once as the shell answers and
   * then at every change, `undefined` where the shell cannot tell (the page's `prefers-color-scheme` is then the one to
   * read). Returns the function that undoes it. A change heard before the first answer replaces that answer. */
  onMenuAppearance?(handler: (appearance: "light" | "dark" | undefined) => void): () => void;
}

/** What the Windows notification-area flyout shows, built by the shell from the menu bar icon's model, already in the
 * UI's language. */
export interface TrayFlyoutModel {
  /** At least one; the first is the local daemon's. */
  tabs: TrayFlyoutTab[];
  /** The tab chosen when the model was built. */
  chosen: number;
  /** What each tab lists (its sessions and quota rows), one list per tab in the tabs' order. */
  panels: TrayFlyoutLine[][];
  /** The lines every tab shows below its panel: Check for updates. */
  shared: TrayFlyoutLine[];
  /** What can be done with each tab's daemon (Open board, Disconnect), one list per tab in the tabs' order, below
   * the shared lines. */
  actions: TrayFlyoutLine[][];
  /** The lines every tab shows last: Quit completely. */
  footer: TrayFlyoutLine[];
}

export interface TrayFlyoutTab {
  key: string;
  label: string;
  /** A remote daemon's tab. */
  remote: boolean;
  /** The daemon has a session waiting for the user. */
  raised: boolean;
}

export type TrayFlyoutLine =
  /** A section heading, which cannot be chosen. */
  | { kind: "heading"; label: string; icon?: StatusItemIcon }
  /** A line that is chosen: its `id` is what the shell is told. */
  | { kind: "item"; id: string; label: string; icon?: StatusItemIcon }
  /** A line that cannot be chosen. */
  | { kind: "note"; label: string; icon?: StatusItemIcon }
  /** An agent's quota, opened in place to its rows. */
  | { kind: "quota"; submenu: TrayFlyoutQuota }
  | { kind: "separator" };

/** A quota submenu as the macOS menu is given it, with its picture inline. */
export interface TrayFlyoutQuota {
  title: string;
  icon?: StatusItemIcon;
  items: StatusItemSubmenuItem[];
  quota_remaining?: number;
  quota_weekly_remaining?: number;
  quota_label?: string;
}

export interface TrayFlyoutCapability {
  /** The model as it is now, or `null` while the shell has none. */
  model(): Promise<TrayFlyoutModel | null>;
  /** Subscribes to a newer model, which the shell sends only while the flyout is hidden. */
  onModel(handler: (model: TrayFlyoutModel) => void): () => void;
  /** Subscribes to the flyout being shown, with the tab to start on. */
  onOpened(handler: (opened: { chosen: number }) => void): () => void;
  /** Tells the shell the content's size in CSS pixels, to size and place the window. */
  setSize(size: { width: number; height: number }): Promise<void>;
  /** The line with `id` was chosen; the shell hides the flyout and acts. */
  choose(id: string): Promise<void>;
  /** The user dismissed the flyout from the keyboard; the shell hides it. */
  close(): Promise<void>;
}

/** What happens to a drag of files over the window, in CSS pixels from the page's top left corner. */
export type FileDragEvent =
  /** The files are over `position`: the drag has entered the window or moved. */
  | { kind: "over"; position: { x: number; y: number } }
  /** The drag left the window, or was cancelled. */
  | { kind: "leave" }
  /** The files were released at `position`; `paths` are their absolute paths, folders included. */
  | { kind: "drop"; position: { x: number; y: number }; paths: string[] };

export interface FileDropCapability {
  /** Reports every drag of files over the window to `handler` until the returned function is called, even when that is
   * before the subscription is in place. */
  listen(handler: (event: FileDragEvent) => void): () => void;
}

export interface ClipboardCapability {
  /** Puts `text` on the clipboard; rejects when the environment refuses (no permission, no
   * focused document). */
  writeText(text: string): Promise<void>;
  /** Reads text only when the user chooses Paste; may ask for permission or reject. A clipboard
   * holding no text (empty, or only an image) answers `""` rather than rejecting, as the clipboard
   * a native paste hands the page does. */
  readText?(): Promise<string>;
  /** Reads an image only when the user chooses Paste, as `readText` does, or, in the desktop shell, whose read asks for
   * no permission, presses Ctrl+V in an agent's terminal on macOS: a clipboard holding none answers `undefined` rather
   * than rejecting. The bytes are an image file of a format a browser decodes (PNG from a desktop shell). May ask for
   * permission (in a browser) or reject. */
  readImage?(): Promise<Blob | undefined>;
}

/** The release stream the user follows: `beta` is offered every release, `stable` only those without a
 * prerelease suffix (and, until the first stable release, prereleases too: see "Update channels" in
 * `docs/product/in-app-updates.md`). */
export type UpdateChannel = "stable" | "beta";

/** A newer version a check found. */
export interface AvailableUpdate {
  version: string;
  /** The oldest process holder build that still carries its sessions and shell terminals over to this version's
   * daemon: a restart into the update leaves the ones held by an older build interrupted. `null` when the shell does
   * not say, which counts every running one as interrupted. */
  holderFloor?: string | null;
}

/** How much of the update has been downloaded so far. */
export interface UpdateProgress {
  downloaded: number;
  /** The download's size, when the server said. */
  total?: number;
}

export interface UpdaterCapability {
  /** The version of the running application: `PlatformAdapter.appVersion`, which is where the window reads it. */
  currentVersion(): Promise<string>;
  /** Looks for a newer version on `channel`: resolves with it, or `undefined` when the running version is the
   * newest or the channel has no release yet; rejects with an `UpdaterError`. Never replaces the running
   * application. */
  check(channel: UpdateChannel): Promise<AvailableUpdate | undefined>;
  /** Downloads and installs what the last `check` found, calling `onProgress` as the download advances.
   * Resolves once the new version is in place, which takes effect when the application is next launched; rejects
   * with an `UpdaterError`. */
  install(onProgress: (progress: UpdateProgress) => void): Promise<void>;
}

export interface BackgroundRunCapability {
  /** Tells the shell what the window's close button does: with `true` it hides the window and the
   * app keeps running behind the menu bar icon, with `false` it quits the app (through the same
   * confirmation as any quit gesture). The shell keeps the choice itself, in its own file, and starts from it, so the
   * UI sends only a change (`lifecycle/shellSettings.ts`). */
  set(enabled: boolean): Promise<void>;
}

/** Where the system's login entry for the application stands. */
export type LaunchAtLoginStatus = "enabled" | "disabled" | "requiresApproval";

export interface LaunchAtLoginCapability {
  /** The system's own state now, read from it each time: the user can change it in the system's own list. */
  status(): Promise<LaunchAtLoginStatus>;
  /** Registers or removes the login entry and resolves with where it stands afterwards (a registration the system
   * holds for the user's approval is `requiresApproval`); rejects when the system refused. */
  set(enabled: boolean): Promise<LaunchAtLoginStatus>;
  /** Opens the system's list of login items, where the user approves a registration that is `requiresApproval`.
   * Rejects when the system did not open it. */
  openSystemSettings(): Promise<void>;
}

/** Where the command-line tool, a link named `octoboardd` to the application's own, stands. `path` is the link's. */
export type CommandLineState =
  | { state: "notInstalled" }
  /** `pathNote`: the link is in a directory the user may still have to add to their PATH. */
  | { state: "installed"; path: string; pathNote: boolean }
  /** The link runs another copy of the application. */
  | { state: "otherCopy"; path: string }
  /** The link leads nowhere: the copy it was made for is gone. */
  | { state: "unresolved"; path: string };

export interface CommandLineCapability {
  /** Where the tool stands now, read each time. */
  status(): Promise<CommandLineState>;
  /** Makes the link, replacing one made earlier, which may raise the system's administrator prompt, and resolves with
   * where the tool stands; rejects with a `CommandLineError` when it could not be made. */
  install(): Promise<CommandLineState>;
  /** Removes the link and resolves with where the tool stands; rejects with a `CommandLineError` when it could not be
   * removed. */
  remove(): Promise<CommandLineState>;
}

/** One modification in effect outside the application's own directories on this computer, which turning its feature
 * off undoes. The desktop application's own: this computer's key for the saved remote daemon `id` (with `onServer`,
 * installed: a line in the authorized keys of `user` on `host`, with its private half in this computer's credential
 * store; without, only a private half left in the credential store by a key turned off earlier), the entry that opens
 * the application at login (with `turnedOff`, one the user turned off in the system's own list, where it stays), or the
 * command-line tool's link at `path`. This computer's daemon's, which the shell asks itself: the account `account`,
 * called `name`, of the agent `agent`, which shares its agent's default configuration; and the connector `name` (package
 * `extension`), which has `items` items in the credential store (its secrets, its OAuth client secret and sign-in). */
export type ShellSystemChange =
  | { kind: "device_key"; id: string; name: string; host: string; user: string; onServer: boolean }
  | { kind: "launch_at_login"; turnedOff: boolean }
  | { kind: "command_line"; path: string }
  | { kind: "account_sharing"; account: string; name: string; agent: string }
  | { kind: "direct_keys" }
  | { kind: "connector_secrets"; extension: string; name: string; items: number };

/** A part that could not tell what it has in effect: nothing of it is listed, and after a clearing some of it may have
 * been cleared. `kind` is that of a feature's items, or `daemon` for this computer's daemon not answering, which
 * leaves out the accounts that share; `detail` is the shell's own text, or the daemon's. */
export interface ShellSystemChangesFailure {
  kind: string;
  detail: string;
}

/** What is in effect: the items of every part that could tell, and the parts that could not. */
export interface ShellSystemChangesListed {
  changes: ShellSystemChange[];
  failed: ShellSystemChangesFailure[];
}

/** Why the daemon did not turn an account's sharing off, as the daemon words a failure: its code, the code's
 * parameters, and its own English text. */
export interface ShellSystemChangeRefusal {
  code: string;
  params: Record<string, string>;
  message: string;
}

/** What clearing one of them came to: nothing of it is left; a device key of which a part stays (`removal` names its
 * line on the server and its private key); the login entry still there (`detail` is the system's own text); the
 * command-line link still there, by the shell's code as `CommandLineError` carries it; or an account that still
 * shares, or a connector that still has secrets in the credential store, each with the daemon's refusal. */
export type ShellSystemChangeOutcome =
  | { result: "cleared" }
  | { result: "device_key_left"; removal: RemoteDeviceKeyRemoval }
  | { result: "launch_at_login_left"; detail: string }
  | { result: "command_line_left"; error: { code: string; path: string | null; detail: string } }
  | { result: "account_sharing_left"; failure: ShellSystemChangeRefusal }
  | { result: "direct_keys_left"; failure: ShellSystemChangeRefusal }
  | { result: "connector_secrets_left"; failure: ShellSystemChangeRefusal };

export interface ShellSystemChangeResult {
  change: ShellSystemChange;
  outcome: ShellSystemChangeOutcome;
}

/** What clearing everything came to: what became of each item, and the parts that could not tell what they have in
 * effect, whose items `results` leaves out and some of which may have been cleared. */
export interface ShellSystemChangesCleared {
  results: ShellSystemChangeResult[];
  failed: ShellSystemChangesFailure[];
}

export interface SystemChangesCapability {
  /** What is in effect now, the application's own items and this computer's daemon's in one list, read each time; a
   * part that cannot tell is answered beside the items of the others. */
  list(): Promise<ShellSystemChangesListed>;
  /** Clears all of it and turns the features behind it off, which may raise the system's administrator prompt and wait
   * for remote servers, and resolves with what became of each item: one that could not be cleared does not stop the
   * others, and neither does a part that fails as a whole. For the moment before the application is uninstalled, and
   * only after the user confirmed it. There is no way to clear one item: that is its own feature's switch. */
  clearAll(): Promise<ShellSystemChangesCleared>;
}

export interface KeepAwakeCapability {
  /** Tells the shell whether the daemon is keeping the computer awake, for its menu bar icon to show. The shell holds
   * nothing itself: the daemon does (`Settings.keep_awake`), and the UI forwards the `keep_awake_held` it reports. */
  set(held: boolean): Promise<void>;
}

/** The configuration file the user picked. */
export interface OpenedConfigurationFile {
  /** The file's name, without its directory. */
  name: string;
  text: string;
}

/** What became of a file given to `save`: written where the user chose, under the name they
 * gave it, or handed to an environment that files it by itself (a browser's download), which
 * neither says where it went nor whether it was kept. */
export type SavedConfigurationFile = { kind: "saved"; name: string } | { kind: "handedOver" };

/** The configuration document is JSON, and both dialogs offer only JSON files: this is not a way to
 * save or open anything else. */
export interface ConfigurationFileCapability {
  /** Asks the user where to save `text` in the system's save dialog, which offers `suggestedName`,
   * and writes it there. Resolves with `{ kind: "saved" }` and the name the file was saved under,
   * or `undefined` when the user dismissed the dialog; rejects with a `ConfigurationFileError` when
   * the file could not be written. Where the environment has no dialog of its own (a browser that
   * downloads instead) it resolves with `{ kind: "handedOver" }`, since the name and place are the
   * browser's to choose and it does not report a download that was blocked or dismissed. */
  save(suggestedName: string, text: string): Promise<SavedConfigurationFile | undefined>;
  /** Asks the user for a file in the system's open dialog and reads it as text. Resolves with
   * `undefined` when the user dismissed the dialog; rejects with a `ConfigurationFileError` when
   * the file could not be read. */
  open(): Promise<OpenedConfigurationFile | undefined>;
}

export interface DirectoryPickerCapability {
  /** Opens at `initialPath` (absolute, `~` or beneath it), or its nearest existing ancestor. Resolves with the
   * chosen absolute path, or `undefined` when dismissed; rejects when the shell cannot open the picker. */
  pick(options: { title: string; initialPath: string }): Promise<string | undefined>;
}

export interface ArchivePickerCapability {
  /** Opens at `initialPath` (a directory, or a file whose directory it opens at, absolute, `~` or beneath it), or its
   * nearest existing ancestor, listing only `.zip` files under `filterName`. Resolves with the chosen absolute path, or
   * `undefined` when dismissed; rejects when the shell cannot open the dialog. */
  pick(options: { title: string; filterName: string; initialPath: string }): Promise<string | undefined>;
}

export interface FilePickerCapability {
  /** Opens at `initialPath` (a directory, or a file whose directory it opens at, absolute, `~` or beneath it), or its
   * nearest existing ancestor, listing every file. Resolves with the chosen absolute path, or `undefined` when
   * dismissed; rejects when the shell cannot open the dialog. */
  pick(options: { title: string; initialPath: string }): Promise<string | undefined>;
}

export interface LinkCapability {
  /** Opens `url`, an `http:`, `https:` or `mailto:` address, outside the app. Only the desktop
   * platform reports a refusal, by rejecting: a browser cannot tell a blocked popup from an opened
   * one, and resolves either way. In a remote window an address on the daemon machine's own loopback is opened at
   * a port of this computer forwarded to it, and one that could not be forwarded rejects with a `LinkForwardError`. */
  open(url: string): Promise<void>;
  /** From the user's press, opens an HTTP(S) authorization page and reports a blocked popup. Only the browser needs
   * this gesture-only route. The desktop's regular link opener already reports failure. */
  openAuthorizationPage?(url: string): Promise<void>;
}

export type MacosPermissionKind = "screenRecording" | "accessibility";

export type MacosPermissionsStatus = Record<MacosPermissionKind, boolean>;

export interface MacosPermissionsCapability {
  /** The current grants, or `undefined` where the shell is not running on macOS. Only reads, and
   * never shows a system prompt, so it is safe to poll. */
  status(): Promise<MacosPermissionsStatus | undefined>;
  /** The one call that shows the system prompt, with whether the permission is granted as of the
   * call. Neither waits for the user's answer: both prompts are raised asynchronously and neither
   * permission is granted in place, so a first request resolves `false` at once, while the prompt is
   * still up. */
  request(kind: MacosPermissionKind): Promise<boolean>;
  /** Opens the System Settings pane for `kind`. Rejects when the system did not open it. */
  openSystemSettings(kind: MacosPermissionKind): Promise<void>;
}

/** A port of this computer that forwards to a loopback port of the remote daemon's machine. */
export interface RemoteForward {
  remotePort: number;
  localPort: number;
  /** The address last opened through the forward, as it was written (on the remote machine). */
  address: string;
  /** What the browser was given for it (on this computer). */
  localAddress: string;
}

/** The SSH host and port a remote window's connection is made to, as the user's SSH configuration resolves them. */
export interface RemoteConnectionTarget {
  host: string;
  port: number;
}

export interface RemoteConnectionCapability {
  /** The shell identifies the active transport separately from the window's settings identity. */
  readonly direct?: boolean;
  /** Requests an immediate probe or redial on the current route. Service retry deadlines still apply. */
  retryNow(): Promise<void>;
  /** The host and port the SSH connection goes to, for naming the computer the window is connected to by an address
   * another device can reach it at. Rejects where the window holds no connection. */
  target(): Promise<RemoteConnectionTarget>;
  /** Calls `listener` each time the SSH connection is up again after it dropped. Returns the unsubscribe. */
  onUp(listener: () => void): () => void;
}

export interface RemoteForwardsCapability {
  /** The forwards the window holds, in the order they were made. */
  list(): Promise<RemoteForward[]>;
  /** Lets the port of the forward to `remotePort` go and cuts the connections passing through it. */
  stop(remotePort: number): Promise<void>;
  /** Calls `listener` when a forward was made, stopped or opened at another address, for the caller to list again.
   * Returns the unsubscribe. */
  onChange(listener: () => void): () => void;
  /** Forwards the loopback callback address `url` a sign-in's browser is sent back to, to the same port number on this
   * computer, and resolves with the lease to let it go with when the sign-in ends. Never another port: the address
   * cannot be rewritten. Rejects with a `CallbackForwardError` where the port here is taken, the SSH server does not
   * allow forwarding, nothing listens or the connection is down. A forward already held at that number is used. */
  forwardCallback(url: string): Promise<{ lease: number }>;
  /** Lets a sign-in's callback lease go: the forward is stopped once no sign-in holds it, unless an address opened from
   * the window made it. Never rejects. */
  releaseCallback(lease: number): Promise<void>;
}

/** A copy of a remote file, kept by the shell in a folder of its own and removed at the next launch, which the page
 * fills in parts it read from the daemon. Each call rejects with a `RemoteFileError` where the shell says why. */
export interface RemoteFilesCapability {
  /** Begins a copy named `name` of `size` bytes and gives its id. `launchable` is the daemon's word for the file; the
   * shell judges the name as well, and refuses what this computer would run before it stores anything. */
  begin(file: { name: string; size: number; launchable: boolean }): Promise<string>;
  /** Appends `part`, handed over as the raw body of the call behind the copy's id, to the copy. */
  write(id: string, part: Uint8Array): Promise<void>;
  /** Opens the copy, which has to hold all `size` bytes, with this computer's default application, marked as
   * downloaded. The copy stays; the next launch removes it. */
  open(id: string): Promise<void>;
  /** Removes a copy that was cancelled or failed. Never rejects: what could not be removed goes at the next launch. */
  discard(id: string): Promise<void>;
}

/** This computer's SSH server: Remote Login on macOS, OpenSSH Server on Windows. */
export interface RemoteLoginCapability {
  /** Whether the SSH server is on (Remote Login on, or the OpenSSH Server service running), or `undefined` where the
   * shell cannot tell. Only reads. */
  status(): Promise<boolean | undefined>;
  /** Opens the system settings that turn it on: macOS System Settings at General, Sharing; Windows Settings at System,
   * Optional features. Rejects when the system did not open them. */
  openSystemSettings(): Promise<void>;
}

/** How the shell signs in to the server: automatically, as the `ssh` command does and asking nothing (the keys of the
 * SSH agent, then the key files of the user's SSH config and the default ones); the user's password; a private key file on
 * this computer; a private key the owner pastes at each connection ("keyText"); or this device's own key, which the shell installs on the server after a sign-in with the password or
 * a pasted private key, once the owner has agreed to it (`device_key_offered`), and keeps in the system's credential store. An
 * entry is switched to "device" by the shell alone, and one that is has its key installed. */
export type RemoteDaemonAuth = "auto" | "password" | "key" | "keyText" | "device";

/** What an entry keeps about this device's own key. */
export interface RemoteDaemonDeviceKey {
  /** The owner said no to installing the key, or turned it off: nothing is installed and nothing asked until it is
   * turned on again (`setDeviceKey`). */
  declined: boolean;
  /** The file on the server the key's line was added to; null with no key installed, and for a key an earlier version
   * installed. */
  file: string | null;
  /** What that line is marked with; null as `file` is. */
  mark: string | null;
  /** How the entry signed in before the key was installed, which it signs in with again where the key is turned off,
   * given up or refused: the method alone, never the secret. Absent with no key installed, and for a key an earlier
   * version installed, which signed in with a password. */
  previousAuth?: "password" | "keyText";
  /** Where the key is installed, which stays as it is while the entry is pointed at another address, until the key has
   * signed in there; `signedIn` where the key itself was accepted there, for this user and host key, rather than the place
   * being what the entry said when its address was changed. Absent with no key installed, and for a key an earlier version installed that has not signed in
   * since. */
  place?: { host: string; port: number | null; user: string; fingerprint: string | null; signedIn: boolean };
}

/** One remote daemon the shell can connect to, as the shell keeps it. The password or passphrase is never part of it.
 */
export interface RemoteDaemonEntry {
  /** A revoked pairing or mismatched identity requires a new pairing, even after a later network failure. */
  needsPairing?: boolean;
  /** A paired computer. A blank host means it has no SSH route. */
  direct?: boolean;
  /** Assigned by the shell. */
  id: string;
  /** What the window of the connection is called. */
  name: string;
  /** The host name or address, or an alias of the user's SSH config, which the shell resolves. */
  host: string;
  /** The SSH port; null leaves it to the user's SSH config, then 22. */
  port: number | null;
  /** The user to sign in as; blank leaves it to the user's SSH config, then this computer's user name. */
  user: string;
  auth: RemoteDaemonAuth;
  /** The private key file on this computer, for `auth` "key"; null is `~/.ssh/id_ed25519`. */
  keyPath: string | null;
  /** The pinned host key fingerprint (`SHA256:…`, as OpenSSH writes it); null until a first connection confirms one. */
  fingerprint: string | null;
  /** Where `octoboardd` is on the remote computer, when it is not found by itself. */
  octoboarddPath: string | null;
  deviceKey: RemoteDaemonDeviceKey;
  /** The user the entry signs in as where `user` is blank: the one its SSH config gives, else this computer's user name
   * (blank where none is known). Set on the list the shell gives, not on an entry it returns from a save. */
  signsInAs?: string;
}

/** An entry to save: `id` is null for a new one. What it keeps about this device's key is not the form's to send. */
export type RemoteDaemonEntryInput = Omit<RemoteDaemonEntry, "id" | "deviceKey" | "direct" | "needsPairing"> & { id: string | null };

/** The lock another change held on a server's authorized keys for as long as one was tried: `folder` is what an
 * interrupted change would have left on the server; null where the lock goes with whoever held it. */
export interface RemoteKeysLocked {
  folder: string | null;
}

/** What became of the line a device key was installed as on its server: none was installed; the line was taken out
 * of the server's file; or it stays on a server that could not be reached, refused the key, or does not hold the line
 * where the shell looks for it, for the owner to remove there (`file` is null where the shell does not know it: a key
 * an earlier version installed; `detail` is why the file was not changed, and `locked` is there where another change held
 * it). */
export type RemoteDeviceKeyLine =
  | { result: "not_installed" }
  | { result: "removed" }
  | { result: "left_on_host"; mark: string; file: string | null; host: string; user: string; detail: string; locked?: RemoteKeysLocked }
  /** The server's file may be incomplete: it was being rewritten when the write failed, and its content could not be
   * put back, so other keys may be missing from it. `copy` is where the server keeps the content the file had before,
   * for the owner to restore it from. */
  | { result: "file_incomplete"; host: string; user: string; copy: string; detail: string };

/** A private key the system's credential store did not remove, named so that the owner can remove the item there:
 * the service it is kept under and its account, the user and host it was kept for, and what the store said. */
export interface RemoteDevicePrivateKeyLeft {
  service: string;
  account: string;
  host: string;
  user: string;
  detail: string;
}

/** What taking this device's key back from an entry's server came to: its line on the server, and its private half
 * on this computer, which is removed whatever the server answered; `privateKeyLeft` is null where it is gone, or none
 * was kept. */
export interface RemoteDeviceKeyRemoval {
  line: RemoteDeviceKeyLine;
  privateKeyLeft: RemoteDevicePrivateKeyLeft | null;
}

/** An entry as it was saved, and what became of the device key the save gave up, once the owner had agreed to it. */
export interface RemoteDaemonSaved {
  entry: RemoteDaemonEntry;
  keyRemoval: RemoteDeviceKeyRemoval;
}

/** What the owner is asked before a save gives up the device key installed for its entry: why the key cannot serve the
 * entry as it would be saved (it signs in as another user, is no longer held to the host key the key was installed
 * under, or signs in another way), and the host and user the key is installed for. `confirmation` is sent with the same
 * save once the owner agrees; the shell asks again where the entry has changed since. */
export interface RemoteDaemonKeyGiveUp {
  reason: "account" | "host_key" | "sign_in";
  host: string;
  user: string;
  confirmation: string;
}

/** How a save ended: saved, or, with nothing changed anywhere, asking to give up the entry's device key first. */
export type RemoteDaemonSaveOutcome = RemoteDaemonSaved | { keyGiveUp: RemoteDaemonKeyGiveUp };

/** Per-invocation SSH update reports. Only the command result settles the connection. */
export type RemoteUpdateProgress =
  | { phase: "downloading"; downloaded: number; total?: number }
  | { phase: "installing" | "restarting" | "reconnecting" };

export interface RemoteDaemonConnectRequest {
  /** An explicit choice after the shell allowed SSH, carried through subsequent sign-in and update prompts. */
  switchToSsh?: boolean;
  id: string;
  /** The password (`auth` "password", or "device" to sign in again and reinstall the device key) or the text of the
   * private key (`auth` "keyText"); null for `auth` "auto" and "key", which ask for none. The shell never stores it. */
  secret: string | null;
  /** The passphrase of a key that has one: the key file's (`auth` "key") or the pasted key's (`auth` "keyText"). Absent
   * until the shell asks for it, and for every other `auth`. */
  passphrase?: string;
  /** The fingerprint the owner has just confirmed for a host with none pinned. */
  confirmFingerprint: string | null;
  /** What to do on the server before connecting: start its daemon, or update a daemon behind this application to this
   * application's version (`update`: offered only by `generation_mismatch`'s `updateOffered`, and done only for such a
   * daemon), restarting it into that version even where the restart interrupts work (`update_and_restart`: the owner's
   * answer to `restart_would_interrupt`). */
  action: "start" | "update" | "update_and_restart" | null;
  /** Hold the connection without opening a window, and have the shell open the daemon's own web interface in the system
   * browser (`opened_in_browser`), which skips the check that its version matches this application's. */
  browser: boolean;
  /** The owner's answer to `device_key_offered`: install this device's key, or do not and remember it. Absent while
   * the owner was not asked. */
  deviceKey?: boolean;
  /** The entry whose device key this connection signs in with, where the one connected to has none of its own yet: one
   * for the same user of the same computer at another address, which the owner chose. The shell checks the user, and the
   * server's host key against the one pinned for that entry, before it signs in; the connection is then asked about a key
   * of its own (`device_key_offered`). Sent with every request that is to use it, the answer's included; the shell keeps
   * it nowhere. */
  lentBy?: string;
}

/** Why the key of another entry (`lentBy`) was not used: that entry is not saved any more, has no key any more, or its
 * key cannot be read on this computer; its key is not known to have signed in itself, for a user and under a host key
 * still pinned, so nothing says whose key it is; it signs in as another
 * user (`lender`) than this one (`entry`); the server's host key is not the one pinned for it, so nothing was signed in
 * to; or the server does not accept the key. */
export type RemoteDaemonLentKeyProblem =
  | { reason: "gone" }
  | { reason: "not_proven" }
  | { reason: "account"; lender: string; entry: string }
  | { reason: "host_key"; expected: string; actual: string }
  | { reason: "refused" };

/** A session of a remote daemon that a restart would interrupt, as that daemon reports it: each field a string it may
 * fill with a value this app does not know (an unknown `status` or `agent`), and empty where it could not read the
 * session's record. */
export interface RemoteDaemonSession {
  id: string;
  title: string;
  /** Its status as the protocol names it (`working`, `waiting_user`, …). */
  status: string;
  /** Its agent, by its provider's id. */
  agent: string;
  /** The account it runs under: a name (empty for the agent's default account with no name of the owner's), or the
   * configuration directory of an account no longer kept (`path`); `null` where none is named. */
  account: { name: string; path: boolean } | null;
}

/** Public failure categories only. Invitations and transport diagnostics stay out of the UI. */
export type DirectFailure = "invalid" | "incompatible" | "offline" | "network" | "timeout" | "permission" | "key" | "mismatch" | "expired" | "rejected" | "revoked" | "cancelled" | "limited" | "disabled" | "replay_blocked" | "ssh_unavailable" | "internal";

export type DirectRequest =
  | { kind: "rename"; id: string; name: string }
  | { kind: "retry" | "remove"; id: string }
  | { kind: "inspect"; token: string; id: string | null; uri: string }
  | { kind: "start" | "wait" | "cancel"; token: string };

export type DirectReply =
  | { kind: "changed" }
  | { kind: "target"; name: string; origin: string; expiresAt: number }
  | { kind: "waiting"; code: string }
  | { kind: "paired"; id: string }
  | { kind: "cancelled" };

/** How a connection attempt ended. Only the shell can authorize a switch to SSH. */
export type RemoteDaemonConnectOutcome =
  | { outcome: "direct_failed"; reason: DirectFailure; sshFallback: boolean }
  /** The window is open, or the one already open for the entry was focused. */
  | { outcome: "opened" }
  /** The connection is held for the daemon's own web interface, which the shell has opened in the system browser (the
   * address carries the owner's key, so it never reaches the page); a shell that cannot open it answers `failed`.
   * Pressing the entry again opens it again. */
  | { outcome: "opened_in_browser" }
  | { outcome: "secret_needed"; kind: "password" | "passphrase" | "keyText" }
  | { outcome: "host_key_unknown"; fingerprint: string }
  | { outcome: "host_key_mismatch"; expected: string; actual: string }
  | { outcome: "unreachable"; detail: string }
  /** The host name could not be looked up, so nothing was asked of any server; `detail` is the resolver's message. */
  | { outcome: "host_not_found"; detail: string }
  /** The user's SSH config reaches the host through `keyword` ("ProxyJump" or "ProxyCommand"), which is not supported:
   * the host is not connected to directly. */
  | { outcome: "config_unsupported"; host: string; keyword: string }
  /** No user is given by the entry or the SSH config, and this computer's user name is not known. */
  | { outcome: "user_unknown" }
  | { outcome: "auth_failed"; detail: string }
  /** The server no longer accepts this device's key; the owner signs in as the entry did before the key, with `kind`, a
   * password or a pasted private key, and is then asked about the key as at a first connection. */
  | { outcome: "device_key_refused"; kind: "password" | "keyText" }
  /** This device's key was added for `user` at `host`, and the entry now signs in as another user, `signsInAs` (a changed
   * SSH config, say), so the key was not offered and stays as it is; the owner signs in with `kind`, as for
   * `device_key_refused`. */
  | { outcome: "device_key_elsewhere"; kind: "password" | "keyText"; host: string; user: string; signsInAs: string }
  /** The owner signed in with a password or a pasted private key, and is asked before this device's key is installed: a line
   * marked `mark` would be added to `file` for the user on the server. Nothing was written there and the connection was
   * ended; it is made again with the answer (`deviceKey`). */
  | { outcome: "device_key_offered"; mark: string; file: string }
  /** The key of the entry `lentBy` names was not used: nothing changed on the server, and nothing is connected. */
  | { outcome: "lent_key_unavailable"; problem: RemoteDaemonLentKeyProblem }
  /** The connection signed in with the key of the entry `lentBy` names, and the entry's own could not be installed: the
   * connection was ended. `lineLeft` is the line that may have stayed on a server that stopped answering; `locked` is there where nothing was
   * written because another change held the server's authorized keys. */
  | { outcome: "own_key_not_installed"; detail: string; lineLeft: { mark: string; file: string; host: string; user: string } | null; locked?: RemoteKeysLocked }
  | { outcome: "key_unreadable"; detail: string }
  | { outcome: "octoboardd_not_found"; tried: string[] }
  | { outcome: "no_daemon" }
  /** The host's `octoboardd` is the desktop application's, whose daemon runs only while the application does, and the
   * application is not running there. `detail` may be empty. */
  | { outcome: "application_not_running"; detail: string }
  | { outcome: "no_owner_endpoint"; detail: string }
  | { outcome: "endpoint_unreachable"; detail: string }
  /** The daemon speaks another protocol generation than this application. `updateOffered`: it is behind and updates
   * itself, so it can be updated to `localVersion` from here (`action` "update"). */
  | { outcome: "generation_mismatch"; remoteGeneration: number; localGeneration: number; remoteVersion: string; localVersion: string; updateOffered: boolean }
  /** An update installed `version` and left the daemon's restart into it for later, as the restart would interrupt
   * these sessions and shell terminals (`uncertain`: it may, the daemon could not tell), and may end
   * `unreachedShellTerminals` terminals it could not ask. The daemon still runs its own version, `remoteVersion`;
   * nothing is connected. */
  | { outcome: "restart_would_interrupt"; version: string; remoteVersion: string; uncertain: boolean; sessions: RemoteDaemonSession[]; shellTerminals: string[]; unreachedShellTerminals: number }
  /** An update failed and the daemon runs the version it did: `code` is `octoboardd update`'s (`no_release` where this
   * application's version has no server build, `busy`, `not_writable`, …), or `refused` or `restart_failed` for a
   * restart, `unsupported` or `failed`; `detail` is what the server said. `version` is the one it was updating to, and
   * `remoteVersion` the one the daemon ran when it started. */
  | { outcome: "update_failed"; version: string; remoteVersion: string; code: string; detail: string }
  | { outcome: "action_failed"; action: "start"; detail: string }
  | { outcome: "failed"; detail: string };

/** Whether an entry's window is open and its connection up, or being brought back after it dropped. An entry that
 * has no window is not connected, and is not reported. */
export type RemoteDaemonConnectionState = "connected" | "reconnecting";

export interface RemoteDaemonStatus {
  /** The reconnecting Direct window can switch to a configured SSH route on request. */
  sshFallback?: boolean;
  /** The entry it is a connection to; null where the one it was made for has been removed, or names another account or
   * server since. Such a connection is still held, and counted. */
  id: string | null;
  state: RemoteDaemonConnectionState;
  /** What holds the connection: the entry's window, or the system browser (`opened_in_browser`). */
  via: "window" | "browser" | "direct";
}

/** An outcome of a connection to the entry `id` that the Remote devices page has to show: a question or a failure. */
export interface RemoteDaemonHandedOutcome {
  id: string;
  outcome: RemoteDaemonConnectOutcome;
}

/** A saved remote daemon whose window a launch could not bring back because the daemon is of another protocol
 * generation, with that mismatch. Kept until a window shows the daemon, or it is removed or pointed elsewhere. */
export interface RemoteDaemonLeftBehind {
  id: string;
  outcome: Extract<RemoteDaemonConnectOutcome, { outcome: "generation_mismatch" }>;
}

export interface RemoteDaemonsCapability {
  direct?: (request: DirectRequest) => Promise<DirectReply>;
  list(): Promise<RemoteDaemonEntry[]>;
  /** The entries whose window is open; any other entry is not connected. */
  status(): Promise<RemoteDaemonStatus[]>;
  /** Calls `listener` when the list or a connection changed (an entry saved or removed, a remote window opened or
   * closed, a connection dropped or back), for the caller to read both again. Returns the unsubscribe. */
  onChanged(listener: () => void): () => void;
  /** Saves a new entry or changes one; rejects with the shell's reason when the entry is not valid. An entry with this
   * device's key installed keeps it at another address of the same account and server. A save the key cannot serve
   * resolves with what to ask the owner (`keyGiveUp`) and changes nothing; sent again with that question's
   * `confirmation` as `confirmed`, it saves the entry and then takes the key back, which may take seconds. */
  save(entry: RemoteDaemonEntryInput, confirmed?: string): Promise<RemoteDaemonSaveOutcome>;
  /** Removes an entry, its device key taken back from the server first, which may take seconds. */
  remove(id: string): Promise<RemoteDeviceKeyRemoval>;
  /** Turns this device's key on or off for an entry. Off takes an installed key back and keeps the entry, which then
   * signs in with a password until the owner chooses otherwise; on has the entry's next connection ask before
   * installing one. */
  setDeviceKey(id: string, enabled: boolean): Promise<RemoteDeviceKeyRemoval>;
  /** Connects and opens the window; resolves with how it ended, and may take seconds. Rejects only for a failure of the
   * command itself. The shell saves the pinned fingerprint itself once a confirmed first connection has authenticated.
   */
  connect(request: RemoteDaemonConnectRequest, onProgress?: (update: RemoteUpdateProgress) => void): Promise<RemoteDaemonConnectOutcome>;
  /** Ends a connection held for the browser, releasing its port and SSH connection, or closes the daemon's window,
   * which ends its connection. */
  disconnect(id: string): Promise<void>;
  /** Calls `listener` with what a connection asked for away from the Remote devices page (a menu's saved daemon) left
   * for it to show, those already waiting included; only the main window is given any. Returns the unsubscribe. */
  onHandedOver(listener: (items: RemoteDaemonHandedOutcome[]) => void): () => void;
  /** The saved daemons a launch left unconnected for a version mismatch. Read again on `onChanged`. */
  leftBehind(): Promise<RemoteDaemonLeftBehind[]>;
  /** Calls `listener` with the ids of the saved daemons a launch left unconnected for a version mismatch, once every
   * connection of that launch has ended, also when that was before this page listened; once per launch, and only the
   * main window is given any. Returns the unsubscribe. */
  onLaunchNotice(listener: (ids: string[]) => void): () => void;
  /** Calls `listener` when the Remote devices page is asked for (the Remote Devices menu item), also for a request made
   * before this page listened; only the main window is given any. Returns the unsubscribe. */
  onPageRequested(listener: () => void): () => void;
  /** Shows and focuses this computer's own window. */
  showMainWindow(): Promise<void>;
  /** Shows this computer's own window with Settings open on Updates, as the menu bar icon's Check for updates does. */
  showUpdates(): Promise<void>;
}

/** Picks the implementation once, at startup, from the environment the page is running in. */
export function selectPlatform(): PlatformAdapter {
  return inTauri() ? tauriPlatform() : browserPlatform();
}
