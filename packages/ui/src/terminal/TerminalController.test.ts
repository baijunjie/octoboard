// @vitest-environment jsdom
// Loaded first, as `main.tsx` loads it, so a guard that swallows the window's focus events fails this test.
import "../input/focusGuard";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { windowAttention } from "../components/announce/windowTestSupport";
import type { HostFacts } from "../platform/host";
import { BROWSER_HOST, MAC_HOST, WINDOWS_HOST } from "../test/hosts";
import { RESIZE_SETTLE_MS, TerminalController, type TerminalControllerHandlers } from "./TerminalController";
import { rowsReader } from "./screenTestSupport";
import { resetTerminalFontSize, terminalFontSize } from "./terminalFontSize";
import { DEFAULT_TERMINAL_SCROLL_SPEED, terminalScrollSpeed } from "./terminalScrollSpeed";
import { afterQueuedWork, fakeTimers } from "../test/clock";

/** What the fit addon stands in for: the size it fits the terminal to (none leaves the terminal as it is), and how many
 * times it was asked to. */
const { fitting } = vi.hoisted(() => ({
  fitting: { size: undefined as { cols: number; rows: number } | undefined, calls: 0 },
}));

/** Enough of xterm for the controller: writes are parsed in a later task, in order, as xterm's are,
 * a resize parses what is queued first, at the size it was written for, as xterm's does, one asked for from a write's
 * callback included,
 * a device-attributes query in the output is answered through `onData`, as xterm answers it, a
 * mouse tracking mode set in the output clears the selection, as xterm's does even for the mode
 * already on, as does a switch to or from the alternate screen (`?1049`), and data that is the
 * user's is announced through `_core.coreService.onUserInput` right before it. */
const { FakeTerminal } = vi.hoisted(() => {
  class FakeTerminal {
    static last: FakeTerminal;
    screen = "";
    cols = 80;
    rows = 24;
    options: Record<string, unknown>;
    private queue: [string, (() => void) | undefined][] = [];
    private parseTimer: ReturnType<typeof setTimeout> | undefined;
    private dataListeners: ((data: string) => void)[] = [];
    private userInputListeners: (() => void)[] = [];
    _core = {
      coreService: {
        onUserInput: (listener: () => void) => {
          this.userInputListeners.push(listener);
        },
      },
    };

    constructor(options: Record<string, unknown> = {}) {
      this.options = options;
      FakeTerminal.last = this;
    }

    loadAddon(addon: { activate?: (term: FakeTerminal) => void }): void {
      addon.activate?.(this);
    }
    /** Each text parsed, empty writes apart, with the size the terminal had when it was. */
    parsedAt: { text: string; cols: number; rows: number }[] = [];
    /** The sizes `resize` was asked for. */
    resizes: { cols: number; rows: number }[] = [];

    resize(cols: number, rows: number): void {
      this.resizes.push({ cols, rows });
      // xterm parses what is written and not yet parsed before it resizes.
      clearTimeout(this.parseTimer);
      this.parse();
      this.cols = cols;
      this.rows = rows;
    }
    private oscHandlers = new Map<number, (payload: string) => boolean>();
    parser = {
      registerOscHandler: (ident: number, handler: (payload: string) => boolean) => {
        this.oscHandlers.set(ident, handler);
        return { dispose: () => {} };
      },
    };
    registerLinkProvider(): void {}
    onScroll = () => ({ dispose: () => {} });
    onWriteParsed = () => ({ dispose: () => {} });
    onResize = () => ({ dispose: () => {} });
    keyHandler?: (event: KeyboardEvent) => boolean;
    buffer = {
      onBufferChange: () => ({ dispose: () => {} }),
      active: {
        type: "normal", viewportY: 0, baseY: 0, cursorX: 0, cursorY: 0,
        getLine: (y: number) => rowsReader(this.bufferRows)(y),
        getNullCell: () => ({}),
      },
    };
    /** The rows of the active buffer, as `getLine` serves them; the cursor is `buffer.active.cursorX` and `cursorY`. */
    bufferRows: string[] = [];

    attachCustomKeyEventHandler(handler: (event: KeyboardEvent) => boolean): void {
      this.keyHandler = handler;
    }
    wheelHandler?: (event: WheelEvent) => boolean;
    attachCustomWheelEventHandler(handler: (event: WheelEvent) => boolean): void {
      this.wheelHandler = handler;
    }
    textarea?: HTMLTextAreaElement;
    element?: HTMLElement;
    /** xterm names its input textarea in English when it opens, and puts its element, with the screen
     * inside it, in the container. */
    open(container: HTMLElement): void {
      this.textarea = document.createElement("textarea");
      this.textarea.setAttribute("aria-label", "Terminal input");
      this.element = container.appendChild(document.createElement("div"));
      this.element.appendChild(document.createElement("div")).className = "xterm-screen";
    }
    getSelection(): string { return this.selection; }
    hasSelection(): boolean { return this.selection !== ""; }
    selection = "";
    /** Where `select` put the selection, in xterm's terms: columns and buffer rows, the end exclusive. */
    selectionRange?: { start: { x: number; y: number }; end: { x: number; y: number } };
    getSelectionPosition() { return this.selection ? this.selectionRange : undefined; }
    /** Ends where xterm's `SelectionModel.finalSelectionEnd` puts the end of a start and a length:
     * running on across rows, and at a row's end rather than the next row's start. */
    select(column: number, row: number, length: number): void {
      this.selection = "selected";
      const reach = column + length;
      let end = { x: reach % this.cols, y: row + Math.floor(reach / this.cols) };
      if (reach <= this.cols) end = { x: reach, y: row };
      else if (reach % this.cols === 0) end = { x: this.cols, y: row + reach / this.cols - 1 };
      this.selectionRange = { start: { x: column, y: row }, end };
    }
    selectAll(): void { this.selection = this.screen; }
    paste(text: string): void { this.userTypes(`\x1b[200~${text}\x1b[201~`); }
    focus(): void {}
    /** Drops what is still queued, so no parse runs into the next test (xterm itself would still parse it). */
    dispose(): void {
      clearTimeout(this.parseTimer);
      this.queue = [];
    }
    modes = { mouseTrackingMode: "none", bracketedPasteMode: false };
    private binaryListeners: ((data: string) => void)[] = [];

    onBinary(listener: (data: string) => void): void {
      this.binaryListeners.push(listener);
    }

    /** A default-encoding mouse report, which xterm sends unmarked, as raw code units. */
    binary(data: string): void {
      for (const listener of this.binaryListeners) listener(data);
    }

    onData(listener: (data: string) => void): void {
      this.dataListeners.push(listener);
    }

    reset(): void {
      this.screen = "";
    }

    get parsing(): boolean {
      return this.queue.length > 0;
    }

    write(data: string | Uint8Array, callback?: () => void): void {
      const text = typeof data === "string" ? data : String.fromCharCode(...data);
      if (this.queue.push([text, callback]) === 1) this.parseTimer = setTimeout(() => this.parse());
    }

    /** A key pressed and released, which xterm turns into `data`. */
    press(key: string, data: string): void {
      this.keyDown(key);
      this.userTypes(data);
      this.keyHandler?.(new KeyboardEvent("keyup", { key, keyCode: key.toUpperCase().charCodeAt(0) }));
    }

    /** A key going down, which xterm may or may not turn into data. */
    keyDown(key: string): void {
      this.keyHandler?.(new KeyboardEvent("keydown", { key, keyCode: key.toUpperCase().charCodeAt(0) }));
    }

    /** Data xterm marks as the user's: a key, a paste, an input method's text. */
    userTypes(data: string): void {
      for (const listener of this.userInputListeners) listener();
      this.emit(data);
    }

    /** What `input` was given, as `[data, wasUserInput]`. */
    inputs: [string, boolean][] = [];

    /** xterm's `input`: data entered as if typed, the user's where `wasUserInput` says so. */
    input(data: string, wasUserInput = false): void {
      this.inputs.push([data, wasUserInput]);
      if (wasUserInput) this.userTypes(data);
      else this.emit(data);
    }

    /** Data xterm emits on its own, such as the answer to a query. */
    emit(data: string): void {
      for (const listener of this.dataListeners) listener(data);
    }

    private parse(): void {
      // One at a time, so a resize from a write's callback finds what is queued behind it still unparsed.
      for (let next = this.queue.shift(); next; next = this.queue.shift()) {
        const [text, callback] = next;
        if (text.includes("\x1b[c")) this.emit("\x1b[?1;2c");
        // eslint-disable-next-line no-control-regex -- An OSC sequence begins with ESC and ends with BEL.
        for (const [, ident, payload] of text.matchAll(/\x1b\](\d+);([^\x07]*)\x07/g)) this.oscHandlers.get(Number(ident))?.(payload);
        // eslint-disable-next-line no-control-regex -- A mode set begins with ESC.
        for (const [, mode] of text.matchAll(/\x1b\[\?(1000|1002|1003)h/g)) {
          this.modes.mouseTrackingMode = { "1000": "vt200", "1002": "drag", "1003": "any" }[mode]!;
          this.selection = "";
        }
        // eslint-disable-next-line no-control-regex -- A mode set begins with ESC.
        for (const [, set] of text.matchAll(/\x1b\[\?2004([hl])/g)) this.modes.bracketedPasteMode = set === "h";
        // eslint-disable-next-line no-control-regex -- A mode set begins with ESC.
        for (const [, set] of text.matchAll(/\x1b\[\?1049([hl])/g)) {
          this.buffer.active.type = set === "h" ? "alternate" : "normal";
          this.selection = "";
        }
        this.screen += text;
        if (text) this.parsedAt.push({ text, cols: this.cols, rows: this.rows });
        callback?.();
      }
    }
  }
  return { FakeTerminal };
});
type FakeTerminal = InstanceType<typeof FakeTerminal>;

class FakeSocket extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static all: FakeSocket[] = [];
  readyState = FakeSocket.CONNECTING;
  binaryType = "blob";
  sent: unknown[] = [];
  closed = false;

  constructor(readonly url: string) {
    super();
    FakeSocket.all.push(this);
  }

  send(data: unknown): void {
    this.sent.push(data);
  }

  close(): void {
    this.closed = true;
    this.readyState = 3;
  }

  open(): void {
    this.readyState = FakeSocket.OPEN;
    this.dispatchEvent(new Event("open"));
  }

  receive(text: string): void {
    const data = Uint8Array.from(text, (char) => char.charCodeAt(0)).buffer;
    this.dispatchEvent(new MessageEvent("message", { data }));
  }

  /** The daemon's report of the size its terminal has, sent right after the replay mark. */
  size(size: { cols: number; rows: number; held?: boolean }): void {
    this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ type: "size", held: false, ...size }) }));
  }

  /** The daemon's mark of the replay that follows, sent first on attaching to a live process. */
  mark(replay: { length: number; offset: number; answered: number }): void {
    this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ type: "replay", ...replay }) }));
  }
}

vi.mock("@xterm/xterm", () => ({ Terminal: FakeTerminal }));
vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class {
    private term?: { resize(cols: number, rows: number): void };
    activate(term: { resize(cols: number, rows: number): void }): void {
      this.term = term;
    }
    fit(): void {
      fitting.calls++;
      if (fitting.size) this.term?.resize(fitting.size.cols, fitting.size.rows);
    }
  },
}));
vi.mock("@xterm/addon-web-links", () => ({ WebLinksAddon: class {} }));
// Stands in for the WebGL renderer, which jsdom cannot create.
vi.mock("@xterm/addon-webgl", () => ({ WebglAddon: class { onContextLoss(): void {} dispose(): void {} } }));

const url = (session: string) => `ws://daemon/ws/term/${session}`;
/** The display frame a connection of a dark terminal not laid out yet sends once it is open. */
const DARK_DISPLAY = JSON.stringify({ type: "display", foreground: "#e4e4e6", background: "#1e1f22", cursor: "#808080" });
/** The acknowledgement a connection sends once it is open, which opts into the daemon's credit window. */
const OPENING_ACK = JSON.stringify({ type: "ack", bytes: 0 });
const lastSocket = () => FakeSocket.all[FakeSocket.all.length - 1];
const framesPending = new Set<ReturnType<typeof setTimeout>>();
/** Lets every write queued so far be parsed, and every frame requested so far run, including those
 * one schedules for the next. It waits on the work itself rather than on a fixed delay: a parse
 * whose callback requests a frame is a chain of timers, and a delay timer that expires in the same
 * stall of the event loop as the first of them fires before the next one is even scheduled. */
const settle = async () => {
  do await afterQueuedWork();
  while (term.parsing || framesPending.size > 0);
};

let painted: boolean[];
let copied: string[];
let container: HTMLElement;
let controller: TerminalController;
let term: FakeTerminal;

beforeEach(async () => {
  FakeSocket.all = [];
  vi.stubGlobal("WebSocket", FakeSocket);
  framesPending.clear();
  fitting.size = undefined;
  fitting.calls = 0;
  vi.stubGlobal("requestAnimationFrame", (callback: () => void) => {
    const frame = setTimeout(() => {
      framesPending.delete(frame);
      callback();
    });
    framesPending.add(frame);
    return frame;
  });
  vi.stubGlobal("cancelAnimationFrame", (frame: ReturnType<typeof setTimeout>) => {
    clearTimeout(frame);
    framesPending.delete(frame);
  });
  await mountController(BROWSER_HOST);
});

/** Makes `controller` anew on `host`, its terminal `term` mounted in `container`; `handlers` are added to the ones every
 * test has. */
async function mountController(host: HostFacts, handlers: Partial<TerminalControllerHandlers> = {}) {
  painted = [];
  copied = [];
  controller = new TerminalController(
    {
      onStatusChange: () => {},
      onPaintedChange: (value) => painted.push(value),
      copyToClipboard: (text) => copied.push(text),
      ...handlers,
    },
    "dark",
    { host },
  );
  term = FakeTerminal.last;
  container = document.createElement("div");
  controller.mount(container);
  await settle();
}

afterEach(() => {
  // Disposing the controller bumps its generation, so a paint frame still pending does nothing when it
  // runs, and disposes the fake terminal, which drops its queued writes: a test that ends with work
  // pending leaves nothing to land in the next, such as a replay's paint reaching the module-level
  // `painted` the next test reads.
  controller.dispose();
  vi.unstubAllGlobals();
});

describe("a live session's first paint", () => {
  it("is asked for with as much scrollback as the terminal keeps", () => {
    controller.attach("a", `${url("a")}?key=k`, false);
    expect(lastSocket().url).toBe(`${url("a")}?key=k&history=10000`);
  });

  it("is written to xterm in slices, in order, and the screen counts as painted once the last is parsed", async () => {
    const write = vi.spyOn(term, "write");
    controller.attach("a", url("a"), false);
    lastSocket().open();
    const replay = "abcdefghij".repeat(15_000);
    lastSocket().receive(replay);

    const slices = write.mock.calls.slice(1);
    expect(slices.map(([data]) => (data as Uint8Array).length)).toEqual([65_536, 65_536, 18_928]);
    expect(slices.map(([, callback]) => callback !== undefined)).toEqual([false, false, true]);
    expect(painted).toEqual([]);

    await settle();
    expect(term.screen).toBe(replay);
    expect(painted).toEqual([true]);
  });
});

describe("a paint at the daemon's size", () => {
  const DAEMON = { cols: 120, rows: 40 };
  const FITTED = { cols: 100, rows: 30 };
  const laidOut = (width: number, height: number) => {
    Object.defineProperty(container, "offsetWidth", { configurable: true, value: width });
    Object.defineProperty(container, "offsetHeight", { configurable: true, value: height });
  };
  /** Attaches and opens a live connection, as one fitted to `FITTED` in a laid out container. */
  const attached = () => {
    laidOut(800, 600);
    fitting.size = FITTED;
    controller.attach("a", url("a"), false);
    const live = lastSocket();
    live.open();
    return live;
  };
  /** The daemon's first paint: its mark, its size, and the paint itself. */
  const paint = (live: FakeSocket, text = "PAINT", size = DAEMON) => {
    live.mark({ length: text.length, offset: 50, answered: 0 });
    live.size(size);
    live.receive(text);
  };
  const sizeOf = () => ({ cols: term.cols, rows: term.rows });
  /** The resize frames `live` was sent after its first `sent` frames. */
  const resizeFrames = (live: FakeSocket, sent: number) => live.sent.slice(sent).filter((frame) => typeof frame === "string" && frame.includes('"resize"'));

  it("is parsed at the daemon's size, with the terminal resized before it is written, and is then fitted to the container", async () => {
    const live = attached();
    paint(live);
    expect(sizeOf()).toEqual(DAEMON);
    expect(term.resizes).toEqual([DAEMON]);

    await settle();
    expect(term.parsedAt).toEqual([{ text: "PAINT", ...DAEMON }]);
    expect(term.resizes).toEqual([DAEMON, FITTED]);
    expect(sizeOf()).toEqual(FITTED);
    expect(painted).toEqual([true]);
  });

  it("leaves output written before it parsed at the size it was written for", async () => {
    const live = attached();
    paint(live, "FIRST");
    await settle();
    term.parsedAt = [];
    live.receive("live");
    paint(live, "FRESH", { cols: 90, rows: 20 });
    await settle();
    expect(term.parsedAt).toEqual([
      { text: "live", ...FITTED },
      { text: "FRESH", cols: 90, rows: 20 },
    ]);
    expect(sizeOf()).toEqual(FITTED);
  });

  it("tells the daemon the size the terminal is fitted to afterwards, not the one the paint was parsed at", async () => {
    fakeTimers();
    const live = attached();
    const sent = live.sent.length;
    paint(live);
    await vi.advanceTimersByTimeAsync(RESIZE_SETTLE_MS);
    expect(resizeFrames(live, sent)).toEqual([JSON.stringify({ type: "resize", cols: FITTED.cols, rows: FITTED.rows })]);
  });

  it("puts a fit asked for while it is parsed off until it has been, and then fits", async () => {
    const live = attached();
    controller.fit();
    term.parsedAt = [];
    term.resizes = [];
    paint(live);
    controller.fit();
    expect(sizeOf()).toEqual(DAEMON);

    await settle();
    expect(term.parsedAt).toEqual([{ text: "PAINT", ...DAEMON }]);
    expect(sizeOf()).toEqual(FITTED);

    fitting.size = { cols: 110, rows: 35 };
    controller.fit();
    expect(sizeOf()).toEqual({ cols: 110, rows: 35 });
  });

  it("goes back to the grid it had before the paint when no fit was asked for meanwhile, such as one a size hold keeps", async () => {
    const live = attached();
    controller.fit();
    // A size hold during a resize drag keeps the grid the terminal had, which is not the one the container fits.
    const held = { cols: 90, rows: 28 };
    term.cols = held.cols;
    term.rows = held.rows;
    paint(live);
    await settle();
    expect(term.parsedAt).toEqual([{ text: "PAINT", ...DAEMON }]);
    expect(sizeOf()).toEqual(held);
  });

  it("fits instead of going back to the earlier grid when a fit was asked for meanwhile", async () => {
    const live = attached();
    controller.fit();
    term.cols = 90;
    term.rows = 28;
    paint(live);
    controller.fit();
    await settle();
    expect(sizeOf()).toEqual(FITTED);
  });

  it("counts a paint taken before the one before it is parsed as at the daemon's size until it is parsed itself, and goes back to the grid from before the first", async () => {
    const live = attached();
    controller.fit();
    const held = { cols: 90, rows: 28 };
    term.cols = held.cols;
    term.rows = held.rows;
    term.parsedAt = [];
    term.resizes = [];
    const second = { cols: 70, rows: 20 };
    paint(live, "ONE");
    paint(live, "TWO", second);
    controller.fit();
    expect(sizeOf()).toEqual(second);

    await settle();
    expect(term.parsedAt).toEqual([
      { text: "ONE", ...DAEMON },
      { text: "TWO", ...second },
    ]);
    expect(term.resizes).toEqual([DAEMON, second, FITTED]);
    expect(sizeOf()).toEqual(FITTED);
  });

  it("goes back, after paints back to back, to the grid from before the first when no fit was asked for", async () => {
    const live = attached();
    controller.fit();
    const held = { cols: 90, rows: 28 };
    term.cols = held.cols;
    term.rows = held.rows;
    term.resizes = [];
    const second = { cols: 70, rows: 20 };
    paint(live, "ONE");
    paint(live, "TWO", second);
    await settle();
    expect(term.resizes).toEqual([DAEMON, second, held]);
  });

  it("lifts the loading cover on the grid the terminal is shown at, never the daemon's", async () => {
    controller.dispose();
    const sizesAtPainted: { cols: number; rows: number }[] = [];
    await mountController(BROWSER_HOST, { onPaintedChange: () => sizesAtPainted.push(sizeOf()) });
    const live = attached();
    paint(live);
    await settle();
    expect(sizesAtPainted).toEqual([FITTED]);
  });

  it("tells a connection opened while the paint of the one before is parsed at the daemon's size the grid from before that paint", async () => {
    const first = attached();
    controller.fit();
    paint(first);
    expect(sizeOf()).toEqual(DAEMON);
    controller.attach("a", url("a"), false);
    const second = lastSocket();
    second.open();
    expect(resizeFrames(second, 0)).toEqual([JSON.stringify({ type: "resize", cols: FITTED.cols, rows: FITTED.rows })]);
    await settle();
  });

  it("sends the daemon no size while a paint is parsed at its own, and the fitted size once it has been", async () => {
    fakeTimers();
    const live = attached();
    const sent = live.sent.length;
    const write = term.write.bind(term);
    // The paint's parse comes later than the settle time of a size told meanwhile.
    vi.spyOn(term, "write").mockImplementation((data, callback) => void setTimeout(() => write(data, callback), 2 * RESIZE_SETTLE_MS));
    paint(live);
    controller.syncSize();
    await vi.advanceTimersByTimeAsync(RESIZE_SETTLE_MS);
    expect(sizeOf()).toEqual(DAEMON);
    expect(resizeFrames(live, sent)).toEqual([]);

    await vi.advanceTimersByTimeAsync(RESIZE_SETTLE_MS * 3);
    expect(sizeOf()).toEqual(FITTED);
    expect(resizeFrames(live, sent)).toEqual([JSON.stringify({ type: "resize", cols: FITTED.cols, rows: FITTED.rows })]);
  });

  it("makes no resize when the daemon's size is the terminal's, and is written all the same", async () => {
    const live = attached();
    paint(live, "PAINT", { cols: term.cols, rows: term.rows });
    expect(term.resizes).toEqual([]);
    await settle();
    expect(term.screen).toBe("PAINT");
    expect(painted).toEqual([true]);
  });

  it.each([
    ["no width", 0, 600],
    ["no height", 800, 0],
  ])("keeps the daemon's size while the container has %s, until the terminal can be fitted", async (_, width, height) => {
    const live = attached();
    laidOut(width, height);
    paint(live);
    await settle();
    expect(term.parsedAt).toEqual([{ text: "PAINT", ...DAEMON }]);
    expect(sizeOf()).toEqual(DAEMON);

    laidOut(800, 600);
    controller.fit();
    expect(sizeOf()).toEqual(FITTED);
  });

  it("makes no resize for a size told with no replay mark pending, as live output follows the window's own grid", async () => {
    const live = attached();
    live.mark({ length: 0, offset: 100, answered: 0 });
    live.size(DAEMON);
    live.receive("live");
    await settle();
    expect(term.resizes).toEqual([]);
    expect(term.parsedAt).toEqual([{ text: "live", cols: 80, rows: 24 }]);
  });

  it("makes no resize for a size told after the paint it belongs to", async () => {
    const live = attached();
    paint(live);
    await settle();
    const resizes = term.resizes.length;
    live.size({ cols: 70, rows: 10 });
    live.receive("live");
    await settle();
    expect(term.resizes.length).toBe(resizes);
    expect(term.parsedAt.at(-1)).toEqual({ text: "live", ...FITTED });
  });

  it("forgets a size a new replay mark follows", async () => {
    const live = attached();
    live.mark({ length: 5, offset: 50, answered: 0 });
    live.size(DAEMON);
    live.mark({ length: 5, offset: 50, answered: 0 });
    live.receive("PAINT");
    await settle();
    expect(term.resizes).toEqual([]);
    expect(term.parsedAt).toEqual([{ text: "PAINT", cols: 80, rows: 24 }]);
  });

  it("forgets a size a new attach follows, and a frame with no mark, as an exited shell's, is written at the window's grid", async () => {
    const first = attached();
    first.mark({ length: 5, offset: 50, answered: 0 });
    first.size(DAEMON);
    controller.attach("a", url("a"), false);
    const second = lastSocket();
    second.open();
    second.receive("saved");
    await settle();
    expect(term.resizes).toEqual([]);
    expect(term.parsedAt).toEqual([{ text: "saved", cols: 80, rows: 24 }]);
  });

  /** The frames of `type` among those `live` was sent, but for the acknowledgement it opens with. */
  const framesOf = (live: FakeSocket, type: "ack" | "reply") =>
    live.sent.filter((frame) => typeof frame === "string" && frame !== OPENING_ACK && frame.includes(`"${type}"`));

  it.each([
    ["the one fitted to the container", FITTED, false],
    ["the one a size hold keeps", { cols: 90, rows: 28 }, true],
  ])("parses live output that arrives meanwhile after it, in order and once, at the grid gone back to: %s", async (_, grid, held) => {
    const live = attached();
    controller.fit();
    if (held) Object.assign(term, grid);
    term.parsedAt = [];
    paint(live);
    live.receive("one");
    live.receive("two");
    await settle();
    expect(term.parsedAt).toEqual([
      { text: "PAINT", ...DAEMON },
      { text: "one", ...grid },
      { text: "two", ...grid },
    ]);
  });

  it.each([
    ["another size", { cols: 70, rows: 20 }],
    ["the same size", DAEMON],
  ])("keeps live output in its order around a fresh paint of %s taken meanwhile, what follows that one waiting for the grid", async (_, size) => {
    const live = attached();
    paint(live, "ONE");
    live.receive("between");
    paint(live, "TWO", size);
    live.receive("after");
    await settle();
    expect(term.parsedAt.map(({ text }) => text)).toEqual(["ONE", "between", "TWO", "after"]);
    expect(term.parsedAt[2]).toEqual({ text: "TWO", ...size });
    expect(term.parsedAt[3]).toEqual({ text: "after", ...FITTED });
  });

  it("acknowledges live output held meanwhile only once it is parsed, and answers its queries at their point in the output", async () => {
    const live = attached();
    paint(live);
    live.receive("x".repeat(70_000));
    live.receive("q\x1b[c");
    expect(framesOf(live, "ack")).toEqual([]);
    await settle();
    expect(framesOf(live, "ack")).toEqual([JSON.stringify({ type: "ack", bytes: "PAINT".length + 70_000 })]);
    // The paint ends at the 50 its mark names.
    expect(framesOf(live, "reply")).toEqual([JSON.stringify({ type: "reply", data: "\x1b[?1;2c", offset: 70_054 })]);
  });

  it("never draws live output held for one connection on the screen of a new attach, nor answers or acknowledges it", async () => {
    const first = attached();
    paint(first);
    first.receive(`old\x1b[c${"x".repeat(70_000)}`);
    controller.attach("b", url("b"), false);
    const second = lastSocket();
    second.open();
    paint(second, "NEW");
    await settle();
    expect(term.screen).toBe("NEW");
    for (const socket of [first, second]) {
      expect(framesOf(socket, "reply")).toEqual([]);
      expect(framesOf(socket, "ack")).toEqual([]);
    }
  });

  it("never draws live output held meanwhile once a detach has cleared the screen", async () => {
    const live = attached();
    paint(live);
    live.receive("old");
    controller.detach({});
    await settle();
    expect(term.screen).toBe("");
  });

  it("still draws live output held meanwhile, at the window's grid, after a detach that keeps the screen", async () => {
    const live = attached();
    paint(live);
    live.receive("held\x1b[c");
    controller.detach({ keepScreenFor: "a" });
    await settle();
    expect(term.parsedAt).toEqual([
      { text: "PAINT", ...DAEMON },
      { text: "held\x1b[c", ...FITTED },
    ]);
    expect(framesOf(live, "reply")).toEqual([]);
  });
});

describe("a process-less session's saved output", () => {
  it("is loaded once and read-only, and typing over it sends nothing", async () => {
    controller.detach({ keepScreenFor: "a", savedOutputUrl: url("a") });
    const saved = lastSocket();
    expect(saved.url).toBe(url("a"));

    saved.receive("last words\x1b[c");
    await settle();
    expect(term.screen).toContain("last words");
    expect(painted).toEqual([]);

    // Every later render of the same process-less session detaches again.
    controller.detach({ keepScreenFor: "a", savedOutputUrl: url("a") });
    await settle();
    expect(FakeSocket.all).toHaveLength(1);
    expect(term.screen).toContain("last words");

    term.userTypes("x");
    expect(saved.sent).toEqual([]);
  });

  it("replaces the live shutdown screen with the same session's saved snapshot only once", async () => {
    controller.attach("a", url("a"), false);
    const live = lastSocket();
    live.open();
    live.receive("shutdown cleanup");
    await settle();
    expect(term.screen).toContain("shutdown cleanup");

    controller.detach({ keepScreenFor: "a", savedOutputUrl: url("a") });
    const saved = lastSocket();
    expect(saved).not.toBe(live);
    expect(live.closed).toBe(true);
    // A re-render while the saved socket is connecting must not restart its load.
    controller.detach({ keepScreenFor: "a", savedOutputUrl: url("a") });
    saved.receive("frozen conversation\x1b[c");
    live.receive("late cleanup");
    await settle();
    saved.close();
    controller.detach({ keepScreenFor: "a", savedOutputUrl: url("a") });
    await settle();

    expect(FakeSocket.all).toHaveLength(2);
    expect(term.screen).toContain("frozen conversation");
    expect(term.screen).not.toContain("cleanup");
    expect(saved.sent).toEqual([]);
  });

  it("clears queued live cleanup before drawing the saved snapshot", async () => {
    controller.attach("a", url("a"), false);
    const live = lastSocket();
    live.receive("shutdown cleanup\x1b[c");
    controller.detach({ keepScreenFor: "a", savedOutputUrl: url("a") });
    // The snapshot can arrive after the live output already queued in xterm is parsed.
    await settle();
    lastSocket().receive("frozen conversation");
    await settle();

    expect(term.screen).toContain("frozen conversation");
    expect(term.screen).not.toContain("shutdown cleanup");
  });

  it("passes a focus report on to a live process", async () => {
    controller.detach({ keepScreenFor: "a", savedOutputUrl: url("a") });
    lastSocket().receive("last words");
    await settle();

    controller.attach("a", url("a"), false);
    const live = lastSocket();
    live.open();
    await settle();
    term.emit("\x1b[I");
    expect(live.sent).toContainEqual(new TextEncoder().encode("\x1b[I"));
  });

  it("holds the user's typing for the connection but not xterm's answer to a query, while the screen resets", async () => {
    controller.detach({ keepScreenFor: "a", savedOutputUrl: url("a") });
    lastSocket().receive("last words");
    controller.attach("a", url("a"), false);
    const live = lastSocket();
    term.emit("\x1b[c");
    term.userTypes("x");
    await settle();
    live.open();
    expect(live.sent).toEqual([
      JSON.stringify({ type: "resize", cols: 80, rows: 24 }),
      new TextEncoder().encode("x"),
      DARK_DISPLAY,
      OPENING_ACK,
    ]);
  });

  it("does not take a mouse report for typing while the screen resets under mouse tracking", () => {
    controller.attach("a", url("a"), false);
    const live = lastSocket();
    term.modes.mouseTrackingMode = "vt200";
    term.userTypes("\x1b[<0;10;5M");
    term.userTypes("\x1b[<0;10;5m");
    term.binary("\x1b[M #\xe0");
    term.userTypes("x");
    live.open();
    expect(live.sent).toEqual([
      JSON.stringify({ type: "resize", cols: 80, rows: 24 }),
      new TextEncoder().encode("x"),
      DARK_DISPLAY,
      OPENING_ACK,
    ]);
  });

  it("takes an SGR-shaped report for typing when mouse tracking is off", () => {
    controller.attach("a", url("a"), false);
    const live = lastSocket();
    term.userTypes("\x1b[<0;10;5M");
    live.open();
    expect(live.sent).toContainEqual(new TextEncoder().encode("\x1b[<0;10;5M"));
  });

  it.each([
    ["before it arrives", false],
    ["while it is still being parsed", true],
  ])("is not drawn for another session selected %s", async (_, arrivedFirst) => {
    controller.detach({ keepScreenFor: "a", savedOutputUrl: url("a") });
    const a = lastSocket();
    if (arrivedFirst) a.receive("from a");
    controller.detach({ keepScreenFor: "b", savedOutputUrl: url("b") });
    if (!arrivedFirst) a.receive("from a");
    lastSocket().receive("from b");
    await settle();

    expect(a.closed).toBe(true);
    expect(term.screen).not.toContain("from a");
    expect(term.screen).toContain("from b");
  });

  it.each([
    ["after being parsed", true],
    ["while still queued", false],
  ])("gives way to the live replay on resume %s", async (_, parsedFirst) => {
    controller.detach({ keepScreenFor: "a", savedOutputUrl: url("a") });
    const saved = lastSocket();
    saved.receive("old output");
    if (parsedFirst) await settle();

    controller.attach("a", url("a"), false);
    const live = lastSocket();
    live.open();
    live.receive("replay");
    saved.receive("late");
    await settle();

    expect(term.screen).toContain("replay");
    expect(term.screen).not.toContain("old output");
    expect(term.screen).not.toContain("late");
  });
});

describe("xterm's answers to queries in the output", () => {
  const replies = (socket: FakeSocket) => socket.sent.filter((frame) => typeof frame === "string" && frame.includes('"reply"'));
  const reply = (data: string, offset: number) => JSON.stringify({ type: "reply", data, offset });

  it("go as reply frames naming the point in the output they answer, apart from the user's input", async () => {
    controller.attach("a", url("a"), false);
    const live = lastSocket();
    live.open();
    live.mark({ length: 0, offset: 100, answered: 0 });
    live.receive("\x1b[c");
    await settle();
    term.userTypes("x");
    live.receive("more\x1b[c");
    await settle();
    expect(live.sent.slice(3)).toEqual([reply("\x1b[?1;2c", 103), new TextEncoder().encode("x"), reply("\x1b[?1;2c", 110)]);
  });

  it("are given for the replay only past what was answered already", async () => {
    controller.attach("a", url("a"), false);
    const live = lastSocket();
    live.open();
    const replay = "old\x1b[c|new\x1b[c";
    live.mark({ length: replay.length, offset: 50, answered: replay.indexOf("|") });
    live.receive(replay);
    await settle();
    live.receive("\x1b[c");
    await settle();
    expect(replies(live)).toEqual([reply("\x1b[?1;2c", 50), reply("\x1b[?1;2c", 53)]);
  });

  it("are not given without the daemon's mark", async () => {
    controller.attach("a", url("a"), false);
    const live = lastSocket();
    live.open();
    live.receive("\x1b[c");
    await settle();
    expect(replies(live)).toEqual([]);
  });

  it("are not given for output of the connection before, while no reset holds them back", async () => {
    // Before its first frame after mounting, a reset of the screen holds nothing back.
    const fresh = new TerminalController({ onStatusChange: () => {} }, "dark", { host: BROWSER_HOST });
    fresh.attach("a", url("a"), false);
    const first = lastSocket();
    first.open();
    first.mark({ length: 0, offset: 0, answered: 0 });
    first.receive("\x1b[c");
    fresh.attach("a", url("a"), false);
    const second = lastSocket();
    second.open();
    await settle();
    fresh.dispose();
    expect([...replies(first), ...replies(second)]).toEqual([]);
  });
});

describe("the output acknowledged to the daemon", () => {
  const acks = (socket: FakeSocket) =>
    socket.sent.filter((frame) => typeof frame === "string" && frame.includes('"ack"') && frame !== OPENING_ACK);

  it("starts with an empty one as the connection opens", () => {
    controller.attach("a", url("a"), false);
    const live = lastSocket();
    live.open();
    expect(live.sent).toContain(OPENING_ACK);
  });

  it("is counted once parsed and sent in batches, paints included", async () => {
    controller.attach("a", url("a"), false);
    const live = lastSocket();
    live.open();
    live.mark({ length: 20_000, offset: 0, answered: 20_000 });
    live.receive("p".repeat(20_000));
    live.receive("x".repeat(30_000));
    await settle();
    expect(acks(live)).toEqual([]);
    live.receive("y".repeat(20_000));
    expect(acks(live)).toEqual([]);
    await settle();
    expect(acks(live)).toEqual([JSON.stringify({ type: "ack", bytes: 70_000 })]);
  });

  it("is never sent on a later connection for output of an earlier one", async () => {
    controller.attach("a", url("a"), false);
    const first = lastSocket();
    first.open();
    first.receive("x".repeat(100_000));
    controller.attach("a", url("a"), false);
    const second = lastSocket();
    second.open();
    await settle();
    expect([...acks(first), ...acks(second)]).toEqual([]);
  });
});

describe("the display the terminal reports", () => {
  const displays = (socket: FakeSocket) => socket.sent.filter((frame) => typeof frame === "string" && frame.includes('"display"'));

  it("is sent once the connection is open, and again only when it changes", () => {
    controller.attach("a", url("a"), false);
    const live = lastSocket();
    controller.setColorTheme("light");
    expect(displays(live)).toEqual([]);
    live.open();
    controller.setColorTheme("light");
    controller.setColorTheme("dark");
    controller.setColorTheme("dark");
    expect(displays(live)).toEqual([
      JSON.stringify({ type: "display", foreground: "#383a42", background: "#fafafa", cursor: "#808080" }),
      DARK_DISPLAY,
    ]);
  });

  it("carries a cell's size in whole pixels once the screen is laid out", () => {
    const screen = term.element!.querySelector<HTMLElement>(".xterm-screen")!;
    screen.getBoundingClientRect = () => ({ width: 723, height: 410, left: 0, top: 0, right: 723, bottom: 410, x: 0, y: 0, toJSON: () => ({}) });
    controller.attach("a", url("a"), false);
    lastSocket().open();
    expect(displays(lastSocket())).toEqual([
      JSON.stringify({ type: "display", foreground: "#e4e4e6", background: "#1e1f22", cursor: "#808080", cell_width: 9, cell_height: 17 }),
    ]);
  });

  it("is sent anew on every connection", () => {
    controller.attach("a", url("a"), false);
    lastSocket().open();
    controller.attach("b", url("b"), false);
    lastSocket().open();
    expect(FakeSocket.all.map(displays)).toEqual([[DARK_DISPLAY], [DARK_DISPLAY]]);
  });
});

describe("telling the daemon the person turned to the terminal", () => {
  const ACTIVATE = JSON.stringify({ type: "activate" });
  const activations = (socket: FakeSocket) => socket.sent.filter((frame) => frame === ACTIVATE);
  /** The terminal shown, in a window whose attention `attend` moves. */
  const shown = () => {
    Object.defineProperty(container, "offsetWidth", { configurable: true, value: 800 });
    Object.defineProperty(container, "offsetHeight", { configurable: true, value: 600 });
    return windowAttention();
  };

  it("happens as a session the user picked connects, but not on a reconnect in the background or in a window the user is not in", () => {
    const attend = shown();
    controller.attach("a", url("a"), true);
    const picked = lastSocket();
    picked.open();
    expect(activations(picked)).toHaveLength(1);
    controller.attach("a", url("a"), false);
    const healed = lastSocket();
    healed.open();
    expect(activations(healed)).toEqual([]);
    attend(false);
    controller.attach("a", url("a"), true);
    const elsewhere = lastSocket();
    elsewhere.open();
    expect(activations(elsewhere)).toEqual([]);
  });

  it("happens on a press on the terminal, and on coming back to its window while it is shown", () => {
    const attend = shown();
    controller.attach("a", url("a"), false);
    const live = lastSocket();
    live.open();
    container.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
    expect(activations(live)).toHaveLength(1);
    attend(false);
    expect(activations(live)).toHaveLength(1);
    attend(true);
    expect(activations(live)).toHaveLength(2);
  });

  it("follows a size changed in the window the person works in, and not one changed in the background", async () => {
    fakeTimers();
    const attend = shown();
    controller.attach("a", url("a"), false);
    const live = lastSocket();
    live.open();
    const sent = live.sent.length;
    attend(false);
    term.cols = 100;
    term.rows = 30;
    controller.syncSize();
    await vi.advanceTimersByTimeAsync(RESIZE_SETTLE_MS);
    expect(live.sent.slice(sent)).toEqual([JSON.stringify({ type: "resize", cols: 100, rows: 30 })]);

    attend(true);
    expect(activations(live)).toHaveLength(1);
    term.cols = 120;
    controller.syncSize();
    await vi.advanceTimersByTimeAsync(RESIZE_SETTLE_MS);
    // The size first, so the activation applies it rather than the one asked for before.
    expect(live.sent.slice(sent + 2)).toEqual([JSON.stringify({ type: "resize", cols: 120, rows: 30 }), ACTIVATE]);
  });
});

describe("a terminal that is not laid out", () => {
  const sizeIs = (width: number, height: number) => {
    Object.defineProperty(container, "offsetWidth", { configurable: true, value: width });
    Object.defineProperty(container, "offsetHeight", { configurable: true, value: height });
  };

  it.each([
    ["no width", 0, 600],
    ["no height", 800, 0],
  ])("tells the daemon no size while its container has %s, as when the Remote devices page takes its place, and the size it has again once it is shown", async (_, width, height) => {
    fakeTimers();
    sizeIs(width, height);
    controller.attach("a", url("a"), false);
    const live = lastSocket();
    live.open();
    const sent = live.sent.length;
    term.cols = 100;
    term.rows = 30;
    controller.syncSize();
    await vi.advanceTimersByTimeAsync(RESIZE_SETTLE_MS);
    expect(live.sent.slice(sent)).toEqual([]);

    sizeIs(800, 600);
    controller.syncSize();
    await vi.advanceTimersByTimeAsync(RESIZE_SETTLE_MS);
    expect(live.sent.slice(sent)).toEqual([JSON.stringify({ type: "resize", cols: 100, rows: 30 })]);
  });
});

describe("the font size", () => {
  it("starts as the user's choice, and changing it redraws the live terminal and tells the daemon the size it now fits", async () => {
    fakeTimers();
    // Laid out, as a hidden terminal tells the daemon nothing.
    Object.defineProperty(container, "offsetWidth", { configurable: true, value: 800 });
    Object.defineProperty(container, "offsetHeight", { configurable: true, value: 600 });
    expect(term.options.fontSize).toBe(15);
    controller.attach("a", url("a"), false);
    const live = lastSocket();
    live.open();
    const sent = live.sent.length;
    controller.setFontSize(15);
    await vi.advanceTimersByTimeAsync(RESIZE_SETTLE_MS);
    expect(live.sent.slice(sent)).toEqual([]);

    term.cols = 100;
    controller.setFontSize(18);
    expect(term.options.fontSize).toBe(18);
    await vi.advanceTimersByTimeAsync(RESIZE_SETTLE_MS);
    expect(live.sent.slice(sent)).toContainEqual(JSON.stringify({ type: "resize", cols: 100, rows: 24 }));
  });
});

describe("the font size of a terminal opened later", () => {
  it("is the size chosen by then", () => {
    onTestFinished(resetTerminalFontSize);
    terminalFontSize.set(20);
    new TerminalController({ onStatusChange: () => {} }, "dark", { host: BROWSER_HOST });
    expect(FakeTerminal.last.options.fontSize).toBe(20);
  });

  it("is the size the terminal was given, whatever the user chose", () => {
    onTestFinished(resetTerminalFontSize);
    terminalFontSize.set(20);
    new TerminalController({ onStatusChange: () => {} }, "dark", { host: BROWSER_HOST, fontSize: 12 });
    expect(FakeTerminal.last.options.fontSize).toBe(12);
  });
});

describe("the scroll speed", () => {
  it("starts as the user's choice, for a terminal opened later too", () => {
    onTestFinished(() => terminalScrollSpeed.set(DEFAULT_TERMINAL_SCROLL_SPEED));
    expect(term.options.scrollSensitivity).toBe(1);
    terminalScrollSpeed.set(2);
    new TerminalController({ onStatusChange: () => {} }, "dark", { host: BROWSER_HOST });
    expect(FakeTerminal.last.options.scrollSensitivity).toBe(2);
  });

  it("is changed on the running terminal", () => {
    controller.setScrollSpeed(2.5);
    expect(term.options.scrollSensitivity).toBe(2.5);
  });

  describe("of a program that takes the wheel", () => {
    /** A trackpad swipe of `pixels` over the terminal, as it reaches the viewport, and the one-line wheel events xterm is
     * then handed, which are the reports (or arrow keys) it sends. */
    function swipe(pixels: number): { held: boolean; lines: number } {
      const listening = new AbortController();
      const original = new WheelEvent("wheel", { deltaY: pixels, deltaMode: WheelEvent.DOM_DELTA_PIXEL, bubbles: true, cancelable: true });
      let lines = 0;
      let letThrough = true;
      term.element!.addEventListener(
        "wheel",
        (event) => {
          if (event === original) letThrough = term.wheelHandler!(original);
          else if ((event as WheelEvent).deltaMode === WheelEvent.DOM_DELTA_LINE) lines += 1;
        },
        { signal: listening.signal },
      );
      term.element!.querySelector(".xterm-screen")!.dispatchEvent(original);
      listening.abort();
      return { held: !letThrough, lines };
    }

    beforeEach(() => {
      // jsdom lays nothing out: the screen is 24 rows of 20 pixels.
      term.element!.querySelector(".xterm-screen")!.getBoundingClientRect = () => ({ height: 480 }) as DOMRect;
      term.modes.mouseTrackingMode = "any";
    });

    it("is sent a line for each line the wheel moved, at the speed the terminal has", () => {
      expect(swipe(60)).toEqual({ held: true, lines: 3 });
      controller.setScrollSpeed(2);
      expect(swipe(60)).toEqual({ held: true, lines: 6 });
      controller.setScrollSpeed(0.25);
      expect(swipe(80)).toEqual({ held: true, lines: 1 });
    });

    it("leaves the wheel to xterm once the program no longer takes it", () => {
      term.modes.mouseTrackingMode = "none";
      expect(swipe(60)).toEqual({ held: false, lines: 0 });
    });
  });
});

it("leaves xterm's `scrollbar` option unset, as any value of it turns on xterm's overview ruler", () => {
  new TerminalController({ onStatusChange: () => {} }, "dark", { host: BROWSER_HOST });
  expect(FakeTerminal.last.options).not.toHaveProperty("scrollbar");
});

describe("the input's accessible name", () => {
  it("replaces xterm's English name once the terminal is open, and follows a later label", () => {
    controller.setInputLabel("终端输入");
    expect(term.textarea?.getAttribute("aria-label")).toBe("终端输入");
    controller.setInputLabel("Terminal entrée");
    expect(term.textarea?.getAttribute("aria-label")).toBe("Terminal entrée");
  });
});


it("selects terminal content and reads its selection independently of the textarea", async () => {
  term.write("saved terminal output");
  await settle();
  controller.selectAll();
  expect(controller.selectedText).toContain("saved terminal output");
});

it("pastes through xterm into a connecting session, retaining bracketed paste", () => {
  controller.attach("s-paste", url("s-paste"), false);
  controller.paste("first\nsecond", "s-paste");
  lastSocket().open();
  const bytes = lastSocket().sent.filter((entry) => ArrayBuffer.isView(entry)) as Uint8Array[];
  expect(bytes.map((entry) => new TextDecoder().decode(entry))).toEqual(["\x1b[200~first\nsecond\x1b[201~"]);
});

it("hands empty text to xterm too, as a native paste of an image-only clipboard does", () => {
  controller.attach("s-image", url("s-image"), false);
  lastSocket().open();
  controller.paste("", "s-image");
  const bytes = lastSocket().sent.filter((entry) => ArrayBuffer.isView(entry)) as Uint8Array[];
  expect(bytes.map((entry) => new TextDecoder().decode(entry))).toEqual(["\x1b[200~\x1b[201~"]);
});

it("drops paste after its destination changed or input became unavailable", () => {
  controller.attach("s-new", url("s-new"), false);
  lastSocket().open();
  controller.paste("old text", "s-old");
  controller.detach({ keepScreenFor: "s-new" });
  controller.paste("stopped text", "s-new");
  expect(lastSocket().sent.filter((entry) => ArrayBuffer.isView(entry))).toEqual([]);
});

/** What reached the session as keys, as text, in the order sent. */
const sentText = () => lastSocket().sent.filter((entry) => ArrayBuffer.isView(entry)).map((entry) => new TextDecoder().decode(entry as Uint8Array));
const bracketed = (text: string) => `\x1b[200~${text}\x1b[201~`;

describe("quoting text into the input", () => {
  const BRACKETED_PASTE_ON = "\x1b[?2004h";
  const BRACKETED_PASTE_OFF = "\x1b[?2004l";

  /** `s-quote` attached and open to input, its program having written `output`. */
  async function attached(output = BRACKETED_PASTE_ON) {
    controller.attach("s-quote", url("s-quote"), false);
    lastSocket().open();
    lastSocket().receive(`replay${output}`);
    await settle();
  }

  it("has nothing blocking a quote into the session on input while its program has bracketed paste on", async () => {
    await attached();
    expect(controller.quoteBlock("s-quote")).toBeUndefined();
  });

  it("blames the program while it has not turned bracketed paste on, or has turned it off again", async () => {
    await attached("");
    expect(controller.quoteBlock("s-quote")).toBe("program");
    lastSocket().receive(BRACKETED_PASTE_ON);
    await settle();
    expect(controller.quoteBlock("s-quote")).toBeUndefined();
    lastSocket().receive(BRACKETED_PASTE_OFF);
    await settle();
    expect(controller.quoteBlock("s-quote")).toBe("program");
  });

  it("blames the input for a session other than the one on input, for none attached, and while the input is held, though the program has bracketed paste on", async () => {
    expect(controller.quoteBlock("s-quote")).toBe("input");
    await attached();
    expect(controller.quoteBlock("s-other")).toBe("input");
    controller.holdInput(true);
    expect(controller.quoteBlock("s-quote")).toBe("input");
  });

  it("pastes the quote as one bracketed paste, sending nothing else and never Enter", async () => {
    await attached();
    controller.quote("first\nsecond", "s-quote");
    expect(sentText()).toEqual([bracketed("> first\n> second\n\n")]);
  });

  it("starts the quote on a new line, in the same paste, where the input already holds text left of the cursor", async () => {
    await attached();
    const { active } = FakeTerminal.last.buffer;
    FakeTerminal.last.bufferRows = ["old output", "❯ typed words"];
    active.cursorY = 1;
    active.cursorX = "❯ typed words".length;
    controller.quote("first\nsecond", "s-quote");
    expect(sentText()).toEqual([bracketed("\n> first\n> second\n\n")]);
  });

  it("adds no line break where only the prompt mark is left of the cursor", async () => {
    await attached();
    const { active } = FakeTerminal.last.buffer;
    FakeTerminal.last.bufferRows = ["old output", "❯ "];
    active.cursorY = 1;
    active.cursorX = 2;
    controller.quote("text", "s-quote");
    expect(sentText()).toEqual([bracketed("> text\n\n")]);
  });

  it.each([
    ["the program has bracketed paste off", "", "s-quote", "text"],
    ["the session is not the one on input", BRACKETED_PASTE_ON, "s-other", "text"],
    ["the text is only whitespace", BRACKETED_PASTE_ON, "s-quote", " \n\t\r\n"],
  ])("pastes nothing where %s", async (_name, output, destination, text) => {
    await attached(output);
    FakeTerminal.last.bufferRows = ["❯ typed"];
    FakeTerminal.last.buffer.active.cursorX = 7;
    controller.quote(text, destination);
    expect(sentText()).toEqual([]);
  });

  it("writes a path added as context into the input as one paste, never Enter, after a space where text is left of the cursor", async () => {
    await attached();
    const { active } = FakeTerminal.last.buffer;
    FakeTerminal.last.bufferRows = ["❯ "];
    active.cursorX = 2;
    controller.writeInput("src/app.ts", "s-quote");
    FakeTerminal.last.bufferRows = ["❯ look at"];
    active.cursorX = "❯ look at".length;
    controller.writeInput("README.md", "s-quote");
    expect(sentText()).toEqual([bracketed("src/app.ts"), bracketed(" README.md")]);
  });

  it("writes nothing for a session other than the one on input", async () => {
    await attached();
    controller.writeInput("src/app.ts", "s-other");
    expect(sentText()).toEqual([]);
  });
});

describe("pasting an image", () => {
  const PATH = "/data/run/s-img/pasted/paste-1-0.png";
  const png = () => new File(["png bytes"], "image.png", { type: "image/png" });

  /** A native paste event, as the webview raises it: `text` and `files` are what `clipboardData` holds. */
  function nativePaste({ text = "", files = [] }: { text?: string; files?: File[] } = {}) {
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: { getData: (type: string) => (type === "text/plain" ? text : ""), files } });
    return event;
  }

  /** What xterm's own paste listener, on its element below the container, is given. */
  let reachedXterm: Event[];

  /** Controller with the image handlers `pasting` over a session `s-img` that is open to input. */
  async function mountPasting(pasting: Partial<NonNullable<TerminalControllerHandlers["pasteImage"]>> | undefined) {
    controller.dispose();
    await mountController(BROWSER_HOST, pasting && { pasteImage: { takes: () => true, save: vi.fn(async () => PATH), ...pasting } });
    reachedXterm = [];
    term.element!.addEventListener("paste", (event) => reachedXterm.push(event));
    controller.attach("s-img", url("s-img"), false);
    lastSocket().open();
  }

  /** The deferred answer of a handler, to settle at the test's own time. */
  function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason: unknown) => void;
    const promise = new Promise<T>((done, fail) => {
      resolve = done;
      reject = fail;
    });
    return { promise, resolve, reject };
  }

  it("pastes the path the image was saved as, in place of an event xterm never sees", async () => {
    const save = vi.fn(async () => PATH);
    await mountPasting({ save });
    const image = png();
    const event = nativePaste({ files: [image] });
    term.element!.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(reachedXterm).toHaveLength(0);
    await vi.waitFor(() => expect(sentText()).toEqual([bracketed(PATH)]));
    expect(save).toHaveBeenCalledExactlyOnceWith(image, "s-img");
  });

  it("leaves an image paste to xterm for a session whose agent takes no images, as in a terminal that is no agent's", async () => {
    const save = vi.fn(async () => PATH);
    const read = vi.fn(async () => new Blob(["x"], { type: "image/png" }));
    await mountPasting({ takes: () => false, save, read });
    const event = nativePaste({ files: [png()] });
    term.element!.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
    expect(reachedXterm).toEqual([event]);
    await afterQueuedWork();
    expect(save).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
  });

  it("leaves a paste with text to xterm, whatever else the clipboard holds", async () => {
    const save = vi.fn(async () => PATH);
    const read = vi.fn(async () => new Blob(["x"], { type: "image/png" }));
    await mountPasting({ save, read });
    const event = nativePaste({ text: "some text", files: [png()] });
    term.element!.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
    expect(reachedXterm).toEqual([event]);
    await afterQueuedWork();
    expect(save).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    expect(sentText()).toEqual([]);
  });

  it("reads the clipboard itself when the event carries no image, and pastes the path of what it holds", async () => {
    const image = new Blob(["png bytes"], { type: "image/png" });
    const save = vi.fn(async () => PATH);
    const read = vi.fn(async () => image);
    await mountPasting({ save, read });
    const event = nativePaste({ files: [new File(["x"], "a.txt", { type: "text/plain" })] });
    term.element!.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(reachedXterm).toHaveLength(0);
    await vi.waitFor(() => expect(sentText()).toEqual([bracketed(PATH)]));
    expect(save).toHaveBeenCalledExactlyOnceWith(image, "s-img");
  });

  it("pastes an empty paste, once, when the clipboard holds no image", async () => {
    const save = vi.fn(async () => PATH);
    await mountPasting({ save, read: async () => undefined });
    term.element!.dispatchEvent(nativePaste());
    await vi.waitFor(() => expect(sentText()).toEqual([bracketed("")]));
    await afterQueuedWork();
    expect(sentText()).toEqual([bracketed("")]);
    expect(save).not.toHaveBeenCalled();
  });

  it("pastes an empty paste, saying nothing, when the clipboard cannot be read", async () => {
    await mountPasting({ read: async () => { throw new Error("denied"); } });
    term.element!.dispatchEvent(nativePaste());
    await vi.waitFor(() => expect(sentText()).toEqual([bracketed("")]));
    await afterQueuedWork();
    expect(sentText()).toEqual([bracketed("")]);
  });

  it("leaves a paste with no text and no image to xterm where the platform cannot read an image", async () => {
    const save = vi.fn(async () => PATH);
    await mountPasting({ save, read: undefined });
    const event = nativePaste();
    term.element!.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
    expect(reachedXterm).toEqual([event]);
    await afterQueuedWork();
    expect(save).not.toHaveBeenCalled();
  });

  it("still takes an image the event carries where the platform cannot read one", async () => {
    await mountPasting({ read: undefined });
    const event = nativePaste({ files: [png()] });
    term.element!.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(sentText()).toEqual([bracketed(PATH)]));
  });

  it("pastes nothing when saving the image failed", async () => {
    await mountPasting({ save: async () => undefined });
    term.element!.dispatchEvent(nativePaste({ files: [png()] }));
    await afterQueuedWork();
    expect(sentText()).toEqual([]);
  });

  it("pastes nothing once the input has moved to another session while the image was saved", async () => {
    const saving = deferred<string | undefined>();
    await mountPasting({ save: () => saving.promise });
    term.element!.dispatchEvent(nativePaste({ files: [png()] }));
    const staleSocket = lastSocket();
    controller.attach("s-other", url("s-other"), false);
    lastSocket().open();
    saving.resolve(PATH);
    await afterQueuedWork();
    expect(sentText()).toEqual([]);
    expect(staleSocket.sent.filter((entry) => ArrayBuffer.isView(entry))).toEqual([]);
  });

  it("pastes nothing once the input has moved while the clipboard was read", async () => {
    const reading = deferred<Blob | undefined>();
    const save = vi.fn(async () => PATH);
    await mountPasting({ save, read: () => reading.promise });
    term.element!.dispatchEvent(nativePaste());
    controller.detach({ keepScreenFor: "s-img" });
    reading.resolve(new Blob(["x"], { type: "image/png" }));
    await afterQueuedWork();
    expect(lastSocket().sent.filter((entry) => ArrayBuffer.isView(entry))).toEqual([]);
    expect(save).not.toHaveBeenCalled();
  });

  it("takes no paste event while no session has the input", async () => {
    await mountPasting({ read: async () => new Blob(["x"], { type: "image/png" }) });
    controller.detach({ keepScreenFor: "s-img" });
    const event = nativePaste({ files: [png()] });
    term.element!.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
    expect(reachedXterm).toEqual([event]);
  });

  it("leaves every paste to xterm in a terminal that does not take images", async () => {
    await mountPasting(undefined);
    const event = nativePaste({ files: [png()] });
    term.element!.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
    expect(reachedXterm).toEqual([event]);
  });

  describe("as the Ctrl+V key on macOS", () => {
    const image = () => new Blob(["png bytes"], { type: "image/png" });
    const ctrlV = (modifiers: KeyboardEventInit = { ctrlKey: true }) => new KeyboardEvent("keydown", { key: "v", keyCode: 86, cancelable: true, ...modifiers });
    /** Every byte any socket of the controller was sent, as text: a stale socket's too. */
    const allSent = () => FakeSocket.all.flatMap((socket) => socket.sent.filter((entry) => ArrayBuffer.isView(entry)).map((entry) => new TextDecoder().decode(entry as Uint8Array)));

    async function mountOn(host: HostFacts, pasting: Partial<NonNullable<TerminalControllerHandlers["pasteImage"]>> | undefined) {
      controller.dispose();
      await mountController(host, pasting && { pasteImage: { takes: () => true, save: vi.fn(async () => PATH), ...pasting } });
      controller.attach("s-img", url("s-img"), false);
      lastSocket().open();
    }

    /** Presses Ctrl+V, answering whether xterm is told to go on with the key. */
    const press = (event = ctrlV()) => ({ event, goesOn: term.keyHandler!(event) });

    it("pastes the path of the image the clipboard holds, as a paste, and sends no key byte", async () => {
      const blob = image();
      const save = vi.fn(async () => PATH);
      const readForKey = vi.fn(async () => blob);
      await mountOn(MAC_HOST, { save, readForKey });
      const { event, goesOn } = press();
      expect(goesOn).toBe(false);
      expect(event.defaultPrevented).toBe(true);
      await vi.waitFor(() => expect(sentText()).toEqual([bracketed(PATH)]));
      expect(readForKey).toHaveBeenCalledOnce();
      expect(save).toHaveBeenCalledExactlyOnceWith(blob, "s-img");
      await afterQueuedWork();
      expect(allSent()).toEqual([bracketed(PATH)]);
    });

    it("swallows the key while the clipboard is read, sending nothing until it is", async () => {
      const reading = deferred<Blob | undefined>();
      await mountOn(MAC_HOST, { readForKey: () => reading.promise });
      expect(press().goesOn).toBe(false);
      await afterQueuedWork();
      expect(allSent()).toEqual([]);
      reading.resolve(undefined);
      await vi.waitFor(() => expect(sentText()).toEqual(["\x16"]));
    });

    it("sends nothing when the image could not be saved", async () => {
      await mountOn(MAC_HOST, { readForKey: async () => image(), save: async () => undefined });
      expect(press().goesOn).toBe(false);
      await afterQueuedWork();
      expect(allSent()).toEqual([]);
    });

    it.each([
      ["a clipboard with no image", () => Promise.resolve(undefined)],
      ["a clipboard that cannot be read", () => Promise.reject(new Error("denied"))],
      ["a read that throws", () => { throw new Error("denied"); }],
    ])("sends the key's own byte once, saving nothing, for %s", async (_name, readForKey) => {
      const save = vi.fn(async () => PATH);
      await mountOn(MAC_HOST, { readForKey, save });
      expect(press().goesOn).toBe(false);
      await vi.waitFor(() => expect(sentText()).toEqual(["\x16"]));
      await afterQueuedWork();
      expect(allSent()).toEqual(["\x16"]);
      expect(save).not.toHaveBeenCalled();
    });

    it.each([
      ["input moves to another session", () => { controller.attach("s-other", url("s-other"), false); lastSocket().open(); }],
      ["the input is held", () => controller.holdInput(true)],
      ["the input is detached", () => controller.detach({ keepScreenFor: "s-img" })],
      ["the terminal is disposed", () => controller.dispose()],
    ])("sends and pastes nothing when %s while the clipboard is read", async (_name, leave) => {
      const reading = deferred<Blob | undefined>();
      const save = vi.fn(async () => PATH);
      await mountOn(MAC_HOST, { readForKey: () => reading.promise, save });
      expect(press().goesOn).toBe(false);
      leave();
      reading.resolve(image());
      await afterQueuedWork();
      expect(allSent()).toEqual([]);
      expect(save).not.toHaveBeenCalled();
    });

    it("sends nothing when the input has left the session while the read was answered with no image", async () => {
      const reading = deferred<Blob | undefined>();
      await mountOn(MAC_HOST, { readForKey: () => reading.promise });
      press();
      controller.attach("s-other", url("s-other"), false);
      lastSocket().open();
      reading.resolve(undefined);
      await afterQueuedWork();
      expect(allSent()).toEqual([]);
      expect(term.inputs).toEqual([]);
    });

    it("sends the key's own byte as the user's input, so the terminal scrolls to the bottom for it", async () => {
      await mountOn(MAC_HOST, { readForKey: async () => undefined });
      press();
      await vi.waitFor(() => expect(term.inputs).toEqual([["\x16", true]]));
      expect(allSent()).toEqual(["\x16"]);
    });

    it("swallows a repeat of the key, reading, saving and sending nothing", async () => {
      const readForKey = vi.fn(async () => image());
      const save = vi.fn(async () => PATH);
      await mountOn(MAC_HOST, { readForKey, save });
      const { event, goesOn } = press(ctrlV({ ctrlKey: true, repeat: true }));
      expect(goesOn).toBe(false);
      expect(event.defaultPrevented).toBe(true);
      await afterQueuedWork();
      expect(readForKey).not.toHaveBeenCalled();
      expect(save).not.toHaveBeenCalled();
      expect(allSent()).toEqual([]);
      expect(term.inputs).toEqual([]);
    });

    it("pastes nothing once the input has moved while the image was saved", async () => {
      const saving = deferred<string | undefined>();
      await mountOn(MAC_HOST, { readForKey: async () => image(), save: () => saving.promise });
      press();
      await afterQueuedWork();
      controller.attach("s-other", url("s-other"), false);
      lastSocket().open();
      saving.resolve(PATH);
      await afterQueuedWork();
      expect(allSent()).toEqual([]);
    });

    it.each([
      ["a host that is not macOS", WINDOWS_HOST, {}, ctrlV()],
      ["a platform that reads no image on a key (no readForKey)", MAC_HOST, { readForKey: undefined }, ctrlV()],
      ["a session whose agent takes no images", MAC_HOST, { takes: () => false }, ctrlV()],
      ["Ctrl+Shift+V", MAC_HOST, {}, ctrlV({ ctrlKey: true, shiftKey: true })],
      ["Ctrl+Alt+V", MAC_HOST, {}, ctrlV({ ctrlKey: true, altKey: true })],
      ["Ctrl+Meta+V", MAC_HOST, {}, ctrlV({ ctrlKey: true, metaKey: true })],
      ["Cmd+V", MAC_HOST, {}, ctrlV({ metaKey: true })],
      ["V alone", MAC_HOST, {}, ctrlV({})],
    ] as const)("leaves the key to xterm, reading nothing, for %s", async (_name, host, pasting, event) => {
      const readForKey = vi.fn(async () => image());
      const save = vi.fn(async () => PATH);
      await mountOn(host, { readForKey, save, ...pasting });
      const { goesOn } = press(event);
      expect(goesOn).toBe(true);
      expect(event.defaultPrevented).toBe(false);
      await afterQueuedWork();
      expect(readForKey).not.toHaveBeenCalled();
      expect(save).not.toHaveBeenCalled();
      expect(allSent()).toEqual([]);
    });

    it("leaves the key to xterm in a terminal that takes no images, as a shell's", async () => {
      await mountOn(MAC_HOST, undefined);
      const { event, goesOn } = press();
      expect(goesOn).toBe(true);
      expect(event.defaultPrevented).toBe(false);
      await afterQueuedWork();
      expect(allSent()).toEqual([]);
    });

    it("leaves the key to xterm while no session has the input", async () => {
      const readForKey = vi.fn(async () => image());
      await mountOn(MAC_HOST, { readForKey });
      controller.detach({ keepScreenFor: "s-img" });
      const { goesOn } = press();
      expect(goesOn).toBe(true);
      await afterQueuedWork();
      expect(readForKey).not.toHaveBeenCalled();
    });

    it("takes the key in lower and upper case alike", async () => {
      await mountOn(MAC_HOST, { readForKey: async () => image() });
      expect(press(new KeyboardEvent("keydown", { key: "V", ctrlKey: true, cancelable: true })).goesOn).toBe(false);
      await vi.waitFor(() => expect(sentText()).toEqual([bracketed(PATH)]));
    });

    it("reads the clipboard on a keydown only, not on a key release", async () => {
      const readForKey = vi.fn(async () => image());
      await mountOn(MAC_HOST, { readForKey });
      expect(term.keyHandler!(new KeyboardEvent("keyup", { key: "v", ctrlKey: true, cancelable: true }))).toBe(true);
      await afterQueuedWork();
      expect(readForKey).not.toHaveBeenCalled();
    });
  });

  describe("as a paste the menu makes", () => {
    it("pastes the path of the image it was given", async () => {
      const image = new Blob(["png bytes"], { type: "image/png" });
      const save = vi.fn(async () => PATH);
      await mountPasting({ save });
      controller.pasteImage("s-img", image);
      await vi.waitFor(() => expect(sentText()).toEqual([bracketed(PATH)]));
      expect(save).toHaveBeenCalledExactlyOnceWith(image, "s-img");
    });

    it("pastes the path of the image its own read finds", async () => {
      const image = new Blob(["png bytes"], { type: "image/png" });
      const save = vi.fn(async () => PATH);
      await mountPasting({ save, read: async () => image });
      controller.pasteImage("s-img");
      await vi.waitFor(() => expect(sentText()).toEqual([bracketed(PATH)]));
      expect(save).toHaveBeenCalledExactlyOnceWith(image, "s-img");
    });

    it.each([
      ["no read at all", undefined],
      ["a clipboard with no image", () => Promise.resolve(undefined)],
      ["a read that throws", () => { throw new Error("denied"); }],
      ["a clipboard that cannot be read", () => Promise.reject(new Error("denied"))],
    ])("pastes an empty paste for %s", async (_name, read) => {
      const save = vi.fn(async () => PATH);
      await mountPasting({ save, read });
      controller.pasteImage("s-img");
      await vi.waitFor(() => expect(sentText()).toEqual([bracketed("")]));
      expect(save).not.toHaveBeenCalled();
    });

    it("pastes nothing for a session the input has left", async () => {
      await mountPasting({});
      controller.pasteImage("s-gone", new Blob(["x"], { type: "image/png" }));
      await afterQueuedWork();
      expect(sentText()).toEqual([]);
    });

    it("saves and pastes nothing once the input has moved while the clipboard was read", async () => {
      const reading = deferred<Blob | undefined>();
      const save = vi.fn(async () => PATH);
      await mountPasting({ save, read: () => reading.promise });
      controller.pasteImage("s-img");
      controller.attach("s-other", url("s-other"), false);
      lastSocket().open();
      reading.resolve(new Blob(["x"], { type: "image/png" }));
      await afterQueuedWork();
      expect(save).not.toHaveBeenCalled();
      expect(FakeSocket.all.flatMap((socket) => socket.sent.filter((entry) => ArrayBuffer.isView(entry)))).toEqual([]);
    });

    it("pastes an empty paste in a terminal that does not take images, reading nothing", async () => {
      await mountPasting(undefined);
      controller.pasteImage("s-img");
      await vi.waitFor(() => expect(sentText()).toEqual([bracketed("")]));
    });

    it("pastes an empty paste for a session whose agent takes no images, reading and saving nothing", async () => {
      const save = vi.fn(async () => PATH);
      const read = vi.fn(async () => new Blob(["x"], { type: "image/png" }));
      const takes = vi.fn(() => false);
      await mountPasting({ takes, save, read });
      controller.pasteImage("s-img", new Blob(["x"], { type: "image/png" }));
      await vi.waitFor(() => expect(sentText()).toEqual([bracketed("")]));
      expect(takes).toHaveBeenCalledWith("s-img");
      expect(read).not.toHaveBeenCalled();
      expect(save).not.toHaveBeenCalled();
    });
  });
});

describe("pasting the paths of dropped files", () => {
  const dropped = (name: string) => ({ file: new File(["x"], name), folder: false });

  /** A controller with `dropFiles.upload` as `upload` (none where it is `undefined`) over a session `s-drop` open to input. */
  function mountDropping(upload: ((files: ReturnType<typeof dropped>[], sessionId: string) => Promise<string | undefined>) | undefined) {
    controller.dispose();
    return mountController(BROWSER_HOST, upload && { dropFiles: { upload } }).then(() => {
      controller.attach("s-drop", url("s-drop"), false);
      lastSocket().open();
    });
  }

  describe("where the paths are known", () => {
    it("pastes them as one paste, a path with whitespace quoted, one space between and one after the last", async () => {
      await mountDropping(undefined);
      controller.pasteDroppedPaths(["/Users/u/a.txt", "/Users/some one/b c.txt", "/tmp/it's"], "s-drop");
      expect(sentText()).toEqual([bracketed("/Users/u/a.txt '/Users/some one/b c.txt' /tmp/it's ")]);
    });

    it("writes a single quote inside a quoted path as '\\''", async () => {
      await mountDropping(undefined);
      controller.pasteDroppedPaths(["/tmp/it's here"], "s-drop");
      expect(sentText()).toEqual([bracketed("'/tmp/it'\\''s here' ")]);
    });

    it("pastes nothing for a session the input is not on", async () => {
      await mountDropping(undefined);
      controller.pasteDroppedPaths(["/a"], "s-other");
      expect(sentText()).toEqual([]);
    });

    it("pastes nothing while the input is held", async () => {
      await mountDropping(undefined);
      controller.holdInput(true);
      controller.pasteDroppedPaths(["/a"], "s-drop");
      expect(sentText()).toEqual([]);
    });
  });

  describe("where the files are uploaded first", () => {
    function deferred<T>() {
      let resolve!: (value: T) => void;
      let reject!: (reason: unknown) => void;
      const promise = new Promise<T>((done, fail) => {
        resolve = done;
        reject = fail;
      });
      return { promise, resolve, reject };
    }

    it("hands the files and the session to the upload, and pastes the text it answers", async () => {
      const upload = vi.fn(async (_files: ReturnType<typeof dropped>[], _sessionId: string, _wanted?: () => boolean) => "/run/s-drop/attachments/a.txt " as string | undefined);
      await mountDropping(upload);
      const files = [dropped("a.txt")];
      controller.dropFiles(files, "s-drop");
      await vi.waitFor(() => expect(sentText()).toEqual([bracketed("/run/s-drop/attachments/a.txt ")]));
      expect(upload).toHaveBeenCalledExactlyOnceWith(files, "s-drop", expect.any(Function));
      // The drop is wanted while the session still has the input, and no longer once the input has moved.
      const wanted = upload.mock.calls[0][2]!;
      expect(wanted()).toBe(true);
      controller.attach("s-other", url("s-other"), false);
      lastSocket().open();
      expect(wanted()).toBe(false);
    });

    it("pastes nothing where none of the files arrived", async () => {
      const upload = vi.fn(async () => undefined);
      await mountDropping(upload);
      controller.dropFiles([dropped("a.txt")], "s-drop");
      await afterQueuedWork();
      expect(upload).toHaveBeenCalledOnce();
      expect(sentText()).toEqual([]);
    });

    it("pastes nothing, and leaves no rejection unhandled, where the upload fails", async () => {
      const unhandled = vi.fn();
      process.on("unhandledRejection", unhandled);
      onTestFinished(() => void process.off("unhandledRejection", unhandled));
      await mountDropping(async () => {
        throw new Error("upload failed");
      });
      controller.dropFiles([dropped("a.txt")], "s-drop");
      await afterQueuedWork();
      expect(sentText()).toEqual([]);
      expect(unhandled).not.toHaveBeenCalled();
    });

    it("pastes nothing once the input has moved to another session while the files were uploaded, never into the other one", async () => {
      const uploading = deferred<string | undefined>();
      await mountDropping(() => uploading.promise);
      controller.dropFiles([dropped("a.txt")], "s-drop");
      const staleSocket = lastSocket();
      controller.attach("s-other", url("s-other"), false);
      lastSocket().open();
      uploading.resolve("/run/s-drop/attachments/a.txt ");
      await afterQueuedWork();
      expect(sentText()).toEqual([]);
      expect(staleSocket.sent.filter((entry) => ArrayBuffer.isView(entry))).toEqual([]);
    });

    it("pastes nothing once the session can no longer take input while the files were uploaded", async () => {
      const uploading = deferred<string | undefined>();
      await mountDropping(() => uploading.promise);
      controller.dropFiles([dropped("a.txt")], "s-drop");
      controller.detach({ keepScreenFor: "s-drop" });
      uploading.resolve("/run/s-drop/attachments/a.txt ");
      await afterQueuedWork();
      expect(lastSocket().sent.filter((entry) => ArrayBuffer.isView(entry))).toEqual([]);
    });

    it("pastes into the session still on input when the upload ends", async () => {
      const uploading = deferred<string | undefined>();
      await mountDropping(() => uploading.promise);
      controller.dropFiles([dropped("a.txt")], "s-drop");
      uploading.resolve("/p ");
      await vi.waitFor(() => expect(sentText()).toEqual([bracketed("/p ")]));
    });

    it("does nothing in a terminal that takes no dropped files", async () => {
      await mountDropping(undefined);
      expect(() => controller.dropFiles([dropped("a.txt")], "s-drop")).not.toThrow();
      await afterQueuedWork();
      expect(sentText()).toEqual([]);
    });
  });
});

describe("keyboard focus on attaching a session the user picked", () => {
  it.each([
    [false, 2],
    [true, 0],
  ])("goes to the terminal unless the session was picked by a tap (tap: %s)", (touch, focuses) => {
    const focus = vi.spyOn(term, "focus");
    document.dispatchEvent(new PointerEvent("pointerdown", { pointerType: touch ? "touch" : "mouse", bubbles: true }));
    controller.attach("a", url("a"), true);
    lastSocket().open();
    expect(focus).toHaveBeenCalledTimes(focuses);
  });
});

describe("text a program asks to copy (OSC 52)", () => {
  const copy = (text: string) => `\x1b]52;c;${btoa(String.fromCharCode(...new TextEncoder().encode(text)))}\x07`;

  const liveCopy = async (text: string) => {
    controller.attach("a", url("a"), false);
    lastSocket().open();
    lastSocket().receive("replay");
    lastSocket().receive(copy(text));
    await settle();
  };

  it("goes to the clipboard and the editing menu from live output, but not from the replay of what came before the attach", async () => {
    controller.attach("a", url("a"), false);
    lastSocket().open();
    lastSocket().receive(`before${copy("old")}`);
    await settle();
    expect(controller.programCopiedText).toBeUndefined();
    lastSocket().receive(copy("选中的文本"));
    await settle();
    expect(copied).toEqual(["选中的文本"]);
    expect(controller.programCopiedText).toBe("选中的文本");
  });

  it("is no longer on offer once a fresh paint replaces the screen it was copied from", async () => {
    await liveCopy("旧的");
    expect(controller.programCopiedText).toBe("旧的");
    const paint = "\x1bcpainted";
    lastSocket().mark({ length: paint.length, offset: 100, answered: paint.length });
    lastSocket().receive(paint);
    await settle();
    expect(controller.programCopiedText).toBeUndefined();
  });

  it("is ignored in a process-less session's saved output", async () => {
    controller.detach({ keepScreenFor: "a", savedOutputUrl: url("a") });
    lastSocket().receive(copy("saved"));
    await settle();
    expect(copied).toEqual([]);
    expect(controller.programCopiedText).toBeUndefined();
  });

  it("stays on offer through the pointer's way to the editing menu: its motion reports and a right press", async () => {
    await liveCopy("picked");
    container.appendChild(term.textarea!);
    term.userTypes("\x1b[<35;4;2M");
    term.textarea!.dispatchEvent(new MouseEvent("mousedown", { button: 2, bubbles: true }));
    expect(controller.programCopiedText).toBe("picked");
  });

  it.each([["macOS", MAC_HOST, "picked"], ["Windows", WINDOWS_HOST, undefined]] as const)(
    "stays on offer through a Control-click only on macOS, where it opens the editing menu (%s)",
    async (_name, host, offered) => {
      controller.dispose();
      await mountController(host);
      await liveCopy("picked");
      container.appendChild(term.textarea!);
      term.textarea!.dispatchEvent(new MouseEvent("mousedown", { button: 0, ctrlKey: true, bubbles: true }));
      expect(controller.programCopiedText).toBe(offered);
    },
  );

  it.each<[string, () => void]>([
    ["a key", () => term.press("x", "x")],
    ["Ctrl+C", () => term.keyHandler?.(new KeyboardEvent("keydown", { key: "c", keyCode: 67, ctrlKey: true }))],
    ["a paste", () => controller.paste("text", "a")],
    ["a primary press", () => term.textarea!.dispatchEvent(new MouseEvent("mousedown", { button: 0, bubbles: true }))],
    ["a session switch", () => controller.attach("b", url("b"), false)],
  ])("is dropped by %s", async (_, act) => {
    await liveCopy("picked");
    container.appendChild(term.textarea!);
    act();
    expect(controller.programCopiedText).toBeUndefined();
  });
});

describe("an Option-click", () => {
  it("moves the cursor only on a screen without mouse reporting", () => {
    const press = () => term.textarea!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    container.appendChild(term.textarea!);
    term.modes.mouseTrackingMode = "drag";
    press();
    expect(term.options.altClickMovesCursor).toBe(false);
    term.modes.mouseTrackingMode = "none";
    press();
    expect(term.options.altClickMovesCursor).toBe(true);
  });
});

describe("pointer motion with no button held", () => {
  it.each([
    { tracking: "any", selection: "picked", buttons: 0, over: "screen", reported: false },
    { tracking: "any", selection: "picked", buttons: 0, over: "edge", reported: false },
    { tracking: "any", selection: "", buttons: 0, over: "screen", reported: true },
    { tracking: "any", selection: "picked", buttons: 1, over: "screen", reported: true },
    { tracking: "drag", selection: "picked", buttons: 0, over: "screen", reported: true },
    { tracking: "none", selection: "picked", buttons: 0, over: "screen", reported: true },
  ])("reaches xterm's report unless that would clear a selection, and the screen's link hover always (%o)", ({ tracking, selection, buttons, over, reported }) => {
    const screen = term.element!.querySelector<HTMLElement>(".xterm-screen")!;
    const target = (over === "screen" ? screen : term.element!).appendChild(document.createElement("div"));
    const report = vi.fn();
    const hover = vi.fn();
    term.element!.addEventListener("mousemove", report);
    screen.addEventListener("mousemove", hover);
    term.modes.mouseTrackingMode = tracking;
    term.selection = selection;
    target.dispatchEvent(new MouseEvent("mousemove", { buttons, bubbles: true }));
    expect(report).toHaveBeenCalledTimes(reported ? 1 : 0);
    expect(hover).toHaveBeenCalledTimes(over === "screen" ? 1 : 0);
  });
});

describe("a selection made under mouse reporting, when the program re-asserts its modes", () => {
  /** What Claude Code writes on its own after a pause in its input. */
  const reassert = "\x1b(B\x0f\x1b[?2004h\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1006h";
  const selected = async (column = 3, row = 1, length = 7) => {
    controller.attach("a", url("a"), false);
    lastSocket().open();
    lastSocket().receive(`replay${reassert}`);
    await settle();
    term.select(column, row, length);
  };

  it.each([
    { what: "Claude Code's re-assertion", output: reassert, kept: true },
    { what: "the mouse modes alone", output: "\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1006h", kept: true },
    { what: "a re-assertion with text", output: `${reassert}redrawn`, kept: false },
    { what: "another tracking mode", output: "\x1b[?1000h", kept: false },
    { what: "a re-assertion that switches to the alternate screen", output: `${reassert}\x1b[?1049h`, kept: false },
  ])("is kept only through output that sets nothing but the modes it had: $what", async ({ output, kept }) => {
    await selected();
    lastSocket().receive(output);
    await settle();
    expect(term.getSelectionPosition()).toEqual(kept ? { start: { x: 3, y: 1 }, end: { x: 10, y: 1 } } : undefined);
  });

  it("is kept whole when it spans rows", async () => {
    await selected(70, 1, 2 * 80 + 5 - 70);
    expect(term.getSelectionPosition()).toEqual({ start: { x: 70, y: 1 }, end: { x: 5, y: 3 } });
    lastSocket().receive(reassert);
    await settle();
    expect(term.getSelectionPosition()).toEqual({ start: { x: 70, y: 1 }, end: { x: 5, y: 3 } });
  });

  it.each([
    { what: "clicked", act: () => term.textarea!.dispatchEvent(new MouseEvent("mousedown", { button: 0, bubbles: true })), kept: false },
    { what: "typed a key", act: () => term.press("x", "x"), kept: false },
    { what: "pressed Control-C", act: () => term.keyHandler?.(new KeyboardEvent("keydown", { key: "c", keyCode: 67, ctrlKey: true })), kept: false },
    { what: "moved the pointer with no button held", act: () => term.userTypes("\x1b[<35;4;2M"), kept: true },
  ])("is put back after the user $what while the output was being parsed only if that could not mean to clear it", async ({ act, kept }) => {
    await selected();
    container.appendChild(term.textarea!);
    const write = term.write.bind(term);
    let snapshotTaken = false;
    // The first empty write after the output arrives is the one that notes the selection, ahead of
    // the output; the user acts right after it, before the output is parsed.
    vi.spyOn(term, "write").mockImplementation((data, callback) => {
      if (data !== "" || snapshotTaken || !callback) return write(data, callback);
      snapshotTaken = true;
      write(data, () => {
        callback();
        act();
      });
    });
    lastSocket().receive(reassert);
    await settle();
    expect(term.getSelectionPosition()).toEqual(kept ? { start: { x: 3, y: 1 }, end: { x: 10, y: 1 } } : undefined);
  });
});

describe("holding the input while the process cannot be reached", () => {
  const frames = (socket: FakeSocket) => socket.sent.filter((frame) => ArrayBuffer.isView(frame)).map((frame) => new TextDecoder().decode(frame as Uint8Array));
  const controls = (socket: FakeSocket, type: string) => socket.sent.filter((frame) => typeof frame === "string" && JSON.parse(frame).type === type);

  it("sends no key, input method text, paste or mouse report, and names no input destination", () => {
    Object.defineProperty(container, "offsetWidth", { configurable: true, value: 800 });
    controller.attach("a", url("a"), false);
    const live = lastSocket();
    live.open();
    const sent = live.sent.length;
    controller.holdInput(true);
    expect(controller.inputSessionId).toBeUndefined();
    term.press("a", "a");
    term.userTypes("日本語");
    term.keyDown("c");
    term.keyHandler?.(new KeyboardEvent("keydown", { key: "c", ctrlKey: true }));
    controller.paste("pasted", "a");
    term.binary("\x1b[M !!");
    term.userTypes("\x1b[<0;1;1M");
    expect(live.sent.slice(sent)).toEqual([]);
  });

  it("sends no resize or activation, and answers no query, from the held terminal", async () => {
    fakeTimers();
    Object.defineProperty(container, "offsetWidth", { configurable: true, value: 800 });
    controller.attach("a", url("a"), false);
    const live = lastSocket();
    live.open();
    const sent = live.sent.length;
    controller.holdInput(true);
    term.cols = 100;
    controller.syncSize();
    container.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
    live.receive("\x1b[c");
    await vi.advanceTimersByTimeAsync(RESIZE_SETTLE_MS);
    expect(live.sent.slice(sent)).toEqual([]);
  });

  it("does not send a resize that was waiting to settle", async () => {
    fakeTimers();
    controller.attach("a", url("a"), false);
    const live = lastSocket();
    live.open();
    const sent = live.sent.length;
    term.cols = 100;
    controller.syncSize();
    controller.holdInput(true);
    await vi.advanceTimersByTimeAsync(RESIZE_SETTLE_MS);
    expect(live.sent.slice(sent)).toEqual([]);
  });

  it("drops input typed while connecting instead of sending it when the socket opens", () => {
    controller.attach("a", url("a"), false);
    term.press("a", "typed");
    controller.holdInput(true);
    lastSocket().open();
    expect(frames(lastSocket())).toEqual([]);
  });

  it("holds a paste whose clipboard read ended after the hold began", () => {
    controller.attach("a", url("a"), false);
    lastSocket().open();
    const destination = controller.inputSessionId!;
    controller.holdInput(true);
    controller.paste("late", destination);
    expect(frames(lastSocket())).toEqual([]);
  });

  it("replays nothing once released, and sends input and the activation of a new attach again", () => {
    Object.defineProperty(container, "offsetWidth", { configurable: true, value: 800 });
    windowAttention();
    controller.attach("a", url("a"), false);
    lastSocket().open();
    controller.holdInput(true);
    term.press("a", "held");
    controller.holdInput(false);
    controller.attach("a", url("a"), true);
    const again = lastSocket();
    again.open();
    expect(frames(again)).toEqual([]);
    expect(controls(again, "activate")).toHaveLength(1);
    term.press("b", "b");
    expect(frames(again)).toEqual(["b"]);
  });
});
