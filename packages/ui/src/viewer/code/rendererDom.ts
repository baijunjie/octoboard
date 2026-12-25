/**
 * The markup the rendering library (`@pierre/diffs`) draws, in one place: every element and attribute
 * the viewer reads or sets in its shadow root, for the code range and for the separators of
 * collapsed lines (`expansion.ts` holds the policy and calls this for each DOM read and write).
 * Only what `renderer.tsx` itself relies on (the drawn check and the library's stylesheet) is named
 * there. Kept out of that module because it is loaded lazily and this is needed at a key press. It
 * depends on the library's markup (a shadow root under the frame, with one `[data-content]` column
 * of code per file or diff side, and `[data-separator]` bars), so a library upgrade is checked
 * against it.
 */

import { ringForAutomaticFocus } from "../../input/lastInput";

/** What a control of a separator expands: lines above its gap's hunk below it, below the hunk above
 * it, both, the whole of its gap, or the whole file. `gap` is the separator's own text, which is no
 * control of the library's: it carries no `data-expand-*` attribute, and the viewer makes it one
 * (`describeControl`). */
export type ExpandKind = "up" | "down" | "both" | "gap" | "all";

/** The attribute naming each kind of control, in the order Tab walks a gap's controls (the order
 * they are read in: the arrows, then the label beside them, then the whole-file control at the end
 * of the bar). The label has no attribute of the library's for this, so its own element is named. */
const KIND_ATTRIBUTES: [ExpandKind, string][] = [
  ["up", "data-expand-up"],
  ["down", "data-expand-down"],
  ["both", "data-expand-both"],
  ["gap", "data-separator-content"],
  ["all", "data-expand-all-button"],
];

/** What marks a separator's label element as the control `describeControl` made it. */
const LABEL_CONTROL = "[data-separator-content][role='button']";

function kindOf(control: Element): ExpandKind | undefined {
  return KIND_ATTRIBUTES.find(([, attribute]) => control.hasAttribute(attribute))?.[0];
}

/** Find, Select All and keyboard traversal need even the rows outside the scroll window.
 * Keep the renderer lazy: only a windowed host has anything to do before these DOM reads. */
const completeDiffs = new WeakMap<Element, () => void>();

export function registerWindowedDiff(host: HTMLElement, complete: () => void): () => void {
  completeDiffs.set(host, complete);
  return () => completeDiffs.delete(host);
}

function completeDiff(root: ShadowRoot): void {
  completeDiffs.get(root.host)?.();
}

/** The library's shadow root under a rendered frame, when it has drawn there. */
function shadowRootOf(frame: HTMLElement): ShadowRoot | undefined {
  return shadowRootsIn(frame)[0];
}

/**
 * The code a rendered frame shows, as a range from its first content column to its last, leaving
 * out the line numbers before them. `undefined` when the frame holds no rendered code (plain text,
 * or the renderer's own loading state); `null` when the library's host is there but has drawn no
 * code yet.
 */
export function renderedCodeRange(frame: HTMLElement): Range | null | undefined {
  const root = shadowRootOf(frame);
  if (!root) return undefined;
  completeDiff(root);
  const columns = root.querySelectorAll("[data-content]");
  if (columns.length === 0) return null;
  const last = columns[columns.length - 1];
  const range = frame.ownerDocument.createRange();
  range.setStart(columns[0], 0);
  range.setEnd(last, last.childNodes.length);
  return range;
}

/** Every shadow root the library has drawn under `container`, in document order: one for a file or
 * a diff, and one for each highlighted fenced block of a rendered document. */
export function shadowRootsIn(container: ParentNode): ShadowRoot[] {
  return Array.from(container.querySelectorAll("*")).flatMap((element) => (element.shadowRoot ? [element.shadowRoot] : []));
}

/** Each diff column holding rows, in the order the scroll fade paints them: the code columns, then
 * the gutters, which stay pinned over the code when it scrolls sideways. */
export function diffRowColumns(host: HTMLElement): Element[] {
  const root = host.shadowRoot ?? host;
  return [...root.querySelectorAll("[data-content]"), ...root.querySelectorAll("[data-gutter]")];
}

/** Whether a row of a diff column is the bar of collapsed lines, which fades as a whole: its
 * controls reach across the code column from the gutter. */
export function isSeparatorRow(row: Element): boolean {
  return row.matches("[data-separator]");
}

/** The elements holding the code of a shadow root's lines, in reading order: the code columns
 * (`[data-content]`), one per file or per side of a split diff, and not the line numbers, markers
 * and gutters beside them. A line is `[data-line]` in a column; a column that has none is returned
 * whole. The bars of collapsed lines (`[data-separator]`) lie in the columns too and are not code. */
export function codeBlocksOf(root: ShadowRoot): Element[] {
  completeDiff(root);
  return Array.from(root.querySelectorAll("[data-content]")).flatMap((column) => {
    const lines = Array.from(column.querySelectorAll("[data-line]")).filter((line) => !line.closest("[data-separator]"));
    return lines.length > 0 ? lines : [column];
  });
}

/** The scrolling frame a library host sits in, which takes focus. */
function codeRegionOf(root: ShadowRoot): HTMLElement | null {
  return root.host.closest<HTMLElement>("[role=region]");
}

/** Gives focus to the code frame around `root`. */
export function focusCodeRegion(root: ShadowRoot, options?: FocusOptions): void {
  codeRegionOf(root)?.focus(options);
}

/** The number of the gap a separator, or a control or label inside one, belongs to: the run of lines
 * before the hunk with that number (the one after the last hunk is numbered past it). */
export function gapOf(element: Element): number | undefined {
  const index = element.closest<HTMLElement>("[data-separator][data-expand-index]")?.dataset.expandIndex;
  return index === undefined ? undefined : Number(index);
}

/** The separators drawn in `root`, one per gap and copy: the library draws a gap's separator in the
 * gutter and again in the code column, and a split diff has a bar on each side. */
export function separatorsOf(root: ParentNode): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>("[data-separator]"));
}

/** Whether a separator is the copy in the code column, which is the one a reader's eye is on. */
export function inCodeColumn(separator: HTMLElement): boolean {
  return separator.closest("[data-content]") !== null;
}

/** The text of a separator saying how many lines it hides. */
export function labelOf(separator: HTMLElement): HTMLElement | null {
  return separator.querySelector<HTMLElement>("[data-unmodified-lines]");
}

/** How many lines the library says a separator hides, as digits ("" when it names no count). It is
 * read from the library's English text, once: what the library writes there again (a text that is
 * not the one `writeLabel` wrote) is read anew. */
export function hiddenCount(label: HTMLElement): string {
  if (label.textContent !== label.dataset.written) label.dataset.count = /\d+/.exec(label.textContent ?? "")?.[0] ?? "";
  return label.dataset.count ?? "";
}

/** Replaces a separator's text. Its direction is its own (in an Arabic app, the sentence is Arabic)
 * whatever the code frame's. A tooltip repeats it, for a label cut short by the room beside the
 * whole-file control; where the label is a control its element's tooltip says that instead
 * (`describeControl`), which says the same text. */
export function writeLabel(label: HTMLElement, text: string): void {
  label.dir = "auto";
  label.title = text;
  label.textContent = text;
  label.dataset.written = text;
}

/** Visible separator labels, with their native source kept for the library's count bookkeeping.
 * The renderer puts its fading label beside that source inside the same control. */
export function separatorLabels(root: ShadowRoot): { target: HTMLElement; text: string }[] {
  return Array.from(root.querySelectorAll<HTMLElement>("[data-gutter] [data-unmodified-lines]")).flatMap((label) => {
    const target = label.parentElement;
    if (!target) return [];
    target.setAttribute("data-marquee-scope", "");
    return [{ target, text: label.textContent ?? "" }];
  });
}

/** Whether a separator has an arrow to expand from: the label counts as a control only where it has,
 * as the bars of a diff that offers no expansion have none. The library draws the arrows and
 * `data-expand-index` under one condition, so where `gapOf` finds a gap this holds; it is kept as
 * defence against a library upgrade that draws them apart, not as a branch that is taken now. */
function hasArrows(separator: Element | null): boolean {
  return Array.from(separator?.querySelectorAll("[data-expand-button]") ?? []).some((control) => {
    const kind = kindOf(control);
    return kind !== undefined && kind !== "all";
  });
}

/** A separator's controls with what each expands, apart from the library's own "expand all", which
 * it draws only for a long gap, never shows, and expands that gap alone with. The label element
 * (`gap`) comes last, and only where the separator has an arrow. */
export function controlsOf(separator: HTMLElement): { control: HTMLElement; kind: ExpandKind }[] {
  const found: { control: HTMLElement; kind: ExpandKind }[] = [];
  for (const control of separator.querySelectorAll<HTMLElement>("[data-expand-button]")) {
    const kind = kindOf(control);
    if (kind && (kind !== "all" || control.hasAttribute("data-whole-file"))) found.push({ control, kind });
  }
  const label = separator.querySelector<HTMLElement>("[data-separator-content]");
  if (label && hasArrows(separator)) found.push({ control: label, kind: "gap" });
  return found;
}

/** Offers the whole file from a separator, at the end of its bar, or takes the offer away. */
export function setWholeFile(separator: HTMLElement, offered: boolean): void {
  const existing = separator.querySelector("[data-whole-file]");
  if (!offered) {
    existing?.remove();
    return;
  }
  if (existing) return;
  // This control belongs to the library's separator layout and is created with its native
  // controls; it is named and made a tab stop in `describeControl`.
  const all = separator.ownerDocument.createElement("div");
  all.setAttribute("role", "button");
  all.setAttribute("data-expand-button", "");
  all.setAttribute("data-expand-all-button", "");
  all.setAttribute("data-whole-file", "");
  separator.append(all);
}

/** Gives focus to the code frame around `root` where a redraw or a daemon reply took the focused
 * control away. The user did not aim focus there, so the ring follows the last input
 * (`ringForAutomaticFocus`): a key shows it where focus went, a press never does. */
export function handFocusToCode(root: ShadowRoot): void {
  ringForAutomaticFocus();
  focusCodeRegion(root, { preventScroll: true });
}

/** Takes a separator off the screen, with every control in it. Focus inside it goes to the code
 * frame first (`handFocusToCode`), as a removed focused element would otherwise drop it to the
 * page. */
export function removeSeparator(separator: HTMLElement): void {
  const root = separator.getRootNode();
  if (root instanceof ShadowRoot && root.activeElement && separator.contains(root.activeElement)) handFocusToCode(root);
  separator.remove();
}

/**
 * Names a control and makes it reachable. Of the copies the library draws of a separator only the
 * `first` of each control is a tab stop and is named; the rest are hidden from assistive technology.
 * A control `disabled` says it is not available for now. The tooltip is `title`, which is the name
 * unless the control shows other text it must give back whole (the label, whose text the available room
 * may cut off); the name is the action and `aria-label` wins as the accessible name.
 */
export function describeControl(control: HTMLElement, kind: ExpandKind, name: string, title: string, first: boolean, disabled: boolean): void {
  if (kind === "all") control.textContent = name;
  control.setAttribute("tabindex", first ? "0" : "-1");
  if (!first) {
    control.setAttribute("aria-hidden", "true");
    return;
  }
  // The library draws the label as a plain div; it becomes a button here, being what a reader aims at.
  if (kind === "gap") control.setAttribute("role", "button");
  control.setAttribute("aria-label", name);
  // The library owns this control; its native tooltip keeps the complete label available while
  // the visible text fades beside the library's other controls.
  control.setAttribute("title", title);
  control.removeAttribute("aria-hidden");
  if (disabled) control.setAttribute("aria-disabled", "true");
  else control.removeAttribute("aria-disabled");
}

/** The event's target when it is a control of a separator. */
export function controlOf(event: Event): HTMLElement | undefined {
  const target = event.target;
  return target instanceof HTMLElement && (target.hasAttribute("data-expand-button") || target.matches(LABEL_CONTROL)) ? target : undefined;
}

/** The gap and control an event landed on, when it landed on an expandable separator: the label is
 * a control of its own, which reveals the whole of its gap, and counts as one only where that gap
 * has controls at all — a separator of a diff that offers no expansion has none. */
export function expandTargetOf(event: Event): { gap: number; kind: ExpandKind } | undefined {
  for (const node of event.composedPath()) {
    if (!(node instanceof HTMLElement)) continue;
    const isLabel = node.hasAttribute("data-separator-content") || node.hasAttribute("data-unmodified-lines");
    if (!isLabel && !node.hasAttribute("data-expand-button")) continue;
    const gap = gapOf(node);
    if (gap === undefined) return undefined;
    const kind = isLabel ? (hasArrows(node.closest("[data-separator]")) ? ("gap" as const) : undefined) : kindOf(node);
    return kind ? { gap, kind } : undefined;
  }
  return undefined;
}

/** The controls Tab stops at (the first copy of each is made a tab stop), gap by gap from the top. */
function separatorTabStops(root: ParentNode): HTMLElement[] {
  const rank = (control: HTMLElement) => KIND_ATTRIBUTES.findIndex(([, attribute]) => control.hasAttribute(attribute));
  const gap = (control: HTMLElement) => gapOf(control) ?? Number.POSITIVE_INFINITY;
  return Array.from(root.querySelectorAll<HTMLElement>(`[data-expand-button][tabindex='0'], ${LABEL_CONTROL}[tabindex='0']`)).sort((a, b) => gap(a) - gap(b) || rank(a) - rank(b));
}

/** Focuses a control with the focus ring a keyboard move draws: the ring is on the control's own
 * attribute, as the library's shadow root is out of reach of the app's focus handling. */
function focusControl(control: HTMLElement): void {
  control.setAttribute("data-focus-visible", "");
  control.focus();
}

/** Takes the ring off a control that lost focus. */
export function dropFocusRing(control: Element): void {
  control.removeAttribute("data-focus-visible");
}

/** Moves focus into a rendered diff's first control for expanding its collapsed lines (Tab from the
 * frame, which the library's shadow root keeps out of the dialog's own Tab order). Returns whether
 * there was one. */
export function focusFirstSeparatorControl(frame: HTMLElement): boolean {
  const root = shadowRootOf(frame);
  if (root) completeDiff(root);
  const control = root ? separatorTabStops(root)[0] : undefined;
  if (!control) return false;
  focusControl(control);
  return true;
}

/**
 * Moves focus one control along from `from`, the way Tab does through the separators of `root`: the
 * dialog's focus containment walks the page's own tree and does not see into a shadow root, so Tab
 * is moved along the controls by hand. Forwards from the last control nothing is done, so the
 * dialog goes on to what follows the code; backwards from the first it goes to the code frame,
 * which `focusFirstSeparatorControl` enters again. Returns whether it moved focus.
 */
export function moveAlongControls(root: ShadowRoot, from: HTMLElement, backwards: boolean): boolean {
  const stops = separatorTabStops(root);
  const next = stops[stops.indexOf(from) + (backwards ? -1 : 1)];
  if (next) {
    focusControl(next);
    return true;
  }
  if (!backwards || !codeRegionOf(root)) return false;
  focusCodeRegion(root);
  return true;
}

/** Puts focus back on a control after a redraw replaced the one that had it: on the same control if
 * there is still one, else the nearest one's. Returns whether focus is on a control now (it already
 * was, or there was one to give it to). */
export function refocusControl(root: ShadowRoot, wanted: { gap: number; kind: ExpandKind }): boolean {
  const active = root.activeElement;
  if (active?.isConnected && (active.hasAttribute("data-expand-button") || active.matches(LABEL_CONTROL))) return true;
  const controls = separatorTabStops(root);
  const sameGap = controls.filter((control) => gapOf(control) === wanted.gap);
  const target =
    sameGap.find((control) => kindOf(control) === wanted.kind) ??
    sameGap[0] ??
    controls.find((control) => (gapOf(control) ?? Number.NEGATIVE_INFINITY) > wanted.gap) ??
    controls[controls.length - 1];
  if (!target) return false;
  focusControl(target);
  return true;
}

/**
 * Scrolls the line numbered `line` (1-based) of a rendered file into the middle of its scrolling
 * frame, vertically only. Whether it found the line: `false` while the frame has drawn no such line,
 * which is the case until the library has drawn the file and for a line the file does not have.
 *
 * Not `scrollIntoView`, which also scrolls sideways: the line's element starts under the sticky line
 * numbers, so even its `inline: "nearest"` scrolls the unwrapped code by the gutter's width and hides
 * the start of every line under it.
 */
export function scrollToLine(frame: HTMLElement, line: number): boolean {
  const root = shadowRootOf(frame);
  const target = root?.querySelector(`[data-line="${line}"]`);
  if (!root || !target) return false;
  const region = codeRegionOf(root);
  if (!region) return true;
  const rect = target.getBoundingClientRect();
  const box = region.getBoundingClientRect();
  region.scrollTop = Math.max(0, region.scrollTop + rect.top - box.top - (region.clientHeight - rect.height) / 2);
  return true;
}

/** Scrolls `scroller` sideways only where `range` is not wholly within its visible width from `visibleLeft` (a viewport
 * position), bringing the range's start a quarter of the way into that width, so some of the text before it shows. */
function revealSideways(scroller: Element, range: Range, visibleLeft: number): void {
  if (scroller.scrollWidth <= scroller.clientWidth) return;
  const rect = range.getBoundingClientRect();
  const visibleRight = scroller.getBoundingClientRect().left + scroller.clientWidth;
  if (rect.left >= visibleLeft && rect.right <= visibleRight) return;
  scroller.scrollLeft = Math.max(0, scroller.scrollLeft + rect.left - visibleLeft - (visibleRight - visibleLeft) / 4);
}

/** Where the code of a column starts to show: the right edge of the line numbers, which stay in place over it as it
 * scrolls sideways. `undefined` when `element` is no column of the library's (`[data-code]`), or has no line numbers. */
export function codeStartsAt(element: Element): number | undefined {
  return element.matches("[data-code]") ? element.querySelector("[data-gutter]")?.getBoundingClientRect().right : undefined;
}

/** Scrolls unwrapped rendered code sideways to bring `range` (a range of its text) into view where it is not, beside the
 * sticky line numbers rather than under them. Wrapped code does not scroll sideways and is left as it is. */
export function revealCodeRangeSideways(range: Range): void {
  // `[data-code]` is the library's horizontal scroller of unwrapped code.
  const scroller = range.startContainer.parentElement?.closest("[data-code]");
  if (!scroller) return;
  revealSideways(scroller, range, codeStartsAt(scroller) ?? scroller.getBoundingClientRect().left);
}

/** Scrolls a preformatted element sideways to bring `range` (a range of its text) into view where it is not. */
export function revealTextRangeSideways(pre: HTMLElement, range: Range): void {
  revealSideways(pre, range, pre.getBoundingClientRect().left + (parseFloat(getComputedStyle(pre).paddingLeft) || 0));
}

/** The element holding the code of the line numbered `line` (1-based) of a rendered file, not its line number: `undefined`
 * while the frame has drawn no such line. */
export function codeLineOf(frame: HTMLElement, line: number): Element | undefined {
  return shadowRootOf(frame)?.querySelector(`[data-content] [data-line="${line}"]`) ?? undefined;
}

/** Where the line numbered `line` (1-based) starts in `text`, or `undefined` for a line the text does not have. */
export function lineStart(text: string, line: number): number | undefined {
  let offset = 0;
  for (let at = 1; at < line; at++) {
    const next = text.indexOf("\n", offset);
    if (next < 0) return undefined;
    offset = next + 1;
  }
  return offset;
}

/**
 * Scrolls the line numbered `line` (1-based) of the text in a preformatted element, which holds it
 * as one text node, to the middle of the element's own scrolling. It measures the line where the
 * browser laid it out, so a wrapped line above it counts for the rows it takes. A line the text
 * does not have leaves the scrolling as it is.
 */
export function scrollTextToLine(pre: HTMLElement, line: number): void {
  const node = pre.firstChild;
  if (node?.nodeType !== Node.TEXT_NODE) return;
  const text = node.textContent ?? "";
  const offset = lineStart(text, line);
  if (offset === undefined) return;
  const range = pre.ownerDocument.createRange();
  range.setStart(node, offset);
  range.setEnd(node, Math.min(offset + 1, text.length));
  const top = range.getBoundingClientRect().top - pre.getBoundingClientRect().top + pre.scrollTop;
  pre.scrollTop = Math.max(0, top - pre.clientHeight / 2);
}
