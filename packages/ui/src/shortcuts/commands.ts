import type { PlainMessageKey } from "../i18n/catalog";
import type { HostFacts } from "../platform/host";
import type { Binding } from "./binding";

/** Where the shortcuts are listed under, in the order of the list. */
export const SHORTCUT_GROUPS = ["navigation", "focus", "terminal", "application", "editing", "window"] as const;
export type ShortcutGroup = (typeof SHORTCUT_GROUPS)[number];

/** Which clients a shortcut exists on: `app` is the desktop app on any system, `macApp` that on macOS, and
 * `nativeMenu` where the shell has a native menu bar, whose items the page cannot take over: the system's editing and
 * window commands. A command both the menu and the page can handle (Open settings) is `always`. */
export type ShortcutAvailability = "always" | "app" | "macApp" | "nativeMenu";

/** What the current client has, which `isAvailable` tests a shortcut against: whether it is the desktop app (the
 * platform adapter's `kind`), with a native menu or not. */
export interface ClientCapabilities {
  desktopApp: boolean;
  nativeMenu: boolean;
  host: Pick<HostFacts, "os">;
}

/** What `clientCapabilities` reads of the platform adapter. */
export type ClientPlatform = { kind: "tauri" | "browser"; appMenu?: object; host: Pick<HostFacts, "os"> };

/** The capabilities of the client `platform` (the platform adapter) is, for `isAvailable`. */
export function clientCapabilities(platform: ClientPlatform): ClientCapabilities {
  return { desktopApp: platform.kind === "tauri", nativeMenu: platform.appMenu !== undefined, host: platform.host };
}

export function isAvailable(availability: ShortcutAvailability, client: ClientCapabilities): boolean {
  switch (availability) {
    case "always": return true;
    case "app": return client.desktopApp;
    case "macApp": return client.desktopApp && client.host.os === "macos";
    case "nativeMenu": return client.nativeMenu;
  }
}

export interface ShortcutCommand {
  id: string;
  label: PlainMessageKey;
  group: ShortcutGroup;
  binding: Binding;
  availability: ShortcutAvailability;
  /** The user can bind it to another key. The others are listed so every key is in one place. */
  rebindable: boolean;
}

const primary = (code: string, modifiers: Omit<Binding, "code" | "primary"> = {}): Binding => ({ code, primary: true, ...modifiers });

/** The commands the user can rebind, in the order they are listed in, with their defaults. The console-session
 * switch's are Control with Tab on every keyboard (`ctrl`): ⌃Tab on an Apple one, Ctrl+Tab elsewhere, where the
 * platform's other modifier, the Windows key, has Tab for the system's Task View.
 *
 * Focus mode's are ⌥⌘→ and ⌥⌘← (Ctrl+Alt+→ and Ctrl+Alt+← elsewhere): ⌘ or Ctrl with an arrow, Alt with one and ⇧⌘ with
 * one move the caret or select in terminals and text fields, while ⌥⌘ with an arrow is taken by neither the
 * application nor the programs in its terminals, and an arrow types no character under AltGr (which Ctrl+Alt is on
 * Windows). GNOME keeps Ctrl+Alt+← and → for its workspaces, so in a browser there they never reach the page, and Chrome
 * on macOS takes ⌥⌘← and ⌥⌘→ for the previous and next tab. So in a browser a press that would not change focus mode
 * keeps its default for the browser, while stopped short of the terminal, which would send it to the agent; the desktop
 * app has no tabs and takes every press, since a key it lets through can make the system beep
 * (`sidebar/focusShortcut.tsx`). */
const REBINDABLE = [
  { id: "back", label: "settings.shortcuts.command.back", group: "navigation", binding: primary("BracketLeft"), availability: "macApp" },
  { id: "forward", label: "settings.shortcuts.command.forward", group: "navigation", binding: primary("BracketRight"), availability: "macApp" },
  { id: "nextConsoleSession", label: "settings.shortcuts.command.nextConsoleSession", group: "navigation", binding: { code: "Tab", ctrl: true }, availability: "app" },
  { id: "previousConsoleSession", label: "settings.shortcuts.command.previousConsoleSession", group: "navigation", binding: { code: "Tab", ctrl: true, shift: true }, availability: "app" },
  { id: "enterFocusMode", label: "settings.shortcuts.command.enterFocusMode", group: "focus", binding: primary("ArrowRight", { alt: true }), availability: "always" },
  { id: "exitFocusMode", label: "settings.shortcuts.command.exitFocusMode", group: "focus", binding: primary("ArrowLeft", { alt: true }), availability: "always" },
  { id: "increaseTerminalFontSize", label: "settings.shortcuts.command.increaseTerminalFontSize", group: "terminal", binding: primary("Equal"), availability: "always" },
  { id: "decreaseTerminalFontSize", label: "settings.shortcuts.command.decreaseTerminalFontSize", group: "terminal", binding: primary("Minus"), availability: "always" },
  { id: "resetTerminalFontSize", label: "settings.shortcuts.command.resetTerminalFontSize", group: "terminal", binding: primary("Digit0"), availability: "always" },
  { id: "newSession", label: "settings.shortcuts.command.newSession", group: "application", binding: primary("KeyN"), availability: "always" },
  { id: "quickCreate", label: "settings.shortcuts.command.quickCreate", group: "application", binding: primary("KeyN", { shift: true }), availability: "always" },
  { id: "findInFiles", label: "settings.shortcuts.command.findInFiles", group: "application", binding: primary("KeyF", { shift: true }), availability: "always" },
  { id: "openSettings", label: "settings.shortcuts.command.openSettings", group: "application", binding: primary("Comma"), availability: "always" },
] as const satisfies readonly Omit<ShortcutCommand, "rebindable">[];

export type CommandId = (typeof REBINDABLE)[number]["id"];

/** Find: its key acts in the file viewer (find in the file) and in the Settings dialog (the search field), nowhere
 * else, so it is listed for no other command to take. The viewer's dialog matches the key by hand (`isFind`,
 * `viewer/find/useFind.ts`), held to this entry by a test; the Settings dialog matches it from here. */
export const FIND_BINDING: Binding = primary("KeyF");

/** Opening the image or file whose chip the composer's caret sits next to, in the file viewer, as a press on the chip
 * does: the composer matches it in its editor (`composer/SessionComposer.tsx`). ⌘⇧O (Ctrl+Shift+O elsewhere) is taken by
 * no send key the composer offers (Enter, ⌘ Enter, Shift Enter for a new line), by no other key listed here, and by no
 * key the editor binds itself. */
export const OPEN_ATTACHMENT_BINDING: Binding = primary("KeyO", { shift: true });

/** The keys the window, the native menu or one view owns, listed but not changeable. Every other key is matched through
 * `matchesCommand`; only a key here that a view outside `shortcuts/` owns is compared by hand (Find in `viewer/`, F6 in
 * `layout/`, which may not import `shortcuts/`), and its test builds the key press from this entry so the two cannot
 * part. */
const FIXED = [
  { id: "nextRegion", label: "settings.shortcuts.command.nextRegion", group: "navigation", binding: { code: "F6" }, availability: "always" },
  { id: "previousRegion", label: "settings.shortcuts.command.previousRegion", group: "navigation", binding: { code: "F6", shift: true }, availability: "always" },
  { id: "undo", label: "settings.shortcuts.command.undo", group: "editing", binding: primary("KeyZ"), availability: "nativeMenu" },
  { id: "redo", label: "settings.shortcuts.command.redo", group: "editing", binding: primary("KeyZ", { shift: true }), availability: "nativeMenu" },
  { id: "cut", label: "settings.shortcuts.command.cut", group: "editing", binding: primary("KeyX"), availability: "nativeMenu" },
  { id: "copy", label: "settings.shortcuts.command.copy", group: "editing", binding: primary("KeyC"), availability: "nativeMenu" },
  { id: "paste", label: "settings.shortcuts.command.paste", group: "editing", binding: primary("KeyV"), availability: "nativeMenu" },
  { id: "selectAll", label: "settings.shortcuts.command.selectAll", group: "editing", binding: primary("KeyA"), availability: "nativeMenu" },
  { id: "find", label: "settings.shortcuts.command.findAnywhere", group: "editing", binding: FIND_BINDING, availability: "always" },
  { id: "openAttachment", label: "settings.shortcuts.command.openAttachment", group: "editing", binding: OPEN_ATTACHMENT_BINDING, availability: "always" },
  { id: "hide", label: "settings.shortcuts.command.hide", group: "window", binding: primary("KeyH"), availability: "nativeMenu" },
  { id: "hideOthers", label: "settings.shortcuts.command.hideOthers", group: "window", binding: primary("KeyH", { alt: true }), availability: "nativeMenu" },
  { id: "fullScreen", label: "settings.shortcuts.command.fullScreen", group: "window", binding: primary("KeyF", { other: true }), availability: "nativeMenu" },
  { id: "minimize", label: "settings.shortcuts.command.minimize", group: "window", binding: primary("KeyM"), availability: "nativeMenu" },
  { id: "closeWindow", label: "settings.shortcuts.command.closeWindow", group: "window", binding: primary("KeyW"), availability: "nativeMenu" },
  { id: "quit", label: "settings.shortcuts.command.quit", group: "window", binding: primary("KeyQ"), availability: "nativeMenu" },
] as const satisfies readonly Omit<ShortcutCommand, "rebindable">[];

/** The id of any listed command, rebindable or not. */
export type ShortcutCommandId = CommandId | (typeof FIXED)[number]["id"];

export const REBINDABLE_COMMANDS: readonly (ShortcutCommand & { id: CommandId })[] = REBINDABLE.map((command) => ({ ...command, rebindable: true }));

export const FIXED_COMMANDS: readonly (ShortcutCommand & { id: ShortcutCommandId })[] = FIXED.map((command) => ({ ...command, rebindable: false }));

/** Every listed command, grouped in list order. */
export const ALL_COMMANDS: readonly (ShortcutCommand & { id: ShortcutCommandId })[] = [...REBINDABLE_COMMANDS, ...FIXED_COMMANDS];

export function isCommandId(id: string): id is CommandId {
  return REBINDABLE_COMMANDS.some((command) => command.id === id);
}

export function defaultBinding(id: CommandId): Binding {
  return REBINDABLE_COMMANDS.find((command) => command.id === id)!.binding;
}

/** Whether the command `id` exists on the client `platform` (the platform adapter) is: the one rule every place that
 * takes a command's keys itself goes by. */
export function commandExists(id: CommandId, platform: ClientPlatform): boolean {
  const { availability } = REBINDABLE_COMMANDS.find((command) => command.id === id)!;
  return isAvailable(availability, clientCapabilities(platform));
}
