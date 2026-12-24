import { LanguageSupport, syntaxHighlighting, syntaxTree } from "@codemirror/language";
import { markdownLanguage } from "@codemirror/lang-markdown";
import { EditorSelection, EditorState, type Extension, Facet, type Line, Prec, type Range, StateEffect, StateField } from "@codemirror/state";
import { Decoration, type DecorationSet, Direction, EditorView, keymap, ViewPlugin, WidgetType } from "@codemirror/view";
import { tagHighlighter, tags } from "@lezer/highlight";

import { listMark, openingHeaderMarkEnd, quoteMarkEnd } from "./leadingMarks";
import { quoteLevel } from "./quoteRules";
import type { SyntaxNode } from "./syntaxNode";

/** The class each piece of Markdown's text takes (`composerEditor.css`). A mark keeps `md-mark` where it shows. */
const highlighter = tagHighlighter([
  { tag: tags.processingInstruction, class: "md-mark" },
  { tag: tags.strong, class: "md-strong" },
  { tag: tags.emphasis, class: "md-em" },
  { tag: tags.strikethrough, class: "md-strike" },
  { tag: [tags.heading1, tags.heading2, tags.heading3, tags.heading4, tags.heading5, tags.heading6], class: "md-heading" },
  { tag: tags.monospace, class: "md-code" },
  { tag: [tags.link, tags.url], class: "md-link" },
]);

/** What a task's box is named, done and not, in the window's language. */
export interface TaskLabels {
  task: string;
  done: string;
}

/** The names a task's box takes (`TaskLabels`), given by the editor. */
export const taskLabels = Facet.define<TaskLabels, TaskLabels>({ combine: (values) => values[0] ?? { task: "", done: "" } });

/** A list item's mark drawn in the marker slot every kind of item shares: a bullet, its number with its dot, or a
 * task's box, ticked or not, named as done or not done (`text`) since it shows no text of its own. */
class MarkerWidget extends WidgetType {
  /** `wide` is how many digits' width the item's list widens its slots by (`extraDigits`). */
  constructor(readonly kind: "bullet" | "number" | "task" | "done", readonly text: string, readonly wide: number) {
    super();
  }

  override eq(other: MarkerWidget): boolean {
    return other.kind === this.kind && other.text === this.text && other.wide === this.wide;
  }

  override toDOM(): HTMLElement {
    const element = document.createElement("span");
    element.className = `md-marker md-marker-${this.kind}`;
    if (this.wide > 0) element.style.setProperty("--md-marker-wide", String(this.wide));
    if (this.kind === "task" || this.kind === "done") {
      const box = document.createElement("span");
      box.className = this.kind === "done" ? "md-task md-task-done" : "md-task";
      box.setAttribute("role", "img");
      box.setAttribute("aria-label", this.text);
      // The tick is drawn, not read: the box's name says it.
      const tick = document.createElement("span");
      tick.setAttribute("aria-hidden", "true");
      tick.textContent = this.kind === "done" ? "✓" : "";
      box.append(tick);
      element.append(box);
    } else {
      element.append(this.text);
    }
    // A character of the line's text, taking no width, for the caret beside the mark to be measured by (`coordsAt`).
    // A hidden measuring character must not be strong: it would be the first strong character of every list line, and
    // the line's `dir="auto"` would take its direction from it rather than from the item's text. A digit is weak.
    const strut = document.createElement("span");
    strut.className = "md-marker-strut";
    strut.setAttribute("aria-hidden", "true");
    strut.textContent = "0";
    element.append(strut);
    return element;
  }

  // The caret beside the mark stands at its edge (the item's text starts at its end), as tall as the line's text: the
  // slot itself is as tall as the line, which an empty item's caret, measured by nothing else, would take.
  override coordsAt(element: HTMLElement, position: number): { left: number; right: number; top: number; bottom: number } | null {
    const strut = element.querySelector(".md-marker-strut")?.firstChild;
    if (!strut) return null;
    const range = document.createRange();
    range.selectNodeContents(strut);
    const text = range.getBoundingClientRect();
    const slot = element.getBoundingClientRect();
    const x = position === 0 ? slot.left : slot.right;
    return { left: x, right: x, top: text.top, bottom: text.bottom };
  }
}

/** An empty, zero-width mark of a position for CodeMirror to measure the caret by. Inline code's tint reaches past its
 * text by its padding, and a caret is measured from the text beside it: one just outside the tint would be drawn in
 * the padding where the text it is measured by is the code's (at the start, or at a line's end), and one just inside
 * at the far side of a hidden backtick. An edge on the right side of each such position gives it its own box. */
class EdgeWidget extends WidgetType {
  override eq(): boolean {
    return true;
  }

  override toDOM(): HTMLElement {
    const element = document.createElement("span");
    element.className = "md-edge";
    // A zero-width space, so the edge measures as tall as the text around it (the code's, inside the tint).
    element.textContent = "​";
    element.setAttribute("aria-hidden", "true");
    return element;
  }

  override coordsAt(element: HTMLElement): { left: number; right: number; top: number; bottom: number } | null {
    const text = element.firstChild;
    if (!text) return null;
    const range = document.createRange();
    range.selectNodeContents(text);
    const rect = range.getBoundingClientRect();
    return { left: rect.left, right: rect.left, top: rect.top, bottom: rect.bottom };
  }
}

const hidden = Decoration.replace({});
const inlineCode = Decoration.mark({ class: "md-inline-code" });
/** Text the highlighter took for a heading's or a quote's, shown as plain text. */
const plain = Decoration.mark({ class: "md-plain" });
/** Before a mark (its start not inclusive) when at its start, after it when at its end. */
const outsideStart = Decoration.widget({ widget: new EdgeWidget(), side: 1 });
const outsideEnd = Decoration.widget({ widget: new EdgeWidget(), side: -1 });
/** Inside the mark, before what starts at the same position (a hidden closing backtick). */
const insideEnd = Decoration.widget({ widget: new EdgeWidget(), side: 1 });
/** A line's decoration: its classes, its direction, from its own text (`auto`), or left to right for code, and how many
 * digits' width the lists around a nested item widen its indent by. */
const lineDecoration = (names: ReadonlySet<string>, code: boolean, indentWide: number) =>
  Decoration.line({ ...(names.size > 0 && { class: [...names].join(" ") }), attributes: { dir: code ? "ltr" : "auto", ...(indentWide > 0 && { style: `--md-indent-wide: ${indentWide}` }) } });

/** How many digits a drawn number, given with its dot, has past the two a marker slot has room for. */
const extraDigits = (number: string) => Math.max(0, number.length - 1 - 2);

/** Whether the editor has focus, as the last focus change told. */
const setFocused = StateEffect.define<boolean>();
const focused = StateField.define<boolean>({
  create: () => false,
  update: (value, transaction) => transaction.effects.reduce((current, effect) => (effect.is(setFocused) ? effect.value : current), value),
});

/** The numbers of the lines the selection touches while the editor has focus: where the marks show. */
function activeLines(state: EditorState): Set<number> {
  const lines = new Set<number>();
  if (!state.field(focused)) return lines;
  for (const range of state.selection.ranges) {
    const last = state.doc.lineAt(range.to).number;
    for (let number = state.doc.lineAt(range.from).number; number <= last; number++) lines.add(number);
  }
  return lines;
}

/** Whether the selection touches `from`–`to` while the editor has focus. */
function touched(state: EditorState, from: number, to: number): boolean {
  return state.field(focused) && state.selection.ranges.some((range) => range.from <= to && range.to >= from);
}

/** The decorations that render the Markdown: every mark hidden, and blocks drawn as they read, except on the lines the
 * selection touches (a fenced code block as a whole), where the marks show to be edited. */
function render(state: EditorState): DecorationSet {
  const { doc } = state;
  const active = activeLines(state);
  const ranges: Range<Decoration>[] = [];
  const lineClasses = new Map<number, Set<string>>();
  // The numbers of a fenced code block's lines, its fences with them.
  const codeLines = new Set<number>();
  // The numbers of the lines of a quote whose `>` was just typed, nothing after it yet, read as typed text: nothing in
  // them is drawn as a block (a heading, a list item's mark). A quote is met before what it holds.
  const plainLines = new Set<number>();
  // How many quotes each quoted line is drawn in, a rule for each (`md-quote-depth-*`, up to three).
  const quoteDepths = new Map<number, number>();
  const classLine = (position: number, name: string) => {
    const line = doc.lineAt(position);
    const names = lineClasses.get(line.from) ?? new Set<string>();
    names.add(name);
    lineClasses.set(line.from, names);
  };
  const isActive = (position: number) => active.has(doc.lineAt(position).number);
  const hide = (from: number, to: number) => {
    if (from < to) ranges.push(hidden.range(from, to));
  };
  // A line of marks only (a fence, a setext underline) taken out with a line break, so no empty line is left: the break
  // on the side of the block it belongs to (`inward`: after an opening fence, before a closing fence or an underline),
  // so the hidden text never ends the line outside the block, where a click there would land in the block.
  const hideLine = (position: number, inward: "after" | "before") => {
    const line = doc.lineAt(position);
    if (inward === "after" && line.to < doc.length) hide(line.from, line.to + 1);
    else if (line.from > 0) hide(line.from - 1, line.to);
    else hide(line.from, line.to);
  };
  // The marks of a quote a block left undrawn is in, on its lines after the first: hidden as on the quote's other lines.
  const hideQuoteMarks = (block: SyntaxNode) => {
    for (let child = block.firstChild; child; child = child.nextSibling) {
      if (child.name !== "QuoteMark") continue;
      const end = quoteMarkEnd(doc, child);
      if (end !== null) hide(child.from, end);
    }
  };
  // A mark and the space after it (`# `, `> `).
  const hideWithSpace = (from: number, to: number) => hide(from, doc.sliceString(to, to + 1) === " " ? to + 1 : to);

  // How many digits' width the slots of the numbered list `list` are widened by, all alike, so that its longest drawn
  // number fits and its items' text still starts at one x; none in a bullet list. Kept by where the list starts, as
  // each of its items asks.
  const listWidths = new Map<number, number>();
  const wideOf = (list: SyntaxNode): number => {
    if (list.name !== "OrderedList") return 0;
    const known = listWidths.get(list.from);
    if (known !== undefined) return known;
    let wide = 0;
    for (const item of list.getChildren("ListItem")) {
      const mark = item.getChild("ListMark");
      // Only a number that is drawn counts: one with no space typed after it yet shows as text, and a task's box is
      // drawn in place of its number.
      const drawn = mark && listMark(doc, mark);
      if (drawn && drawn.task === null) wide = Math.max(wide, extraDigits(doc.sliceString(mark.from, mark.to)));
    }
    listWidths.set(list.from, wide);
    return wide;
  };
  // By the start of a nested item's line, the digits' width the lists around it widen its indent by.
  const indentWides = new Map<number, number>();

  // How many quote marks each line holds, whichever quote each belongs to.
  const quoteMarksOn = new Map<number, number>();
  syntaxTree(state).iterate({
    enter: ({ name, from }) => {
      if (name !== "QuoteMark") return;
      const number = doc.lineAt(from).number;
      quoteMarksOn.set(number, (quoteMarksOn.get(number) ?? 0) + 1);
    },
  });

  syntaxTree(state).iterate({
    enter: (node) => {
      const { name, from, to } = node;
      const heading = /^(ATX|Setext)Heading(\d)$/u.exec(name);
      if (heading) {
        // A bullet just typed under a paragraph's line reads as a heading's underline until its item has text: the line
        // above stays plain text meanwhile, and so does a lone `-` while the caret is at its end (`typingDash`), the
        // `-` read as typed text too.
        if (name.startsWith("Setext")) {
          const underline = doc.lineAt(to);
          if (pendingListMark(state, underline)) {
            if (underline.from - 1 > from) ranges.push(plain.range(from, underline.from - 1));
            hideQuoteMarks(node.node);
            return false;
          }
          if (typingDash(state, underline)) {
            ranges.push(plain.range(from, to));
            hideQuoteMarks(node.node);
            return false;
          }
        }
        if (plainLines.has(doc.lineAt(from).number)) return false;
        // `#`s with no space typed after them yet read as typed, plain text, until that space makes the heading.
        if (name.startsWith("ATX")) {
          const mark = node.node.getChild("HeaderMark");
          if (mark && openingHeaderMarkEnd(doc, mark) === null) {
            ranges.push(plain.range(from, to));
            return false;
          }
        }
        const end = name.startsWith("Setext") ? doc.lineAt(to).from - 1 : to;
        for (let position = from; position <= Math.max(from, end); position = doc.lineAt(position).to + 1) classLine(position, `md-h${heading[2]}`);
        return;
      }
      switch (name) {
        case "FencedCode": {
          const open = touched(state, from, to);
          const first = doc.lineAt(from);
          const last = doc.lineAt(to);
          const fence = node.node.lastChild;
          const closed = last.number > first.number && fence?.name === "CodeMark" && doc.lineAt(fence.from).number === last.number;
          for (let number = first.number; number <= last.number; number++) codeLines.add(number);
          const shown = (number: number) => open || (number !== first.number && !(closed && number === last.number));
          const lines = [];
          for (let number = first.number; number <= last.number; number++) if (shown(number)) lines.push(doc.line(number));
          lines.forEach((line, index) => {
            // The first line shown starts where the hidden opening fence does, which is where its line's classes go.
            const start = index === 0 && !open ? first.from : line.from;
            classLine(start, "md-codeblock");
            if (index === 0) classLine(start, "md-codeblock-first");
            if (index === lines.length - 1) classLine(start, "md-codeblock-last");
          });
          if (!open && lines.length === 0) hide(first.from, last.to);
          else if (!open) {
            hideLine(first.from, "after");
            if (closed) hideLine(last.from, "before");
          }
          // Its inside is code, not Markdown, but for the marks of a quote it is in.
          hideQuoteMarks(node.node);
          return false;
        }
        case "Blockquote": {
          // A line whose `>` was just typed, nothing after it yet, reads as typed, plain text, until a space or text
          // makes it the quote's; so do the lines after it. A line without as many `>` as the quote is deep, which
          // Markdown takes into the quote lazily, is not drawn in it either: the daemon sets such a line apart from
          // the quote as it writes the message, so it shows as the agent reads it. Each line goes by this quote's own
          // mark on it, wherever the line starts (in a list item, inside another quote): the mark sits in the
          // paragraph the line continues, not always in the quote itself, and a quote inside holds marks of its own.
          // A line of a quote read as typed text stays so.
          const marks = new Map<number, SyntaxNode>();
          const collect = (parent: SyntaxNode) => {
            for (let child = parent.firstChild; child; child = child.nextSibling) {
              if (child.name === "QuoteMark") marks.set(doc.lineAt(child.from).number, child);
              else if (child.name !== "Blockquote") collect(child);
            }
          };
          collect(node.node);
          let depth = 0;
          for (let quote: SyntaxNode | null = node.node; quote; quote = quote.parent) if (quote.name === "Blockquote") depth++;
          for (let position = from, pending = false; position <= to; position = doc.lineAt(position).to + 1) {
            const line = doc.lineAt(position);
            const mark = marks.get(line.number);
            if (mark) pending = quoteMarkEnd(doc, mark) === null;
            const level = quoteLevel((quoteMarksOn.get(line.number) ?? 0) >= depth, pending || plainLines.has(line.number));
            if (level === "outside") continue;
            if (level === "plain") {
              plainLines.add(line.number);
              if (Math.min(line.to, to) > position) ranges.push(plain.range(position, Math.min(line.to, to)));
            } else {
              classLine(position, "md-blockquote");
              quoteDepths.set(line.number, (quoteDepths.get(line.number) ?? 0) + 1);
            }
          }
          return;
        }
        // A quote's mark, with the space after it, once a space or text follows it, and a heading's opening `#`s with
        // the space after them, once that space is typed, are hidden on the caret's line too, as a list item's mark is
        // drawn (`keepOutOfLeadingMarks` keeps the caret off them); before that, the mark shows as typed.
        case "QuoteMark": {
          const end = quoteMarkEnd(doc, node.node);
          if (end !== null) hide(from, end);
          return;
        }
        case "HeaderMark": {
          const end = openingHeaderMarkEnd(doc, node.node);
          if (end !== null) hide(from, end);
          else if (isActive(from)) return;
          else if (node.node.parent?.name.startsWith("Setext")) hideLine(from, "before");
          else hideWithSpace(from, to);
          return;
        }
        // An inline element's marks show only while the selection is in it or at its edge, as Typora shows them: the
        // rest of the caret's line reads rendered.
        case "EmphasisMark":
        case "StrikethroughMark":
        case "CodeMark": {
          const element = node.node.parent;
          if (!element || !touched(state, element.from, element.to)) hide(from, to);
          return;
        }
        case "InlineCode":
          // The tint, with an edge at each side of it outside and inside its closing mark, so a caret just outside is
          // drawn outside the tint and one just inside within it, wherever the code is on the line.
          ranges.push(inlineCode.range(from, to), outsideStart.range(from), outsideEnd.range(to));
          if (to - from > 1) ranges.push(insideEnd.range(to - 1));
          return;
        case "ListMark": {
          // The mark, a task's box with it, and the space typed after them, drawn as the marker slot the item's text
          // starts after, from the moment that space is typed and on the caret's line too, so an item's text stays
          // where it is as the caret comes and goes (`keepOutOfLeadingMarks` keeps the caret off it).
          const mark = listMark(doc, node.node);
          if (!mark || plainLines.has(doc.lineAt(from).number)) return;
          const item = node.node.parent;
          const kind = mark.task ?? (item?.parent?.name === "BulletList" ? "bullet" : "number");
          const marker = new MarkerWidget(kind, kind === "bullet" ? "•" : kind === "number" ? doc.sliceString(from, to) : state.facet(taskLabels)[kind], item?.parent ? wideOf(item.parent) : 0);
          ranges.push(Decoration.replace({ widget: marker }).range(from, mark.end));
          // A nested item's indentation, as typed, drawn as a step of its own per level.
          let depth = -1;
          let around = 0;
          for (let parent = item?.parent ?? null; parent; parent = parent.parent) {
            if (parent.name !== "BulletList" && parent.name !== "OrderedList") continue;
            depth++;
            if (depth > 0) around += wideOf(parent);
          }
          const line = doc.lineAt(from);
          if (depth > 0 && /^[ \t]+$/u.test(doc.sliceString(line.from, from))) {
            hide(line.from, from);
            classLine(from, `md-indent-${Math.min(depth, 4)}`);
            indentWides.set(line.from, around);
          }
          return;
        }
        case "HorizontalRule":
          classLine(from, "md-hr");
          if (!isActive(from)) hide(from, to);
          return;
        case "Escape":
          if (!touched(state, from, to)) hide(from, from + 1);
          return;
        case "Link":
        case "Autolink": {
          if (touched(state, from, to)) return;
          const marks = node.node.getChildren("LinkMark");
          const [opening, closing] = [marks[0], marks[1]];
          if (opening) hide(opening.from, opening.to);
          // A link's target and title, after its text, read only where its marks show.
          if (closing) hide(closing.from, to);
          return;
        }
        default:
          return;
      }
    },
  });

  // A list item's mark just typed with its space, where the item, empty, is not yet a list (after a paragraph's line):
  // drawn as an item's at once, as Typora does.
  for (const number of active) {
    const pending = pendingListMark(state, doc.line(number));
    if (pending) ranges.push(Decoration.replace({ widget: new MarkerWidget(pending.kind, pending.kind === "bullet" ? "•" : pending.text, pending.kind === "number" ? extraDigits(pending.text) : 0) }).range(pending.from, pending.to));
  }
  for (const [number, depth] of quoteDepths) if (depth > 1) classLine(doc.line(number).from, `md-quote-depth-${Math.min(depth, 3)}`);
  // Every line, so each takes its direction from its own text, as a paragraph of the rendered Markdown does.
  for (let number = 1; number <= doc.lines; number++) {
    const { from } = doc.line(number);
    ranges.push(lineDecoration(lineClasses.get(from) ?? new Set(), codeLines.has(number), indentWides.get(from) ?? 0).range(from));
  }
  return Decoration.set(ranges, true);
}

/** A line of a list item's mark and its space only. */
const EMPTY_ITEM = /^([ \t]*)([-+*]|\d{1,9}[.)]) $/u;

/** Where `line`'s text starts after the marks of the quotes it is in, with the space after each: the line's start
 * outside a quote. */
function afterQuoteMarks(state: EditorState, line: Line): number {
  const tree = syntaxTree(state);
  let at = line.from;
  for (;;) {
    const mark = tree.resolveInner(at + /^[ \t]*/u.exec(state.doc.sliceString(at, line.to))![0].length, 1);
    if (mark.name !== "QuoteMark") return at;
    at = quoteMarkEnd(state.doc, mark) ?? mark.to;
  }
}

/** A list item's mark and space with nothing after them on a line the caret is on, inside a quote too, where Markdown
 * does not take it for a list yet: an empty item cannot interrupt a paragraph, so it reads as the paragraph's text or,
 * a `-`, as a heading's underline, until the item has text. */
function pendingListMark(state: EditorState, line: Line): { from: number; to: number; kind: "bullet" | "number"; text: string } | null {
  const start = afterQuoteMarks(state, line);
  const typed = EMPTY_ITEM.exec(state.doc.sliceString(start, line.to));
  if (!typed || !state.field(focused) || !state.selection.ranges.some((range) => range.empty && state.doc.lineAt(range.head).number === line.number)) return null;
  const from = start + typed[1]!.length;
  if (syntaxTree(state).resolveInner(from, 1).name === "ListMark") return null;
  return { from, to: line.to, kind: /\d/u.test(typed[2]!) ? "number" : "bullet", text: typed[2]! };
}

/** A lone `-` just typed on a line the caret is at the end of, inside a quote too: the start of a bullet more often
 * than a heading's underline, which a longer run of `-`s or `=`s still makes. */
function typingDash(state: EditorState, line: Line): boolean {
  return /^[ \t]*-$/u.test(state.doc.sliceString(afterQuoteMarks(state, line), line.to)) && state.field(focused) && state.selection.ranges.some((range) => range.empty && range.head === line.to);
}

/** The part of `position`'s line its leading marks take where they are drawn or hidden, from the line's start (its
 * indentation, a nested list item's drawn as the level's indent) to where the line's own text starts: a quote's marks,
 * a list item's mark, a heading's opening `#`s, one inside another, each once it counts as typed (`leadingMarks`). */
function leadingMarkSpan(state: EditorState, position: number): { from: number; to: number } | null {
  const { doc } = state;
  const line = doc.lineAt(position);
  const tree = syntaxTree(state);
  let at = line.from;
  let end: number | null = null;
  for (;;) {
    at += /^[ \t]*/u.exec(doc.sliceString(at, line.to))![0].length;
    const node = tree.resolveInner(at, 1);
    if (node.from !== at) break;
    const next = node.name === "QuoteMark" ? quoteMarkEnd(doc, node) : node.name === "ListMark" ? (listMark(doc, node)?.end ?? null) : node.name === "HeaderMark" ? openingHeaderMarkEnd(doc, node) : null;
    if (next === null) break;
    at = end = next;
  }
  // A list item's mark drawn before Markdown takes it for one, after a quote's marks too, takes the rest of its line.
  if (pendingListMark(state, line)) return { from: line.from, to: line.to };
  return end === null ? null : { from: line.from, to: end };
}

/** A caret never rests in a line's drawn or hidden leading marks, which show no text to be in: wherever it is put there
 * (a click on a list mark, Home, a line up or down), it goes to the line's own text. */
const keepOutOfLeadingMarks = EditorState.transactionFilter.of((transaction) => {
  if (!transaction.selection) return transaction;
  const { state } = transaction;
  let moved = false;
  const ranges = state.selection.ranges.map((range) => {
    if (!range.empty) return range;
    const span = leadingMarkSpan(state, range.head);
    if (!span || range.head >= span.to) return range;
    moved = true;
    return EditorSelection.cursor(span.to);
  });
  return moved ? [transaction, { selection: EditorSelection.create(ranges, state.selection.mainIndex), sequential: true }] : transaction;
});

/** The arrow toward a line's start (Left in a left-to-right line, Right in a right-to-left one) from the start of a
 * line's own text goes past its leading marks to the end of the line before, as it would past the start of any line
 * (`keepOutOfLeadingMarks` would put a caret moved into the marks back where it was). */
const backPastLeadingMarks = (direction: Direction) => (view: EditorView): boolean => {
  const { state } = view;
  const range = state.selection.main;
  if (view.composing || state.selection.ranges.length > 1 || !range.empty || view.textDirectionAt(range.head) !== direction) return false;
  const span = leadingMarkSpan(state, range.head);
  if (!span || range.head !== span.to || span.from === 0) return false;
  view.dispatch({ selection: EditorSelection.cursor(span.from - 1), scrollIntoView: true, userEvent: "select" });
  return true;
};

/** Whether an input method is composing in the editor, as the composition's start and end told. */
const setComposing = StateEffect.define<boolean>();
const composing = StateField.define<boolean>({
  create: () => false,
  update: (value, transaction) => transaction.effects.reduce((current, effect) => (effect.is(setComposing) ? effect.value : current), value),
});

/** Tells the composition's start at once, and its end once the editor has taken the composed text, so the rendering
 * holds still around a composition: marks appearing or hiding under it would move the text being composed. The end
 * waiting to be told is dropped with the editor. */
const trackComposition = ViewPlugin.fromClass(
  class {
    private ending: ReturnType<typeof setTimeout> | undefined;
    constructor(readonly view: EditorView) {}

    start(): void {
      clearTimeout(this.ending);
      if (!this.view.state.field(composing)) this.view.dispatch({ effects: setComposing.of(true) });
    }

    end(): void {
      clearTimeout(this.ending);
      this.ending = setTimeout(() => {
        this.ending = undefined;
        if (this.view.state.field(composing) && !this.view.composing) this.view.dispatch({ effects: setComposing.of(false) });
      });
    }

    destroy(): void {
      clearTimeout(this.ending);
    }
  },
  {
    eventHandlers: {
      compositionstart() {
        this.start();
        return false;
      },
      compositionend() {
        this.end();
        return false;
      },
    },
  },
);

const rendered = StateField.define<DecorationSet>({
  create: render,
  update: (decorations, transaction) => {
    // Held as it is while an input method composes, only following the text's edits.
    if (transaction.state.field(composing)) return decorations.map(transaction.changes);
    const changed =
      transaction.docChanged ||
      transaction.selection !== undefined ||
      transaction.effects.some((effect) => effect.is(setFocused) || effect.is(setComposing)) ||
      transaction.state.facet(taskLabels) !== transaction.startState.facet(taskLabels) ||
      syntaxTree(transaction.state) !== syntaxTree(transaction.startState);
    return changed ? render(transaction.state) : decorations;
  },
  provide: (field) => EditorView.decorations.from(field),
});

/**
 * Markdown rendered as it is typed, as a reader sees it: headings larger, bold, italic and struck text, inline and
 * fenced code on a code background, list marks in one marker slot (bullets, numbers, task boxes), nested items indented
 * by level, quotes behind a rule, links by their text. Its marks are hidden, and show to be edited, as Typora shows
 * them, while the editor has focus: an inline element's (`**`, `_`, `~~`, backticks, a link's brackets and target, an
 * escape's backslash) while the selection is in it or at its edge, the rest of the line reading rendered; a block's
 * (a heading's underline or closing `#`s, a rule) on the lines the selection touches, a fenced code block's fences
 * while it is in the block. A line's leading marks (a list item's mark, drawn in a marker slot, a heading's opening
 * `#`s, a quote's `>`) are drawn or hidden always, from the moment the space after them is typed (or, after a `>`, its
 * text), the caret kept off them.
 * While an input method composes, the rendering holds still. Only how the text looks changes: the text, what is copied
 * and the message sent are the source.
 */
export function liveMarkdown(): Extension {
  return [
    new LanguageSupport(markdownLanguage),
    syntaxHighlighting(highlighter),
    focused,
    EditorView.focusChangeEffect.of((_state, focusing) => setFocused.of(focusing)),
    composing,
    trackComposition,
    rendered,
    keepOutOfLeadingMarks,
    Prec.high(keymap.of([{ key: "ArrowLeft", run: backPastLeadingMarks(Direction.LTR) }, { key: "ArrowRight", run: backPastLeadingMarks(Direction.RTL) }])),
  ];
}
