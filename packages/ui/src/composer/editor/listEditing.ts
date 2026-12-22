import { insertNewline } from "@codemirror/commands";
import { deleteMarkupBackward, insertNewlineContinueMarkupCommand } from "@codemirror/lang-markdown";
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { type ChangeSpec, type EditorState, findClusterBreak, type Line } from "@codemirror/state";
import type { Command } from "@codemirror/view";

import { openingHeaderMarkEnd, quoteMarkEnd } from "./leadingMarks";
import { quoteLevel, quotePrefixPattern } from "./quoteRules";
import type { SyntaxNode } from "./syntaxNode";

/** A new line that continues the Markdown list item or quote it breaks (the next bullet, number, task box or quote
 * mark, the items after it renumbered), but for a line read into a quote lazily, which keeps only its own marks
 * (`breakLazyQuoteLine`), or that ends one whose item is empty by taking its mark away; elsewhere a plain
 * new line, as in a text area: no indentation. An empty item in a tight list ends the list rather than loosening it. */
const continueMarkup = insertNewlineContinueMarkupCommand({ nonTightLists: false });
export const newLine: Command = (view) => breakLazyQuoteLine(view) || continueMarkup(view) || insertNewline(view);

/** A new line from a line Markdown reads into a quote lazily, with fewer `>` than the quote is deep: drawn outside that
 * quote (`liveMarkdown`), so the new line stays outside it too, keeping only the marks the line has, where continuing
 * the quote would bring a mark back the line never showed. Only for an empty caret after the line's marks; elsewhere
 * nothing. A code line in a quote is never lazy: it carries every `>` of its quote. */
const breakLazyQuoteLine: Command = (view) => {
  const { state } = view;
  if (state.selection.ranges.length !== 1) return false;
  const range = state.selection.main;
  if (!range.empty) return false;
  const line = state.doc.lineAt(range.head);
  if (range.head < line.from + quotePrefix(line)) return false;
  const tree = treeOf(state);
  let depth = 0;
  for (let node: SyntaxNode | null = tree.resolveInner(range.head, range.head === line.from ? 1 : -1); node; node = node.parent) {
    if (node.name === "Blockquote") depth++;
  }
  const marks = lineMarks(tree, line).filter((mark) => mark.name === "QuoteMark").length;
  if (quoteLevel(marks >= depth, false) !== "outside") return false;
  const prefix = line.text.slice(0, quotePrefix(line));
  view.dispatch(state.update(state.replaceSelection(`\n${prefix}`), { scrollIntoView: true, userEvent: "input" }));
  return true;
};

/** A list item's or quote's marks with nothing after them, as a new line continues them: the indentation before them,
 * the marks, and the space after. */
const EMPTY_MARKUP = /^(\s*)(?:(?:[-+*]|\d{1,9}[.)])\s+(?:\[[ xX]\]\s+)?|>\s?)+$/u;

/** Backspace right after a line's marks, which the editor hides once typed (`liveMarkdown`), so that it takes away what
 * the line visibly loses:
 * - after the marks of an empty list item or quote, all of them, the line left at the item's own indentation (the list
 *   or quote ends there); after an empty quote's inside another quote or a list item, only its own, so each press
 *   takes one level away;
 * - after the only character of a quote's text that follows its mark with no space, a space in its place: the quote
 *   stays, empty, as when its mark has its space (a mark with nothing after it would read as typed), for the next
 *   press to take away;
 * - after a heading's opening `#`s and their space, them, the line left a paragraph;
 * - after the marks of a quote's line other than its first, them and the line break, joining the line to the one
 *   above as at any line's start (the marks alone would leave the line in the quote, read into it lazily, unchanged on
 *   screen); after a blank line of the quote, that line instead, and on a fenced block's first line, nothing;
 * - elsewhere, one level of marks, by CodeMirror's Markdown (`deleteMarkupBackward`), or nothing here. */
export const deleteMarkup: Command = (view) => {
  const { state } = view;
  const range = state.selection.main;
  if (state.selection.ranges.length !== 1 || !range.empty) return deleteMarkupBackward(view);
  const line = state.doc.lineAt(range.head);
  const remove = (from: number) => {
    view.dispatch({ changes: { from, to: range.head }, userEvent: "delete.backward", scrollIntoView: true });
    return true;
  };
  const tree = syntaxTree(state);
  const empty = range.head === line.to ? EMPTY_MARKUP.exec(line.text) : null;
  if (empty) {
    // None where the line is code, whose text after its quote's marks only looks like marks.
    let code = false;
    for (let node: SyntaxNode | null = tree.resolveInner(line.to, -1); node; node = node.parent) {
      code ||= node.name === "FencedCode" || node.name === "CodeBlock";
    }
    const marks = code ? [] : lineMarks(tree, line);
    const last = marks.at(-1);
    // An empty quote inside another quote or a list item loses only its own mark, one level a press; a space stays
    // after the mark before it, so that quote stays an empty one rather than a mark read as typed.
    if (last?.name === "QuoteMark" && marks.length > 1) {
      const spaced = /\s/u.test(state.doc.sliceString(last.from - 1, last.from));
      view.dispatch({ changes: { from: last.from, to: range.head, insert: spaced ? "" : " " }, userEvent: "delete.backward", scrollIntoView: true });
      return true;
    }
    if (last) return remove(line.from + empty[1].length);
  }
  const lastMark = lineMarks(tree, line).at(-1);
  const markEnd = lastMark ? lastMark.to - line.from : 0;
  if (lastMark?.name === "QuoteMark" && range.head === line.to && markEnd < line.length && findClusterBreak(line.text, markEnd) === line.length && /\S/u.test(line.text.slice(markEnd))) {
    view.dispatch({ changes: { from: lastMark.to, to: range.head, insert: " " }, userEvent: "delete.backward", scrollIntoView: true });
    return true;
  }
  if (range.head > line.from) {
    const mark = tree.resolveInner(range.head - 1, -1);
    if (mark.name === "HeaderMark" && openingHeaderMarkEnd(state.doc, mark) === range.head) return remove(mark.from);
  }
  if (lastMark?.name === "QuoteMark" && range.head === (quoteMarkEnd(state.doc, lastMark) ?? lastMark.to) && line.from > 0) {
    let quote: SyntaxNode | null = tree.resolveInner(range.head, 1);
    let code: SyntaxNode | null = null;
    while (quote && quote.name !== "Blockquote") {
      if (quote.name === "FencedCode") code = quote;
      quote = quote.parent;
    }
    if (quote && quote.from < line.from) {
      const above = state.doc.lineAt(line.from - 1);
      // A fenced block's first line is not joined into the fence above it, which would make it the fence's info
      // string: the caret goes to the fence's end, as an arrow would take it.
      if (code && state.doc.lineAt(code.from).number === above.number) {
        view.dispatch({ selection: { anchor: above.to }, userEvent: "select", scrollIntoView: true });
        return true;
      }
      // After a blank line of the quote, outside code, that line goes, the line keeping its marks, so the text moves
      // up into it.
      if (!code && /^[ \t>]*$/u.test(above.text)) {
        view.dispatch({ changes: { from: above.from, to: line.from }, userEvent: "delete.backward", scrollIntoView: true });
        return true;
      }
      return remove(line.from - 1);
    }
  }
  return deleteMarkupBackward(view);
};

/** A line's quote and list item marks, in order, as the syntax tree reads them: not the text of code that looks like
 * them. */
function lineMarks(tree: ReturnType<typeof syntaxTree>, line: Line): SyntaxNode[] {
  const marks: SyntaxNode[] = [];
  tree.iterate({
    from: line.from,
    to: line.to,
    enter: (node) => {
      if ((node.name === "QuoteMark" || node.name === "ListMark") && node.from >= line.from) marks.push(node.node);
    },
  });
  return marks;
}

/** The whole syntax tree of a draft, which is short: parsed to its end, so the items far from the caret are seen. */
function treeOf(state: EditorState) {
  return ensureSyntaxTree(state, state.doc.length, 200) ?? syntaxTree(state);
}

/** A quote's marks at a line's start (`> `, nested), after which the line's own indentation starts. */
function quotePrefix(line: Line): number {
  return quotePrefixPattern.exec(line.text)![0].length;
}

/** The list items the selection touches, outermost only: an item inside another that is touched moves with it. */
function touchedItems(state: EditorState): SyntaxNode[] {
  const tree = treeOf(state);
  const items: SyntaxNode[] = [];
  for (const range of state.selection.ranges) {
    const last = state.doc.lineAt(range.to).number;
    for (let number = state.doc.lineAt(range.from).number; number <= last; number++) {
      const line = state.doc.line(number);
      const start = line.from + /^[ \t>]*/u.exec(line.text)![0].length;
      for (let node: SyntaxNode | null = tree.resolveInner(start, 1); node; node = node.parent) {
        if (node.name !== "ListItem") continue;
        if (!items.some((item) => item.from === node!.from)) items.push(node);
        break;
      }
    }
  }
  const nested = (item: SyntaxNode) => items.some((other) => other !== item && other.from <= item.from && other.to >= item.to);
  return items.filter((item) => !nested(item)).sort((a, b) => a.from - b.from);
}

/** The column an item's mark starts at on its line. */
function markColumn(state: EditorState, item: SyntaxNode): number {
  return item.from - state.doc.lineAt(item.from).from;
}

/** The column an item's text starts at: after its mark and the spaces after it (one where there are more than four, the
 * rest being the text's own indentation, as CommonMark reads it). */
function contentColumn(state: EditorState, item: SyntaxNode): number {
  const mark = item.getChild("ListMark")!;
  const line = state.doc.lineAt(item.from);
  const spaces = /^ */u.exec(state.doc.sliceString(mark.to, line.to))![0].length;
  return mark.to - line.from + (spaces >= 1 && spaces <= 4 ? spaces : 1);
}

/** Changes moving each line of `item` by `delta` columns, at its indentation (after a quote's marks): spaces put in, or
 * taken out as far as the line has them. Blank lines are left alone. */
function shift(state: EditorState, item: SyntaxNode, delta: number): ChangeSpec[] {
  const changes: ChangeSpec[] = [];
  const last = state.doc.lineAt(item.to).number;
  for (let number = state.doc.lineAt(item.from).number; number <= last; number++) {
    const line = state.doc.line(number);
    if (!line.text.trim()) continue;
    const at = line.from + quotePrefix(line);
    if (delta > 0) changes.push({ from: at, insert: " ".repeat(delta) });
    else {
      const spaces = /^ */u.exec(state.doc.sliceString(at, line.to))![0].length;
      if (spaces > 0) changes.push({ from: at, to: at + Math.min(spaces, -delta) });
    }
  }
  return changes;
}

/** Changes numbering each ordered list in order: a list at the top from its first item's number (a list may start
 * anywhere), a nested one from 1. */
function renumber(state: EditorState): ChangeSpec[] {
  const changes: ChangeSpec[] = [];
  treeOf(state).iterate({
    enter: (node) => {
      if (node.name !== "OrderedList") return;
      let nested = false;
      for (let parent = node.node.parent; parent; parent = parent.parent) if (parent.name === "ListItem") nested = true;
      let next: number | null = null;
      for (let item = node.node.firstChild; item; item = item.nextSibling) {
        const mark = item.name === "ListItem" ? item.getChild("ListMark") : null;
        if (!mark) continue;
        const text = state.doc.sliceString(mark.from, mark.to);
        const typed = /^(\d+)([.)])$/u.exec(text);
        if (!typed) continue;
        if (next === null) next = nested ? 1 : Number(typed[1]);
        if (Number(typed[1]) !== next) changes.push({ from: mark.from, to: mark.to, insert: `${next}${typed[2]}` });
        next++;
      }
    },
  });
  return changes;
}

/** Applies the moves `plan` gives the touched items, then renumbers the ordered lists, as one edit (one undo step).
 * True where the selection is in a list item, whether or not any item could move, so Tab there stays in the text. */
function moveItems(plan: (state: EditorState, items: SyntaxNode[]) => ChangeSpec[], userEvent: string): Command {
  return (view) => {
    const { state } = view;
    const items = touchedItems(state);
    if (items.length === 0) return false;
    const moves = plan(state, items);
    if (moves.length === 0) return true;
    const moved = state.update({ changes: moves });
    const numbering = renumber(moved.state);
    const changes = numbering.length > 0 ? moved.changes.compose(moved.state.changes(numbering)) : moved.changes;
    view.dispatch({ changes, selection: state.selection.map(changes, 1), userEvent, scrollIntoView: true });
    return true;
  };
}

/** Tab in a list item: the item, and every other the selection touches, one level in, as a child of the item before
 * it, its mark under that item's text; its own lines and children move with it. An item with no item before it at its
 * level stays where it is. */
export const indentListItems: Command = moveItems((state, items) => {
  const changes: ChangeSpec[] = [];
  for (const item of items) {
    // The item before it that stays, so that several touched in a row become children of the same one; in a quote the
    // list holds the quote's marks of its lines between its items.
    let before = item.prevSibling;
    while (before && (before.name === "QuoteMark" || (before.name === "ListItem" && items.some((other) => other.from === before!.from)))) before = before.prevSibling;
    if (!before || before.name !== "ListItem") continue;
    const delta = contentColumn(state, before) - markColumn(state, item);
    if (delta > 0) changes.push(...shift(state, item, delta));
  }
  return changes;
}, "input.indent");

/** Shift Tab in a list item: the item, and every other the selection touches, one level out, its mark at the column of
 * the item it was under; the items after it at its old level become its children. An item at the top level stays. */
export const outdentListItems: Command = moveItems((state, items) => {
  const changes: ChangeSpec[] = [];
  for (const item of items) {
    const parent = item.parent?.parent;
    if (!parent || parent.name !== "ListItem") continue;
    const delta = markColumn(state, parent) - markColumn(state, item);
    if (delta < 0) changes.push(...shift(state, item, delta));
  }
  return changes;
}, "delete.dedent");
