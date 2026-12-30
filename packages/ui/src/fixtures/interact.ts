import { EditorView } from "@codemirror/view";
import { CalendarDate, createCalendar, DateFormatter, toCalendar, type CalendarIdentifier } from "@internationalized/date";

import { FIXTURE_AGENTS } from "./fixtureProviders";
import { gitBadgeAriaLabel, gitFailureLabel, gitFailureShown } from "../git/gitStatusLabel";
import { translatorFor, type MessageArgs, type MessageKey } from "../i18n/catalog";
import type { Language } from "../i18n/languages";
import { maxWidthQuery } from "../components/hooks/breakpoint";
import { tokenMarker, type MentionChip } from "../composer/draftSegments";
import { panelId } from "../panels/stackState";
import type { PanelKind } from "../layout/panelKind";
import type { Agent, AgentAvailability, Event as DaemonEvent, GitStatus } from "../protocol";
import { statusLabel } from "../sessions/sessionLabel";
import { type ShownStatusKind } from "../sessions/sessionStatus";
import { eventKey, type Binding, type ModifierHost } from "../shortcuts/binding";
import type { Daemon, State } from "../store";
import { isMemoryChangeEvent } from "../store/memoryListeners";
import { withStatus } from "./builders";
import type { FixtureDaemon } from "./fixtureDaemon";
import type { TerminalElement } from "../terminal/terminalTextView";
import { readHost } from "../platform/host";
import { renderedCodeRange, shadowRootsIn } from "../viewer/code/rendererDom";
import { STATUS_LABELS, type StatusKey } from "../viewer/statusMarks";
import { partSelector, segmentSelector } from "../primitives";

/** Everything a pressable thing is looked up among. A hand-built row is a `role="button"`, a tag
 * in a tag group is a `role="row"`, and a checkbox or radio is its (visually hidden) input: pressing
 * the label HeroUI draws it in does not toggle it. The `summary` of a `details` is a disclosure's
 * control, such as a third-party licenses row (an error alert's "Error details" is a button). */
const PRESSABLE =
  "button, [role=button], [role=menuitem], [role=menuitemradio], [role=tab], [role=option], [role=row], a[href], input[type=checkbox], input[type=radio], summary, [role=separator][tabindex]";

/** What a mouse press focuses: the controls a browser focuses on a click, a disabled one excepted. */
const FOCUSABLE = "[tabindex]:not([disabled]), button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary";

/** Every status a status glyph can show: the keys of a record typed by `ShownStatusKind`, so a status added to the app
 * fails type checking here rather than leaving a hover step refusing its tooltip. */
const SHOWN_STATUSES = Object.keys({
  waiting_user: 0,
  dormant: 0,
  paused: 0,
  done: 0,
  idle: 0,
  delegated: 0,
  background: 0,
  working: 0,
  starting: 0,
  switching: 0,
  reconnecting: 0,
  unknown: 0,
  interrupted: 0,
  archived: 0,
} satisfies Record<ShownStatusKind, 0>) as ShownStatusKind[];

/** What a marker or badge can show: every status but archived, which a session no longer shows a marker for. */
const MARKER_STATUSES = SHOWN_STATUSES.filter((status) => status !== "archived");

/** A menu item, whichever way it is checked: what a menu's rows are looked up among. */
const MENU_ITEM = "[role=menuitem], [role=menuitemradio]";

/** The name a control is found by: its `aria-label` or its text. A button or menu item can take
 * its name from `aria-labelledby`. Select triggers keep their displayed text as the fallback, since
 * React Aria combines the field's label and its displayed value in `aria-labelledby`. A checkbox,
 * radio or switch uses the text of its own label or the element it names beside it. A `Matcher`
 * receives this name without the accessible names of nested images. */
function nameOf(element: Element): string {
  let label: string | undefined;
  const menuItem = element.matches(MENU_ITEM);
  const button = element.matches("button, [role=button]");
  const opensListbox = element.getAttribute("aria-haspopup") === "listbox";
  if (menuItem || (button && !opensListbox)) {
    const labelledBy = element.getAttribute("aria-labelledby");
    if (labelledBy) {
      label = labelledBy.split(/\s+/).map((id) => element.ownerDocument.getElementById(id)?.textContent?.trim()).filter(Boolean).join(" ") || undefined;
    }
    // The menu label excludes its trailing keyboard hint and description.
    if (!label && menuItem) label = element.querySelector(partSelector.itemLabel)?.textContent ?? undefined;
  }
  if (element instanceof HTMLInputElement) {
    // A switch's label may hold only its control, with the words in a sibling it is labelled by.
    const labelledBy = element.getAttribute("aria-labelledby");
    label = element.labels?.[0]?.textContent || (labelledBy ? element.ownerDocument.getElementById(labelledBy)?.textContent : undefined) || undefined;
  }
  return withoutFormatting(element.getAttribute("aria-label") ?? label ?? element.textContent ?? "").trim();
}

/** The text of `node` as assistive technology reads it: what sits in an `aria-hidden` subtree is left out,
 * so a label that shows a shorter text and carries the full name apart (`TextInput`'s `labelContent`)
 * reads as that name alone. */
function accessibleText(node: Node): string {
  if (node instanceof Element && node.getAttribute("aria-hidden") === "true") return "";
  if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? "";
  return Array.from(node.childNodes, accessibleText).join("");
}

/** A text without its invisible formatting characters (Unicode category Cf: the bidi isolates U+2066 to U+2069 that the app
 * puts round a value substituted into a sentence, the direction marks a localized date carries). They are invisible, so a
 * step names a control, and reads a segment, without them. */
function withoutFormatting(text: string): string {
  return text.replace(/\p{Cf}/gu, "");
}

/** What a tooltip says in words: its text without the key caps (`kbd`) of a shortcut it shows beside its label, which
 * follow the platform and the user's bindings, so a step names the words and not the keys. */
function tooltipWords(tooltip: Element): string {
  const copy = tooltip.cloneNode(true) as Element;
  copy.querySelectorAll("kbd").forEach((cap) => cap.remove());
  return withoutFormatting(copy.textContent ?? "").trim();
}

/** The text of a session agent mark's tooltip that has no list: the agent's name, then the account as
 * a badge, whose comma only assistive technology reads (`StatusBadge`). */
function agentTooltipText(agent: string, account: string | undefined): string {
  return account === undefined ? agent : `${agent}, ${account}`;
}

/** What a session agent mark's labelled-list tooltip says, as `Claude Code | Account: Work | Model:
 * Opus 5.5 | Effort: high`: the agent's name, then each label with its value, in the window's language,
 * with the account left out for a session that recorded none. */
function agentDetailsText(t: Ui["t"], agent: string, details: AgentDetails): string {
  const rows = [
    ...(details.account === undefined ? [] : [[t("session.agentTooltip.account"), details.account]]),
    [t("session.agentTooltip.model"), details.model],
    [t("session.agentTooltip.effort"), details.effort],
  ];
  return [agent, ...rows.map(([label, value]) => `${label}: ${value}`)].join(" | ");
}

/** The same text read off the open tooltip: the first line of the box holding the list is the agent, and each `dt` pairs with its
 * `dd`. A tooltip with no list reads as its whole text, which no expectation matches. */
function shownAgentDetails(tooltip: Element | null): string {
  const list = tooltip?.querySelector("dl");
  if (!tooltip || !list) return withoutFormatting(tooltip?.textContent ?? "").trim();
  const agent = list.parentElement?.firstElementChild?.textContent ?? "";
  const rows = Array.from(list.querySelectorAll("dt"), (term) => `${term.textContent}: ${term.nextElementSibling?.textContent ?? ""}`);
  return withoutFormatting([agent, ...rows].join(" | ")).trim();
}

/** The values a session agent mark's list tooltip shows. */
export type AgentDetails = { account?: string; model: string; effort: string };

/** The name a region or panel is given by `aria-labelledby` (the text of the element it names) or `aria-label`, with
 * bidi isolates removed and trimmed; `undefined` where it has neither. */
function labelledNameOf(doc: Document, element: Element): string | undefined {
  const label = element.getAttribute("aria-labelledby");
  const name = label ? doc.getElementById(label)?.textContent : element.getAttribute("aria-label");
  return name == null ? undefined : withoutFormatting(name).trim();
}

/** What a date, time or date and time field's segments are typed, from `YYYY-MM-DD`, `HH:MM` or `YYYY-MM-DDTHH:MM`: the
 * digits each of the date's segments takes, in the calendar the language writes it in, and the time's hour (of 24, which
 * a field with a day period segment shows as 12 hours) and minute. A segment is typed as a number without padding,
 * since a leading zero would only be one more key to press. */
function temporalParts(value: string, language: Language): { date: Record<string, string>; hour?: number; minute?: number } {
  const [datePart, timePart] = value.includes("T") ? value.split("T") : /^\d{4}-/.test(value) ? [value, undefined] : [undefined, value];
  const date = datePart === undefined ? undefined : /^(\d{4})-(\d{2})-(\d{2})$/.exec(datePart);
  const time = timePart === undefined ? undefined : /^(\d{2}):(\d{2})$/.exec(timePart);
  if ((datePart !== undefined && !date) || (timePart !== undefined && !time)) throw new Error(`${value} is not YYYY-MM-DD, HH:MM or YYYY-MM-DDTHH:MM`);
  const parts: { date: Record<string, string>; hour?: number; minute?: number } = { date: {} };
  if (date) {
    // The field counts years in the language's own calendar.
    const own = toCalendar(new CalendarDate(Number(date[1]), Number(date[2]), Number(date[3])), createCalendar(new DateFormatter(language).resolvedOptions().calendar as CalendarIdentifier));
    parts.date = { month: String(own.month), day: String(own.day), year: String(own.year) };
  }
  if (time) Object.assign(parts, { hour: Number(time[1]), minute: Number(time[2]) });
  return parts;
}

/** The language's own AM or PM, as a day period segment shows it. */
function dayPeriodWord(language: Language, pm: boolean): string {
  const at = new Date();
  at.setHours(pm ? 12 : 0);
  return withoutFormatting(new Intl.DateTimeFormat(language, { hour: "numeric", hour12: true }).formatToParts(at).find((part) => part.type === "dayPeriod")?.value ?? "");
}

/** The first letter of the language's AM or PM, which is what a day period segment is typed. */
function dayPeriodLetter(language: Language, pm: boolean): string {
  return Array.from(dayPeriodWord(language, pm))[0] ?? "";
}

/** The kinds of segment a date or time field holds, to name the one a failed step found blank. */
const SEGMENT_TYPES = ["era", "year", "month", "day", "hour", "minute", "second", "dayPeriod"];

/** An exact name or a test of the name. There is no pattern: a pattern is written in one human
 * language and matches nothing in the others, and a name that is not copy (a branch, a file) is a
 * string or a test of its own. */
export type Matcher = string | ((name: string) => boolean);

/** A test of the name that says what it looks for, which is what a failed step reports in place of
 * the test's source. */
export const describing = (description: string, test: (name: string) => boolean): Matcher =>
  Object.assign(test, { toString: () => description });

function matches(matcher: Matcher, name: string): boolean {
  return typeof matcher === "string" ? name === matcher : matcher(name);
}

/** Whether a control can be pressed: not disabled, and not inside an inert subtree (the rail that has left a
 * phone-width window, say), which no pointer reaches either. */
const isEnabled = (element: Element): boolean =>
  !element.hasAttribute("disabled") && element.getAttribute("aria-disabled") !== "true" && !element.closest("[inert]");

/** What wraps a tooltip's trigger. */
const TOOLTIP_TRIGGER = partSelector.tooltipTrigger;

/** The agent terminal in the centre, which the terminal steps act on: the Terminal panel's shell
 * terminals are xterm instances too, and must not be matched in its place. */
const AGENT_TERMINAL = '[data-region="terminal"]';

export const POLL_MS = 50;
/** What the sidebar's drawer is given to finish sliding in, after its toggle is pressed. */
const DRAWER_SETTLE_MS = 300;
/** How long a lookup that finds only a same-named control in the closed drawer waits before opening it: the control it
 * names may merely be slow to render outside the drawer, and the drawer must not open for it. */
const DRAWER_REACH_AFTER_MS = 200;
/** What the sidebar's closed drawer holds inert: the sidebar itself and, below the phone breakpoint, the rail. */
const DRAWER_REGIONS = '[data-region="sidebar"], [data-region="rail"]';
export const TIMEOUT_MS = 5000;
/** For a dialog that opens a file in the viewer, whose code is loaded the first time one is shown (a lazy
 * chunk the gallery's dev server serves unbundled): on a heavily loaded machine that takes seconds. */
const VIEWER_LOAD_TIMEOUT_MS = 30_000;

/** The app's global `--tooltip-delay`: a tooltip opens this long after the pointer comes to rest
 * on its trigger. */
export const TOOLTIP_DELAY_MS = 500;
/** Left after the delay for the tooltip to mount, be placed and finish fading in. */
export const TOOLTIP_SHOW_MS = 500;

/** A part of the window that a step can be confined to, for a control whose name is shared between parts: an update
 * action offered both on the rail and in the bottom update notice. */
export type UiRegion = "rail" | "update";

/**
 * What a scenario's steps drive the mounted app with: they press controls the way a user would, by
 * name, so a dialog or a view that lives in component state opens through the app's own code. Names
 * are looked up in the language the window is in (`t`), so a step reads the same in every language.
 * A step may also move the fixture daemon itself (`dropConnection`), for a state the app's own
 * controls cannot be driven into.
 */
export interface Ui {
  /** The catalog's message in the window's language, without bidi isolates, for naming a control. */
  t: <K extends MessageKey>(key: K, ...args: MessageArgs<K>) => string;
  /** The language the window is in, for a name the window formats instead of taking from the catalog (a weekday from
   * `Intl`, which a step has no message to name). */
  language: Language;
  /** The sidebar row of the session titled exactly `title` (so "Hub" is not "Hub 2"), not its
   * actions menu — a hub session's row included, since it is an ordinary session row. */
  session: (title: string) => Matcher;
  /** The row of the change to the file `name` in the Git mode's change list, whatever else it says
   * after its status (where a rename came from, that it is selected). `name` is the file's display
   * base name (`wireBaseName`, so an escaped `%25` is written `%`) and `status` the kind of change,
   * which the row says in the window's language. Rows are told apart by name and status only: a file
   * that is both staged and unstaged has two rows named alike, and this takes the first. */
  changeRow: (name: string, status: StatusKey) => Matcher;
  /** Presses the control named `matcher`, waiting for it to appear: the first in document order,
   * except that a control standing inside another of the same name wins over the one around it (a
   * section heading is a `role="row"` band holding the button that folds it, and pressing the band
   * does nothing). Mind a name that exists twice side by side: a tag already picked in the filter is
   * on the sidebar's heading row (earlier in the DOM) and in the filter picker, so pressing it
   * again to unpick it would hit the sidebar row. `region` disambiguates an update action offered both on the rail and
   * in the bottom update notice. */
  press: (matcher: Matcher, region?: UiRegion) => Promise<void>;
  /** Presses the control named `matcher` inside the first row `row` names that holds one (as `press` finds a row), for a
   * control that every row of a list names alike, such as the icon-only Delete of an archived session's row; a row of the
   * same name elsewhere that holds none (the session's row in the sidebar) is passed over. */
  pressInRow: (row: Matcher, matcher: Matcher) => Promise<void>;
  /** Presses the menu item named `matcher` (a plain item or a choice: `menuitem` or `menuitemradio`), for a name an open menu shares with a control elsewhere on the page (the
   * Settings item of an account's menu, and the rail's Settings button). */
  pressMenuItem: (matcher: Matcher) => Promise<void>;
  /** Presses the tab named `matcher`, for a name a tab shares with a control before it in the page (the import review's
   * "Agent accounts" tab and the checkbox of that name above the tab bar). */
  pressTab: (matcher: Matcher) => Promise<void>;
  /** Presses the control named `matcher` with a finger: the touch pointer events a touch screen sends, then the
   * click that follows. For a control that opens its text in a popover on a touch, pen or virtual press and
   * shows it as a tooltip on mouse hover and keyboard focus, such as a help tip's "?": a real mouse press opens
   * nothing and Enter or Space keep the focus tooltip, so a scenario of the popover needs a touch. (`press`
   * clicks without pointer events, which is a virtual press: it opens the popover too, but is no touch.) It
   * returns once that popover is up, and fails if none opens, which also catches a control with no touch
   * popover. */
  touchPress: (matcher: Matcher) => Promise<void>;
  /** Brings the right-pane panel of the toggle `kind` names into view where it is not yet: below the phone breakpoint
   * its panels float and none is open until its toggle is pressed, where a docked window has it open already, so this
   * presses the "Show" toggle when there is one and does nothing when the panel is shown. A step that presses a control
   * in a panel starts with it, after the session is selected, so that the scenario runs at any width the page's
   * control picks; a closed panel's content is not in the page, so nothing else finds it. */
  showPanel: (kind: "files" | "terminal" | "report") => Promise<void>;
  /** Closes an open sidebar overlay: a phone's Hide sessions toggle closes its card, while the
   * medium-width Show sessions button only reveals it, so Escape closes that floating card.
   * A docked or already hidden sidebar is left alone. */
  closeDrawer: () => Promise<void>;
  /** Swipes a finger sideways across the middle of the window, `toward` the edge at the start or the end of the
   * line (the left or the right edge in left-to-right text, the other way round in right-to-left, as the document's
   * `dir` says): the touch
   * events the window's swipe gesture reads, sent to the element under the finger's start, which is the terminal,
   * the drawer's scrim or the panel's card, as it would be for a finger there. Only what the app does with a
   * swipe at a phone's width (opening or closing the sidebar's drawer or a floating panel) follows, and the step
   * returns once the slide has settled. */
  swipe: (toward: "start" | "end") => Promise<void>;
  /** Taps the status glyph at the end of the top bar's breadcrumb with a finger and leaves the popover it
   * opens up, as `touchPress` does. The glyph is the one named `role="img"` in the bar, as
   * `hoverTopBarStatus` finds it; fails while no session is selected or the tap opens no popover. */
  tapTopBarStatus: () => Promise<void>;
  /** `press` with the platform's shortcut modifier (⌘, or Ctrl elsewhere) down for the press alone, as a user
   * pressing a control with the key held does: for what the modifier changes when the page has not seen it held
   * (a new-session "+", whose quick form a press with the modifier runs). */
  pressWithModifier: (matcher: Matcher) => Promise<void>;
  /** Presses the control named `matcher` inside the card of the `kind` panel, for a name two panels
   * share (each has its own close), where `press` would take the first in the stack. */
  pressInPanel: (kind: PanelKind, matcher: Matcher) => Promise<void>;
  pressInDiff: (matcher: Matcher) => Promise<void>;
  /** Presses every control named `matcher` that is there when the first appears, in document order:
   * for controls that keep one name whatever their state, such as the disclosures of a dialog's
   * options, where pressing the name twice would fold the first again. */
  pressEach: (matcher: Matcher) => Promise<void>;
  /** Opens a row’s context menu at a point within the named control. */
  contextMenu: (matcher: Matcher) => Promise<void>;
  /** Opens the terminal's edit menu once the terminal has rendered its output: at a fixed point of the
   * screen, or, given `text` (as `hoverTerminalUrl` takes it), on that link once xterm has it under the pointer,
   * for the item the menu offers over a path link. Fails if the text is not a link. */
  terminalContextMenu: (text?: string) => Promise<void>;
  /** Focuses the rendered agent terminal without sending input or changing its selection. */
  focusTerminal: () => Promise<void>;
  /** Starts dragging a file over the agent terminal and leaves the drag there, as when a file is held over the window: the
   * terminal view gets its drop-target look (`data-file-drop`: the accent ring and the tint over the view), which stays until a
   * step or the viewer moves the drag on. Waits until the terminal takes input, which is when it accepts a drag. */
  dragFileOverTerminal: () => Promise<void>;
  /** Drops files on the agent terminal, as a drop from the system's file manager does: each is a file of `bytes` (1 by default)
   * of no image type, so it is uploaded as an attachment. Waits as `dragFileOverTerminal` does, and leaves no drag over the
   * terminal afterwards. */
  dropFilesOnTerminal: (files: Array<{ name: string; bytes?: number }>) => Promise<void>;
  /** Drops files on the message composer, as a drop from the system's file manager does in a browser: each is a file of
   * `bytes` (1 by default) of the media type `type` (none by default), which the composer places at its caret as chips
   * that wait for the file to be sent to the daemon. Waits for the composer to be there and leaves no drag over it
   * afterwards. */
  dropFilesOnComposer: (files: Array<{ name: string; bytes?: number; type?: string }>) => Promise<void>;
  /** Writes a message into the message composer's editor, as a paste of the user's does, in place of what it holds and
   * with the caret at its end: a string is text, a mention (as a `MessageSegment` carries it) a chip. Waits for the
   * composer's editor to be there. */
  writeInComposer: (parts: ReadonlyArray<string | MentionChip>) => Promise<void>;
  /** Waits until the program in the agent terminal has switched mouse reporting on, which lands a moment after its
   * output is first drawn. Put it before a step that reads the mode once, such as the edit menu opening. */
  terminalMouseReporting: () => Promise<void>;
  /** Presses the button that submits the open dialog, waiting for it to appear and be enabled: for a
   * dialog whose confirming button is named as a control behind it, which `press` would find first.
   * A disabled button (`isDisabled`, such as Confirm before a `typeToConfirm` word is typed) is
   * waited out by its native `disabled` attribute, which HeroUI sets beside `data-disabled`. */
  confirm: () => Promise<void>;
  /** Moves focus onto the scroll region named `name`, with the keyboard as its source, so that the
   * focus ring is drawn as it is for a user who tabbed there. Some regions are always there (the
   * crash screen's stack, the file viewer's reading surfaces); others only while their content
   * overflows the window, and are not found in a window tall enough to hold it: a dialog's body,
   * named by the dialog's title, and the startup screen's message. A step cannot press Tab itself:
   * a script's key event moves nothing. */
  tabToRegion: (name: Matcher) => Promise<void>;
  /** Opens the context menu of the scroll region named `name` (as `tabToRegion` finds it) at its centre, for a
   * region that is not a pressable control, such as the file viewer's text surfaces. */
  contextMenuRegion: (name: Matcher) => Promise<void>;
  /** Waits for a control to be rendered without focusing or activating it. */
  waitForControl: (matcher: Matcher) => Promise<void>;
  /** Waits until the page holds `text`, for a state that has no control to wait on (an empty state, a field's error, a
   * count); bidi isolates are ignored. */
  waitForText: (text: string) => Promise<void>;
  /** Waits until `look` holds of the page, for a condition no other step names; `what` says what never came, when it
   * does not. */
  waitUntil: (look: (doc: Document) => boolean, what: string) => Promise<void>;
  /** Waits until the code frame named `name` (a scroll region, as `tabToRegion` finds it) has drawn its highlighted
   * code: the renderer draws it a moment after the frame is there, and a step that selects the code (Select All)
   * before then selects nothing. Fails if the frame never draws any, which also catches one that holds plain text. */
  codeDrawn: (name: Matcher) => Promise<void>;
  /** Selects the text of the scroll region named `name` (as `tabToRegion` finds it) from the start of `from`, in the
   * document's own text, to the end of `to`, in the code of one of its highlighted blocks, which stands in a shadow root
   * of its own: the selection a drag from the one into the other makes. It waits for both, the code until it is
   * highlighted: the highlighted tokens replace the plain drawing, and a selection in that goes with it. Tab to the region
   * first: WebKit drops a selection made while the surface is not focused. */
  selectIntoCode: (name: Matcher, from: string, to: string) => Promise<void>;
  /** Scrolls a named grid, tree or list box to a settled offset without moving keyboard focus. */
  scrollCollection: (name: Matcher, top: number) => Promise<void>;
  /** Scrolls the tab panel named `name` (a Settings section, by its tab's name) to a settled offset without moving
   * keyboard focus: the first element inside it that scrolls vertically, the section's own scroller. An offset past
   * the end is clamped, and content that fits is left where it is, so a window wide or tall enough to hold the
   * section needs no other handling. */
  scrollPanel: (name: Matcher, top: number) => Promise<void>;
  /** Scrolls the scroll region named `name` (as `tabToRegion` finds it) to a settled offset without moving keyboard
   * focus, for a page that scrolls as a whole, the scheduled task's, whose region is named by the task. An offset past
   * the end is clamped, and content that fits is left where it is. */
  scrollRegion: (name: Matcher, top: number) => Promise<void>;
  /** Moves the pointer onto the indicator inside the first control named `host`, waiting for the
   * control to appear, and leaves it there, for the tooltip that shows only while the pointer is
   * on it. It returns once the app's tooltip delay has passed and the tooltip is up. The indicator
   * is the control's first `role="img"` descendant, which `nameOf` leaves out of the control's
   * name, so `host` names the control as everywhere else. It dispatches no matching `pointerout`,
   * so a second call leaves both indicators hovered. It drives react-aria's hover state
   * (`data-hovered`, `isHovered`) and not CSS `:hover`: what is built with a `hover:` or
   * `group-hover/<name>:` utility shows nothing under it, and the scenario passes all the same. */
  hoverIndicator: (host: Matcher) => Promise<void>;
  /** Moves the pointer onto the status glyph of the sidebar session row named `row`
   * (`session(title)`) and leaves it there, as `hoverIndicator` does. The row's glyph is decorative,
   * so it has no `role="img"` for `hoverIndicator` to find; it is taken as the row's first visible
   * element child (past the hidden press-target button every `TreeRow` leads with) when that is a
   * tooltip trigger, which is how `SessionRow` lays it out. A row whose glyph carries no tooltip
   * (focus mode's card) fails rather than match the agent mark's trigger further along. */
  hoverRowStatus: (row: Matcher) => Promise<void>;
  /** Shows the status glyph's tooltip on a Remote devices row and checks its localized text. */
  hoverRemoteDeviceStatus: (row: Matcher, status: string) => Promise<void>;
  /** Moves the pointer onto the status glyph of the session titled `title` in the open confirmation
   * dialog's callout list, and leaves it there, as `hoverIndicator` does. Unlike a sidebar row's,
   * that glyph is the named `role="img"` and the list row's first element child. Fails while no
   * dialog lists such a session, and also when the tooltip that opens is not a status's: a glyph
   * drawn without a tooltip is the same `role="img"` first child, so the step would otherwise pass
   * over one that opens nothing. */
  hoverCalloutStatus: (title: string) => Promise<void>;
  /** Moves the pointer onto the agent icon of the session titled `title` in the open confirmation
   * dialog's callout list, and leaves it there, as `hoverIndicator` does: the list row's second
   * element child, after the status glyph. Fails while no dialog lists such a session, and also
   * unless the tooltip open afterwards names `agent` and, as a badge after it, `account`: an
   * icon drawn without a tooltip has no trigger to hover, so it is reported as not found, and a
   * tooltip left up from the status glyph beside it (hovered earlier, and never left) would
   * otherwise be taken for this one's. */
  hoverCalloutAgent: (title: string, agent: string, account?: string) => Promise<void>;
  /** Moves the pointer onto the status glyph at the end of the top bar's breadcrumb and leaves it
   * there, as `hoverIndicator` does. The glyph's tooltip trigger is the one named `role="img"`
   * in the bar; fails while no session is selected. */
  hoverTopBarStatus: () => Promise<void>;
  /** Moves the pointer onto the status marker of the collapsed project row or the focus mode
   * switch strip chip named `host`, and leaves it there, as `hoverIndicator` does. The marker is
   * decorative and the last tooltip trigger in either, so it is taken as that; the step fails if
   * the tooltip that opens is not a status's (an expanded row, which draws no
   * marker, has none to hover), rather than leave whatever else was hovered up. The row's git badge
   * is a `role="presentation"` trigger as well, and the two are told apart by nothing but their
   * order in the row: the badge comes before the marker (`ProjectNode.tsx`), which `hoverGitBadge`
   * avoids by matching the state glyph instead. */
  hoverStatusMarker: (host: Matcher) => Promise<void>;
  /** Moves the pointer onto the first control named `matcher` and leaves it there, as `hoverIndicator`
   * does, for a control whose own tooltip (a `Tooltip` of the control kind, or the `tooltip` / `unavailable`
   * of a `Button`, `Switch` or `Checkbox`) repeats its accessible name, such as a rail avatar's. Without
   * `tooltip` it is not for a control whose tooltip says something else (an actions button, a pane toggle): the step
   * fails unless the tooltip that opens is the control's name, so hovering one whose tooltip stays shut (a rail avatar
   * while the hidden sidebar can float in, where the pointer floats the sidebar instead) is not passed over. `tooltip`
   * is for a control whose tooltip says something else than its name (an unavailable control's reason, which it also
   * reaches): the step then fails unless the tooltip that opens reads it. A shortcut's key caps shown beside the words
   * are not part of what is compared. `region` looks only inside that part of the window, as `press` does, for
   * controls that share a name between the rail and the update notice. */
  hoverTooltip: (matcher: Matcher, tooltip?: string, region?: UiRegion) => Promise<void>;
  /** Moves the pointer onto the first control named `host` and leaves it there, for a control that
   * floats a panel in while the pointer rests on it (the rail's quota entry), and returns once the
   * dialog named `panel` is up. Fails if none opens, which also catches a control whose panel needs a
   * press. The pointer's events are those of a mouse, so the panel is the hovered one and no press
   * pins it. */
  hoverPanel: (host: Matcher, panel: Matcher) => Promise<void>;
  /** Moves the mouse pointer onto the status mark (a `StatusMark`'s button, of any tone) or help tip's "?" named
   * `matcher`, any button that opens a popover hint, and leaves it there, for the popover that opens after the pointer has rested on it, with no focus moved. It returns
   * once that mark's own popover is up and fails if none opens, or if what opens is the press form (`aria-modal` not
   * `"false"`): a press, which `press` makes, is the other way to open it. Inside a floating panel, hover
   * the panel first, as the pointer then goes from one to the other without leaving. */
  hoverStatusMark: (matcher: Matcher) => Promise<void>;
  /** Taps the status mark or help tip named `matcher` with a finger, as a touch screen sends it, and returns once that mark's
   * popover is up in its press form (modal, focus inside). A mouse click opens nothing on a mark, so this is how a
   * person who cannot hover opens it (the keyboard's Enter is the other: `focusControl`, then `key`); `press` is a
   * virtual press and opens it too, but is no input a person has. Fails if none opens, or if what opens is the
   * hover form. */
  touchPressStatusMark: (matcher: Matcher) => Promise<void>;
  /** Moves the pointer onto the first control named `toggle`, the toggle of a pane that is closed or
   * hidden (the sidebar's with the docked sidebar hidden, or a panel kind's with no panel open),
   * which floats the pane in over the content, then on to the pane (the right pane's first card), which
   * keeps it there for as long as the pointer rests on it, as a user would reach its content; no
   * tooltip is left up over it. It returns once the floating pane has finished fading in. Fails if
   * no pane floats in, which also catches a toggle whose pane is docked. With `mobilePanel`,
   * phone widths open that single card instead, since the group hover trigger is absent there. */
  floatPane: (toggle: Matcher, mobilePanel?: "files" | "terminal" | "report") => Promise<void>;
  /** Moves the pointer onto the first control named `host` and leaves it there, as `hoverIndicator`
   * does, for a control whose tooltip is anchored to it rather than linked to it (a resize handle's,
   * or an agent tab's that is not installed), mounted only while the pointer is on the control and
   * portalled out of it, so its name says nothing of the tooltip and it is found by its
   * `data-anchored-tooltip` mark. It fails unless the tooltip that opens reads `tooltip`, which also
   * catches a control drawn without a tooltip (nothing opens) and another control's tooltip. `tooltip`
   * is the text as the window shows it, with a chip's text in place. */
  hoverAnchored: (host: Matcher, tooltip: string) => Promise<void>;
  /** Moves the pointer onto the label of the menu item named `item`, enabled or disabled, and leaves it
   * there, for the tooltip of a label clipped by the menu's width. The pointer goes to the label's content (what
   * `partSelector.itemLabel` holds), not to the item: the tooltip is that content's, and a real pointer
   * reaches it only where the label lets it through. The tooltip is the anchored shape, found as in
   * `hoverAnchored`, and the step fails unless it reads `tooltip`, which also catches a label that is
   * not clipped (nothing opens). A label that holds more than one line (a title with an identifier beneath
   * it) has the tooltip on one of them: `line` names it by its text, and the pointer goes to the innermost
   * element of the label that reads exactly that, as a real pointer lands on the line itself. */
  hoverMenuLabel: (item: Matcher, tooltip: string, line?: Matcher) => Promise<void>;
  /** Moves the pointer onto the status letter of the change row named `row` and leaves it there, as
   * `hoverIndicator` does, for the tooltip that names `status`. The letter is `aria-hidden` and its
   * tooltip is the anchored shape, which is mounted only while the pointer is on the letter and is
   * portalled out of the row, so it is found among the tooltips by its `data-anchored-tooltip` mark and
   * not by the row; the step fails if the one that opens is not `status`'s word, which also catches
   * a letter drawn without a tooltip (nothing opens) and a row of another status than the one named.
   * A name that spells the row out in English fails in the other languages, so the row is named
   * with `changeRow`, which builds it in the window's own. */
  hoverChangeStatus: (row: Matcher, status: StatusKey) => Promise<void>;
  /** Moves the pointer onto the status chip of the open file viewer's title, the one that reads `status`'s
   * word, and leaves it there, for the tooltip it carries where there is more to say than the word (a
   * conflict's kind, which is the subject's own wording, so the step takes no text to compare). The chip is
   * `aria-hidden` inside the trigger of its indicator tooltip, so it is found by its word among the
   * title's chips and the pointer reaches the trigger from it. It fails if no chip reads the word, or if
   * no tooltip opens that the dialog's heading repeats in its name as the detail. */
  hoverTitleStatus: (status: StatusKey) => Promise<void>;
  /** Presses the hovered status letter without moving the pointer or sending pointerleave. Fails
   * if its anchored tooltip survives the press that opens the change viewer. */
  pressChangeStatus: (row: Matcher) => Promise<void>;
  /** Moves the pointer onto one part of the branch badge whose state is `status`, and leaves it
   * there, as `hoverIndicator` does. The badge has one tooltip for the glyph, branch and fixed
   * counts. Only the branch line fades and runs, so which of glyph or line the pointer
   * lands on is the scenario's to choose (`over`); it fails where the badge has no line, such as a
   * lone glyph, and where it has no glyph, which a failed check that is idle draws as its failure
   * mark outside the tooltip (`openGitFailure`). With `row` it is the badge of the sidebar project row
   * named `row`, whose own name must fold the badge's sentence in; without it, the badge in focus
   * mode's header, found by its own name. It fails unless the tooltip that opens is that sentence
   * exactly, which also takes a `status` that is not the one on screen. A badge that says "No commits
   * yet" in visible text, or a failed read with no branch, nothing in flight and no counts, which shows
   * the failure mark alone, has no tooltip, and fails here rather than hover the status marker
   * beside it. */
  hoverGitBadge: (status: GitStatus, over: "glyph" | "line", row?: Matcher) => Promise<void>;
  /** Presses the failure mark of a git badge with a finger and returns once its popover is up in its
   * press form (modal, focus inside), holding the reason, the remedy and, for a failure with Git's own text, that text. With `row` it is
   * the mark of the sidebar project row named `row`, found by its own name among the row's controls;
   * without it, the one in the sidebar (focus mode's header). Fails if there is no such mark, which also
   * catches a status that did not fail, or if what opens is not a popover. */
  openGitFailure: (row?: Matcher) => Promise<void>;
  /** Moves the pointer onto the context size of the session card or row named `row` and leaves it
   * there, as `hoverIndicator` does, for the context window card. The size is the `role="img"`
   * trigger whose name starts with the "Context" heading, which a card's status glyph does not, so
   * a card or row with no size (hidden, or none reported) fails there, naming `row`. The step then
   * fails if the tooltip that opens does not carry the card's "Context window" title. */
  hoverSessionContext: (row: Matcher) => Promise<void>;
  /** Moves the pointer onto the relative time of the session card or row named `row` and leaves it there,
   * as `hoverIndicator` does, for the tooltip that writes out the session's dates in full. The time is
   * the `role="img"` trigger that holds a `time` element, so a card or row with none (an archive row
   * with no archive time) fails there, naming `row`. The step then fails if the tooltip that opens does
   * not have the lines the session has: "Archived …" above "Created …" with `archived`, "Created …"
   * alone without. */
  hoverSessionDates: (row: Matcher, archived: boolean) => Promise<void>;
  /** Moves the pointer onto the agent's mark of the session row or focus mode card named `row`
   * (`session(title)`) and leaves it there, as `hoverIndicator` does, for the tooltip that names `agent`
   * and lists the account (`details.account`, left out for a session that recorded none), the model and
   * the effort. The mark is the last tooltip trigger drawn as a bare glyph; it fails if the tooltip that
   * opens says anything else. */
  hoverSessionAgent: (row: Matcher, agent: string, details: AgentDetails) => Promise<void>;
  /** Moves the pointer onto the project filter's conditions on the Projects heading's line and
   * leaves it there, as `hoverIndicator` does, for the tooltip that carries the whole filter. The
   * strip is the box around the keyword and tag groups; it carries a tooltip only while it is
   * clipped, so the step fails when none opens, which is a filter that fits. It also fails when the
   * tooltip that opens does not hold the strip's chips, naming both. */
  hoverFilterConditions: () => Promise<void>;
  /** Moves the pointer onto the terminal's text `text` (a run of one terminal row, as the fake terminal
   * draws it, not copy) and leaves it there, for the tooltip an OSC 8 hyperlink there puts up with
   * its real target. Fails if no tooltip opens, which is also what a run of text that is not a
   * hyperlink gives. */
  hoverTerminalLink: (text: string) => Promise<void>;
  /** Moves the pointer onto the terminal's text `text`, as `hoverTerminalLink` does, for a plain-text
   * address, which has no tooltip but is underlined, on every row it spans, under the pointer.
   * Fails if the terminal does not show the pointer cursor of a link once the pointer is there. */
  hoverTerminalUrl: (text: string) => Promise<void>;
  /** Clicks the terminal's text `text`, once the pointer on it shows the pointer cursor of a link, as
   * `hoverTerminalUrl` waits for, and returns when a dialog is up over the window, for a file path
   * that opens in the file viewer (or the error alert of one that cannot be opened). Fails if the text is not a link or no dialog opens. */
  clickTerminalLink: (text: string) => Promise<void>;
  /** Moves focus onto the first control named `matcher`, waiting for it to appear, with the keyboard
   * as its source, so that the focus ring is drawn as it is for a user who tabbed there, and a key
   * pressed next goes to it: for a row of a list, which a press would open rather than focus. A control marked
   * `aria-disabled` (unavailable, yet focusable, with its reason as a tooltip) is found too, after the enabled ones,
   * since focusing presses nothing. */
  focusControl: (matcher: Matcher) => Promise<void>;
  /** Presses `key` on the focused control, for what a user closes or confirms with the keyboard. */
  key: (key: string) => Promise<void>;
  /** Presses the key combination `binding` on the focused control, with the modifiers it stands for on this
   * platform (⌘ for `primary` on an Apple keyboard, Ctrl elsewhere), for a shortcut the page records or matches. */
  chord: (binding: Binding) => Promise<void>;
  /** Focuses the text field named `label` (its `aria-label`, or its label's text as assistive technology
   * reads it; the message composer's editor is one), waiting for it to appear, so `type` has one to fill. */
  focus: (label: string) => Promise<void>;
  /** Moves the pointer onto the text field named `label` (found as `focus` finds it) and leaves it there, for a
   * tooltip the field shows while hovered, anchored to it and portalled out as in `hoverAnchored`. It fails unless
   * the tooltip that opens reads `tooltip`, which also catches a field drawn without one. */
  hoverField: (label: string, tooltip: string) => Promise<void>;
  /** Types `text` into the focused field, waiting for a field to take focus, and replaces what it holds (in the message
   * composer's editor, as typing does, the caret at its end). */
  type: (text: string) => Promise<void>;
  /** Sets the date, time or date and time field named `label` (its visible label, or the `aria-label` of its group) to
   * `value`, as `YYYY-MM-DD`, `HH:MM` or `YYYY-MM-DDTHH:MM`, waiting for the field to appear. A segmented field is not a
   * text field: each of its segments is filled by what it holds (year, month, day, hour, minute), however the window's
   * language orders them, and a 12-hour language's day period is chosen from its own AM and PM, so one step reads the
   * same in every language. The year is entered in the calendar the language writes (Buddhist for Thai). Fails when a
   * segment is left blank afterwards, which is a value the field refused. */
  fillDateTime: (label: string, value: string) => Promise<void>;
  /** Waits for `ms`, for an animation to settle. */
  wait: (ms: number) => Promise<void>;
  /** Drops the control connection with its automatic attempts already spent — the banner's Retry
   * offer — for a state only reachable once the window is showing something: a scenario that
   * starts at `closed` answers no request, so nothing a step would open over it, the file viewer
   * among them, ever lists. */
  dropConnection: () => Promise<void>;
  /** Changes which agents are added and which are installed while the window shows something, for what only a
   * state that changes under an open dialog reaches (the last agent removed elsewhere, a tool uninstalled): a
   * second window, or the machine, did it. Each is left as it was when not given; an agent not in `installed` is
   * then not installed. */
  setAgents: (change: { added?: Agent[]; installed?: Agent[] }) => Promise<void>;
  /** Archives the session `id` while the window shows something, for what only a session that ends under an open
   * dialog reaches (a hub session archived from a second window while a new session was being set up to report
   * to it). Fails if the window has no such session. */
  archiveSession: (id: string) => Promise<void>;
  /** Applies daemon events to the store, in order, as the connection does for those the daemon broadcasts, so a
   * collection changes under an open view the way another window or the machine changes it (an account added, a
   * terminal closed there). An event may be written as a function of the store's state by then, for a whole-list
   * event that must keep the rest of the list; such a function answers `null` when the daemon would send nothing at
   * that state (a deletion of pages that are not there), so no event the daemon never sends reaches the store. A change
   * to a memory (`memory_saved`, `memories_deleted`), which the store does not hold, is delivered to what shows
   * the memory, and recorded in what the fixture daemon holds, as the connection does; it needs the gallery's fixture
   * daemon. It returns once the changes have had time to animate. */
  daemonEvents: (...events: (DaemonEvent | ((state: State) => DaemonEvent | null))[]) => Promise<void>;
}

/** An interaction run once the app is mounted, to reach state that lives in a component (a dialog,
 * the archive view, which session is selected) rather than in the store. */
export type Step = (ui: Ui) => Promise<void>;

/** A selector for the icon the badge's tooltip trigger draws for `status` (`GitBadge.tsx` chooses it: a check, a pull
 * or push in flight, a detached `HEAD`, else a branch): the lucide icon by the name it gives its class, or the layer's
 * spinner's drawing for a transfer. A failed check that is idle draws none there: the failure mark
 * (`openGitFailure`) stands in for it outside the trigger. */
function gitGlyphOf(status: GitStatus): string | undefined {
  if (status.activity === "checking") return "svg.lucide-refresh-cw";
  if (status.activity !== "idle") return `${partSelector.spinner} > svg`;
  if (gitFailureShown(status)) return undefined;
  return status.detached ? "svg.lucide-git-commit-horizontal" : "svg.lucide-git-branch";
}

/** What react-aria marks `data-exiting` while it plays an element's exit transition, and removes the
 * element when that ends. */
const EXITING = "[data-exiting]";

/**
 * Waits for what is closing to be gone, and says what stays if something does. An exit transition
 * that never ends leaves the thing it was removing on screen for good (a settings section left
 * behind by the one picked after it, because a scroll-driven animation on the panel never finishes),
 * and a capture taken afterwards looks like any other, so the page reports it instead.
 */
export async function stuckExit(doc: Document): Promise<string | undefined> {
  for (let waited = 0; waited <= TIMEOUT_MS; waited += POLL_MS) {
    if (!doc.querySelector(EXITING)) return undefined;
    await new Promise<void>((resolve) => setTimeout(resolve, POLL_MS));
  }
  const stuck = doc.querySelector(EXITING);
  if (!stuck) return undefined;
  const text = (stuck.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 40);
  return `<${stuck.tagName.toLowerCase()}> beginning “${text}”`;
}

/**
 * Waits, for at most `limit` ms, until the page's finite animations and transitions have ended, so a
 * capture taken once the page is ready shows the settled view rather than a frame of a dialog still
 * easing to its height. Infinite animations (a spinner) are part of a view and are not waited for,
 * and neither are scroll-driven ones, which end only when the user scrolls.
 */
export async function settleMotion(doc: Document, limit: number): Promise<void> {
  if (typeof doc.getAnimations !== "function") return;
  const running = () =>
    doc.getAnimations().filter((animation) => {
      if (animation.playState !== "running" || !(animation.timeline instanceof DocumentTimeline)) return false;
      return Number.isFinite(animation.effect?.getComputedTiming().endTime);
    });
  const spent = new Promise<void>((resolve) => setTimeout(resolve, limit));
  for (let pending = running(); pending.length > 0; pending = running()) {
    const ended = await Promise.race([Promise.allSettled(pending.map((animation) => animation.finished)).then(() => true), spent.then(() => false)]);
    if (!ended) return;
  }
}

/** How a step's press reaches the page: `virtual`, a bare `click()` as assistive technology sends it (the default), or `mouse`, as
 * a person's mouse does, which leaves the focus where a click puts it and draws no keyboard focus ring. */
export type PressInput = "virtual" | "mouse";

/** The steps' driver for the page `doc`. `host` says which key is the shortcut modifier for a step that presses it (a chord, a
 * click that carries it): the machine the page runs on by default, the scenario's own host in the gallery. With `input: "mouse"`
 * the presses of `press` and the steps built on it are mouse presses, for a picture that must not show a keyboard ring. */
export function createUi(doc: Document, language: Language, daemon?: Daemon | FixtureDaemon, host: ModifierHost = readHost(), options: { input?: PressInput } = {}): Ui {
  const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

  /** Whether the window uses the single-panel tablet layout. A document whose stylesheet does not declare the
   * breakpoint (a unit test's) is never narrow. */
  const mobile = (): boolean => {
    try {
      return (doc.defaultView ?? window).matchMedia(maxWidthQuery("tablet")).matches;
    } catch {
      return false;
    }
  };

  /** Docking follows the app's actual pane layout rather than a fixed viewport breakpoint.
   * A fixture driver without an app root falls back to the declared breakpoint. */
  const sidebarFloats = (): boolean => {
    const layout = doc.querySelector("[data-sidebar-dockable]");
    return layout ? layout.getAttribute("data-sidebar-dockable") === "false" : mobile();
  };

  /** Whether the last lookup (`findAll`) found nothing it could press but did find, in the sidebar's closed drawer,
   * what it was looking for. When the sidebar cannot dock its session rows are in the drawer and, at tablet widths
   * and narrower, the rail too, both inert until the drawer is open; a step names such a control as it would in a docked
   * window, and `waitFor` then opens the drawer, as the person pressing the toggle first would, so that no step needs
   * to know the window's width. It does so only once the lookup has found nothing else for `DRAWER_REACH_AFTER_MS`,
   * so a control that is merely slow to render is not met by a drawer opened for a same-named one inside it. */
  let inClosedDrawer = false;

  /** The names the sidebar toggle goes by, as the page shown names what the sidebar lists: sessions, or the tasks or devices
   * of the pages that take its place. */
  const sidebarToggleNames = (kind: "show" | "hide"): string[] => [t(`titleBar.sidebar.${kind}`), t(`titleBar.scheduledTasks.${kind}`), t(`titleBar.devices.${kind}`)];

  /** Presses the sidebar toggle that opens the drawer, if the window has it closed. */
  const openDrawer = async (): Promise<void> => {
    inClosedDrawer = false;
    const show = sidebarToggleNames("show");
    await clickWhenFound(() => find((name) => show.includes(name)), `The drawer holds a control to press, but nothing is named ${show.join(" or ")} to bring it in`);
    // The drawer slides in over the 240ms of its transition; a pointer put on a control still moving opens no tooltip.
    await wait(DRAWER_SETTLE_MS);
  };

  /** Polls for what `look` finds, up to the timeout, so a step can name something a press or a
   * render has not yet brought into the page. */
  const waitFor = async <T>(look: () => T | undefined, missing: string | (() => string), timeout = TIMEOUT_MS): Promise<T> => {
    for (let waited = 0; waited <= timeout; waited += POLL_MS) {
      const found = look();
      if (found !== undefined) return found;
      if (inClosedDrawer && waited >= DRAWER_REACH_AFTER_MS) await openDrawer();
      else await wait(POLL_MS);
    }
    throw new Error(typeof missing === "string" ? missing : missing());
  };

  /** Clicks what `look` finds once it is there; with `modifier` the click carries the shortcut modifier, whether
   * or not the page has seen it held. */
  const clickWhenFound = async (look: () => HTMLElement | undefined, missing: string, modifier = false): Promise<void> => {
    const element = await waitFor(look, missing);
    if (modifier) {
      element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 0, metaKey: host.modifier === "meta", ctrlKey: host.modifier === "control" }));
    } else if (options.input === "mouse") pressAs(element, "mouse");
    else element.click();
    // A submenu a click opens closes again shortly unless the pointer is on its trigger, which a
    // click never places. Put it there afterwards — before the click, the same events do not hold
    // it open — so the submenu stays to be seen or pressed, as it does for a pointer.
    if (element.getAttribute("aria-haspopup") === "menu") {
      const box = element.getBoundingClientRect();
      const init: PointerEventInit = {
        bubbles: true,
        cancelable: true,
        pointerType: "mouse",
        clientX: box.x + box.width / 2,
        clientY: box.y + box.height / 2,
      };
      for (const type of ["pointermove", "pointerover", "pointerenter"]) element.dispatchEvent(new PointerEvent(type, init));
    }
    // The press's own effects (a menu opening, a dialog mounting) land on the next frames.
    await wait(150);
  };

  /** The text field named `label`: its `aria-label`, or the text of its label as assistive technology reads it. The
   * message composer's editor (CodeMirror's content element) is one, named by its `aria-label`. */
  const findTextField = (label: string): HTMLInputElement | HTMLTextAreaElement | HTMLElement | undefined => {
    const named = (name: string | null | undefined) => name != null && withoutFormatting(name).trim() === label;
    const input = Array.from(doc.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea")).find((input) =>
      named(input.getAttribute("aria-label")) || named(input.labels?.[0] ? accessibleText(input.labels[0]) : null),
    );
    return input ?? Array.from(doc.querySelectorAll<HTMLElement>(".cm-content[aria-label]")).find((editor) => named(editor.getAttribute("aria-label")));
  };

  /** The editor view of the element CodeMirror draws the message composer's text in. */
  const editorViewOf = (element: Element | null): EditorView | undefined => (element instanceof HTMLElement && element.matches(".cm-content") ? EditorView.findFromDOM(element) ?? undefined : undefined);
  /** Replaces the whole text of `view` with `text`, the caret at its end, as typing or a paste does. */
  const replaceEditorText = (view: EditorView, text: string, userEvent: "input.type" | "input.paste") => {
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text }, selection: { anchor: text.length }, userEvent });
  };

  /** The date or time field named `label` (the element round its label and segments), by its visible label or the
   * `aria-label` of the group holding its segments. */
  const findTemporalField = (label: string): HTMLElement | undefined =>
    Array.from(doc.querySelectorAll<HTMLElement>(partSelector.temporalField)).find((field) => {
      const shown = field.querySelector(partSelector.fieldLabel);
      const named = shown ? accessibleText(shown) : field.querySelector("[role=group][aria-label]")?.getAttribute("aria-label");
      return named != null && withoutFormatting(named).trim() === label;
    });

  const findAll = (matcher: Matcher, root: ParentNode = doc): HTMLElement[] => {
    inClosedDrawer = false;
    const named = Array.from(root.querySelectorAll<HTMLElement>(PRESSABLE)).filter((element) => isEnabled(element) && matches(matcher, nameOf(element)));
    if (named.length === 0 && root === doc) {
      if (sidebarFloats()) {
        inClosedDrawer = Array.from(root.querySelectorAll<HTMLElement>(PRESSABLE)).some((element) => {
          const away = element.closest("[inert]");
          return away !== null && away.matches(DRAWER_REGIONS) && !element.hasAttribute("disabled") && matches(matcher, nameOf(element));
        });
      }
    }
    // A control that stands inside another of the same name is the one to press: a section heading
    // is a `role="row"` band holding the button that folds it, and the band does nothing.
    return named.filter((element) => !named.some((other) => other !== element && element.contains(other)));
  };
  const find = (matcher: Matcher): HTMLElement | undefined => findAll(matcher)[0];
  /** What `look` finds inside `region`'s root, for a step confined to a part of the window. When the root is there but
   * `look` finds nothing in it because the root is inert (the rail while the drawer is closed), the lookup is flagged
   * as `inClosedDrawer`, so `waitFor` opens the drawer instead of failing. `look` runs after the flag is cleared
   * (`findAll` clears it), so it must leave the flag alone. */
  const inRegion = (region: UiRegion, look: (root: ParentNode) => HTMLElement | undefined): HTMLElement | undefined => {
    const root = doc.querySelector<HTMLElement>(`[data-region="${region}"]`);
    const control = root ? look(root) : undefined;
    if (!control && root?.hasAttribute("inert")) inClosedDrawer = true;
    return control;
  };
  /** The control named `matcher` that is unavailable (`aria-disabled`) but not disabled: it stays focusable and under the
   * pointer, for its tooltip with the reason, and takes no press, so only the steps that focus or hover it reach it, and
   * `find` leaves it be. A natively disabled control, or one in an inert subtree, is not found. */
  const findUnavailable = (matcher: Matcher, root: ParentNode = doc): HTMLElement | undefined =>
    Array.from(root.querySelectorAll<HTMLElement>(PRESSABLE)).find((element) =>
      element.getAttribute("aria-disabled") === "true" && !element.hasAttribute("disabled") && !element.closest("[inert]") && matches(matcher, nameOf(element)));
  /** The focusable scroll region named `matcher`. */
  const findRegion = (matcher: Matcher): HTMLElement | undefined =>
    Array.from(doc.querySelectorAll<HTMLElement>("[role=region][tabindex]")).find((element) => {
      const name = labelledNameOf(doc, element);
      return name != null && matches(matcher, name);
    });
  /** Raises the context menu at the centre of `element` and lets the menu open. */
  const rightClick = async (element: HTMLElement): Promise<void> => {
    const box = element.getBoundingClientRect();
    element.dispatchEvent(new MouseEvent("contextmenu", {
      bubbles: true, cancelable: true, button: 2,
      clientX: box.x + box.width / 2, clientY: box.y + box.height / 2,
    }));
    await wait(300);
  };
  /** The menu item named `matcher`, disabled or not: a disabled item is a row a pointer cannot press, not one to skip.
   * Items in an inert subtree stay out, as everywhere else. */
  const findMenuItem = (matcher: Matcher): HTMLElement | undefined =>
    Array.from(doc.querySelectorAll<HTMLElement>(MENU_ITEM)).find((element) => !element.closest("[inert]") && matches(matcher, nameOf(element)));

  /** Holds a drag of files over the agent terminal until it shows its drop target: the view only takes a drag
   * once the terminal accepts input, which lands after its first output, so the drag is offered again until it is taken. */
  const holdFilesOverTerminal = async (files: Array<{ name: string; bytes?: number }>): Promise<{ view: HTMLElement; dragged: DataTransfer }> => {
    const dragged = new DataTransfer();
    for (const { name, bytes = 1 } of files) dragged.items.add(new File([new Uint8Array(bytes)], name, { type: "application/octet-stream" }));
    const view = await waitFor(() => {
      const found = doc.querySelector<HTMLElement>(`${AGENT_TERMINAL}[data-terminal-surface]`);
      found?.dispatchEvent(new DragEvent("dragenter", { bubbles: true, cancelable: true, dataTransfer: dragged }));
      return found?.hasAttribute("data-file-drop") ? found : undefined;
    }, "The agent terminal took no dragged file");
    return { view, dragged };
  };

  /** Puts the pointer on the terminal's text `text`, waiting for a row that holds it. `away` is a point on
   * another row, for a pointer that must leave this one: the nearest row that holds no text, else a neighbour. */
  const pointTerminalText = async (
    text: string,
  ): Promise<{ screen: Element; clientX: number; clientY: number; away: { clientX: number; clientY: number } }> => {
    // The text comes from the terminal's buffer, which says the same under the DOM renderer and
    // under WebGL (whose `.xterm-rows` is empty), and the pointer goes to a cell computed from the
    // screen's box. xterm finds the link under the pointer from the coordinates of a `mousemove`
    // alone.
    const found = await waitFor(() => {
      const view = (doc.querySelector(`${AGENT_TERMINAL} .xterm`) as TerminalElement | null)?.octoboardTerminalText;
      if (!view) return undefined;
      for (let y = 0; y < view.rows(); y++) {
        const col = view.row(y).indexOf(text);
        if (col >= 0) return { view, col, y, length: text.length };
      }
      // In a narrow window the text wraps: a row is a screen's width of cells, so the rows read end to end say where it
      // begins, and the pointer goes on its first row, where the link starts.
      const cols = view.cols();
      const joined = Array.from({ length: view.rows() }, (_, y) => view.row(y)).join("");
      const at = joined.indexOf(text);
      if (at >= 0) return { view, col: at % cols, y: Math.floor(at / cols), length: Math.min(text.length, cols - (at % cols)) };
      return undefined;
    }, `No terminal row holds ${text}`);
    const screen = doc.querySelector(`${AGENT_TERMINAL} .xterm-screen`);
    if (!screen) throw new Error("The terminal has no screen");
    const box = screen.getBoundingClientRect();
    const cellWidth = box.width / found.view.cols();
    const cellHeight = box.height / found.view.rows();
    const at = { clientX: box.x + (found.col + found.length / 2) * cellWidth, clientY: box.y + (found.y + 0.5) * cellHeight };
    const rows = Array.from({ length: found.view.rows() }, (_, y) => y).filter((y) => y !== found.y);
    const blank = rows.filter((y) => found.view.row(y).trim() === "").sort((a, b) => Math.abs(a - found.y) - Math.abs(b - found.y))[0];
    const awayRow = blank ?? (found.y > 0 ? found.y - 1 : found.y + 1);
    const away = { clientX: at.clientX, clientY: box.y + (awayRow + 0.5) * cellHeight };
    screen.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, ...at }));
    return { screen, ...at, away };
  };

  /** Puts the pointer on the terminal's text `text` and waits for xterm to give its link pointer
   * cursor, which it does whichever renderer draws the underline. A link may not exist yet: a file
   * path is one only once the daemon has answered for it, a moment after the text is drawn, and a
   * busy page is slow to get there. The app has xterm ask again about the cell under a resting pointer
   * once the answer arrives, so a pointer left on the path sees the link appear; the wait is on that
   * cursor, not on a timer. Until it shows, the pointer also leaves the row and comes back: xterm keeps
   * a row's replies for as long as the pointer stays on it, and the app asks again only when an answer
   * changes what is a link, so text drawn or redrawn onto the row the pointer already rests on, with its
   * answer already known (or a URL, which never gets an answer), is asked about only this way. The text
   * is found again each time, since a busy page can redraw it elsewhere (the terminal redraws at its
   * settled width). */
  const pointOnTerminalLink = async (text: string) => {
    for (let waited = 0; waited <= TIMEOUT_MS; waited += POLL_MS) {
      const at = await pointTerminalText(text);
      await wait(POLL_MS);
      if (doc.querySelector(`${AGENT_TERMINAL} .xterm-cursor-pointer`)) return at;
      at.screen.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, ...at.away }));
    }
    throw new Error(`Hovering ${text} in the terminal did not give xterm its link pointer cursor: it is not a link`);
  };

  /** Puts a mouse pointer on `element`. A tooltip opens only for a pointer, and react-aria takes the
   * modality from the last event it saw: the presses before it were clicks, which it reads as
   * virtual. React raises `onPointerEnter` from a bubbling `pointerover`. */
  const pointAt = (element: HTMLElement) => {
    for (const type of ["pointermove", "pointerover"]) {
      element.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: "mouse" }));
    }
  };

  /** The visible track or box of a switch or checkbox whose hidden `input` is `control`, which is where the pointer is and
   * where the tooltip of such a control opens (the input itself is never under the pointer); `undefined` for any other
   * control. */
  const visibleBoxOf = (control: HTMLElement): HTMLElement | undefined => {
    if (!control.matches("input[type=checkbox]")) return undefined;
    for (let root = control.parentElement; root && root !== doc.body; root = root.parentElement) {
      const box = root.querySelector<HTMLElement>(partSelector.toggleBox);
      if (box) return box;
    }
    return undefined;
  };

  /** Puts the pointer on what `look` finds, waiting for it to appear, and gives its tooltip the time to open and
   * show. What the tooltip then says is for `tooltipWhere` to check. Returns what it hovered. */
  const hover = async (look: () => HTMLElement | null | undefined, missing: string): Promise<HTMLElement> => {
    const indicator = await waitFor(() => look() ?? undefined, missing);
    pointAt(indicator);
    await wait(TOOLTIP_DELAY_MS + TOOLTIP_SHOW_MS);
    return indicator;
  };

  /** Waits for the tooltip `selector` finds to be one `accept` takes, and returns it. The fixed wait of `hover` only
   * gives a tooltip the time to open; what a step then asserts about it is waited for here, since a loaded page opens it
   * later than that. One that never comes fails with `refuse`, told the tooltip that was up last, if any. */
  const tooltipWhere = (selector: string, accept: (tooltip: Element) => boolean, refuse: (last: Element | null) => string): Promise<Element> => {
    let last = null as Element | null;
    return waitFor(
      () => {
        last = doc.querySelector(selector);
        return last !== null && accept(last) ? last : undefined;
      },
      () => refuse(last),
    );
  };

  /** What a tooltip said, for a step's error: the quoted text, or `none` for no tooltip. */
  const quoted = (tooltip: Element | null): string => {
    const text = withoutFormatting(tooltip?.textContent ?? "").trim();
    return text ? `"${text}"` : "none";
  };

  /** Waits for the anchored tooltip (found by its `data-anchored-tooltip` mark) to read `tooltip` and fails if it does not;
   * `owner` says whose tooltip it was to be. */
  const expectAnchoredTooltip = async (owner: string, tooltip: string): Promise<void> => {
    await tooltipWhere(
      "[data-anchored-tooltip]",
      (shown) => withoutFormatting(shown.textContent ?? "").trim() === tooltip,
      (last) => `${owner} has no tooltip "${tooltip}": its anchored tooltip is ${quoted(last)}`,
    );
  };

  /** Moves the mouse pointer from `control` onto `pane`'s card, as a person does to look at what the control brought in. A
   * floating pane's frame passes pointer events through, so the pointer lands on a card. The control is unhovered, and
   * the pane hovered, which keeps a floating group that a toggle revealed from hiding when the pointer leaves the toggle. */
  const movePointerOnto = (control: HTMLElement, pane: HTMLElement) => {
    const target = pane.querySelector<HTMLElement>("[data-panel-card]") ?? pane;
    const box = target.getBoundingClientRect();
    const init = { bubbles: true, pointerType: "mouse", clientX: box.x + box.width / 2, clientY: box.y + box.height / 2 } as const;
    control.dispatchEvent(new PointerEvent("pointerout", { ...init, relatedTarget: target }));
    target.dispatchEvent(new PointerEvent("pointerover", { ...init, relatedTarget: control }));
    target.dispatchEvent(new PointerEvent("pointermove", init));
  };

  /** Presses `element` as a `pointerType` pointer does: the pointer events react-aria's `usePress` reads, then the click
   * that ends the press. The box has a size, since react-aria reads a pointer event of no size as a virtual one. A mouse press
   * is the whole of a real one: the pointer arrives over the centre of the element first (a popover trigger opens for a press
   * only on a hovered trigger, and the press's own end must land on the element), then the mouse events and, unless `mousedown`
   * is cancelled, the focus goes to the nearest focusable ancestor, which is the browser's own action on it (a bare `click()`
   * moves no focus). */
  const pressAs = (element: HTMLElement, pointerType: "touch" | "mouse") => {
    const box = element.getBoundingClientRect();
    const at = { clientX: box.x + box.width / 2, clientY: box.y + box.height / 2 };
    const init: PointerEventInit = { bubbles: true, cancelable: true, button: 0, pointerId: 1, isPrimary: true, pointerType, width: 20, height: 20, ...at };
    if (pointerType === "mouse") {
      for (const type of ["pointerover", "pointermove"]) element.dispatchEvent(new PointerEvent(type, init));
    }
    element.dispatchEvent(new PointerEvent("pointerdown", init));
    if (pointerType === "mouse") {
      const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0, detail: 1, ...at });
      element.dispatchEvent(down);
      if (!down.defaultPrevented) element.closest<HTMLElement>(FOCUSABLE)?.focus();
    }
    element.dispatchEvent(new PointerEvent("pointerup", init));
    if (pointerType === "mouse") element.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, cancelable: true, button: 0, detail: 1, ...at }));
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, button: 0, detail: 1, ...at }));
  };
  const touch = (element: HTMLElement) => pressAs(element, "touch");

  /** The popover a touch press opens in place of a tooltip, drawn like it, once it is up: the touch popover
   * of an indicator or a control (`TouchPopover`, the surface itself the dialog) or the press form of a popover
   * hint (a dialog in the surface), never the hover form, which is non-modal. */
  const touchPopover = (): HTMLElement | undefined =>
    doc.querySelector<HTMLElement>(".tooltip[role=dialog], .tooltip > [role=dialog]:not([aria-modal=false])") ?? undefined;

  /** Touches what `look` finds, waiting for it to appear, then for the popover, and waits for it to finish fading in. */
  const touchAndWait = async (look: () => HTMLElement | undefined, missing: string, unopened: string): Promise<void> => {
    touch(await waitFor(look, missing));
    await waitFor(touchPopover, unopened);
    await wait(TOOLTIP_SHOW_MS);
  };

  /** The popover of the popover hint's trigger `mark` (a status mark, a help tip), once it is open: the popover is
   * labelled by the trigger's id or its dialog is named as the trigger is, so another trigger's popover, or a stale one, is not
   * taken for it. The trigger says it is open while it is. */
  const markPopover = (mark: HTMLElement, missing: string): Promise<HTMLElement> =>
    waitFor(() => {
      if (mark.getAttribute("aria-expanded") !== "true") return undefined;
      const label = mark.getAttribute("aria-label");
      return Array.from(doc.querySelectorAll<HTMLElement>(".tooltip")).find((candidate) => {
        const dialog = candidate.querySelector("[role=dialog]");
        return dialog !== null && (candidate.getAttribute("aria-labelledby") === mark.id || (label !== null && dialog.getAttribute("aria-label") === label));
      });
    }, missing);

  /** The row of the confirmation dialog's callout list for the session titled `title`: the title is
   * its last element child, after the status glyph, the agent icon and the screen-reader-only name. */
  const calloutRow = (title: string): HTMLElement | undefined =>
    Array.from(doc.querySelectorAll<HTMLElement>("[role=alertdialog] li, [role=dialog] li")).find(
      (item) => item.lastElementChild?.textContent?.trim() === title,
    );

  const translate = translatorFor(language);
  const t: Ui["t"] = (key, ...args) => withoutFormatting(translate(key, ...args));

  return {
    t,
    language,
    // A session row's name begins with its whole title, so "Hub" does not also match "Hub 2"; the
    // title comes before the agent and the status in every catalog, which `catalog.test.ts` holds.
    session: (title) => {
      const prefix = t("sidebar.session.ariaLabel", { title, agent: "\0", status: "\0" }).split("\0")[0];
      return describing(`session(${title})`, (name) => name.startsWith(prefix));
    },
    // Every form of a change row's name begins with `git.row`'s text, in every catalog, which is why
    // a prefix and not an equality; `catalog.test.ts` holds each catalog to it.
    changeRow: (name, status) => {
      const prefix = t("git.row", { name, status: t(`git.status.${status}`) });
      return describing(`changeRow(${name}, ${status})`, (label) => label.startsWith(prefix));
    },
    wait,
    async dropConnection() {
      if (!daemon) throw new Error("This scenario has no daemon behind it to drop the connection to");
      daemon.store.setState({ connectionState: "closed" });
      await wait(300);
    },
    async setAgents({ added, installed }) {
      if (!daemon) throw new Error("This scenario has no daemon behind it to change the agents of");
      const current = daemon.store.getState();
      daemon.store.setState({
        ...(added && { settings: { ...current.settings, added_agents: added } }),
        ...(installed && {
          agentAvailability: new Map<Agent, AgentAvailability>(
            FIXTURE_AGENTS.map((agent) => [
              agent,
              { default_account_dir: `/Users/dev/.${agent}`, ...current.agentAvailability.get(agent), agent, availability: installed.includes(agent) ? "available" : "unavailable" },
            ]),
          ),
        }),
      });
      await wait(300);
    },
    async archiveSession(id) {
      if (!daemon) throw new Error("This scenario has no daemon behind it to archive a session of");
      const session = daemon.store.getState().sessions.get(id);
      if (!session) throw new Error(`The window has no session ${id} to archive`);
      daemon.store.setState({ sessions: new Map(daemon.store.getState().sessions).set(id, withStatus(session, "archived", { ended_at: Date.now() })) });
      await wait(300);
    },
    async daemonEvents(...events) {
      if (!daemon) throw new Error("This scenario has no daemon behind it to send events from");
      // Not imported above: the store loads after the gallery frame has registered its own listeners (`gallery/frame.tsx`).
      const { applyDaemonEvent } = await import("../store");
      for (const event of events) {
        const sent = typeof event === "function" ? event(daemon.store.getState()) : event;
        if (!sent) continue;
        if (!isMemoryChangeEvent(sent)) applyDaemonEvent(daemon.store, sent);
        else if ("deliverMemoryChange" in daemon) daemon.deliverMemoryChange(sent);
        else throw new Error("This scenario's daemon cannot deliver a change to a memory");
      }
      await wait(300);
    },
    async key(key) {
      const target = doc.activeElement ?? doc.body;
      for (const type of ["keydown", "keyup"]) {
        target.dispatchEvent(new KeyboardEvent(type, { key, bubbles: true, cancelable: true }));
      }
      await wait(300);
    },
    async chord(binding) {
      const { code, ...modifiers } = eventKey(binding, host);
      const key = /^Key[A-Z]$/.test(code) ? (binding.shift ? code.slice(3) : code.slice(3).toLowerCase()) : code;
      const target = doc.activeElement ?? doc.body;
      for (const type of ["keydown", "keyup"]) {
        target.dispatchEvent(new KeyboardEvent(type, { key, code, ...modifiers, bubbles: true, cancelable: true }));
      }
      await wait(300);
    },
    async focusControl(matcher) {
      const control = await waitFor(() => find(matcher) ?? findUnavailable(matcher), `Nothing to focus matching ${String(matcher)}`);
      // A menu or dialog that closed just before gives focus back to what opened it a few frames later, which would take it
      // off the control again, so the focus is put back until it stays.
      let attempt = 0;
      do {
        // react-aria reads what the focus came from off the last key event, so Tab is sent first.
        (doc.activeElement ?? doc.body).dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));
        control.focus();
        await wait(150);
        attempt += 1;
      } while (attempt < 5 && doc.activeElement !== control);
    },
    async contextMenuRegion(matcher) {
      await rightClick(await waitFor(() => findRegion(matcher), `No scroll region named ${String(matcher)} to right-click`));
    },
    async tabToRegion(matcher) {
      for (let waited = 0; waited <= TIMEOUT_MS; waited += POLL_MS) {
        const region = findRegion(matcher);
        if (region) {
          // react-aria reads what the focus came from off the last key event, so Tab is sent first.
          (doc.activeElement ?? doc.body).dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));
          region.focus();
          await wait(150);
          return;
        }
        await wait(POLL_MS);
      }
      throw new Error(`No scroll region named ${String(matcher)}: check the name, and for a region that exists only while its content overflows (a dialog's body, the startup screen's message) that the window is short enough for that`);
    },
    async waitForControl(matcher) {
      await waitFor(() => find(matcher), `No control matching ${String(matcher)} appeared`);
    },
    async waitUntil(look, what) {
      await waitFor(() => (look(doc) ? true : undefined), `Never came: ${what}`);
    },
    async waitForText(text) {
      await waitFor(() => (withoutFormatting(doc.body.textContent ?? "").includes(text) ? true : undefined), `The page never showed ${JSON.stringify(text)}`);
    },
    async codeDrawn(matcher) {
      await waitFor(() => {
        const region = findRegion(matcher);
        return region && renderedCodeRange(region) ? region : undefined;
      }, `The code frame named ${String(matcher)} never drew its code`);
    },
    async selectIntoCode(matcher, from, to) {
      /** Where `text` starts or ends among the text nodes of `root`, a highlighted line being one node per token. */
      const pointOf = (root: Node, text: string, side: "start" | "end"): [Text, number] | undefined => {
        const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        const nodes: Text[] = [];
        for (let node = walker.nextNode(); node; node = walker.nextNode()) nodes.push(node as Text);
        const at = nodes.map((node) => node.data).join("").indexOf(text);
        if (at < 0) return undefined;
        let offset = side === "start" ? at : at + text.length;
        for (const node of nodes) {
          if (offset < node.length || (side === "end" && offset === node.length)) return [node, offset];
          offset -= node.length;
        }
        return undefined;
      };
      const [start, end] = await waitFor(() => {
        const region = findRegion(matcher);
        if (!region) return undefined;
        const first = pointOf(region, from, "start");
        const last = shadowRootsIn(region).map((root) => pointOf(root, to, "end")).find((point) => point !== undefined);
        // A highlighted token carries its colours in a style attribute; the plain drawing's text does not.
        return first && last?.[0].parentElement?.hasAttribute("style") ? [first, last] : undefined;
      }, `The region named ${String(matcher)} never held "${from}" before "${to}" in its code`);
      doc.getSelection()?.setBaseAndExtent(...start, ...end);
    },
    async scrollCollection(matcher, top) {
      const collection = await waitFor(
        () => Array.from(doc.querySelectorAll<HTMLElement>('[role="grid"], [role="treegrid"], [role="tree"], [role="listbox"]')).find((element) => matches(matcher, nameOf(element))),
        `No collection named ${String(matcher)} to scroll`,
      );
      collection.scrollTo({ top, behavior: "instant" });
      await wait(300);
    },
    async scrollRegion(matcher, top) {
      const region = await waitFor(() => findRegion(matcher), `No scroll region named ${String(matcher)} to scroll`);
      region.scrollTo({ top, behavior: "instant" });
      await wait(300);
    },
    async scrollPanel(matcher, top) {
      const scroller = await waitFor(() => {
        const panel = Array.from(doc.querySelectorAll<HTMLElement>("[role=tabpanel]")).find((element) => {
          const name = labelledNameOf(doc, element);
          return name != null && matches(matcher, name);
        });
        return panel && Array.from(panel.querySelectorAll<HTMLElement>("*")).find((element) => {
          const overflow = (doc.defaultView ?? window).getComputedStyle(element).overflowY;
          return overflow === "auto" || overflow === "scroll";
        });
      }, `No tab panel named ${String(matcher)} with a vertical scroller to scroll: check the name`);
      scroller.scrollTo({ top, behavior: "instant" });
      await wait(300);
    },
    async type(text) {
      const field = await waitFor(
        () => {
          const active = doc.activeElement;
          return active && (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement || editorViewOf(active)) ? active : undefined;
        },
        "No text field took focus to type into",
      );
      const editor = editorViewOf(field);
      if (editor) {
        replaceEditorText(editor, text, "input.type");
        await wait(150);
        return;
      }
      // React tracks the value through the element's own setter, so it is set through the prototype's.
      const prototype = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(field, text);
      field.dispatchEvent(new Event("input", { bubbles: true }));
      await wait(150);
    },
    async fillDateTime(label, value) {
      const field = await waitFor(() => findTemporalField(label), `No date or time field labelled ${label}`);
      const entered = temporalParts(value, language);
      const segmentOf = (type: string) => field.querySelector<HTMLElement>(segmentSelector(type));
      const fill = async (type: string, text: string) => {
        const segment = segmentOf(type);
        if (!segment) throw new Error(`The field labelled ${label} has no ${type} segment to fill with ${text}`);
        segment.focus();
        // What the platform fires for a typed character: react-aria's segment reads its digits from `beforeinput`.
        for (const char of text) {
          segment.dispatchEvent(new InputEvent("beforeinput", { data: char, inputType: "insertText", bubbles: true, cancelable: true }));
        }
        await wait(30);
      };
      for (const [type, text] of Object.entries(entered.date)) await fill(type, text);
      if (entered.hour !== undefined && entered.minute !== undefined) {
        // A field with a day period segment shows a 12-hour clock, on which noon and midnight read 12: the day period,
        // typed last as the first letter of the language's own AM or PM (which is what its segment matches), tells them apart.
        const twelveHour = segmentOf("dayPeriod") !== null;
        await fill("hour", String(twelveHour ? entered.hour % 12 || 12 : entered.hour));
        await fill("minute", String(entered.minute));
        if (twelveHour) await fill("dayPeriod", dayPeriodLetter(language, entered.hour >= 12));
      }
      await wait(150);
      const blank = field.querySelector(partSelector.blankSegment);
      if (blank) {
        const type = SEGMENT_TYPES.find((one) => blank.matches(segmentSelector(one))) ?? "unknown";
        throw new Error(`The field labelled ${label} was left with its ${type} segment blank after filling it with ${value}`);
      }
      const period = segmentOf("dayPeriod");
      if (period && entered.hour !== undefined) {
        const pm = entered.hour >= 12;
        const expected = dayPeriodWord(language, pm);
        const shownPeriod = () => withoutFormatting(period.textContent ?? "").trim();
        let shown = shownPeriod();
        // AM and PM can start with the same letter. If typing selected the other period, use the segment's arrow key.
        if (shown !== expected && shown === dayPeriodWord(language, !pm)) {
          period.focus();
          await this.key(pm ? "ArrowUp" : "ArrowDown");
          shown = shownPeriod();
        }
        if (shown !== expected) {
          throw new Error(`The field labelled ${label} shows ${shown} as its day period after filling it with ${value}, not ${expected}`);
        }
      }
    },
    async focus(label) {
      (await waitFor(() => findTextField(label), `No text field labelled ${label}`)).focus();
    },
    async hoverField(label, tooltip) {
      await hover(() => findTextField(label), `No text field labelled ${label} to hover`);
      await expectAnchoredTooltip(`The text field labelled ${label}`, tooltip);
    },
    async hoverIndicator(host) {
      await hover(() => find(host)?.querySelector<HTMLElement>("[role=img]"), `Nothing to hover an indicator of, matching ${String(host)}`);
    },
    async hoverRowStatus(row) {
      await hover(() => {
        const found = find(row);
        if (!found) return undefined;
        // The row leads with its hidden press-target button, which is no glyph.
        const glyph = Array.from(found.children).find((child) => !child.matches("button[hidden]"));
        // Found, so waiting would not change it: the row's glyph is one without a tooltip.
        if (!glyph?.matches("[role=presentation]")) {
          throw new Error(`The session row matching ${String(row)} has no tooltip on its status glyph to hover`);
        }
        return glyph as HTMLElement;
      }, `No session row matching ${String(row)} to hover the status glyph of`);
    },
    async hoverRemoteDeviceStatus(row, status) {
      await hover(
        () => find(row)?.querySelector<HTMLElement>("[role=presentation]"),
        `No remote device row matching ${String(row)} with a status glyph to hover`,
      );
      await tooltipWhere(
        "[role=tooltip]",
        (shown) => shown.textContent === status,
        (last) => `The remote device row matching ${String(row)} has no tooltip "${status}": its last tooltip is ${quoted(last)}`,
      );
    },
    async hoverCalloutStatus(title) {
      await hover(() => {
        const glyph = calloutRow(title)?.firstElementChild;
        return glyph?.matches("[role=img]") ? (glyph as HTMLElement) : undefined;
      }, `No session titled ${title} in a dialog's callout list with a status glyph to hover`);
      // A glyph without `withTooltip` is the same `role="img"` first child, and hovering it opens nothing.
      await tooltipWhere(
        "[role=tooltip]",
        (shown) => SHOWN_STATUSES.some((status) => statusLabel(t, status) === shown.textContent),
        (last) => `The status glyph of ${title} has no tooltip: its last tooltip is ${quoted(last)}`,
      );
    },
    async hoverCalloutAgent(title, agent, account) {
      const tooltip = agentTooltipText(agent, account);
      await hover(() => {
        const icon = calloutRow(title)?.children[1];
        return icon?.matches("[role=presentation]") ? (icon as HTMLElement) : undefined;
      }, `No session titled ${title} in a dialog's callout list with an agent icon to hover`);
      await tooltipWhere(
        "[role=tooltip]",
        (shown) => withoutFormatting(shown.textContent ?? "").trim() === tooltip,
        (last) => `The agent icon of ${title} has no tooltip "${tooltip}": its last tooltip is ${quoted(last)}`,
      );
    },
    async hoverTopBarStatus() {
      await hover(() => doc.querySelector<HTMLElement>("[data-region=topbar] [role=img]"), "No status glyph in the top bar");
    },
    async hoverStatusMarker(host) {
      await hover(() => {
        const found = find(host);
        if (!found) return undefined;
        // The last trigger: a project row's git badge is a `role="presentation"` trigger too, and
        // comes before the marker. A row with no marker would end up on the badge, which the check
        // below then refuses.
        return Array.from(found.querySelectorAll<HTMLElement>("[role=presentation]")).at(-1);
      }, `No row or chip matching ${String(host)} with a status marker to hover`);
      await tooltipWhere(
        "[role=tooltip]",
        (shown) => MARKER_STATUSES.some((status) => statusLabel(t, status) === shown.textContent),
        (last) => `The control matching ${String(host)} has no status marker: its last tooltip is ${quoted(last)}`,
      );
    },
    async hoverTooltip(matcher, tooltip, region) {
      const control = await waitFor(() => {
        const within = (root: ParentNode) => findAll(matcher, root)[0] ?? findUnavailable(matcher, root);
        return region ? inRegion(region, within) : within(doc);
      }, `Nothing to hover matching ${String(matcher)}${region ? ` in ${region}` : ""}`);
      pointAt(visibleBoxOf(control) ?? control);
      await wait(TOOLTIP_DELAY_MS + TOOLTIP_SHOW_MS);
      const expected = tooltip ?? nameOf(control);
      await tooltipWhere(
        "[role=tooltip]",
        (shown) => tooltipWords(shown) === expected,
        (last) => `The control matching ${String(matcher)} has no tooltip ${tooltip === undefined ? "of its name" : `"${tooltip}"`}: its last tooltip is ${quoted(last)}`,
      );
    },
    async hoverPanel(host, panel) {
      const control = await waitFor(() => find(host), `Nothing to hover matching ${String(host)}`);
      pointAt(control);
      await waitFor(
        () => Array.from(doc.querySelectorAll<HTMLElement>("[role=dialog]")).find((dialog) => matches(panel, labelledNameOf(doc, dialog) ?? "")),
        `The control matching ${String(host)} floated in no dialog matching ${String(panel)} under the pointer`,
      );
    },
    async hoverStatusMark(matcher) {
      const mark = await waitFor(() => find(matcher), `Nothing to hover matching ${String(matcher)}`);
      pointAt(mark);
      const popover = await markPopover(mark, `The mark matching ${String(matcher)} opened no popover under the pointer`);
      if (popover.querySelector("[role=dialog]")?.getAttribute("aria-modal") !== "false") {
        throw new Error(`The popover of the mark matching ${String(matcher)} is not the hover form (it is modal)`);
      }
    },
    async touchPressStatusMark(matcher) {
      const mark = await waitFor(() => find(matcher), `Nothing to press matching ${String(matcher)}`);
      touch(mark);
      const popover = await markPopover(mark, `A touch press of the mark matching ${String(matcher)} opened no popover`);
      if (popover.querySelector("[role=dialog][aria-modal=false]")) {
        throw new Error(`The popover of the mark matching ${String(matcher)} is the hover form, not the press form`);
      }
      await wait(TOOLTIP_SHOW_MS);
    },
    async hoverAnchored(host, tooltip) {
      await hover(() => find(host), `Nothing to hover matching ${String(host)}`);
      await expectAnchoredTooltip(`The control matching ${String(host)}`, tooltip);
    },
    async hoverMenuLabel(item, tooltip, line) {
      await hover(() => {
        const label = findMenuItem(item)?.querySelector<HTMLElement>(partSelector.itemLabel);
        if (!label) return undefined;
        if (line === undefined) return label.firstElementChild as HTMLElement | null;
        const reading = Array.from(label.querySelectorAll<HTMLElement>("*")).filter((element) =>
          matches(line, withoutFormatting(element.textContent ?? "").trim()),
        );
        return reading.find((element) => !reading.some((other) => other !== element && element.contains(other)));
      }, `Nothing to hover in the label of the menu item matching ${String(item)}${line === undefined ? "" : ` that reads ${String(line)}`}`);
      await expectAnchoredTooltip(`The label of the menu item matching ${String(item)}`, tooltip);
    },
    async floatPane(toggle, mobilePanel) {
      if (mobilePanel && mobile()) return this.showPanel(mobilePanel);
      const control = await waitFor(() => find(toggle), `Nothing to hover matching ${String(toggle)}`);
      const paneId = control.getAttribute("data-pane-toggle") ?? control.getAttribute("aria-controls");
      pointAt(control);
      const pane = await waitFor(() => {
        // A docked pane is part of the layout; only a floating one is fixed over it. The right
        // pane's frame is rendered fixed only while it floats; the sidebar's is fixed whenever it is
        // hidden-docked, so the visibility check tells its floating from its being away.
        // It is settled once its fade-up has ended: fully opaque, visible and with no transition running.
        for (const found of doc.querySelectorAll<HTMLElement>("[data-pane=aside], [data-pane=sidebar]")) {
          if (paneId && found.id !== paneId) continue;
          const style = found.ownerDocument.defaultView?.getComputedStyle(found);
          const settled = style?.position === "fixed" && style.visibility === "visible" && style.opacity === "1" && (found.getAnimations?.().length ?? 0) === 0;
          if (settled) return found;
        }
        return undefined;
      }, `The control matching ${String(toggle)} floated in no pane under the pointer`);
      movePointerOnto(control, pane);
      await wait(TOOLTIP_DELAY_MS + TOOLTIP_SHOW_MS);
    },
    async hoverSessionContext(row) {
      const heading = t("session.context.heading", { count: 2, tokens: "\0" }).split("\0")[0];
      await hover(
        () =>
          Array.from(find(row)?.querySelectorAll<HTMLElement>("[role=img]") ?? []).find((element) =>
            withoutFormatting(element.getAttribute("aria-label") ?? "").includes(withoutFormatting(heading)),
          ),
        `No session card or row matching ${String(row)} with a context size to hover`,
      );
      // The mark's name starts with the heading; the tooltip is the context window card, which does not.
      const title = t("session.context.title");
      await tooltipWhere(
        "[role=tooltip]",
        (shown) => withoutFormatting(shown.textContent ?? "").includes(withoutFormatting(title)),
        (last) => `The context size of ${String(row)} did not open its tooltip, which holds ${title}: ${last?.textContent ? last.textContent : "no tooltip"} is up`,
      );
    },
    async hoverSessionDates(row, archived) {
      await hover(
        () => Array.from(find(row)?.querySelectorAll<HTMLElement>("[role=img]") ?? []).find((element) => element.querySelector("time") !== null),
        `No session card or row matching ${String(row)} with a relative time to hover`,
      );
      // Each phrase is the words around its time, in the language's order: before it, after it, or both.
      const [created, archivedAt] = [t("session.meta.created", { time: "\0" }), t("session.meta.archived", { time: "\0" })].map((phrase) => {
        const [before, after] = withoutFormatting(phrase).split("\0");
        return { before: before.trim(), after: after.trim() };
      });
      const linesOf = (tooltip: Element | null): string[] => Array.from(tooltip?.querySelectorAll("span") ?? [], (line) => withoutFormatting(line.textContent ?? "").trim());
      const expected = archived ? [archivedAt, created] : [created];
      await tooltipWhere(
        "[role=tooltip]",
        (tooltip) => {
          const lines = linesOf(tooltip);
          return lines.length === expected.length && lines.every((line, index) => line.startsWith(expected[index].before) && line.endsWith(expected[index].after));
        },
        (last) => {
          const lines = linesOf(last);
          const shape = expected.map(({ before, after }) => `"${[before, "…", after].filter(Boolean).join(" ")}"`).join(", ");
          return `The relative time of ${String(row)} did not open a tooltip of lines shaped ${shape}: it has ${lines.length === 0 ? "no lines" : lines.map((line) => `"${line}"`).join(", ")}`;
        },
      );
    },
    async hoverSessionAgent(row, agent, details) {
      const tooltip = agentDetailsText(t, agent, details);
      await hover(
        () =>
          Array.from(find(row)?.querySelectorAll<HTMLElement>("[role=presentation]") ?? [])
            .filter((trigger) => trigger.firstElementChild?.matches("svg[aria-hidden=true]"))
            .at(-1),
        `No session row or card matching ${String(row)} with an agent mark to hover`,
      );
      await tooltipWhere(
        "[role=tooltip]",
        (shown) => shownAgentDetails(shown) === tooltip,
        (last) => {
          const shown = shownAgentDetails(last);
          return `The agent mark of ${String(row)} has no tooltip "${tooltip}": its last tooltip is ${shown ? `"${shown}"` : "none"}`;
        },
      );
    },
    async hoverFilterConditions() {
      const strip = await hover(() => {
        const names = [t("sidebar.filter.keyword"), t("sidebar.filter.picked")];
        return Array.from(doc.querySelectorAll<HTMLElement>("[role=group]")).find((group) => names.includes(group.getAttribute("aria-label") ?? ""))
          ?.parentElement ?? undefined;
      }, "No project filter conditions beside the Projects heading to hover");
      const chipsOf = (root: Element, selector: string) => Array.from(root.querySelectorAll(selector), (chip) => chip.textContent).join(", ");
      // The strip's chips sit in its named groups; the tooltip's sit in it directly.
      const expected = chipsOf(strip, "[role=group] span");
      await tooltipWhere(
        "[data-anchored-tooltip]",
        (shown) => chipsOf(shown, "span") === expected,
        (last) => {
          if (last === null) return "The project filter's conditions opened no tooltip: they fit the heading's line";
          const holds = chipsOf(last, "span");
          return `The project filter's conditions (${expected}) opened another tooltip: it holds ${holds ? `"${holds}"` : "no chips"}`;
        },
      );
    },
    async hoverTerminalLink(text) {
      // Until xterm has the link, a hover over it is nothing: a busy page is slow to have it, so wait for its cursor
      // first.
      await pointOnTerminalLink(text);
      await wait(TOOLTIP_DELAY_MS + TOOLTIP_SHOW_MS);
      await waitFor(
        () => doc.querySelector("[data-anchored-tooltip]") ?? undefined,
        `Hovering ${text} in the terminal opened no tooltip: it is not a hyperlink`,
      );
    },
    async hoverTerminalUrl(text) {
      await pointOnTerminalLink(text);
    },
    async clickTerminalLink(text) {
      const { screen, clientX, clientY } = await pointOnTerminalLink(text);
      // xterm activates a link on the mouse-up that follows a mouse-down on the same one.
      for (const type of ["mousedown", "mouseup"]) {
        screen.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0, clientX, clientY }));
      }
      await waitFor(() => doc.querySelector("[role=dialog], [role=alertdialog]") ?? undefined, `Clicking ${text} in the terminal opened no dialog`, VIEWER_LOAD_TIMEOUT_MS);
      await wait(600);
    },
    async hoverChangeStatus(row, status) {
      await hover(() => find(row)?.querySelector<HTMLElement>("[data-variant]"), `No change row matching ${String(row)} with a status letter to hover`);
      await tooltipWhere(
        "[data-anchored-tooltip]",
        (shown) => shown.textContent === t(STATUS_LABELS[status]),
        (last) => `The row matching ${String(row)} did not open the tooltip for ${status} (${t(STATUS_LABELS[status])}): ${quoted(last)} is up`,
      );
    },
    async hoverTitleStatus(status) {
      const word = t(STATUS_LABELS[status]);
      const chip = await hover(
        () => Array.from(doc.querySelectorAll<HTMLElement>("[role=dialog] [data-variant]")).find((chip) => chip.textContent === word),
        `The open viewer's title has no status chip reading ${word}`,
      );
      const dialog = chip.closest("[role=dialog]");
      // The heading's name carries the tooltip's words as its detail (`viewer.titleWithDetail`), since the drawn chip is
      // hidden from assistive technology: a tooltip the heading does not repeat is some other tooltip's.
      const inHeading = (text: string): boolean => {
        const [before, after] = withoutFormatting(t("viewer.titleWithDetail", { title: "\0", detail: text })).split("\0");
        const heading = (dialog && labelledNameOf(doc, dialog)) ?? "";
        return heading.includes(before.trim()) && heading.includes(after.trim());
      };
      await tooltipWhere(
        "[role=tooltip]",
        (shown) => {
          const text = withoutFormatting(shown.textContent ?? "").trim();
          return text !== "" && inHeading(text);
        },
        (last) => `The title's ${word} chip opened no tooltip that its heading repeats as the detail of its name: its last tooltip is ${quoted(last)}`,
      );
    },
    async pressChangeStatus(row) {
      const chip = await waitFor(() => find(row)?.querySelector<HTMLElement>("[data-variant]") ?? undefined, `No change row matching ${String(row)} with a status letter to press`);
      chip.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse", button: 0 }));
      chip.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerType: "mouse", button: 0 }));
      chip.click();
      await wait(150);
      await waitFor(() => doc.querySelector("[data-anchored-tooltip]") ? undefined : true, `The status tooltip survived pressing ${String(row)} without pointerleave`);
    },
    async hoverGitBadge(status, over, row) {
      const sentence = gitBadgeAriaLabel(language, t, status);
      // Nothing is waited for: the status is the scenario's own and does not change.
      if (!sentence) throw new Error("The git badge has nothing to hover: a failed read with no branch, nothing in flight and no counts shows its failure mark alone, with no tooltip");
      const glyph = gitGlyphOf(status);
      if (over === "glyph" && !glyph) throw new Error("The git badge has no glyph to hover: its failure mark stands in for it, outside the tooltip (openGitFailure)");
      // The branch line, or the counts, are the badge's own LTR parts; the status marker beside it has none.
      const own = (element: HTMLElement) => (glyph ? element.querySelector(glyph) : element.querySelector("[dir=ltr]")) !== null;
      await hover(
        () => {
          let trigger: HTMLElement | undefined;
          if (row === undefined) {
            const named = Array.from(doc.querySelectorAll<HTMLElement>("[data-region=sidebar] [role=img]")).find(
              (element) => nameOf(element) === sentence,
            );
            // Found, so waiting would not change it: the badge is a plain box, with no trigger.
            if (named && !named.matches(TOOLTIP_TRIGGER)) throw new Error("The git badge in focus mode's header carries no tooltip to hover");
            trigger = named;
          } else {
            const found = find(row);
            if (!found) return undefined;
            if (!nameOf(found).includes(withoutFormatting(sentence))) {
              throw new Error(`The row matching ${String(row)} does not name the badge's sentence "${sentence}": its name is "${nameOf(found)}"`);
            }
            // A row holds more than one tooltip trigger (the badge, then the status marker of a
            // collapsed one), so the badge is the one holding its state glyph, or, with none, its branch
            // or counts: a row whose badge is no trigger (a repository with no commit yet, a directory
            // that is not a repository) fails here rather than hover the marker.
            trigger = Array.from(found.querySelectorAll<HTMLElement>(TOOLTIP_TRIGGER)).find(own);
            // Found, so waiting would not change it: the row's badge has no tooltip.
            if (!trigger) throw new Error(`The row matching ${String(row)} has a badge that carries no tooltip to hover`);
          }
          if (!trigger || !own(trigger)) return undefined;
          // The branch has its own LTR line; upstream counts stay outside its fade and marquee.
          const part = over === "glyph" ? trigger.querySelector(glyph!) : trigger.querySelector("[dir=ltr]");
          // Found, so waiting would not change it: the badge has no line, only its glyph.
          if (!part) throw new Error(`The git badge has no ${over} to hover`);
          return part as HTMLElement;
        },
        row === undefined ? `No git badge named "${sentence}" in the sidebar` : `No sidebar row matching ${String(row)} with a git badge to hover`,
      );
      // The tooltip shows the sentence as rich content, its references drawn as chips, so it holds no isolates.
      const spoken = withoutFormatting(sentence);
      await tooltipWhere(
        "[role=tooltip]",
        (shown) => withoutFormatting(shown.textContent ?? "").trim() === spoken,
        (last) => `The git badge's tooltip is not its sentence "${spoken}": the last tooltip is ${quoted(last)}`,
      );
    },
    async openGitFailure(row) {
      const label = gitFailureLabel(t);
      const where = row === undefined ? "in the sidebar" : `in the row matching ${String(row)}`;
      const mark = await waitFor(() => {
        const scope = row === undefined ? doc.querySelector("[data-region=sidebar]") : find(row);
        return Array.from(scope?.querySelectorAll<HTMLElement>("[data-status-mark]") ?? []).find((element) => nameOf(element) === label);
      }, `No git failure mark ${where}`);
      touch(mark);
      const popover = await markPopover(mark, `A touch press of the git failure mark ${where} opened no popover`);
      if (popover.querySelector("[role=dialog][aria-modal=false]")) throw new Error(`The popover of the git failure mark ${where} is the hover form, not the press form`);
      await wait(TOOLTIP_SHOW_MS);
    },
    async focusTerminal() {
      const input = await waitFor(() => {
        const terminal = doc.querySelector(`${AGENT_TERMINAL} .xterm`) as TerminalElement | null;
        if (!terminal?.octoboardTerminalText?.row(0)) return undefined;
        return terminal.querySelector<HTMLTextAreaElement>(".xterm-helper-textarea") ?? undefined;
      }, "No rendered terminal to focus");
      input.focus();
      await wait(150);
    },
    async dragFileOverTerminal() {
      await holdFilesOverTerminal([{ name: "notes.txt" }]);
    },
    async dropFilesOnTerminal(files) {
      const { view, dragged } = await holdFilesOverTerminal(files);
      view.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dragged }));
    },
    async dropFilesOnComposer(files) {
      const dragged = new DataTransfer();
      for (const { name, bytes = 1, type = "" } of files) dragged.items.add(new File([new Uint8Array(bytes)], name, { type }));
      const composer = await waitFor(() => doc.querySelector<HTMLElement>("[data-region=composer]") ?? undefined, "No message composer to drop files on");
      composer.dispatchEvent(new DragEvent("dragenter", { bubbles: true, cancelable: true, dataTransfer: dragged }));
      composer.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dragged }));
    },
    async writeInComposer(parts) {
      const view = await waitFor(() => editorViewOf(doc.querySelector<HTMLElement>("[data-region=composer] .cm-content")), "No message composer's editor to write in");
      replaceEditorText(view, parts.map((part) => (typeof part === "string" ? part : tokenMarker(part))).join(""), "input.paste");
      await wait(150);
    },
    async terminalMouseReporting() {
      // xterm marks the element while the program's mouse tracking mode is on, and only then does it keep a plain
      // drag from selecting text.
      await waitFor(() => doc.querySelector(`${AGENT_TERMINAL} .xterm.enable-mouse-events`) ?? undefined, "The terminal's program never turned mouse reporting on");
    },
    async terminalContextMenu(text) {
      if (text !== undefined) {
        const { screen, clientX, clientY } = await pointOnTerminalLink(text);
        screen.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX, clientY }));
        await wait(300);
        return;
      }
      const screen = await waitFor(() => {
        const terminal = doc.querySelector(`${AGENT_TERMINAL} .xterm`) as TerminalElement | null;
        if (!terminal?.octoboardTerminalText?.row(0)) return undefined;
        return terminal.querySelector<HTMLElement>(".xterm-screen") ?? undefined;
      }, "No terminal output to right-click");
      const box = screen.getBoundingClientRect();
      screen.dispatchEvent(new MouseEvent("contextmenu", {
        bubbles: true, cancelable: true, button: 2,
        clientX: box.x + Math.min(240, box.width / 2),
        clientY: box.y + Math.min(120, box.height / 2),
      }));
      await wait(300);
    },
    async contextMenu(matcher) {
      await rightClick(await waitFor(() => find(matcher), `Nothing to right-click matching ${String(matcher)}`));
    },
    async press(matcher, region) {
      await clickWhenFound(
        () => (region ? inRegion(region, (root) => findAll(matcher, root)[0]) : find(matcher)),
        `Nothing to press matching ${String(matcher)}${region ? ` in ${region}` : ""}`,
      );
    },
    async pressInRow(row, matcher) {
      await clickWhenFound(() => {
        // A session can be named twice (its row in the sidebar and its row in the archive view), so the row is the first
        // one that holds the control.
        for (const found of findAll(row)) {
          const control = findAll(matcher, found)[0];
          if (control) return control;
        }
        return undefined;
      }, `Nothing to press matching ${String(matcher)} in a row matching ${String(row)}`);
    },
    async pressMenuItem(matcher) {
      await clickWhenFound(() => findAll(matcher).find((element) => element.matches(MENU_ITEM)), `No menu item matching ${String(matcher)}`);
    },
    async showPanel(kind) {
      const [show, hide] = [t(`titleBar.${kind}.show`), t(`titleBar.${kind}.hide`)];
      const toggle = await waitFor(() => find((name) => name === show || name === hide), `Nothing is named ${show} or ${hide} to bring the panel in with`);
      if (nameOf(toggle) === show) {
        // A person presses the toggle with a mouse. A bare `click()` is a virtual press, which would leave the focus a
        // floating card gives its Close panel button keyboard-visible, and that button's tooltip drawn over the card for
        // as long as the focus stays. The pointer then moves onto the card, as it would to look at it, so the toggle does not
        // stay hovered in the picture and a floating group does not hide for the pointer having left the toggle.
        pressAs(toggle, "mouse");
        await wait(150);
        const pane = doc.querySelector<HTMLElement>("[data-pane=aside]");
        if (pane) movePointerOnto(toggle, pane);
        else toggle.dispatchEvent(new PointerEvent("pointerout", { bubbles: true, pointerType: "mouse", relatedTarget: doc.body }));
      } else {
        // An open panel can belong to a floating group that is currently hidden. Reveal that
        // group without pressing its toggle, which would close the panel in the saved stack.
        const pane = doc.querySelector<HTMLElement>("[data-pane=aside]");
        const style = pane && doc.defaultView?.getComputedStyle(pane);
        if (!pane || style?.visibility === "hidden" || style?.opacity === "0") await this.floatPane(hide);
      }
    },
    async closeDrawer() {
      if (!sidebarFloats()) return;
      const [show, hide] = [sidebarToggleNames("show"), sidebarToggleNames("hide")];
      const toggle = await waitFor(() => find((name) => show.includes(name) || hide.includes(name)), `Nothing is named ${[...show, ...hide].join(" or ")} to close the drawer with`);
      if (mobile()) {
        if (hide.includes(nameOf(toggle))) await clickWhenFound(() => toggle, "");
      } else if (toggle.getAttribute("aria-expanded") === "true") {
        toggle.focus();
        await this.key("Escape");
      }
    },
    async pressTab(matcher) {
      await clickWhenFound(() => findAll(matcher).find((element) => element.matches('[role="tab"]')), `No tab matching ${String(matcher)}`);
    },
    async swipe(toward) {
      const view = doc.defaultView!;
      const rightwards = (toward === "end") !== (doc.documentElement.dir === "rtl");
      const sign = rightwards ? 1 : -1;
      // From a point on the side the finger moves away from, so the whole travel stays on screen.
      const startX = view.innerWidth * (rightwards ? 0.25 : 0.75);
      const y = view.innerHeight / 2;
      const target = doc.elementFromPoint(startX, y) ?? doc.body;
      const send = (type: string, x: number) => {
        const finger = { identifier: 1, clientX: x, clientY: y };
        // A plain event with the two lists the gesture reads: Safari and Firefox on a desktop have no `Touch`.
        const event = new Event(type, { bubbles: true, cancelable: true });
        Object.defineProperties(event, {
          touches: { value: type === "touchend" ? [] : [finger] },
          changedTouches: { value: [finger] },
        });
        target.dispatchEvent(event);
      };
      send("touchstart", startX);
      await wait(30);
      send("touchmove", startX + sign * 40);
      await wait(30);
      send("touchmove", startX + sign * 120);
      send("touchend", startX + sign * 120);
      // The panel's slide and fade take 240ms, and a floating panel's focus follows.
      await wait(450);
    },
    async touchPress(matcher) {
      await touchAndWait(() => find(matcher), `Nothing to press matching ${String(matcher)}`, `A touch press of ${String(matcher)} opened no popover`);
    },
    async tapTopBarStatus() {
      await touchAndWait(
        () => doc.querySelector<HTMLElement>("[data-region=topbar] [role=img]") ?? undefined,
        "No status glyph in the top bar",
        "A tap on the top bar's status glyph opened no popover",
      );
    },
    async pressWithModifier(matcher) {
      await clickWhenFound(() => find(matcher), `Nothing to press matching ${String(matcher)}`, true);
    },
    async pressInPanel(kind, matcher) {
      await clickWhenFound(() => {
        const card = doc.getElementById(panelId(kind));
        return card ? findAll(matcher, card)[0] : undefined;
      }, `Nothing to press matching ${String(matcher)} in the ${kind} panel`);
    },
    async pressInDiff(matcher) {
      await clickWhenFound(() => {
        for (const host of doc.querySelectorAll("*")) {
          const found = host.shadowRoot && Array.from(host.shadowRoot.querySelectorAll<HTMLElement>("[data-expand-button], [role=button]")).find((element) => matches(matcher, nameOf(element)));
          if (found) return found;
        }
        return undefined;
      }, `Nothing to press matching ${String(matcher)} in the diff`);
    },
    async pressEach(matcher) {
      const controls = await waitFor(() => {
        const found = findAll(matcher);
        return found.length > 0 ? found : undefined;
      }, `Nothing to press matching ${String(matcher)}`);
      for (const control of controls) await clickWhenFound(() => (control.isConnected ? control : undefined), `${String(matcher)} went away before it was pressed`);
    },
    async confirm() {
      await clickWhenFound(
        () =>
          Array.from(
            doc.querySelectorAll<HTMLElement>('[role="dialog"] button[type="submit"], [role="alertdialog"] button[type="submit"]'),
          ).find(isEnabled),
        "No dialog has a button to confirm it with",
      );
    },
  };
}
