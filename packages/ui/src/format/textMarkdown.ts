/**
 * The small set of Markdown a text shown as plain text may use (an option's label or description, a table's
 * cell): bold, italic, strikethrough, inline code and links, and, in a text of several lines, line breaks and lists. Read
 * with the composer's Markdown parser (`@lezer/markdown`). Everything else (headings, tables, images, quotes, code
 * blocks, formulas, HTML) stays the text it was written as, and so does ordinary text that only looks like Markdown.
 * The rules are in `docs/product/text-markdown.md`; the iOS app's port runs the same case table
 * (`apps/ios/scripts/text-markdown-cases.json`).
 */
import { type Element, InlineContext, type InlineParser, parser as commonmark, Table } from "@lezer/markdown";

import { openableAddress } from "./openableAddress";

export type InlineNode =
  | { kind: "text"; text: string }
  | { kind: "code"; text: string }
  | { kind: "strong" | "emphasis" | "strike"; children: InlineNode[] }
  /** `href` is the address as written, absent where the address is none the platform may open: the link is its text alone. */
  | { kind: "link"; href?: string; children: InlineNode[] };

/** `gap`: one or more blank lines are written before this block; on the first block of a list's item, before the item. */
export type TextBlock =
  | { kind: "text"; gap: boolean; children: InlineNode[] }
  /** `start` is the first number of an ordered list, absent in a bulleted one. */
  | { kind: "list"; gap: boolean; start?: number; items: TextBlock[][] };

const SPACE = /^\s?$/;
const PUNCTUATION = /[\p{S}\p{P}]/u;
const ASCII_WORD = /^[A-Za-z0-9]$/;
/** Punctuation that ends or separates, which no emphasis starts with. Quotation marks are in neither set: which side opens
 * differs by language (`“a”`, `„a“`, `»a«`). */
const CLOSING = /[\p{Pe},;，。、；：！？]/u;
/** Punctuation that opens, which no emphasis ends with. */
const OPENING = /\p{Ps}/u;

/** The pairs of quotation marks of the languages the application is in; what stands alone between two is what is meant. */
const QUOTES = new Set(["“”", "‘’", "„“", "‚‘", "«»", "»«", "‹›", "›‹", "\"\"", "''"]);
const DIGIT = /^[0-9０-９]$/;

const isWide = (char: string) => char > "\x7f" && !SPACE.test(char);

/** Whether a run of delimiters between `before` and `after` may open and close: CommonMark's flanking rules, loosened
 * beside text written without spaces where `loose`. CommonMark takes the closing `**` of `**注意：**文字` for an opening
 * one, since punctuation stands before it and a letter after it. */
function flanking(before: string, after: string, loose: boolean): { left: boolean; right: boolean } {
  const [spaceBefore, spaceAfter] = [SPACE.test(before), SPACE.test(after)];
  const [punctuationBefore, punctuationAfter] = [PUNCTUATION.test(before), PUNCTUATION.test(after)];
  const wide = loose && (isWide(before) || isWide(after));
  return {
    left: !spaceAfter && !CLOSING.test(after) && (!punctuationAfter || spaceBefore || punctuationBefore || wide),
    right: !spaceBefore && !OPENING.test(before) && (!punctuationBefore || spaceAfter || punctuationAfter || wide),
  };
}

/** Whether a run of asterisks is an operator, a quoted asterisk, a glob, a parameter's mark or a note's rather than
 * emphasis. `next` is the two characters past `after`. */
function isPlainAsterisk(before: string, after: string, next: string, size: number): boolean {
  return (ASCII_WORD.test(before) && ASCII_WORD.test(after))
    || (/[)\]]/.test(before) && /[([]/.test(after))
    || QUOTES.has(before + after)
    || (size === 1 && (before === "/" || after === "/" || (after === "." && /^(?:[A-Za-z0-9{]|\*(?!\*))/.test(next)) || (isWide(before) && DIGIT.test(after))));
}

/** Whether the two asterisks of `text` that end at `end`, before a slash, start a bold path or command (`/clear`) rather than a
 * glob that starts with them: the asterisks next after them are two that may close, and not a glob's own (a slash on
 * neither side). */
function opensPath(text: string, end: number): boolean {
  const from = text.indexOf("*", end);
  if (from < 0) return false;
  let to = from;
  while (text[to] === "*") to++;
  const [before, after] = [text.slice(from - 1, from), text.slice(to, to + 1)];
  return to - from === 2 && before !== "/" && after !== "/" && flanking(before, after, true).right;
}

/** Whether the run of asterisks, underscores or two tildes from `start` to `end` of `text`, a paragraph, may open and close. */
export function markSides(text: string, start: number, end: number): { open: boolean; close: boolean } {
  const mark = text[start];
  const [before, after] = [text.slice(Math.max(0, start - 1), start), text.slice(end, end + 1)];
  // One asterisk beside Chinese is as often a note's mark (`姓名*（必填）`) as emphasis, and keeps CommonMark's rules.
  const { left, right } = flanking(before, after, mark === "~" || (mark === "*" && end - start > 1));
  if (mark === "~") return { open: left, close: right };
  if (mark === "_") return { open: left && (!right || PUNCTUATION.test(before)), close: right && (!left || PUNCTUATION.test(after)) };
  const plain = isPlainAsterisk(before, after, text.slice(end + 1, end + 3), end - start);
  // A path's slash on either side makes it a glob (`src/**`), and so does a dot after one asterisk (`*.ts`): it opens
  // nothing. One before a dot may still close (`*a*.`).
  const glob = before === "/" || (after === "/" && !(end - start === 2 && opensPath(text, end))) || (end - start === 1 && after === ".");
  return { open: !plain && !glob && left, close: !plain && right };
}

/** The sides of a run in the text `cx` reads. */
function sidesIn(cx: InlineContext, start: number, end: number): { open: boolean; close: boolean } {
  return markSides(cx.text, start - cx.offset, end - cx.offset);
}

const EMPHASIS: InlineParser = {
  name: "TextEmphasis",
  before: "Emphasis",
  parse(cx, next, start) {
    if (next !== 42 /* * */ && next !== 95 /* _ */) return -1;
    let end = start + 1;
    while (cx.char(end) === next) end++;
    const { open, close } = sidesIn(cx, start, end);
    return cx.addDelimiter(next === 95 ? InlineContext.emphasisUnderscore : InlineContext.emphasisAsterisk, start, end, open, close);
  },
};

const STRIKE = { resolve: "Strike", mark: "StrikeMark" };
const STRIKETHROUGH: InlineParser = {
  name: "Strike",
  after: "Emphasis",
  parse(cx, next, start) {
    if (next !== 126 /* ~ */ || cx.char(start + 1) !== 126 || cx.char(start + 2) === 126 || cx.char(start - 1) === 126) return -1;
    const { open, close } = sidesIn(cx, start, start + 2);
    return cx.addDelimiter(STRIKE, start, start + 2, open, close);
  },
};

/** Where the formula that starts at the dollar at `start` of `text`, a paragraph, ends; -1 where none does. It is `$$…$$`, or
 * `$…$` hugging its content on one line and not followed by a word, which prices are not. */
export function formulaEnd(text: string, start: number): number {
  if (text[start + 1] === "$") {
    const end = text.indexOf("$$", start + 2);
    return end < 0 ? -1 : end + 2;
  }
  const end = text.indexOf("$", start + 1);
  if (end < 0 || SPACE.test(text.slice(start + 1, start + 2)) || text.slice(start, end).includes("\n")) return -1;
  return SPACE.test(text[end - 1]) || ASCII_WORD.test(text.slice(end + 1, end + 2)) ? -1 : end + 1;
}

/** A formula, whose marks are its own. */
const FORMULA: InlineParser = {
  name: "Formula",
  before: "Escape",
  parse(cx, next, start) {
    const end = next === 36 /* $ */ ? formulaEnd(cx.text, start - cx.offset) : -1;
    return end < 0 ? -1 : cx.addElement(cx.elt("Formula", start, end + cx.offset));
  },
};

// HTML blocks and link definitions are read as the paragraphs they look like: their text is shown either way.
const parser = commonmark.configure([
  Table,
  { remove: ["HTMLBlock", "LinkReference"], defineNodes: ["Strike", "StrikeMark", "Formula"], parseInline: [EMPHASIS, STRIKETHROUGH, FORMULA] },
]);

/** An element with its children, which the library's types leave out. */
type InlineElement = Element & { children: readonly InlineElement[] };

const nameOf = (element: Element) => parser.nodeSet.types[element.type].name;

function push(nodes: InlineNode[], node: InlineNode): void {
  const last = nodes.at(-1);
  if (node.kind === "text" && last?.kind === "text") last.text += node.text;
  else if (node.kind !== "text" || node.text !== "") nodes.push(node);
}

/** The nodes of `text` from `from` to `to`, with `elements` the ones parsed there; what is not drawn stays as written. */
function nodesOf(text: string, elements: readonly InlineElement[], from: number, to: number): InlineNode[] {
  const nodes: InlineNode[] = [];
  let at = from;
  for (const element of elements) {
    if (element.from < at || element.to > to) continue;
    const drawn = draw(text, element);
    if (!drawn) continue;
    push(nodes, { kind: "text", text: text.slice(at, element.from) });
    for (const node of drawn) push(nodes, node);
    at = element.to;
  }
  push(nodes, { kind: "text", text: text.slice(at, to) });
  return nodes;
}

/** Whether what is read as emphasis is a name: `__init__`, `_private_`. */
export const isName = (source: string) => /^_\w+$/.test(source);

/** Whether a link with an address that is not opened, after `before`, is code (`items[0](x)`) and not a link. */
export const isCall = (before: string) => /[A-Za-z0-9_)\]]/.test(before.slice(-1));

const STYLES = { Emphasis: "emphasis", StrongEmphasis: "strong", Strike: "strike" } as const;

/** What `element` is drawn as; `undefined` where it is left as it was written. */
function draw(text: string, element: InlineElement): InlineNode[] | undefined {
  const { from, to, children } = element;
  const name = nameOf(element);
  switch (name) {
    case "Emphasis":
    case "StrongEmphasis":
    case "Strike": {
      const [start, end] = [children[0].to, children[children.length - 1].from];
      if (isName(text.slice(from, to))) return undefined;
      return [{ kind: STYLES[name], children: nodesOf(text, children.slice(1, -1), start, end) }];
    }
    case "InlineCode": {
      // Three or more are a code block's fence.
      if (children[0].to - from > 2) return undefined;
      const code = text.slice(children[0].to, children[1].from).replace(/\n/g, " ");
      return [{ kind: "code", text: /^ .*[^ ].* $/.test(code) ? code.slice(1, -1) : code }];
    }
    case "Autolink": {
      const address = text.slice(from + 1, to - 1);
      const href = address.includes(":") ? address : `mailto:${address}`;
      return openableAddress(href) === undefined ? undefined : [{ kind: "link", href, children: [{ kind: "text", text: address }] }];
    }
    case "Link": {
      const marks = children.filter((child) => nameOf(child) === "LinkMark");
      const url = children.find((child) => nameOf(child) === "URL" && child.from >= marks[1].to);
      const [start, end] = [marks[0].to, marks[1].from];
      const label = nodesOf(text, children.filter((child) => child.from >= start && child.to <= end), start, end);
      if (url && label.length > 0) {
        const href = text.slice(url.from, url.to).replace(/^<(.*)>$/, "$1").replace(/\\([!-/:-@[-`{-~])/g, "$1");
        if (openableAddress(href) !== undefined) return [{ kind: "link", href, children: label }];
        if (!isCall(text.slice(0, from))) return [{ kind: "link", children: label }];
      }
      // Brackets alone: their content is still read.
      return url ? undefined : [{ kind: "text", text: text.slice(from, start) }, ...label, { kind: "text", text: text.slice(end, to) }];
    }
    default:
      return undefined;
  }
}

/** The inline Markdown of `text`, for a place of one line: no block is read, and a line break is a space. */
export function parseInline(text: string): InlineNode[] {
  return inlineNodes(text.replace(/[ \t]*[\r\n][ \t\r\n]*/g, " "));
}

/** The inline Markdown of `text`, its line breaks kept. */
function inlineNodes(text: string): InlineNode[] {
  if (!/[*_~`[<]/.test(text)) return text === "" ? [] : [{ kind: "text", text }];
  return nodesOf(text, parser.parseInline(text, 0) as InlineElement[], 0, text.length);
}

type Node = ReturnType<typeof parser.parse>["topNode"];

function childrenOf(node: Node): Node[] {
  const children: Node[] = [];
  for (let child = node.firstChild; child; child = child.nextSibling) children.push(child);
  return children;
}

const AS_WRITTEN = new Set(["ATXHeading1", "ATXHeading2", "ATXHeading3", "ATXHeading4", "ATXHeading5", "ATXHeading6", "SetextHeading1", "SetextHeading2", "Table", "FencedCode", "CodeBlock", "Blockquote", "HorizontalRule"]);

/** The text of `node` with the indentation its later lines have for its place taken off: all of it in a paragraph, and
 * in what stays as written only as much as its first line has. */
function linesOf(text: string, node: Node, all: boolean): string {
  const indent = node.from - (text.lastIndexOf("\n", node.from - 1) + 1);
  return text.slice(node.from, node.to).replace(all ? /\n[ \t]+/g : new RegExp(`\\n[ \\t]{0,${indent}}`, "g"), "\n").trimEnd();
}

/** The number a list's item is written with, after the indentation its text may start with; `undefined` for a bullet. */
function startOf(item: string): number | undefined {
  const number = /^\s*(\d+)/.exec(item);
  return number ? Number(number[1]) : undefined;
}

/** Whether what the parser reads as a list was meant as one; `items` are its items as written. A list of one item often is
 * not: a year (`2026. `), a negative number (`- 5`), a footnote's asterisk. Nor are numbers that are not a sequence, such as
 * dates (`24. Dezember`, `31. Dezember`), which drawn as a list would change. A list's text reads the same as it was
 * written, so doubt leaves it so. */
export function isList(items: readonly string[]): boolean {
  if (items.every((item) => /^\s*(?:[-*+]|\d+[.)])\s*$/.test(item))) return false;
  const start = startOf(items[0]);
  if (start !== undefined) {
    const numbers = items.map(startOf);
    const counts = numbers.every((number, index) => number === start + index) || numbers.every((number) => number === 1);
    return start <= 999 && counts && (items.length > 1 || start === 1);
  }
  return items.length > 1 || /^\s*-\s+[^\s\d]/.test(items[0]);
}

/** Whether a blank line stands between `from` and `to`; false without a `from`, where nothing comes before. */
function isApart(text: string, from: number | undefined, to: number): boolean {
  return from !== undefined && /\n[ \t]*\n/.test(text.slice(from, to));
}

/** `before`: where the item before the one whose blocks these are ends. */
function blocksOf(text: string, nodes: readonly Node[], before?: number): TextBlock[] {
  const blocks: TextBlock[] = [];
  let end = before;
  for (const node of nodes) {
    const gap = isApart(text, end, node.from);
    end = node.to;
    const items = node.name === "BulletList" || node.name === "OrderedList" ? childrenOf(node) : [];
    const written = items.map((item) => text.slice(item.from, item.to));
    if (items.length > 0 && isList(written)) {
      const start = startOf(written[0]);
      blocks.push({ kind: "list", gap, ...(start !== undefined && { start }), items: items.map((item, index) => blocksOf(text, childrenOf(item).slice(1), items[index - 1]?.to)) });
      continue;
    }
    const children: InlineNode[] = AS_WRITTEN.has(node.name) ? [{ kind: "text", text: linesOf(text, node, false) }] : inlineNodes(linesOf(text, node, items.length === 0));
    const last = blocks.at(-1);
    if (last?.kind !== "text" || gap) {
      blocks.push({ kind: "text", gap, children });
      continue;
    }
    push(last.children, { kind: "text", text: "\n" });
    for (const child of children) push(last.children, child);
  }
  return blocks;
}

/** The Markdown of `text`, for a place that shows several lines: its line breaks are kept, and its lists read. */
export function parseText(text: string): TextBlock[] {
  const source = text.replace(/\r\n?/g, "\n").replace(/^(?:[ \t]*\n)+/, "").trimEnd();
  return blocksOf(source, childrenOf(parser.parse(source).topNode));
}

/** What `nodes` read as with no styles. */
export function plainText(nodes: readonly InlineNode[]): string {
  return nodes.map((node) => (node.kind === "text" || node.kind === "code" ? node.text : plainText(node.children))).join("");
}

/** `text` of one line without its Markdown marks, for a name, a tooltip or a string another library draws. */
export function withoutMarks(text: string): string {
  return plainText(parseInline(text));
}

/** `withoutMarks` for a string that may be drawn on several lines (a text area's placeholder, a chart's label). */
export function linesWithoutInlineMarks(text: string): string {
  return plainText(inlineNodes(text));
}
