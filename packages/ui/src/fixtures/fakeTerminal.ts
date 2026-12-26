/**
 * The terminal sockets of the gallery. A session's terminal URL points at `FIXTURE_ORIGIN`, which
 * `installFakeTerminal` answers in the page itself, so there is no daemon and no failed network
 * request to read off the workspace: `output` connects and draws a sample (for a process-less session, as
 * the output its last process left), `native` draws a quiet screen of the agent's own CLI, `mouse` draws that sample from a program with mouse reporting
 * on, `fullscreen` draws in the alternate screen, `cursor-selection` places a block cursor beside
 * reversed text, `paths` draws output that names files and
 * folders, `shell` draws a shell at its prompt (the Terminal panel's shells), `exited` draws the
 * last screen of a shell that has ended and then closes, and `refuse` closes at once without ever
 * opening, which is a live session whose terminal cannot be reached. The samples of an agent's CLI (`output`,
 * `native`, `mouse`, `paths`) turn bracketed paste on, so a selection in them can be quoted.
 */

const FIXTURE_ORIGIN = "ws://gallery.invalid/";

export type TerminalBehaviour = "output" | "native" | "mouse" | "fullscreen" | "cursor-selection" | "paths" | "shell" | "exited" | "refuse";

/** The URL of a fixture socket. A `shell` given the folder it was started in (`cwd`) draws a fresh prompt there, as
 * a shell started a moment ago does, instead of the sample of one that has been used. */
export function terminalFixtureUrl(behaviour: TerminalBehaviour, session: string, cwd?: string): string {
  return `${FIXTURE_ORIGIN}${behaviour}/${session}${cwd === undefined ? "" : `?cwd=${encodeURIComponent(cwd)}`}`;
}

/** The folder a fixture URL names a shell to have been started in, if it names one. */
function shellFolder(url: string): string | undefined {
  const query = url.split("?")[1];
  return query === undefined ? undefined : new URLSearchParams(query).get("cwd") ?? undefined;
}

const ESC = "\x1b[";
/** Turns on bracketed paste, which an agent's CLI does as it starts: a paste then reaches its input as one piece, so
 * a quote of selected text keeps its line breaks instead of sending the input line by line. */
const BRACKETED_PASTE = `${ESC}?2004h`;
/** The behaviours that draw an agent's CLI waiting for input, which have turned bracketed paste on by their first
 * screen. The others draw a full-screen program, a shell or a closed session, which cannot take a quote. */
const TAKES_PASTE: ReadonlySet<TerminalBehaviour> = new Set(["output", "native", "mouse", "paths"]);
/** Opens (with a URI after it) or closes an OSC 8 hyperlink; each ends with the string terminator `ESC \`. */
const OSC8 = "\x1b]8;;";

/** The box's inner width in cells. Its 48-column outer width fits comfortably when the
 * agent terminal is wider than its 400px floor; at that floor and on phones, wrapping
 * demonstrates the same narrow-terminal behaviour as the sample's plain lines. */
const BOX_INNER = 46;

/** Whether a character takes two cells (the same BMP CJK ranges `cells` counts). */
export function isWide(ch: string): boolean {
  return /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]/.test(ch);
}

/** The cells a string takes: a CJK character is two, everything else one. Enough for this sample
 * only: it strips SGR colour codes and no other escape, and counts BMP CJK alone (a wide ideograph
 * from U+20000 up counts as one), with no combining marks or emoji. */
export function cells(text: string): number {
  // eslint-disable-next-line no-control-regex -- ANSI SGR sequences begin with the escape control character.
  return [...text.replace(/\x1b\[[0-9;]*m/g, "")].reduce((sum, ch) => sum + (isWide(ch) ? 2 : 1), 0);
}

/** A box around `lines`, each padded to `BOX_INNER` by what it measures, so a line cannot drift off
 * the right bar when its text changes. */
function box(lines: string[]): string[] {
  const bar = `${ESC}36m│${ESC}0m`;
  return [
    `${ESC}36m╭${"─".repeat(BOX_INNER)}╮${ESC}0m`,
    ...lines.map((line) => `${bar}${line}${" ".repeat(BOX_INNER - cells(line))}${bar}`),
    `${ESC}36m╰${"─".repeat(BOX_INNER)}╯${ESC}0m`,
  ];
}

/** The columns assumed until the terminal reports its own, as a terminal of the classic width. */
const DEFAULT_COLS = 80;

/** A program-broken address as Claude Code writes it: its first part fills the row to the very last
 * column (`cols`), a hard line break follows, and each next row continues after a two-cell hanging
 * indent. Only the program's own layout can do that, so the sample is laid out against the width
 * the terminal reported. A filler query parameter moves the break so that `lang=zh-Hans` always
 * lands whole on the last row, where a scenario can point at it. */
function brokenUrlLines(cols: number): string[] {
  const prefix = "  - 展开状态： ";
  const head = "http://localhost:5175/gallery-frame.html?scenario=terminal-broken-url-hover&trace=";
  const tail = "&lang=zh-Hans";
  const indent = "  ";
  const first = Math.max(cols - cells(prefix), 1);
  const rowWidth = Math.max(cols - indent.length, tail.length);
  let total = first + tail.length;
  while (total < head.length + tail.length + 8) total += rowWidth;
  const filler = "0123456789abcdef".repeat(Math.ceil(total / 16)).slice(0, total - head.length - tail.length);
  const url = head + filler + tail;
  const lines = [`${ESC}2m${prefix}${ESC}0m${url.slice(0, first)}`];
  for (let at = first; at < url.length; at += rowWidth) lines.push(indent + url.slice(at, at + rowWidth));
  return lines;
}

/** Blank cells kept after the first piece of an address the program broke short of the last
 * column. Enough to read as a gap at the gallery's usual width, and kept however wide the
 * terminal is, so the break is not an effect of a window narrower than the text. */
const SHORT_GAP = 12;

/** The address broken short of the last column. Its tail is what a scenario points at, and it
 * stays whole on the last row. */
const SHORT_URL = "http://localhost:5219/gallery-frame.html?scenario=dialog-new-session-auto-select-";
const SHORT_TAIL = "account&theme=light&lang=zh-Hans";

/** The same kind of break as `brokenUrlLines`, but the first piece stops short of the last column.
 * The longest piece that still leaves `SHORT_GAP` blank cells and ends on `-` is the first row;
 * the rest follows after a two-cell hanging indent, with the tail whole on the last row. A line is
 * never longer than `cols`, so the terminal's own wrap is not what joins it. */
function shortBrokenUrlLines(cols: number): string[] {
  const indent = "  ";
  const limit = Math.max(cols - SHORT_GAP, 1);
  let headLen = SHORT_URL.length <= limit ? SHORT_URL.length : 0;
  if (headLen === 0) {
    for (let i = Math.min(limit, SHORT_URL.length) - 1; i > "http://".length; i--) {
      if (SHORT_URL[i] === "-") {
        headLen = i + 1;
        break;
      }
    }
  }
  if (headLen === 0) headLen = Math.min(limit, SHORT_URL.length);
  const head = SHORT_URL.slice(0, headLen);
  const middle = SHORT_URL.slice(headLen);
  const lines = [head];
  const width = Math.max(cols - indent.length, 1);
  const rest = middle + SHORT_TAIL;
  // One continuation row when it fits, so the usual width shows the two rows of the break.
  if (indent.length + rest.length <= cols) lines.push(indent + rest);
  else {
    for (let at = 0; at < middle.length; at += width) lines.push(indent + middle.slice(at, at + width));
    for (let at = 0; at < SHORT_TAIL.length; at += width) lines.push(indent + SHORT_TAIL.slice(at, at + width));
  }
  return lines;
}

/** Output that changes with time, for a consumer that simulates a program at work. The socket
 * writes `screen(cols, 0)` once it opens, then, if `tick` is given, moves from one step to the next
 * every `interval` ms by writing `tick`'s bytes; a resize to another width redraws `screen` at the
 * step the screen has reached. A step is a count of ticks, so anything that must follow the clock
 * (an elapsed timer, or progress that should survive reopening the session) reads `Date.now()`
 * itself, which a paused tab does not freeze. */
export interface TerminalScript {
  /** The whole screen at `cols` columns after `step` ticks. */
  screen(cols: number, step: number): string;
  /** The bytes that move the screen from `step - 1` to `step` at `cols`. */
  tick?(cols: number, step: number): string;
  /** Milliseconds between two ticks; 125 where a script gives none. */
  interval?: number;
}

/** How long after a socket opens its first screen is drawn, for the terminal to report its size first. */
export const FIRST_DRAW_MS = 20;
/** How long after an exited shell's screen is drawn the socket closes. */
const CLOSE_AFTER_EXIT_MS = 20;
const DEFAULT_TICK_INTERVAL = 125;

const sample = (cols: number) => [
  `${ESC}1;38;5;208m ✻ Welcome to Claude Code${ESC}0m`,
  "",
  `${ESC}2m  cwd: /Users/dev/code/website${ESC}0m`,
  "",
  // A follow-up instruction beside the task in the prompt box.
  ...box([
    ` ${ESC}1m>${ESC}0m Fix the summary layout on narrow screens`,
    "   Confirm the layout on narrow screens again",
  ]),
  "",
  `${ESC}32m●${ESC}0m I will start by reading the summary styles.`,
  // An OSC 8 hyperlink whose visible text is not its target, which the terminal's link tooltip tells.
  `  ${ESC}2mSee the${ESC}0m ${OSC8}https://example.com/docs/summary-layout?section=breakpoints\x1b\\layout notes${OSC8}\x1b\\ ${ESC}2mfor the breakpoints.${ESC}0m`,
  "",
  `${ESC}34m● Read${ESC}0m(src/summary/Summary.css)`,
  `  ${ESC}2m⎿  Read 142 lines${ESC}0m`,
  "",
  `${ESC}33m● Update${ESC}0m(src/summary/Summary.css)`,
  `  ${ESC}2m⎿  Updated${ESC}0m with ${ESC}32m3 additions${ESC}0m and ${ESC}31m1 removal${ESC}0m`,
  `     ${ESC}31m- .summary { width: 480px; }${ESC}0m`,
  `     ${ESC}32m+ .summary { width: 100%; max-width: 480px; }${ESC}0m`,
  "",
  `${ESC}32m●${ESC}0m The summary no longer overflows on a narrow screen.`,
  `${ESC}2m  A long line that runs past the terminal's width to show how it wraps: ${"sample output wraps here. ".repeat(5)}${ESC}0m`,
  "",
  // An address the program itself breaks onto the next row, filling the last column, which the
  // terminal joins into one link. The one after it stops short of that column. A blank row keeps
  // them apart, and this one comes first so a hover of `lang=zh-Hans` still finds it.
  ...brokenUrlLines(cols),
  "",
  ...shortBrokenUrlLines(cols),
  "",
  `${ESC}35m✻ Pondering…${ESC}0m ${ESC}2m(12s · esc to interrupt)${ESC}0m`,
  "",
].join("\r\n");

/** A quiet screen of the agent's own CLI, as a project session shows it: the welcome box, a short exchange in which the
 * agent reads the project's instructions, and the prompt box waiting for the next message. Nothing wraps, links or
 * moves, so a picture of the terminal holds only the CLI itself. */
const nativeSample = () => [
  ...box([
    ` ${ESC}1;38;5;208m✻${ESC}0m ${ESC}1mWelcome to Claude Code${ESC}0m`,
    "",
    `   ${ESC}2m/help for help, /status for your setup${ESC}0m`,
    "",
    `   ${ESC}2mcwd: /Users/dev/code/website${ESC}0m`,
  ]),
  "",
  `${ESC}1m>${ESC}0m Summarize how this project is set up`,
  "",
  `${ESC}32m●${ESC}0m I'll start with the project's instructions.`,
  "",
  `${ESC}34m● Read${ESC}0m(CLAUDE.md)`,
  `  ${ESC}2m⎿  Read 24 lines${ESC}0m`,
  "",
  `${ESC}32m●${ESC}0m The site is built with Astro and styled with Tailwind.`,
  "  Run pnpm dev to start the preview and pnpm test to",
  "  run the unit tests. Components live in src/components",
  "  and each page has a matching test.",
  "",
  ...box([` ${ESC}1m>${ESC}0m `]),
  `  ${ESC}2m? for shortcuts${ESC}0m`,
  // The cursor belongs in the prompt box, after its `>`: up two rows to the prompt, to the fifth column.
].join("\r\n") + `${ESC}2A${ESC}5G`;

/** Output that names files: each kind of path a terminal turns into a link once the daemon finds it
 * (absolute, relative with a line and column, a document with a line, one in a side worktree, a
 * program the system could launch, a folder with a README, in a temp folder, inside parentheses,
 * after an `@` mention), the same shapes the daemon does not find (a path that does not exist, one
 * that more than one of the project's folders holds, and a route whose folder name is in brackets,
 * which is not looked up), a sentence's full stop right after a path, and an address beside them for
 * the link colour to be compared with. The scenario using it says which of these exist. Each line
 * fits the docked pane's 53 columns. */
const pathsSample = () => [
  `${ESC}1;38;5;208m ✻ Welcome to Claude Code${ESC}0m`,
  "",
  `${ESC}1m● Read${ESC}0m(src/summary/Summary.css)`,
  `  ${ESC}2m⎿  Read 142 lines${ESC}0m`,
  "",
  `${ESC}32m●${ESC}0m The layout lives in`,
  "  /Users/dev/code/website/src/summary/Summary.css",
  "  and the type error is at src/summary/Summary.tsx:42:7.",
  "",
  `${ESC}32m●${ESC}0m The icon sheet is written to`,
  "  /private/tmp/octoboard/scratchpad/icon/sheet3.png,",
  "  and the next step goes into src/summary/Draft.ts.",
  "",
  `${ESC}32m●${ESC}0m The notes are in docs/summary-notes.md:13,`,
  "  and the side worktree holds",
  "  /Users/dev/code/search-api-experiments/src/ui.ts:7",
  "",
  `${ESC}32m●${ESC}0m The helper is built at bin/helper.`,
  "",
  `${ESC}32m●${ESC}0m The plan is in docs/plans/summary-layout.`,
  "",
  `${ESC}32m●${ESC}0m Context was added from @src/summary/Summary.tsx;`,
  "  the route app/[id]/page.tsx and src/shared/index.ts",
  "  are left alone.",
  "",
  `${ESC}32m●${ESC}0m Preview it at`,
  "  http://localhost:5176/gallery.html",
  "",
].join("\r\n");

/** The scrolling sample from a program that reports the mouse (button tracking with SGR coordinates),
 * so the terminal sends it a plain drag and has nothing of its own selected. */
const mouseSample = (cols: number) => `${sample(cols)}${ESC}?1002h${ESC}?1006h`;

/** A settled full-screen response, rather than the scrolling output used by the other fixtures. */
const fullscreenSample = () => `${ESC}?1049h${ESC}H${ESC}2J` + [
  `${ESC}1;38;5;208m ✻ Claude Code${ESC}0m`,
  "",
  "  The preview is ready. Open either link below.",
  "",
  `${ESC}2m  Preview: http://localhost:5176/gallery.html${ESC}0m`,
  `${ESC}2m  Notes: ${OSC8}https://example.com/docs/summary-layout?section=breakpoints\x1b\\layout notes${OSC8}\x1b\\ for the breakpoints.${ESC}0m`,
  "",
  "  Both links remain visible without hovering.",
  `${ESC}2m  The surrounding text keeps the agent's muted style.${ESC}0m`,
  "",
  `${ESC}2m  ────────────────────────────────────────────${ESC}0m`,
  "  > ",
].join("\r\n");

/** A settled program-drawn selection beside the actual terminal cursor, not a simulated cursor cell. */
const cursorSelectionSample = () => `${ESC}?1049h${ESC}H${ESC}2J${ESC}?25h${ESC}2 q` + [
  "  Codex",
  "",
  `${ESC}7m是大${ESC}0m三`,
  "",
  "  Two reversed characters; the cursor covers the next.",
].join("\r\n") + `${ESC}3;5H`;

/** A shell at its prompt after a couple of commands, as a Terminal panel's shell shows it. */
const shellSample = () => [
  `${ESC}32m~/code/website${ESC}0m ${ESC}1m%${ESC}0m git status`,
  "On branch main",
  "Your branch is up to date with 'origin/main'.",
  "",
  "nothing to commit, working tree clean",
  "",
  `${ESC}32m~/code/website${ESC}0m ${ESC}1m%${ESC}0m ls src`,
  `${ESC}34mcomponents${ESC}0m  ${ESC}34msummary${ESC}0m  main.ts  server.ts`,
  "",
  `${ESC}32m~/code/website${ESC}0m ${ESC}1m%${ESC}0m `,
].join("\r\n");

/** The home directory the sample shells' prompts abbreviate to `~`, as the gallery's mock daemon has it. */
const SHELL_HOME = "/Users/dev";

/** A shell started a moment ago in `folder`: its prompt and nothing else. */
const freshShell = (folder: string) =>
  `${ESC}32m${folder === SHELL_HOME || folder.startsWith(`${SHELL_HOME}/`) ? `~${folder.slice(SHELL_HOME.length)}` : folder}${ESC}0m ${ESC}1m%${ESC}0m `;

/** The last screen of a shell that ended on its own: what it printed, up to the command that
 * ended it. The daemon adds nothing of its own to a shell's output. */
const exitedSample = () => [
  `${ESC}32m~/code/website${ESC}0m ${ESC}1m%${ESC}0m npm run build`,
  "",
  `${ESC}2m> website@1.0.0 build${ESC}0m`,
  "built in 1.2s",
  "",
  `${ESC}32m~/code/website${ESC}0m ${ESC}1m%${ESC}0m exit`,
  "",
].join("\r\n");

/** What each behaviour draws once it connects. `refuse` never connects, so it draws nothing. */
const SAMPLES: Record<TerminalBehaviour, (cols: number) => string> = {
  output: sample,
  native: nativeSample,
  mouse: mouseSample,
  fullscreen: fullscreenSample,
  "cursor-selection": cursorSelectionSample,
  paths: pathsSample,
  shell: shellSample,
  exited: exitedSample,
  refuse: () => "",
};

class FakeTerminalSocket extends EventTarget {
  binaryType: BinaryType = "blob";
  readyState = 0;

  /** The width the terminal last reported in a resize message. */
  private cols = DEFAULT_COLS;
  /** The width the output on screen was laid out for, once it has been written. */
  private drawnCols?: number;

  /** Whether the output on screen depends on the width, which the scrolling sample and a script do.
   * Other text is written once and left to the terminal's own resize behavior. */
  private sized = false;
  private readonly behaviour: TerminalBehaviour;
  /** The folder a shell was started in, which a fresh shell's prompt names. */
  private readonly folder?: string;
  /** The supplied script, once it has been asked for, and the ticks it has had. */
  private script?: TerminalScript;
  private pasteModeSet = false;
  private step = 0;
  private ticker?: ReturnType<typeof setInterval>;

  constructor(readonly url: string, private readonly supplied?: () => string | TerminalScript | undefined) {
    super();
    const behaviour = url.slice(FIXTURE_ORIGIN.length).split("/")[0] as TerminalBehaviour;
    this.behaviour = behaviour;
    this.folder = shellFolder(url);
    // A refusal takes a moment, as a real one does: closing in the same frame as the attempt would
    // batch the "connecting" and the failure into one render and the pane would never see either.
    setTimeout(() => {
      if (this.readyState === 3) return;
      if (behaviour === "refuse") return this.close();
      this.readyState = 1;
      this.dispatchEvent(new Event("open"));
      // The terminal reports its size as it opens, before this timer fires; a later resize
      // (the terminal settles on its real size a moment after opening) redraws in `send`.
      setTimeout(() => {
        this.draw("");
        this.startTicking();
        // The daemon closes the socket once an exited shell's output has been sent.
        if (behaviour === "exited") setTimeout(() => this.close(), CLOSE_AFTER_EXIT_MS);
      }, FIRST_DRAW_MS);
    }, behaviour === "refuse" ? 100 : 0);
  }

  /** Writes the output laid out for the current width, after `clear`. */
  private draw(clear: string): void {
    this.drawnCols = this.cols;
    // Supplied text is written once and a script is laid out again at each width; without
    // either (or where the consumer declines) the behaviour's own sample is written.
    const supplied = this.script ?? this.supplied?.();
    if (typeof supplied === "object") this.script = supplied;
    this.sized = this.script !== undefined || (supplied === undefined && (this.behaviour === "output" || this.behaviour === "mouse"));
    const text = typeof supplied === "string"
      ? supplied
      : this.script?.screen(this.cols, this.step) ?? (this.behaviour === "shell" && this.folder !== undefined ? freshShell(this.folder) : SAMPLES[this.behaviour](this.cols));
    // Turned on with the first screen only: the mode stays on across the redraws that follow a resize.
    const mode = !this.pasteModeSet && supplied === undefined && TAKES_PASTE.has(this.behaviour) ? BRACKETED_PASTE : "";
    if (mode) this.pasteModeSet = true;
    this.write(clear + mode + text);
  }

  private write(text: string): void {
    this.dispatchEvent(new MessageEvent("message", { data: new TextEncoder().encode(text).buffer }));
  }

  /** Ticks the script, if it has a `tick`. A hidden tab skips its ticks rather than queueing them,
   * so it comes back to a screen that is a step or two behind and catches up on the next tick. */
  private startTicking(): void {
    const { script } = this;
    if (!script?.tick || this.readyState !== 1) return;
    this.ticker = setInterval(() => {
      if (document.hidden) return;
      this.step++;
      this.write(script.tick!(this.cols, this.step));
    }, script.interval ?? DEFAULT_TICK_INTERVAL);
  }

  send(data: unknown): void {
    if (typeof data !== "string") return;
    let message: unknown;
    try {
      message = JSON.parse(data);
    } catch {
      return; // Keyboard input, not a resize message.
    }
    if (typeof message !== "object" || !message || !("cols" in message) || typeof message.cols !== "number") return;
    this.cols = message.cols;
    // A program redraws on SIGWINCH, which is what keeps its own line breaks right at the new
    // width: home, clear the screen and the scrollback, and write it again.
    if (this.sized && this.drawnCols !== undefined && this.drawnCols !== this.cols && this.readyState === 1) this.draw(`${ESC}H${ESC}2J${ESC}3J`);
  }

  close(): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    clearInterval(this.ticker);
    this.dispatchEvent(new Event("close"));
  }
}

export interface FakeTerminalOptions {
  /** Alternate output for a session, as text written once or as a script that moves, for consumers
   * such as the public website preview; `undefined` leaves a session to the sample its URL's
   * behaviour draws. */
  output?: (session: string) => string | TerminalScript | undefined;
  /** Refuse all other sockets rather than falling back to a real network connection. */
  strict?: boolean;
}

/** Makes fixture sockets local. The gallery keeps real sockets for Vite; a static preview can
 * explicitly refuse every non-fixture URL. */
export function installFakeTerminal(options: FakeTerminalOptions = {}): void {
  const RealWebSocket = window.WebSocket;
  window.WebSocket = new Proxy(RealWebSocket, {
    construct(target, args: [string | URL, (string | string[])?]) {
      const url = String(args[0]);
      if (url.startsWith(FIXTURE_ORIGIN)) {
        const session = url.slice(FIXTURE_ORIGIN.length).split("?")[0]!.split("/").slice(1).join("/");
        const { output } = options;
        return new FakeTerminalSocket(url, output && (() => output(session)));
      }
      if (options.strict) throw new Error("The website preview cannot open network sockets");
      return Reflect.construct(target, args);
    },
  });
}
