import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { WebglAddon } from "@xterm/addon-webgl";
import { type IBufferRange, Terminal } from "@xterm/xterm";

import { onWindowFocusReturn, windowHasFocus } from "../components/hooks/windowFocus";
import type { PathStyle } from "../format/hostPath";
import type { TermControl, TermEvent } from "../protocol";
import { interactionIsTouch } from "../input/lastInput";
import { isSecondaryPress } from "../input/keys";
import type { HostFacts } from "../platform/host";
import { TerminalLinkColors } from "./links/linkColors";
import { OSC_52, osc52ClipboardText } from "./osc52";
import { installPathLinks, type PathAnswer, type PathLinkCache, type PathLinkTarget } from "./links/pathLinks";
import { LinkClickReports } from "./links/linkClickReports";
import { watchPointerForLinks } from "./links/pointerLinks";
import { isPlainCtrl, macEditingSequence, shiftEnterSequence } from "./terminalKeys";
import { terminalFontSize } from "./terminalFontSize";
import { installProgramWheel } from "./programWheel";
import { terminalScrollSpeed } from "./terminalScrollSpeed";
import {
  brokenUrlLinkProvider,
  cellAtPoint,
  type HoveredTerminalLink,
  linkBox,
  rangeHasCell,
  TERMINAL_URL_REGEX,
  type TerminalGrid,
  terminalLinkHandler,
} from "./links/terminalLinks";
import { exposeReadOnlyView } from "./terminalTextView";
import {
  FOCUS_REPORT,
  isButtonlessMotion,
  MOUSE_REPORT,
  planOutputWrites,
  type ReplayMark,
  RESET_REPORTING_MODES,
  type SelectionGuard,
  writeInSlices,
} from "./terminalOutput";
import { droppedPathsText } from "./droppedFiles";
import type { DroppedFile } from "./fileDrag";
import { imageInPaste } from "./pastedImage";
import { quotedText, quoteLead, wordLead } from "./quotedText";
import type { QuoteBlock } from "../components/host/quoteTarget";
import { watchUserInput } from "./xtermInternals";
import { XTERM_THEMES } from "./xtermThemes";

/** How long the terminal's size must hold still before `syncSize` reports it to the daemon. */
export const RESIZE_SETTLE_MS = 120;

/** The rows of scrollback the terminal keeps, and asks the daemon's first paint to fill. */
const SCROLLBACK_ROWS = 10_000;

/** How much parsed output is acknowledged at once. The daemon sends nothing more once a client
 * holds its credit window unacknowledged, which is several times this, so batching costs no
 * throughput and saves a frame per small write. */
const ACK_BYTES = 64 * 1024;

export type TermStatus = "connecting" | "open" | "closed" | "not_running";

export interface TerminalControllerOptions {
  /** The facts of the machine the window runs on: the shortcut modifier, and the system for what the platform's own
   * keyboard does. */
  host: Pick<HostFacts, "modifier" | "os">;
  /** Draws on the GPU (`useWebglRenderer`), or keeps xterm's DOM renderer. On by default, meant for the one agent
   * terminal: any other xterm on the page passes `false`. WebKit caps a page's active WebGL contexts, counts a
   * released one until garbage collection (disposing the addon or `loseContext()` does not free the slot), and over
   * the cap takes the context of the terminal that drew least recently, which can be the agent terminal's. */
  gpu?: boolean;
  /** Tells the daemon only a size the terminal was fitted to its container at, never xterm's
   * default 80 by 24: for a terminal mounted out of sight (a hidden tab), which cannot be fitted
   * until it is shown and would otherwise send its process a size it then takes back. */
  fittedSizesOnly?: boolean;
  /** Draws at this font size in pixels for the life of the terminal, rather than at the terminal font size setting
   * (`terminalFontSize`), which the view then does not follow. */
  fontSize?: number;
  /** Sends Escape and a carriage return for `Shift+Enter` (`shiftEnterSequence`), which an agent's prompt reads as a
   * newline; off, the key reaches the program as xterm encodes it, a carriage return like `Enter`, which is what a
   * shell expects. Meant for the agent terminal. */
  shiftEnterNewline?: boolean;
}

export interface TerminalControllerHandlers {
  onStatusChange: (status: TermStatus) => void;
  /** Whether the screen shows anything of the current session yet: false from a reset until the
   * first output after it has been written and drawn. Saved output (see `detach`) does not count:
   * it is not what a session being started is waiting for. */
  onPaintedChange?: (painted: boolean) => void;
  /** Opens a web address the user clicked in the output, in their own browser; absent
   * where the platform has no way to, which leaves the links inert. */
  openLink?: (url: string) => Promise<void>;
  /** The OSC 8 hyperlink the pointer is on, whose visible text may differ from its target, or
   * `undefined` once it is no longer on one. Plain-text addresses are not reported: their text is
   * their target. */
  onLinkHover?: (link: HoveredTerminalLink | undefined) => void;
  /** Puts on the clipboard the text a program in the terminal asks to copy (OSC 52), as Claude Code
   * does with the text selected in its own fullscreen view; absent where there is no clipboard, where
   * the text is only offered to the editing menu (`programCopiedText`). Never called for output
   * written before the screen's session was attached: a live session's first paint, a process-less session's
   * saved output, or what was still queued when the screen was reset. */
  copyToClipboard?: (text: string) => void;
  /** How an image the user pastes reaches the session's agent: saved as a file where the daemon runs, its path pasted
   * in the image's place (see `pasteImage`). Absent for a terminal whose process is not an agent, which gets the
   * paste as the clipboard's text, empty or not. */
  pasteImage?: {
    /** Whether the agent of the session takes a pasted image file's path as an attached image. A session whose agent
     * does not gets the paste as a terminal whose process is not an agent does. */
    takes: (sessionId: string) => boolean;
    /** Saves `image` for the session and resolves to the text to paste in its place. Shows its own failures and then
     * resolves to `undefined`, which pastes nothing. */
    save: (image: Blob, sessionId: string) => Promise<string | undefined>;
    /** Reads the image the clipboard holds, for a paste that carries none itself (a menu's Paste, and a native one
     * the webview hands no image): `undefined` when it holds none. Called only by a terminal that takes images; a
     * rejection pastes an empty paste without a word, as before images were pasted. Absent where the platform cannot
     * read one, which leaves such a paste empty. */
    read?: () => Promise<Blob | undefined>;
    /** Reads the image the clipboard holds for `Ctrl+V` on macOS, which is no paste there but the key an agent such as
     * Codex reads its own clipboard on, and so finds nothing when the agent runs on another machine. Absent where a read
     * on a key press could ask for permission (a browser): the key then reaches the program as it always did. */
    readForKey?: () => Promise<Blob | undefined>;
  };
  /** How files dropped on the terminal reach the session's agent where the page reads them itself (a window with no
   * native paths to give): uploaded to the session's daemon, the paths it answers pasted (see `dropFiles`). Absent for
   * a terminal that takes no such drop (a shell). */
  dropFiles?: {
    /** Uploads `files` for the session and resolves to the text to paste for the ones that arrived, or `undefined` where
     * none did. Shows its own failures. `wanted` tells whether the drop still has a destination, which the uploads check
     * before each file. */
    upload: (files: DroppedFile[], sessionId: string, wanted?: () => boolean) => Promise<string | undefined>;
  };
  /** What the daemon makes of the file paths in the output, for the session on screen: absent where
   * there is no daemon to ask, which leaves paths as plain text. */
  pathLinks?: {
    /** What each of `paths` names, in order. */
    probe: (paths: string[]) => Promise<PathAnswer[]>;
    /** Opens a path that was found: a file in the file viewer, a folder in the file manager, or in the viewer when it
     * has a view (its README or index file). `onHost` asks for a folder to go to the file manager even when it has
     * a view. */
    open: (target: PathLinkTarget, onHost: boolean) => Promise<void>;
    /** Shows a path that was found in the host's file manager, a file selected in its folder. Absent where the
     * host's file manager may not be the user's (any window but the desktop app's own on its local daemon). */
    reveal?: (target: PathLinkTarget) => Promise<void>;
    /** Opens a file that was found with the host's default application. Absent where the host's applications may not
     * be the user's (any window but the desktop app's own on its local daemon). */
    openDefault?: (target: PathLinkTarget) => Promise<void>;
    /** How the daemon host writes a path (`snapshot.host.path_style`), read once: `unix` where unsaid. */
    pathStyle?: PathStyle;
  };
}

/** The width of xterm's scrollbar beside the grid, which its fit leaves out of the columns, for a shell terminal's start
 * size (`shellTerminalGrid.ts`). A copy of xterm's own default (`ViewportConstants.DEFAULT_SCROLL_BAR_WIDTH`), to be
 * checked again when xterm is upgraded: it is not passed to xterm, since setting `scrollbar.width` also turns on its
 * overview ruler, which draws a line beside the scrollbar and redraws with every scroll. */
export const XTERM_SCROLLBAR_WIDTH = 14;

/** The terminal's font: a monospace stack with CJK coverage, since these agents render box-drawing
 * TUIs and sometimes CJK status text, and the default `courier-new` xterm.js falls back to has
 * neither. */
export const TERMINAL_FONT_FAMILY = '"SF Mono", Menlo, Consolas, "Noto Sans Mono CJK SC", "PingFang SC", monospace';

/**
 * Owns the terminal pane end to end: the one `xterm.js` instance, the active session's socket,
 * the connection status, and keyboard focus. All four change together inside `attach()`, which
 * is the only place any of them is written. They must not be independent variables: clicking
 * anything in the UI moves DOM focus off xterm's hidden textarea, so keystrokes would stop reaching
 * the agent while output kept flowing, and a superseded socket's `close` event, arriving
 * asynchronously after a session switch, would stamp "closed" over the new connection's "open".
 * Routing every state change through one method with a `generation` guard (below) closes off both:
 * nothing reads or writes `status`/`socket`/`sessionId` outside `attach()` and the listeners it
 * installs, and a stale socket's events are discarded by comparing against the generation they
 * were opened for.
 *
 * This class only knows about one session's socket; it has no notion of whether that session's
 * process is still meant to be running. Automatic reconnection after a dropped socket is therefore
 * the job of `useTerminalReconnect` (used by `TerminalPane` and `ShellTerminalView`, which have the
 * record with the status this needs), not this one's.
 */
export class TerminalController {
  readonly term: Terminal;
  private readonly fitAddon: FitAddon;
  private handlers: TerminalControllerHandlers;

  private container?: HTMLElement;
  /** The buffer line on the first row when the hovered OSC 8 link was reported. */
  private hoveredViewportY = 0;
  private readonly linkColors: TerminalLinkColors;
  private readonly pathLinks?: PathLinkCache;
  /** Keeps the mouse reports of a click that opens a link from the program. */
  private readonly linkClicks: LinkClickReports;
  /** Has xterm ask the link providers again for the cell under a resting pointer; set by `mount`. */
  private askLinksUnderPointer?: () => void;
  /** False until a frame has passed since `open()`; see `mount`. */
  private touchable = false;
  private openFrame?: number;
  private socket?: WebSocket;
  private sessionId?: string;
  /** The session whose output is currently on screen. It outlives `sessionId`, which a `detach()`
   * clears: that is what lets a detach tell its own session's last output from another session's
   * (see `detach`). */
  private screenSessionId?: string;
  private status: TermStatus = "closed";
  private painted = false;
  /** Bumped on every `attach()`; a socket's event handlers no-op once their generation is stale. */
  private generation = 0;
  /** The saved output being shown for the session on screen, which has no process (see `detach`).
   * Replaced or cleared with the screen, and compared by identity, so a load that arrives for a
   * screen that has since been reset is dropped. Retained after close to mark this screen as a
   * saved snapshot, so repeated renders of a process-less session do not replace it with another load. */
  private savedLoad?: WebSocket;
  /** Saved output or a reset barrier written and not yet parsed. While any is, xterm's answers
   * to output queries are dropped unless it marked the data as the user's (`userInput`), and what
   * the output asks to copy is ignored. */
  private savedWritesInFlight = 0;
  /** The first frame after an attach (a live session's first paint, or an exited shell's paint)
   * written and not yet parsed. What it asks to copy was asked before the attach, and may be long
   * gone from the user's mind. */
  private replayWritesInFlight = 0;
  /** The text a program last asked to copy (OSC 52), while it still stands for what the user picked
   * in that program: the editing menu's Copy offers it when the terminal itself has no selection,
   * since a drag under mouse reporting selects in the program, not here. Dropped once the user turns
   * back to the program (a key, a paste, a press that cannot open the menu) and with the screen. */
  private programCopy?: string;
  /** Counts what the user does that may clear or replace the terminal's selection on purpose: input
   * xterm marks as theirs (keys, pastes, mouse reports other than the pointer moving with no button
   * held), Control-C, which the controller sends itself, and presses that cannot open the editing
   * menu. A selection is put back after a
   * re-assertion of modes only if this has not moved (see `writeInSlices` and its `SelectionGuard`). Motion does
   * not count: it is held back only while a selection is up, so once a re-assertion has cleared it
   * the pointer's next move would be reported and would cancel putting it back. */
  private userActs = 0;
  /** What the output pipeline reads of this controller to put a selection back (see `writeInSlices`). */
  private readonly selectionGuard: SelectionGuard = { userActs: () => this.userActs, disposed: () => this.disposed };
  /** Removes the listeners `mount` puts on the container. */
  private readonly mountListeners = new AbortController();
  /** Set by xterm's `onUserInput` right before the `onData` it belongs to, and consumed there:
   * whether that data came from the user (a key, a paste, an input method) rather than being
   * xterm's own answer to a query. */
  private userInput = false;
  /** `userInput` is watched, so data it leaves unmarked can be told to be an answer to a query. */
  private readonly marksUserInput: boolean;
  private disposed = false;
  private pendingInput: Uint8Array[] = [];
  /** Whether the terminal's process cannot be reached, so nothing is sent to it: no input, answer,
   * resize or activation, and nothing is held for later (see `holdInput`). */
  private inputHeld = false;
  /** Output of this connection xterm has parsed and the daemon has not been told of yet (see
   * `acknowledge`). */
  private parsedUnacknowledged = 0;
  /** This connection's replay mark, until the first paint it describes has arrived. */
  private replayMark?: ReplayMark;
  /** The size the daemon's terminal has, told right after the replay mark, until the paint it describes has arrived.
   * The paint writes every row of the daemon's screen and places the cursor by the daemon's rows, so it is parsed at
   * that size; written into a grid with fewer rows, its top rows would scroll into the scrollback and the cursor would
   * land below where the program drew it. */
  private paintSize?: { cols: number; rows: number };
  /** The paints written at the daemon's size (`paintSize`) and not yet parsed. A paint taken while another is still
   * queued counts before its resize, which parses the earlier one and runs its release. While any is, the terminal is
   * not fitted: a fit would parse the rest of the paint at once, in one task, rather than in xterm's slices. */
  private paintsAtDaemonSize = 0;
  /** The grid the terminal had before the first of those paints, which it goes back to once they have been parsed. */
  private gridBeforePaint?: { cols: number; rows: number };
  /** Whether a fit was asked for while a paint was parsed at the daemon's size, which then fits instead of going back. */
  private fitAskedDuringPaint = false;
  /** The writes of the live output that arrived while a paint was parsed at the daemon's size, made in order once the
   * terminal is back at the grid it is shown at. The daemon applies the size this window asked for right after its
   * paint, so this output may be the program's redraw for that size; parsed at the daemon's, its rows and columns would
   * be cut to the wrong grid, and a program that then draws only what changed never repairs them. */
  private outputHeldDuringPaint: (() => void)[] = [];
  /** The point in the output the last frame of this connection ended at, counted as the daemon
   * counts it; unknown before the replay mark. */
  private outputEnd?: number;
  /** The output written to xterm and not yet parsed, oldest first, with the connection it came on
   * and the point in the output it ends at: xterm parses in order, so the first is what an answer
   * xterm gives now answers. No point marks output whose queries were answered already. */
  private parsing: { generation: number; offset?: number }[] = [];
  /** The pending trailing send of `syncSize`, and the size the daemon was last told. */
  private resizeTimer?: ReturnType<typeof setTimeout>;
  private sentSize?: { cols: number; rows: number };
  /** The display frame this connection last sent (see `sendDisplay`). */
  private sentDisplay?: string;
  /** Whether this connection tells the daemon the person turned to it once it opens (see
   * `activate`): a session the user picked does, a reconnect in the background does not. */
  private activateOnOpen = false;

  private readonly options: Required<Omit<TerminalControllerOptions, "fontSize">>;
  /** Whether the terminal has been fitted to its container at least once. */
  private fitted = false;

  constructor(handlers: TerminalControllerHandlers, initialColorTheme: "light" | "dark", { gpu = true, fittedSizesOnly = false, shiftEnterNewline = false, host, fontSize }: TerminalControllerOptions) {
    this.handlers = handlers;
    this.options = { gpu, fittedSizesOnly, shiftEnterNewline, host };
    // A click that opens a link is not the program's (see `LinkClickReports`).
    const opening = <A extends unknown[]>(open: (...args: A) => Promise<void>) => (...args: A) => {
      this.linkClicks.opened();
      return open(...args);
    };
    const onLinkClick = terminalLinkHandler(handlers.openLink && opening(handlers.openLink), () => this.term.hasSelection(), host);
    this.term = new Terminal({
      scrollback: SCROLLBACK_ROWS,
      fontFamily: TERMINAL_FONT_FAMILY,
      fontSize: fontSize ?? terminalFontSize.get(),
      // The scrollback's wheel speed; what a program that takes the wheel is sent follows it too (`installProgramWheel`).
      scrollSensitivity: terminalScrollSpeed.get(),
      theme: XTERM_THEMES[initialColorTheme],
      // The colours on screen are the agent's own, picked for whichever background its own theme
      // setting assumes, so on the other one some of them all but vanish (a dark theme's pale
      // greys and blues on the light terminal). xterm.js lightens or darkens a foreground under
      // this ratio against its cell's background as far as it can towards it: the WCAG text bar.
      // Faint text is held to half of it, and box-drawing, block-element and most powerline glyphs
      // are left as they are.
      minimumContrastRatio: 4.5,
      altClickMovesCursor: true,
      // With mouse reporting on (Claude Code's fullscreen view), a drag goes to the program and makes
      // no selection of the terminal's own, so there is nothing for its menu to copy; Option-drag
      // selects all the same, as Shift-drag does elsewhere. It takes Option-drag's column selection
      // on macOS with it. The Option-click that would then move the cursor is held to the screens
      // without mouse reporting (see `mount`).
      macOptionClickForcesSelection: true,
      // Decorations, which colour the links, are an experimental API xterm gates behind this.
      allowProposedApi: true,
      // Leaving `allowNonHttpProtocols` unset is what keeps an OSC 8 link to any other scheme
      // (`file:`, a custom app scheme) from being offered at all. A handler of our own also replaces
      // xterm's default, which asks with `confirm()` before opening; the target tooltip stands in.
      linkHandler: {
        activate: onLinkClick,
        hover: (_event, uri, range) => this.hoverLink(uri, range),
        leave: () => this.handlers.onLinkHover?.(undefined),
      },
    });
    this.linkClicks = new LinkClickReports(this.term, host, (event) => {
      const grid = this.grid();
      return grid && cellAtPoint(grid, event.clientX, event.clientY);
    });
    this.fitAddon = new FitAddon();
    this.term.loadAddon(this.fitAddon);
    // Ahead of the addon: where both find a link, the one registered first is used.
    this.term.registerLinkProvider(brokenUrlLinkProvider(this.term, onLinkClick));
    this.term.loadAddon(new WebLinksAddon(onLinkClick, { urlRegex: TERMINAL_URL_REGEX }));
    const paths =
      handlers.pathLinks &&
      installPathLinks(this.term, { ...handlers.pathLinks, open: opening(handlers.pathLinks.open) }, () => this.term.hasSelection(), () => {
        this.linkColors.refresh();
        // A path the pointer already rests on becomes a link without the pointer having to move.
        this.askLinksUnderPointer?.();
      }, host);
    this.pathLinks = paths?.cache;
    // The tooltip is placed against the viewport, so a scroll under the pointer leaves it behind.
    // xterm reports every line feed that scrolls the buffer, even while the view stays put under a
    // streaming output, so only a view that has actually moved counts.
    this.term.onScroll(() => {
      if (this.term.buffer.active.viewportY !== this.hoveredViewportY) this.handlers.onLinkHover?.(undefined);
    });
    this.linkColors = new TerminalLinkColors(this.term, paths?.segments);
    this.term.parser.registerOscHandler(OSC_52, (payload) => {
      const text = osc52ClipboardText(payload);
      if (text && this.savedWritesInFlight === 0 && this.replayWritesInFlight === 0) {
        this.programCopy = text;
        this.handlers.copyToClipboard?.(text);
      }
      // Handled even when ignored, which keeps xterm from logging it as an unknown sequence.
      return true;
    });

    // `Ctrl+C` is swallowed by WKWebView above xterm.js while every other modifier combination
    // passes through (see "Known pitfalls of the Tauri / Rust approach" in docs/architecture.md) —
    // it is the most-used key in a terminal, so it is intercepted here and its raw byte (ETX, 0x03) is
    // written directly, bypassing xterm's own key-to-data pipeline entirely.
    this.term.attachCustomKeyEventHandler((event) => {
      const data =
        (this.options.shiftEnterNewline ? shiftEnterSequence(event) : undefined) ??
        (this.options.host.os === "macos" ? macEditingSequence(event) : undefined);
      if (data !== undefined) {
        event.preventDefault();
        if (event.type === "keydown") this.term.input(data, true);
        return false;
      }
      if (event.type === "keydown" && isPlainCtrl(event, "c")) {
        event.preventDefault();
        this.programCopy = undefined;
        this.userActs++;
        this.sendInput(new Uint8Array([0x03]));
        return false;
      }
      if (event.type === "keydown" && this.options.host.os === "macos" && isPlainCtrl(event, "v")) {
        const sessionId = this.inputSessionId;
        const pasting = this.handlers.pasteImage;
        const read = pasting?.readForKey;
        if (sessionId && pasting && read && pasting.takes(sessionId)) {
          event.preventDefault();
          // A held key would save and paste the image once per repeat.
          if (event.repeat) return false;
          this.programCopy = undefined;
          this.userActs++;
          // With no image the key goes to the program after all, for whatever else it does there.
          this.pasteClipboardImage(sessionId, pasting, read, () => this.term.input("\x16", true));
          return false;
        }
      }
      return true;
    });

    this.marksUserInput = watchUserInput(this.term, () => (this.userInput = true));
    this.term.onData((data) => {
      let fromUser = this.userInput;
      this.userInput = false;
      // The daemon answers the queries it can itself and leaves them out of the output. Every view
      // attached to the terminal answers the rest, and a program that got each answer twice would
      // read the second as input, so answers go as reply frames, of which the daemon writes one
      // view's (see `apps/daemon/PROTOCOL.md`, "`GET /ws/term/:session` — terminal stream").
      if (!fromUser && this.marksUserInput && !FOCUS_REPORT.test(data)) {
        this.sendReply(data);
        return;
      }
      if (fromUser && !isButtonlessMotion(data)) this.userActs++;
      // Saved output may have turned mouse tracking on, with the reset (`RESET_REPORTING_MODES`)
      // still to be parsed: a click then would be reported, and a report is not the user typing.
      if (
        fromUser &&
        this.savedWritesInFlight > 0 &&
        this.term.modes.mouseTrackingMode !== "none" &&
        MOUSE_REPORT.test(data)
      ) {
        fromUser = false;
      }
      // A mouse report is not the user turning back to the program: the pointer crossing the screen
      // on the way to a right-click must leave what the program copied on offer.
      const report = MOUSE_REPORT.test(data);
      if (fromUser && !report) this.programCopy = undefined;
      const bytes = new TextEncoder().encode(data);
      if (report) this.linkClicks.report(() => this.sendInput(bytes, fromUser));
      else this.sendInput(bytes, fromUser);
    });
    // Mouse reports in the default encoding are not UTF-8: a coordinate is `32 + n`, so a byte can
    // exceed 127, and xterm always sends them through `onBinary` rather than `onData`, as a JS
    // string of raw code units (one per byte), hence the mask back to a byte rather than a UTF-8
    // encode (see "Known pitfalls of the Tauri / Rust approach" in docs/architecture.md). xterm
    // does not mark them as the user's, and they are not typing. While saved output is parsed they
    // are dropped along with xterm's own replies (see `sendInput`); after that the reset reporting
    // modes (`RESET_REPORTING_MODES`) stop xterm from producing them.
    this.term.onBinary((data) => {
      const bytes = Uint8Array.from(data, (c) => c.charCodeAt(0) & 0xff);
      this.linkClicks.report(() => this.sendInput(bytes, false));
    });
  }

  /** The screen's cell grid, or `undefined` while it is not in the document. */
  private grid(): TerminalGrid | undefined {
    const screen = this.term.element?.querySelector(".xterm-screen")?.getBoundingClientRect();
    if (!screen) return undefined;
    const { cols, rows } = this.term;
    return { cols, rows, viewportY: this.term.buffer.active.viewportY, screen };
  }

  /** Reports the OSC 8 link the pointer has come onto, placed from the screen's cell grid. */
  private hoverLink(uri: string, range: IBufferRange): void {
    const grid = this.grid();
    if (!grid) return;
    this.hoveredViewportY = grid.viewportY;
    this.handlers.onLinkHover?.(linkBox(uri, range, grid));
  }

  mount(container: HTMLElement): void {
    this.container = container;
    this.term.open(container);
    exposeReadOnlyView(this.term);
    installProgramWheel(this.term, () => this.term.options.scrollSensitivity ?? 1);
    const { signal } = this.mountListeners;
    container.addEventListener(
      "mousedown",
      (event) => {
        // Under mouse reporting an Option-click forces a selection rather than reaching the program,
        // and xterm would turn a click that selected nothing into arrow keys towards it, which a
        // fullscreen program reads as keys of its own (Claude Code walks its prompt history). Set
        // before xterm's own listener on its element reads it.
        this.term.options.altClickMovesCursor = this.term.modes.mouseTrackingMode === "none";
        this.activate();
        // A secondary press opens the editing menu, which is how what the program copied gets used.
        if (!isSecondaryPress(event, this.options.host)) {
          this.programCopy = undefined;
          this.userActs++;
        }
      },
      { capture: true, signal },
    );
    // A paste of an image arrives as an event with no text: xterm would send an empty paste, which only some agents
    // answer by reading the clipboard themselves, and only on the machine the clipboard is on. Ahead of xterm's own
    // listeners, which sit on its element and its textarea below the container.
    container.addEventListener(
      "paste",
      (event) => {
        const sessionId = this.inputSessionId;
        const pasting = this.handlers.pasteImage;
        if (!pasting || !sessionId || !pasting.takes(sessionId) || event.clipboardData?.getData("text/plain")) return;
        const image = imageInPaste(event.clipboardData);
        if (!image && !pasting.read) return;
        event.preventDefault();
        event.stopPropagation();
        this.pasteImage(sessionId, image);
      },
      { capture: true, signal },
    );
    // xterm reports pointer motion to a program that tracks any motion in the SGR encodings (Claude
    // Code's fullscreen view does) as the user's input, and clears its own selection on any user input. A selection forced
    // under mouse reporting (Option-drag on macOS) would then be gone the moment the pointer moved on
    // its way to a right-click, leaving the editing menu nothing to copy. While the terminal holds a
    // selection, motion with no button held is kept from the report, which xterm's element listens
    // for: the program sees no hover until the selection goes, which a click, a key or the wheel still
    // does. Over the screen the motion is held back only once it has passed the screen element, whose
    // own listener finds the link under the pointer, so a link's hover still ends when it is left.
    const screen = this.term.element?.querySelector<HTMLElement>(".xterm-screen");
    const holdBack = (event: MouseEvent) =>
      event.buttons === 0 && this.term.modes.mouseTrackingMode === "any" && this.term.hasSelection();
    container.addEventListener(
      "mousemove",
      (event) => {
        if (!(event.target instanceof Node && screen?.contains(event.target)) && holdBack(event)) event.stopPropagation();
      },
      { capture: true, signal },
    );
    screen?.addEventListener(
      "mousemove",
      (event) => {
        if (holdBack(event)) event.stopPropagation();
      },
      { signal },
    );
    if (screen) this.askLinksUnderPointer = watchPointerForLinks(this.term, screen, signal);
    this.linkClicks.watch(container, signal);
    // Coming back to the window: the person turns to the terminal it shows.
    const stopFocusReturn = onWindowFocusReturn(() => {
      if (this.inForeground()) this.activate();
    });
    signal.addEventListener("abort", stopFocusReturn);
    // Observed: fitting or clearing the terminal in the same task as `open()` throws from inside
    // xterm's own scheduled work, where no caller's `try` can catch it — and an uncaught throw
    // there takes the whole window down with it. Deferring by a frame avoids it. This is anchored
    // to that observation rather than to any internal state of the library, which is not ours to
    // assume.
    this.openFrame = requestAnimationFrame(() => {
      this.openFrame = undefined;
      this.touchable = true;
      if (this.options.gpu) this.useWebglRenderer();
      this.fit();
    });
  }

  /**
   * Draws the terminal on the GPU instead of with DOM elements: a streaming agent repaints
   * constantly, and the DOM renderer's per-row elements are the costly way to do that. Loaded after
   * `open()`, as the addon needs the terminal's element, and given up on without a trace where the
   * webview has no WebGL 2 or loses the context later: xterm then goes on with its DOM renderer,
   * which costs more per repaint for a streaming agent and may draw some details, such as
   * glyph edges, a little differently from the GPU renderer.
   */
  private useWebglRenderer(): void {
    try {
      const webgl = new WebglAddon();
      webgl.onContextLoss(() => webgl.dispose());
      this.term.loadAddon(webgl);
    } catch {
      // Stays on the DOM renderer.
    }
  }

  dispose(): void {
    // The scheduled frame would otherwise fit a disposed terminal, and a throw inside it is
    // exactly the uncatchable kind this class defers around in the first place.
    if (this.openFrame !== undefined) cancelAnimationFrame(this.openFrame);
    clearTimeout(this.resizeTimer);
    this.linkColors.dispose();
    this.pathLinks?.clear();
    this.mountListeners.abort();
    this.programCopy = undefined;
    this.disposed = true;
    this.generation++;
    this.socket?.close();
    this.socket = undefined;
    this.savedLoad?.close();
    this.savedLoad = undefined;
    this.term.dispose();
  }

  /** Text selected in the terminal buffer, independent of the document's selection. */
  get selectedText(): string {
    return this.term.getSelection();
  }

  /** The text the program on screen last asked to copy (OSC 52), while it is still current; see
   * `programCopy`. */
  get programCopiedText(): string | undefined {
    return this.programCopy;
  }

  /** Whether the program on screen has mouse reporting on, which sends a plain drag to it rather than
   * selecting here. */
  get mouseReporting(): boolean {
    return this.term.modes.mouseTrackingMode !== "none";
  }

  /** The path link under a client point, if the link the pointer last hovered still covers it: xterm does not always
   * report a leave when a scroll takes a link from under a resting pointer (when it carries the link off the screen,
   * for one). */
  pathLinkAt(clientX: number, clientY: number): PathLinkTarget | undefined {
    const hovered = this.pathLinks?.hovered;
    const grid = this.grid();
    const cell = hovered && grid && cellAtPoint(grid, clientX, clientY);
    if (!hovered || !cell) return undefined;
    return rangeHasCell(hovered.range, cell) ? hovered.target : undefined;
  }

  /** Shows a path link in the host's file manager. */
  revealPathLink(target: PathLinkTarget): Promise<void> {
    return this.handlers.pathLinks?.reveal?.(target) ?? Promise.resolve();
  }

  /** Opens a path link's file with the host's default application. */
  openPathLinkInDefaultApplication(target: PathLinkTarget): Promise<void> {
    return this.handlers.pathLinks?.openDefault?.(target) ?? Promise.resolve();
  }

  selectAll(): void {
    if (this.touchable && !this.disposed) this.term.selectAll();
  }

  /**
   * Holds or releases the terminal's output to its process, for as long as the process cannot be
   * reached. Held, nothing the user does or xterm answers reaches the socket (keys, input methods,
   * pastes, mouse reports, answers to queries, resizes, activation), `inputSessionId` names no
   * destination, and nothing is queued: input accepted while the socket was still connecting is
   * dropped, never sent once the terminal is reached again. Releasing sends nothing either; the
   * caller attaches anew (`attach`), which repaints the screen.
   */
  holdInput(held: boolean): void {
    if (this.inputHeld === held) return;
    this.inputHeld = held;
    if (!held) return;
    this.pendingInput = [];
    // A size that settled after this would reach the process the moment the hold lifted.
    clearTimeout(this.resizeTimer);
    this.activateOnOpen = false;
  }

  /** The session that can accept input now: the one the socket is connected or connecting to, none
   * while the input is held. */
  get inputSessionId(): string | undefined {
    if (this.disposed || !this.touchable || this.inputHeld) return undefined;
    if (this.socket?.readyState === WebSocket.OPEN || this.socket?.readyState === WebSocket.CONNECTING) return this.sessionId;
    return undefined;
  }

  /**
   * Checks the destination again after a clipboard read and lets xterm apply bracketed paste. Empty
   * text is pasted too, as a native paste of a clipboard without text is: a program such as an agent's
   * input reads an empty bracketed paste as the cue to fetch an image from the clipboard itself, which
   * is all a terminal that cannot save images (`pasteImage`) has to offer.
   */
  paste(text: string, sessionId: string): void {
    if (this.inputSessionId !== sessionId) return;
    this.term.paste(text);
  }

  /**
   * Why `sessionId` cannot take a quote now, if it cannot: it takes no input, or the program on screen does not read a
   * paste as one piece (bracketed paste). Without that mode the quote's line breaks would arrive as Enter presses and
   * send it line by line.
   */
  quoteBlock(sessionId: string): QuoteBlock | undefined {
    if (this.inputSessionId !== sessionId) return "input";
    return this.term.modes.bracketedPasteMode ? undefined : "program";
  }

  /**
   * Pastes `text` as a block quote (see `quotedText`) into the input of `sessionId`, which is not sent. A quote added
   * to an input that already holds text starts on a new line (`quoteLead`), in the same paste. A blank line follows
   * it, since the agent reads the input as it is typed, where Markdown would take a line right under the quote into it
   * (the message composer's are set apart by the daemon as it writes a message).
   */
  quote(text: string, sessionId: string): void {
    const quoted = quotedText(text);
    if (quoted === "" || this.quoteBlock(sessionId) !== undefined) return;
    this.term.paste(`${quoteLead(this.term.buffer.active)}${quoted}\n`);
  }

  /**
   * Pastes `text`, one line such as a path Add as context writes, into the input of `sessionId`, which is not sent,
   * after a space where the cursor follows other text (`wordLead`). Nothing is written while the session takes no input.
   */
  writeInput(text: string, sessionId: string): void {
    if (text === "" || this.inputSessionId !== sessionId) return;
    this.term.paste(wordLead(this.term.buffer.active) + text);
  }

  /**
   * Pastes the image a paste with no text stands for: `image` where the paste carried one, otherwise the one
   * `pasteImage.read` finds on the clipboard. A session whose agent takes images (`pasteImage.takes`) gets the path of
   * the file the image was saved as, which the agent reads as an attached image wherever the daemon runs; any other
   * terminal (which never reads the clipboard for an image, since that may ask for permission), a platform that cannot
   * read one, a clipboard that holds none or one that could not be read gets what a paste of no text always was, an
   * empty one. The destination is checked again once the image is read and saved, each of which may take a prompt or a
   * transfer.
   */
  pasteImage(sessionId: string, image?: Blob): void {
    const pasting = this.handlers.pasteImage;
    const read = image ? () => Promise.resolve(image) : pasting?.read;
    if (!pasting || !pasting.takes(sessionId) || !read) return this.paste("", sessionId);
    this.pasteClipboardImage(sessionId, pasting, read, () => this.paste("", sessionId));
  }

  /**
   * Reads an image with `read`, saves it and pastes the text `save` answers; with no image, or a read that fails,
   * `noImage` runs instead. The destination is checked again after the read and after the save, either of which may
   * take a prompt or a transfer: a session no longer taking input gets nothing, and nothing is saved for it once the
   * read finds it gone. `noImage` runs after the read, so it follows any key typed meanwhile.
   */
  private pasteClipboardImage(
    sessionId: string,
    pasting: NonNullable<TerminalControllerHandlers["pasteImage"]>,
    read: () => Promise<Blob | undefined>,
    noImage: () => void,
  ): void {
    new Promise<Blob | undefined>((resolve) => resolve(read()))
      .catch(() => undefined)
      .then(async (blob) => {
        if (this.inputSessionId !== sessionId) return;
        if (!blob) return noImage();
        const text = await pasting.save(blob, sessionId);
        if (text !== undefined) this.paste(text, sessionId);
      })
      // `save` shows its own failures, so a rejection here has nothing more to tell the user.
      .catch(() => {});
  }

  /** Pastes the paths of files dropped on the terminal (see `droppedPathsText`), as one paste. */
  pasteDroppedPaths(paths: string[], sessionId: string): void {
    this.paste(droppedPathsText(paths), sessionId);
  }

  /**
   * Pastes the paths of `files`, dropped on the terminal, once `dropFiles.upload` has sent them to the session's
   * daemon. The destination is checked again when the uploads are done, which may take long: a session no longer
   * selected, or that cannot take input, gets nothing, and never the paths of a session it was not dropped on.
   */
  dropFiles(files: DroppedFile[], sessionId: string): void {
    this.handlers.dropFiles
      ?.upload(files, sessionId, () => this.inputSessionId === sessionId)
      .then((text) => {
        if (text !== undefined) this.paste(text, sessionId);
      })
      // `upload` shows its own failures, so a rejection here has nothing more to tell the user.
      .catch(() => {});
  }

  /**
   * Names xterm's input textarea for assistive technology. xterm reads its name from a
   * process-wide English string once, in `open()`, so it can neither follow a language change nor
   * be set per instance; this overwrites the attribute, so call it after `mount()` and whenever the
   * label changes.
   */
  setInputLabel(label: string): void {
    this.term.textarea?.setAttribute("aria-label", label);
  }

  get currentStatus(): TermStatus {
    return this.status;
  }

  get currentSessionId(): string | undefined {
    return this.sessionId;
  }

  /**
   * Switches the running terminal's colours to the given mode's palette, without recreating the
   * `xterm.js` instance — xterm applies a theme change to the live screen immediately, so this is
   * the one safe way to follow the app's light/dark switch (the instance itself is mount-only, per
   * `useTerminalController`).
   */
  setColorTheme(mode: "light" | "dark"): void {
    this.term.options.theme = XTERM_THEMES[mode];
    this.linkColors.reset();
    this.sendDisplay();
  }

  /**
   * Draws the running terminal at `size` pixels and fits it anew, which `syncSize` tells the daemon: a cell's size
   * changes with the font, and so does how many fit. xterm measures the new cell size as the option is set, so the fit
   * right after already sees it. A link tooltip is dropped, being placed from the old cells.
   */
  setFontSize(size: number): void {
    if (this.term.options.fontSize === size) return;
    this.term.options.fontSize = size;
    this.handlers.onLinkHover?.(undefined);
    this.fit();
    this.syncSize();
  }

  /** Scrolls the running terminal at `speed` times the base wheel speed (`terminalScrollSpeed`): its scrollback, and
   * what a program that takes the wheel is sent. */
  setScrollSpeed(speed: number): void {
    this.term.options.scrollSensitivity = speed;
  }

  /**
   * The one state transition. Tears down any existing socket, resets the screen, connects to the
   * new session's terminal stream, and — only when `userInitiated`, and not after a tap —
   * restores keyboard focus to xterm; atomically enough that nothing outside this method ever
   * observes a mix of old and new session/socket/status/focus.
   *
   * `userInitiated` separates a selection or a manual Reconnect click (focus belongs on the
   * terminal) from a backoff timer healing a dropped connection in the background (focus must stay
   * wherever it already was — a user mid-keystroke in an open dialog must not be yanked out of it
   * by a reconnect they did not ask for).
   *
   * Call this only for a session that is actually running (`working` / `waiting_user` / `idle`);
   * an interrupted or archived session must be resumed first (`resume_session`), per
   * `apps/daemon/PROTOCOL.md` — attaching to a session whose process is not running gets only the
   * output its last process left, if any, and then the close. That close is still handled below
   * (as `not_running`) as a safety net for the race where a session stops between the click and
   * the socket connecting, not as the normal path for opening a session without a process.
   */
  attach(sessionId: string, wsUrl: string, userInitiated: boolean): void {
    const generation = ++this.generation;
    this.socket?.close();
    this.socket = undefined;
    this.sessionId = sessionId;
    // Anything held belonged to the connection before.
    this.pendingInput = [];
    this.linkClicks.drop();
    this.replayMark = undefined;
    this.paintSize = undefined;
    this.outputEnd = undefined;
    this.sentDisplay = undefined;
    // Attaching anew on a change of the session's state counts as the user's too, so only a window the
    // user is in claims the terminal by it.
    this.activateOnOpen = userInitiated && this.windowAttended();
    this.parsedUnacknowledged = 0;
    // Reset unconditionally: the daemon's first paint redraws the whole screen and the scrollback
    // it is asked for from its own parsed copy, not just what changed since the drop. Anything
    // older than the daemon's scrollback is lost on every reconnect.
    this.resetScreen();
    this.screenSessionId = sessionId;
    this.setStatus("connecting");

    const attachUrl = new URL(wsUrl);
    attachUrl.searchParams.set("history", String(SCROLLBACK_ROWS));
    const socket = new WebSocket(attachUrl.toString());
    socket.binaryType = "arraybuffer";
    this.socket = socket;

    let everOpened = false;
    let firstFrame = true;

    socket.addEventListener("open", () => {
      if (generation !== this.generation) return;
      everOpened = true;
      if (this.activateOnOpen) this.sendActivate();
      if (this.fitted || !this.options.fittedSizesOnly) {
        // A paint of the connection before may still be parsed at its daemon's size, which is not this window's.
        const { cols, rows } = this.paintsAtDaemonSize > 0 && this.gridBeforePaint ? this.gridBeforePaint : this.term;
        this.sendResize(cols, rows);
      }
      for (const data of this.pendingInput.splice(0)) socket.send(data);
      this.sendDisplay();
      // Opts into the daemon's credit window at once, rather than with the first batch
      // acknowledged, which a client attaching during a flood would otherwise be sent ahead of.
      socket.send(JSON.stringify({ type: "ack", bytes: 0 } satisfies TermControl));
      this.setStatus("open");
      if (userInitiated && !interactionIsTouch()) this.term.focus();
    });
    socket.addEventListener("message", (ev) => {
      if (generation !== this.generation) return;
      if (typeof ev.data === "string") {
        this.readTermEvent(ev.data);
        return;
      }
      if (!(ev.data instanceof ArrayBuffer)) return;
      // The daemon sends its first paint as one frame, ahead of any live output. The first frame is
      // held to that rule whatever it is.
      const replay = firstFrame;
      firstFrame = false;
      if (replay) this.replayWritesInFlight++;
      const length = ev.data.byteLength;
      // A fresh paint in place of output this connection fell behind on starts with a reset of the
      // screen (RIS), so what the links and the program's copy said of the screen before goes.
      if (!replay && this.replayMark?.length === length) this.forgetScreenOnceParsed();
      if (this.painted && !replay) {
        this.writeOutput(new Uint8Array(ev.data), () => this.acknowledge(generation, socket, length));
        return;
      }
      const paint = !this.painted;
      // The write callback fires once xterm has parsed the data; the frame after it is when the
      // renderer has drawn it.
      this.writeOutput(new Uint8Array(ev.data), () => {
        this.acknowledge(generation, socket, length);
        if (replay) this.replayWritesInFlight--;
        if (!paint) return;
        requestAnimationFrame(() => {
          if (generation === this.generation) this.setPainted(true);
        });
      });
    });
    socket.addEventListener("close", () => {
      if (generation !== this.generation) return;
      // The daemon closes at once, after at most the saved output, when the session's process is
      // not running — that is a status to display and offer resume for, not a dropped connection
      // (apps/daemon/PROTOCOL.md, "`GET /ws/term/:session` — terminal stream"). It is also what a
      // *reconnect* gets if it loses a race against the session genuinely ending, so callers must
      // not treat this alone as proof the process is gone — only the session's own stored status
      // says that.
      this.setStatus(everOpened ? "closed" : "not_running");
    });

    // Picked by a tap, focus stays where it is: the terminal's hidden text field would raise the
    // on-screen keyboard over the session just picked (`interactionIsTouch`); a tap on the
    // terminal focuses it.
    if (userInitiated && !interactionIsTouch()) {
      // Focus follows the session switch even while still connecting, so keystrokes typed during
      // the brief "connecting" window are queued (see sendInput below) instead of landing nowhere.
      this.term.focus();
    }
  }

  /** Puts keyboard focus on the terminal, as when a session is selected. Skipped while the terminal
   * is untouchable (see `mount`). */
  focus(): void {
    if (this.touchable) this.term.focus();
  }

  /** Detaches without connecting a new session — used when nothing is selected, or the selected
   * session has no process (interrupted/archived) and waiting to be resumed.
   *
   * With `savedOutputUrl` (the session's terminal socket), replaces the live screen with the
   * daemon's saved snapshot, even for the same session: a live socket may already have delivered
   * the agent's shutdown cleanup. Read-only: nothing is sent on the saved-output socket, and
   * nothing typed goes anywhere. A later detach for the same process-less session keeps that
   * snapshot, including while its load is pending; `attach()` replaces it on resume.
   *
   * `keepScreenFor` names the session the pane is detaching to. Without a saved-output URL, its
   * existing screen is kept only if it belongs to that session. Pass nothing when the pane loses
   * its session altogether, so output never remains under another session's header or no header.
   */
  detach({
    keepScreenFor,
    savedOutputUrl,
  }: {
    keepScreenFor?: string;
    savedOutputUrl?: string;
  }): void {
    this.generation++;
    this.socket?.close();
    this.socket = undefined;
    this.sessionId = undefined;
    this.linkClicks.drop();
    if (
      keepScreenFor === undefined ||
      keepScreenFor !== this.screenSessionId ||
      (savedOutputUrl !== undefined && this.savedLoad === undefined)
    ) {
      this.resetScreen();
      if (keepScreenFor !== undefined && savedOutputUrl !== undefined) {
        this.loadSavedOutput(keepScreenFor, savedOutputUrl);
      }
    }
    this.setStatus("closed");
  }

  private loadSavedOutput(sessionId: string, url: string): void {
    const socket = new WebSocket(url);
    socket.binaryType = "arraybuffer";
    this.savedLoad = socket;
    this.screenSessionId = sessionId;
    socket.addEventListener("message", (ev) => {
      if (this.savedLoad !== socket || !(ev.data instanceof ArrayBuffer)) return;
      this.savedWritesInFlight++;
      this.write(new Uint8Array(ev.data));
      // The process that left these modes on is gone, so nothing is listening for what xterm
      // would report under them.
      this.term.write(RESET_REPORTING_MODES, () => this.savedWritesInFlight--);
    });
  }

  private readTermEvent(text: string): void {
    let event: TermEvent;
    try {
      event = JSON.parse(text) as TermEvent;
    } catch {
      return;
    }
    // A size told anywhere else follows live output, which this window lays out at its own fitted grid.
    if (event.type === "size") {
      if (this.replayMark) this.paintSize = { cols: event.cols, rows: event.rows };
      return;
    }
    if (event.type !== "replay") return;
    this.paintSize = undefined;
    if (event.length > 0) this.replayMark = event;
    else this.outputEnd = event.offset;
  }

  /** Writes a frame of this connection's output, noting the point in the output it ends at for the
   * answers xterm gives while parsing it (see `parsing`). */
  private writeOutput(data: Uint8Array, onParsed?: () => void): void {
    const plan = planOutputWrites(data, this.replayMark, this.outputEnd);
    const paintSize = this.paintSize;
    this.replayMark = undefined;
    this.paintSize = undefined;
    this.outputEnd = plan.outputEnd;
    if (paintSize) this.takePaintSize(paintSize);
    // Released ahead of the frame's own callback, which for a first paint asks for the frame that lifts the loading
    // cover, so the cover lifts on the grid the terminal is shown at: unless a fresh paint has come before this one was
    // parsed, which is still at the daemon's size then.
    const parsed = paintSize
      ? () => {
        this.releasePaintSize();
        onParsed?.();
        // Last, since xterm may parse a write made here at once, which must not count as part of the paint.
        if (!this.disposed && this.paintsAtDaemonSize === 0) this.writeHeldOutput();
      }
      : onParsed;
    const generation = this.generation;
    const writeFrame = () => {
      for (const [index, write] of plan.writes.entries()) {
        const last = index === plan.writes.length - 1;
        // `onParsed` fires once the whole frame is parsed, so only the last write carries it.
        this.writeParsed(write.data, generation, write.offset, last ? parsed : undefined);
      }
    };
    if (!paintSize && this.paintsAtDaemonSize > 0) this.outputHeldDuringPaint.push(writeFrame);
    else writeFrame();
  }

  /** Writes the output held while a paint was parsed (`outputHeldDuringPaint`): once the grid is back, or ahead of a
   * reset or a fresh paint, which must come after it and replaces what it drew. */
  private writeHeldOutput(): void {
    for (const writeFrame of this.outputHeldDuringPaint.splice(0)) writeFrame();
  }

  /** Resizes before the paint is written, never from xterm's write queue: xterm parses everything written and not yet
   * parsed before it resizes, so the output written before the paint is parsed at the size it was written for, while
   * a resize from a callback of the queue would parse the paint too at the old size. */
  private takePaintSize({ cols, rows }: { cols: number; rows: number }): void {
    this.writeHeldOutput();
    if (this.paintsAtDaemonSize === 0) {
      this.gridBeforePaint = { cols: this.term.cols, rows: this.term.rows };
      this.fitAskedDuringPaint = false;
    }
    this.paintsAtDaemonSize++;
    if (this.term.cols !== cols || this.term.rows !== rows) this.term.resize(cols, rows);
  }

  /** Takes the terminal back to the grid it is shown at once the paints at the daemon's size have been parsed, the way
   * a resize would: rows the screen no longer has room for go into the scrollback, blank ones below the cursor first.
   * That is the grid it had before them, which a size hold during a resize drag or a panel's ease keeps; or, when a fit
   * was asked for meanwhile or it was never fitted, a fit, which leaves a view that cannot be fitted yet at the daemon's
   * size until it can. */
  private releasePaintSize(): void {
    if (this.disposed || --this.paintsAtDaemonSize > 0) return;
    const before = this.gridBeforePaint;
    this.gridBeforePaint = undefined;
    if (this.fitAskedDuringPaint || !this.fitted || !before) this.fit();
    else if (this.term.cols !== before.cols || this.term.rows !== before.rows) this.term.resize(before.cols, before.rows);
    this.syncSize();
  }

  /** `generation` is that of the connection the output came from. */
  private writeParsed(data: Uint8Array, generation: number, offset: number | undefined, onParsed?: () => void): void {
    this.parsing.push({ generation, offset });
    this.write(data, () => {
      this.parsing.shift();
      onParsed?.();
    });
  }

  private write(data: Uint8Array, onParsed?: () => void): void {
    writeInSlices(this.term, data, this.selectionGuard, onParsed);
  }

  /** Tells the daemon the terminal's current size once it has settled for `RESIZE_SETTLE_MS`, and
   * only if it differs from what the daemon already has. Each size sent is a SIGWINCH to the agent,
   * so repeated calls as a container changes size must not forward every intermediate size. */
  syncSize(): void {
    clearTimeout(this.resizeTimer);
    this.resizeTimer = setTimeout(() => {
      // Hidden, or not laid out (the Remote devices page takes the terminal's place): no size was fitted to, and
      // nothing is on screen to tell the daemon of.
      if (this.container && (this.container.offsetWidth === 0 || this.container.offsetHeight === 0)) return;
      // A cell's size changes with the page's zoom, which also fits the terminal anew.
      this.sendDisplay();
      if (!this.fitted && this.options.fittedSizesOnly) return;
      // The daemon's own size while a paint is parsed at it; the release syncs once it is back.
      if (this.paintsAtDaemonSize > 0) return;
      const { cols, rows } = this.term;
      if (this.sentSize?.cols === cols && this.sentSize.rows === rows) return;
      // A terminal resized in a window in the background only says what size it would like; the
      // person changing the layout of the window they work in takes the terminal's size with it.
      // The size goes first, so the activation applies it rather than the one asked for before.
      this.sendResize(cols, rows);
      if (this.inForeground()) this.activate();
    }, RESIZE_SETTLE_MS);
  }

  /** Skipped while the terminal is untouchable (see `mount`); there is nothing on screen to clear
   * that early anyway.
   *
   * The reset is queued behind whatever has been written and not parsed yet, rather than done on
   * the spot: xterm parses a write in a later task, and `reset()` does not drop what is still
   * queued, so a large replay written just before a session switch would otherwise be drawn on the
   * next session's screen. */
  private resetScreen(): void {
    this.screenSessionId = undefined;
    this.programCopy = undefined;
    // What the daemon said of the paths was for the session shown until now.
    this.pathLinks?.clear();
    this.savedLoad?.close();
    this.savedLoad = undefined;
    this.setPainted(false);
    if (!this.touchable) return;
    this.writeHeldOutput();
    // Queued live output may contain a query. Its answer must not reach the next session's
    // connection while this reset waits for that output to finish parsing.
    this.savedWritesInFlight++;
    this.term.write("", () => {
      this.savedWritesInFlight--;
      if (this.disposed) return;
      this.term.reset();
      this.forgetScreenLinks();
    });
  }

  /** Forgets what the links and the pointer's hover said of the screen, which a reset replaces. */
  private forgetScreenLinks(): void {
    this.linkColors.reset();
    this.pathLinks?.clear();
    this.handlers.onLinkHover?.(undefined);
  }

  /** Forgets what the links, the hover and the program's copy said of the screen once what was
   * written before has been parsed, where a paint written next resets the screen. */
  private forgetScreenOnceParsed(): void {
    this.writeHeldOutput();
    this.term.write("", () => {
      if (this.disposed) return;
      this.programCopy = undefined;
      this.forgetScreenLinks();
    });
  }

  /** Whether the person is working in this terminal's window. */
  private windowAttended(): boolean {
    return document.visibilityState === "visible" && windowHasFocus();
  }

  /** Whether the person is working in this terminal's window and the terminal is shown in it. */
  private inForeground(): boolean {
    return this.windowAttended() && this.touchable && (this.container?.offsetWidth ?? 0) > 0;
  }

  /** Tells the daemon the person turned to this terminal (picked its session, pressed on it, came
   * back to its window, or resized the window they work in), so the terminal takes this client's
   * size and the program's queries its display however long ago anything was typed here (see
   * `apps/daemon/PROTOCOL.md`, "`GET /ws/term/:session` — terminal stream"). Sent once the
   * connection opens when it is still connecting; dropped without a connection. */
  private activate(): void {
    if (this.inputHeld) return;
    if (this.socket?.readyState === WebSocket.OPEN) this.sendActivate();
    else if (this.socket?.readyState === WebSocket.CONNECTING) this.activateOnOpen = true;
  }

  private sendActivate(): void {
    if (this.inputHeld) return;
    this.socket?.send(JSON.stringify({ type: "activate" } satisfies TermControl));
  }

  /** Skipped while the terminal is untouchable (see `mount`) and while the pane has no size: a
   * `ResizeObserver` reports the container's first, zero-sized layout pass, and the next
   * observation fits for real. Put off while a paint is parsed at the daemon's size, until it has
   * been (see `releasePaintSize`). */
  fit(): void {
    if (this.paintsAtDaemonSize > 0) {
      this.fitAskedDuringPaint = true;
      return;
    }
    if (
      !this.touchable ||
      !this.container ||
      this.container.offsetWidth === 0 ||
      this.container.offsetHeight === 0
    ) {
      return;
    }
    this.fitAddon.fit();
    this.fitted = true;
  }

  private setPainted(painted: boolean): void {
    if (this.painted === painted) return;
    this.painted = painted;
    this.handlers.onPaintedChange?.(painted);
  }

  private setStatus(status: TermStatus): void {
    this.status = status;
    this.handlers.onStatusChange(status);
  }

  private sendInput(data: Uint8Array, fromUser = true): void {
    if (this.inputHeld) return;
    if (this.savedWritesInFlight > 0 && !fromUser) return;
    if (this.socket?.readyState === WebSocket.OPEN) {
      this.socket.send(data);
    } else if (this.socket?.readyState === WebSocket.CONNECTING) {
      // `WebSocket.send()` throws before OPEN; buffer and flush there instead of dropping the
      // keystroke. CLOSING/CLOSED intentionally do not buffer, or input typed after the pane goes
      // idle would all replay into whatever session connects next.
      this.pendingInput.push(data);
    }
  }

  /** Tells the daemon that xterm has parsed `bytes` more of this connection's output, once that
   * comes to `ACK_BYTES`: the daemon sends a terminal stream no more than a window of output ahead
   * of what its client has acknowledged, so a client that cannot keep up is not buried in output,
   * and once it falls too far behind it is sent a fresh paint in place of the backlog (see
   * `apps/daemon/PROTOCOL.md`, "`GET /ws/term/:session` — terminal stream"). */
  private acknowledge(generation: number, socket: WebSocket, bytes: number): void {
    if (generation !== this.generation || socket !== this.socket || socket.readyState !== WebSocket.OPEN) return;
    this.parsedUnacknowledged += bytes;
    if (this.parsedUnacknowledged < ACK_BYTES) return;
    socket.send(JSON.stringify({ type: "ack", bytes: this.parsedUnacknowledged } satisfies TermControl));
    this.parsedUnacknowledged = 0;
  }

  /** Sends xterm's answer to a query in the output, naming the point in the output it answers.
   * Dropped for saved output, for output of an earlier connection and for output whose queries were
   * answered already: their programs are not waiting for it any more and would read it as input. */
  private sendReply(data: string): void {
    const parsed = this.parsing[0];
    if (this.inputHeld || this.savedWritesInFlight > 0 || parsed?.offset === undefined || parsed.generation !== this.generation) return;
    if (this.socket?.readyState !== WebSocket.OPEN) return;
    this.socket.send(JSON.stringify({ type: "reply", data, offset: parsed.offset } satisfies TermControl));
  }

  /** Tells the daemon what this terminal shows, its colours and a cell's size in whole pixels once
   * the screen is laid out, when that differs from what this connection last told it: the daemon
   * answers the program's colour and size queries with the display of the client that was active
   * last (see `apps/daemon/PROTOCOL.md`, "`GET /ws/term/:session` — terminal stream"). */
  private sendDisplay(): void {
    if (this.socket?.readyState !== WebSocket.OPEN) return;
    const theme = this.term.options.theme ?? {};
    const grid = this.grid();
    const cell = grid && { width: Math.round(grid.screen.width / grid.cols), height: Math.round(grid.screen.height / grid.rows) };
    const frame: TermControl = {
      type: "display",
      foreground: theme.foreground ?? "",
      background: theme.background ?? "",
      cursor: theme.cursor ?? "",
      ...(cell && cell.width > 0 && cell.height > 0 ? { cell_width: cell.width, cell_height: cell.height } : {}),
    };
    const text = JSON.stringify(frame);
    if (text === this.sentDisplay) return;
    this.sentDisplay = text;
    this.socket.send(text);
  }

  private sendResize(cols: number, rows: number): void {
    // Defensive: `fit` yields a positive size for a laid-out container, and a zero one must never
    // be handed to the agent.
    if (cols <= 0 || rows <= 0 || this.inputHeld) return;
    if (this.socket?.readyState === WebSocket.OPEN) {
      this.sentSize = { cols, rows };
      this.socket.send(JSON.stringify({ type: "resize", cols, rows }));
    }
  }
}
