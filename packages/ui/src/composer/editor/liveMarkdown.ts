import { LanguageSupport, syntaxHighlighting, syntaxTree } from "@codemirror/language";
import { markdownLanguage } from "@codemirror/lang-markdown";
import { EditorSelection, EditorState, type Extension, Facet, type Line, Prec, type Range, StateEffect, StateField, type Text } from "@codemirror/state";
import { Decoration, type DecorationSet, Direction, EditorView, keymap, ViewPlugin, WidgetType } from "@codemirror/view";
import { tagHighlighter, tags } from "@lezer/highlight";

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
  { tag: tags.quote, class: "md-quote" },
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
  constructor(readonly kind: "bullet" | "number" | "task" | "done", readonly text: string) {
    super();
  }

  override eq(other: MarkerWidget): boolean {
    return other.kind === this.kind && other.text === this.text;
  }

  override toDOM(): HTMLElement {
    const element = document.createElement("span");
    element.className = `md-marker md-marker-${this.kind}`;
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
/** Text the highlighter took for a heading's, shown as plain text. */
const plain = Decoration.mark({ class: "md-plain" });
/** Before a mark (its start not inclusive) when at its start, after it when at its end. */
const outsideStart = Decoration.widget({ widget: new EdgeWidget(), side: 1 });
const outsideEnd = Decoration.widget({ widget: new EdgeWidget(), side: -1 });
/** Inside the mark, before what starts at the same position (a hidden closing backtick). */
const insideEnd = Decoration.widget({ widget: new EdgeWidget(), side: 1 });
/** A line's decoration: its classes, and its direction, from its own text (`auto`), or left to right for code. */
const lineDecoration = (names: ReadonlySet<string>, code: boolean) =>
  Decoration.line({ ...(names.size > 0 && { class: [...names].join(" ") }), attributes: { dir: code ? "ltr" : "auto" } });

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
  // A mark and the space after it (`# `, `> `).
  const hideWithSpace = (from: number, to: number) => hide(from, doc.sliceString(to, to + 1) === " " ? to + 1 : to);

  syntaxTree(state).iterate({
    enter: (node) => {
      const { name, from, to } = node;
      const heading = /^(ATX|Setext)Heading(\d)$/u.exec(name);
      if (heading) {
        // A bullet just typed under a paragraph's line reads as a heading's underline until its item has text: the line
        // above stays plain text meanwhile.
        if (name.startsWith("Setext") && pendingListMark(state, doc.lineAt(to))) {
          const underline = doc.lineAt(to);
          if (underline.from - 1 > from) ranges.push(plain.range(from, underline.from - 1));
          return false;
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
          const closed = last.number > first.number && /^\s*(`{3,}|~{3,})\s*$/u.test(last.text);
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
          // Its inside is code, not Markdown.
          return false;
        }
        case "Blockquote":
          for (let position = from; position <= to; position = doc.lineAt(position).to + 1) classLine(position, "md-blockquote");
          return;
        case "QuoteMark":
          if (!isActive(from)) hideWithSpace(from, to);
          return;
        case "HeaderMark":
          if (isActive(from)) return;
          if (node.node.parent?.name.startsWith("Setext")) hideLine(from, "before");
          else hideWithSpace(from, to);
          return;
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
          // starts after, from the moment that space is typed and on the caret's line too, so an item's text stays where
          // it is as the caret comes and goes (`keepOutOfListMarks` keeps the caret off it).
          const mark = listMark(doc, node.node);
          if (!mark) return;
          const item = node.node.parent;
          const kind = mark.task ?? (item?.parent?.name === "BulletList" ? "bullet" : "number");
          const marker = new MarkerWidget(kind, kind === "bullet" ? "•" : kind === "number" ? doc.sliceString(from, to) : state.facet(taskLabels)[kind]);
          ranges.push(Decoration.replace({ widget: marker }).range(from, mark.end));
          // A nested item's indentation, as typed, drawn as a step of its own per level.
          let depth = -1;
          for (let parent = item?.parent ?? null; parent; parent = parent.parent) if (parent.name === "BulletList" || parent.name === "OrderedList") depth++;
          const line = doc.lineAt(from);
          if (depth > 0 && /^[ \t]+$/u.test(doc.sliceString(line.from, from))) {
            hide(line.from, from);
            classLine(from, `md-indent-${Math.min(depth, 4)}`);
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
    if (pending) ranges.push(Decoration.replace({ widget: new MarkerWidget(pending.kind, pending.kind === "bullet" ? "•" : pending.text) }).range(pending.from, pending.to));
  }
  // Every line, so each takes its direction from its own text, as a paragraph of the rendered Markdown does.
  for (let number = 1; number <= doc.lines; number++) {
    const { from } = doc.line(number);
    ranges.push(lineDecoration(lineClasses.get(from) ?? new Set(), codeLines.has(number)).range(from));
  }
  return Decoration.set(ranges, true);
}

/** A list item's mark as it is drawn, once the space after it is typed (as Typora draws it): to the end of that space,
 * a task's box (`[ ]` or `[x]`, once the space after it is typed too) with it. Null while no space follows the mark. */
function listMark(doc: Text, mark: SyntaxNode): { end: number; task: "task" | "done" | null } | null {
  const spaced = (position: number) => doc.sliceString(position, position + 1) === " ";
  if (!spaced(mark.to)) return null;
  const taskMarker = mark.parent?.getChild("Task")?.getChild("TaskMarker");
  if (taskMarker && spaced(taskMarker.to)) return { end: taskMarker.to + 1, task: /x/iu.test(doc.sliceString(taskMarker.from, taskMarker.to)) ? "done" : "task" };
  return { end: mark.to + 1, task: null };
}

/** A line of a list item's mark and its space only. */
const EMPTY_ITEM = /^([ \t]*)([-+*]|\d{1,9}[.)]) $/u;

/** A list item's mark and space with nothing after them on a line the caret is on, where Markdown does not take it for a
 * list yet: an empty item cannot interrupt a paragraph, so it reads as the paragraph's text or, a `-`, as a heading's
 * underline, until the item has text. */
function pendingListMark(state: EditorState, line: Line): { from: number; to: number; kind: "bullet" | "number"; text: string } | null {
  const typed = EMPTY_ITEM.exec(line.text);
  if (!typed || !state.field(focused) || !state.selection.ranges.some((range) => range.empty && state.doc.lineAt(range.head).number === line.number)) return null;
  const from = line.from + typed[1]!.length;
  if (syntaxTree(state).resolveInner(from, 1).name === "ListMark") return null;
  return { from, to: line.to, kind: /\d/u.test(typed[2]!) ? "number" : "bullet", text: typed[2]! };
}

/** The part of `position`'s line a list item's drawn mark takes, from the line's start (its indentation, drawn as the
 * level's indent) to the mark's end, where the mark starts the line. */
function listMarkSpan(state: EditorState, position: number): { from: number; to: number } | null {
  const line = state.doc.lineAt(position);
  const start = line.from + /^[ \t]*/u.exec(line.text)![0].length;
  const node = syntaxTree(state).resolveInner(start, 1);
  const mark = node.name === "ListMark" && node.from === start ? listMark(state.doc, node) : null;
  if (mark) return { from: line.from, to: mark.end };
  return pendingListMark(state, line) ? { from: line.from, to: line.to } : null;
}

/** A caret never rests in a list item's drawn mark, which shows no text to be in: wherever it is put there (a click on
 * the mark, Home, a line up or down), it goes to the item's text. */
const keepOutOfListMarks = EditorState.transactionFilter.of((transaction) => {
  if (!transaction.selection) return transaction;
  const { state } = transaction;
  let moved = false;
  const ranges = state.selection.ranges.map((range) => {
    if (!range.empty) return range;
    const span = listMarkSpan(state, range.head);
    if (!span || range.head >= span.to) return range;
    moved = true;
    return EditorSelection.cursor(span.to);
  });
  return moved ? [transaction, { selection: EditorSelection.create(ranges, state.selection.mainIndex), sequential: true }] : transaction;
});

/** The arrow toward a line's start (Left in a left-to-right line, Right in a right-to-left one) from a list item's text
 * start goes past its mark to the end of the line before, as it would past the start of any line
 * (`keepOutOfListMarks` would put a caret moved into the mark back where it was). */
const backPastListMark = (direction: Direction) => (view: EditorView): boolean => {
  const { state } = view;
  const range = state.selection.main;
  if (view.composing || state.selection.ranges.length > 1 || !range.empty || view.textDirectionAt(range.head) !== direction) return false;
  const span = listMarkSpan(state, range.head);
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
 * (`#`, a heading's underline, `>`, a rule) on the lines the selection touches, a fenced code block's fences while it is
 * in the block. A list item's mark is drawn always, from the moment the space after it is typed, the caret kept off it.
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
    keepOutOfListMarks,
    Prec.high(keymap.of([{ key: "ArrowLeft", run: backPastListMark(Direction.LTR) }, { key: "ArrowRight", run: backPastListMark(Direction.RTL) }])),
  ];
}
