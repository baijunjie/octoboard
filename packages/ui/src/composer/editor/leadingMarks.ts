import type { Text } from "@codemirror/state";

import { quoteContentPattern } from "./quoteRules";
import type { SyntaxNode } from "./syntaxNode";

/* Where a line's leading Markdown marks end once they count as typed: the rendering hides or draws them from there
 * (`liveMarkdown`), and Backspace right after them takes them away (`listEditing`). */

/** A list item's mark as it is drawn, once the space after it is typed (as Typora draws it): to the end of that space,
 * a task's box (`[ ]` or `[x]`, once the space after it is typed too) with it. Null while no space follows the mark. */
export function listMark(doc: Text, mark: SyntaxNode): { end: number; task: "task" | "done" | null } | null {
  const spaced = (position: number) => doc.sliceString(position, position + 1) === " ";
  if (!spaced(mark.to)) return null;
  const taskMarker = mark.parent?.getChild("Task")?.getChild("TaskMarker");
  if (taskMarker && spaced(taskMarker.to)) return { end: taskMarker.to + 1, task: /x/iu.test(doc.sliceString(taskMarker.from, taskMarker.to)) ? "done" : "task" };
  return { end: mark.to + 1, task: null };
}

/** Where a quote's mark stops being shown. A quote's mark needs no space after it (CommonMark): the mark stops after
 * the space typed after it, or at its end before the line's text or before another mark. Marks with nothing after them
 * on their quote's first line, just typed, read as typed until a space or text follows; on a later line, the line
 * being the quote's already, they are a blank line of the quote and stop at their end. Null while the mark reads as
 * typed. */
export function quoteMarkEnd(doc: Text, mark: SyntaxNode): number | null {
  const rest = doc.sliceString(mark.to, doc.lineAt(mark.to).to);
  if (rest.startsWith(" ")) return mark.to + 1;
  if (quoteContentPattern.test(rest)) return mark.to;
  let quote = mark.parent;
  while (quote && quote.name !== "Blockquote") quote = quote.parent;
  return quote !== null && doc.lineAt(quote.from).number < doc.lineAt(mark.from).number ? mark.to : null;
}

/** Where an ATX heading's opening `#`s stop being shown: after the space typed after them. Null for a closing mark, a
 * setext heading's underline, or while no space follows. */
export function openingHeaderMarkEnd(doc: Text, mark: SyntaxNode): number | null {
  const heading = mark.parent;
  if (!heading?.name.startsWith("ATXHeading") || heading.getChild("HeaderMark")?.from !== mark.from) return null;
  return doc.sliceString(mark.to, mark.to + 1) === " " ? mark.to + 1 : null;
}
