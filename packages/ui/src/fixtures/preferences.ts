import type { Language } from "../i18n/languages";
import type { PanelKind } from "../layout/panelKind";
import type { OwnerKind } from "../panels/stackState";
import { PREFERENCE_KEYS } from "../preferences/preferenceKeys";
import type { UpdateChannel } from "../platform";
import type { Overrides } from "../shortcuts/store";
import type { MarkdownStyle } from "../viewer/markdown/markdownStyle";

/** The user preferences a scenario starts from, each persisted in `localStorage` by the module the
 * key names. Anything not listed is unset, so the app's own default applies. The two choices the desktop shell holds
 * (`ShellSettings`) are not here: the shell keeps them, not `localStorage`. */
export interface Preferences {
  /** The docked sidebar is shown (default) or hidden by the user. */
  sidebarVisible?: boolean;
  /** Keep the right pane docked on wide screens (default), or float its open panels together. */
  asideDocked?: boolean;
  /** Chosen docked widths in pixels. */
  sidebarWidth?: number;
  asideWidth?: number;
  /** The right pane's panels per owner (a project, a console session's report): which kinds of panel
   * are open (none open is no pane) and their shares of its height. An owner left out has every one of
   * its kinds open, the app's default. */
  panelStacks?: Partial<Record<OwnerKind, { open: PanelKind[]; shares: Record<string, number> }>>;
  /** The project sessions, by id, whose Report panel the user has closed; a session left out has it open. */
  closedReportPanels?: string[];
  /** The ids of the question sets whose Questions card the user collapsed; a set left out has it expanded. */
  collapsedQuestionSets?: string[];
  /** The console the sidebar shows, and what is in focus mode. */
  sidebarConsole?: string;
  sidebarFocus?: `project:${string}` | `consoleSession:${string}`;
  /** Include console-bound sessions as cards in project focus; off by default. */
  projectFocusIncludeConsoleSessions?: boolean;
  /** What each project's browser is left at, by project id: the mode it opens in, how the Git mode lays
   * out its changes and whether it lists what is committed by commit. */
  projectBrowsers?: Record<string, { mode: "files" | "git"; layouts?: { changes?: "flat" | "tree" }; byCommit?: boolean }>;
  /** How a rendered Markdown document is styled; Tailwind, the original look, when unset. */
  markdownStyle?: MarkdownStyle;
  /** The layout diffs open in; unified when unset. */
  diffLayout?: "unified" | "split";
  /** The release channel the user chose; unset, the running build's default (Beta on a prerelease, else Stable). */
  updateChannel?: UpdateChannel;
  /** Whether the desktop application checks for updates by itself, on unless set to false. */
  updateAutoCheck?: boolean;
  /** The message composer below the terminal is shown; off, the app's default, when unset. */
  sessionComposer?: boolean;
  /** The height in pixels the user dragged the message composer's editor to; three lines when unset. */
  composerHeight?: number;
  /** The keyboard shortcuts the user has changed, by command; the others keep their defaults. */
  keyboardShortcuts?: Overrides;
}

/** A scenario's preference as its owner stores it: a structured one (the panel stacks) as the JSON
 * its owner parses, anything else as its string. */
export function storedPreference(value: NonNullable<Preferences[keyof Preferences]>): string {
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}

/** Sets what the app reads from `storage` as its modules load to a page's starting point: the theme the page was
 * asked for, the language, and each preference of `preferences`. The page runs it before it loads the app, since the
 * modules that own these read them as they are evaluated. Dropping what an earlier page left is the caller's. */
export function writeStartingPreferences(
  storage: Pick<Storage, "setItem">,
  { language, theme, preferences = {} }: { language: Language; theme: "light" | "dark"; preferences?: Preferences },
): void {
  storage.setItem(PREFERENCE_KEYS.theme, theme);
  storage.setItem(PREFERENCE_KEYS.language, language);
  for (const [name, value] of Object.entries(preferences)) {
    if (value !== undefined) storage.setItem(PREFERENCE_KEYS[name as keyof Preferences], storedPreference(value));
  }
}
