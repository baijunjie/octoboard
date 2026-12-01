import type { Terminal } from "@xterm/xterm";

/** The most lines one wheel event is sent as, so a single event of an unusual size cannot flood the program. */
const MAX_LINES_PER_EVENT = 100;

/** What of a wheel event the conversion reads. */
export type WheelMotion = Pick<WheelEvent, "deltaY" | "deltaMode">;

/**
 * Turns wheel motion into whole lines for a program, carrying the fraction over to the next event: a trackpad sends
 * many small pixel deltas, which add up to lines as they would scroll the screen. A pixel delta counts one line per
 * line height (`cellHeight`, in CSS pixels as the delta is), a line delta one line per line, a page delta a screen
 * (`rows`); the sum is scaled by `speed`. A turn the other way drops the fraction left from before it.
 */
export class WheelLines {
  private partial = 0;

  take(motion: WheelMotion, cellHeight: number, rows: number, speed: number): number {
    const raw =
      motion.deltaMode === WheelEvent.DOM_DELTA_PIXEL ? motion.deltaY / cellHeight : motion.deltaMode === WheelEvent.DOM_DELTA_LINE ? motion.deltaY : motion.deltaY * rows;
    const lines = raw * speed;
    if (lines * this.partial < 0) this.partial = 0;
    this.partial += lines;
    const whole = Math.trunc(this.partial);
    this.partial -= whole;
    return Math.max(-MAX_LINES_PER_EVENT, Math.min(MAX_LINES_PER_EVENT, whole));
  }
}

/** Whether xterm hands the wheel to the program rather than scrolling its own scrollback: under mouse reporting of a
 * kind that reports the wheel (every kind but X10), as wheel reports, and on the alternate screen, which has no
 * scrollback, as arrow keys. */
function programTakesWheel(term: Terminal): boolean {
  const mode = term.modes.mouseTrackingMode;
  return (mode !== "none" && mode !== "x10") || term.buffer.active.type === "alternate";
}

/** The height of one row on screen, in CSS pixels, or `undefined` while the terminal is not laid out. */
function rowHeight(term: Terminal): number | undefined {
  const height = term.element?.querySelector(".xterm-screen")?.getBoundingClientRect().height;
  return height && term.rows > 0 ? height / term.rows : undefined;
}

/**
 * Sends a program that takes the wheel as many lines as the wheel moved, at `speed()` (see `WheelLines`). Left to
 * itself xterm (6.1) cuts a trackpad's motion to 30% and sends at most one report or arrow key per wheel event,
 * however far it moved, so a fullscreen program crawls under a trackpad and a fast swipe goes no faster than a slow
 * one. The reports themselves are still xterm's: each line is dispatched as a one-line wheel event of its own at the
 * same point and with the same modifier keys, which xterm encodes in the program's mouse protocol (or as an arrow key)
 * as for any wheel event, so a program that binds Ctrl or Alt with the wheel still sees them. The
 * scrollback, which the program does not take, is left to xterm and follows the speed through its
 * `scrollSensitivity`, set by the caller.
 */
export function installProgramWheel(term: Terminal, speed: () => number): void {
  const lines = new WheelLines();
  const ours = new WeakSet<Event>();
  term.attachCustomWheelEventHandler((event) => {
    if (ours.has(event) || !programTakesWheel(term) || event.deltaY === 0 || event.shiftKey) return true;
    const height = rowHeight(term);
    if (height === undefined) return true;
    event.preventDefault();
    const count = lines.take(event, height, term.rows, speed());
    const target = event.target ?? term.element;
    for (let sent = 0; sent < Math.abs(count); sent++) {
      const line = new WheelEvent("wheel", {
        deltaY: Math.sign(count),
        deltaMode: WheelEvent.DOM_DELTA_LINE,
        clientX: event.clientX,
        clientY: event.clientY,
        screenX: event.screenX,
        screenY: event.screenY,
        ctrlKey: event.ctrlKey,
        altKey: event.altKey,
        metaKey: event.metaKey,
        bubbles: true,
        cancelable: true,
      });
      ours.add(line);
      target?.dispatchEvent(line);
    }
    return false;
  });
}
