/**
 * How a description's Markdown differs from a document's: ordinary text that only looks like Markdown stays as written, by
 * the rules short texts have (`docs/product/text-markdown.md`), every line break is kept, and a gap stands only where a
 * blank line is written. The marks are decided while the text is parsed, by constructs put before the library's own; the
 * blocks on the tree it gives.
 */
import { attention, blockQuote, characterEscape, hardBreakEscape } from "micromark-core-commonmark";
import { gfmStrikethrough } from "micromark-extension-gfm-strikethrough";
import type { Construct, Extension, TokenizeContext } from "micromark-util-types";

import { listMarks } from "../../components/text/listMarks";
import { openableAddress } from "../../format/openableAddress";
import { formulaEnd, isCall, isList, isName, markSides } from "../../format/textMarkdown";
import { classNamesOf, type DocumentNode } from "./documentNodes";
import { isDataImage } from "./projectAddress";

interface Position {
  start: { offset?: number };
  end: { offset?: number };
}

interface MdNode {
  type: string;
  value?: string;
  url?: string;
  identifier?: string;
  /** A task's, whether it is done. */
  checked?: boolean | null;
  position?: Position;
  children?: MdNode[];
}

type HastNode = DocumentNode & { position?: Position; children?: HastNode[] };

const DOLLAR = 36;
const ASTERISK = 42;
const GREATER = 62;
const BACKSLASH = 92;
const UNDERSCORE = 95;
const TILDE = 126;

/** The paragraph around an offset, and the offset in it. */
type ParagraphAt = (offset: number) => [text: string, at: number];

/** The paragraphs of `source`; the last one is kept, as the marks of one are asked for in turn. */
function paragraphsOf(source: string): ParagraphAt {
  let [start, end, text] = [0, 0, ""];
  return (offset) => {
    if (offset < start || offset >= end) {
      start = source.lastIndexOf("\n\n", offset - 1) + 1;
      const next = source.indexOf("\n\n", offset);
      end = next < 0 ? source.length : next;
      text = source.slice(start, end);
    }
    return [text, offset - start];
  };
}

/** Whether each character of `source` is in a Windows path (`C:\_work`), which starts at a drive and ends at a space. */
function windowsPaths(source: string): Uint8Array {
  const marked = new Uint8Array(source.length);
  for (const { index, 0: path } of source.matchAll(/(?<![A-Za-z0-9])[A-Za-z]:\\\S*/g)) marked.fill(1, index, index + path.length);
  return marked;
}

/** `construct`, whose run of marks opens and closes as `markSides` says rather than as CommonMark does. */
function withOwnSides(construct: Construct, paragraphAt: ParagraphAt): Construct {
  return {
    ...construct,
    tokenize(effects, ok, nok) {
      return construct.tokenize.call(this, effects, (code) => {
        const token = this.events[this.events.length - 1][1];
        const [text, start] = paragraphAt(token.start.offset);
        const { open, close } = markSides(text, start, start + token.end.offset - token.start.offset);
        token._open = open;
        token._close = close;
        return ok(code);
      }, nok);
    },
  };
}

/** `construct` under a name of its own, so that the library's can be turned off, and only where `reads` says so. */
function onlyWhere(construct: Construct, reads: (this: TokenizeContext) => boolean): Construct {
  return {
    ...construct,
    name: `${construct.name}InDescription`,
    tokenize(effects, ok, nok) {
      return reads.call(this) ? construct.tokenize.call(this, effects, ok, nok) : nok;
    },
  };
}

/** A quote, unless it is a comparison: `>5`, `>=3`. */
function quoteIn(source: string): Construct {
  // The library's continuation of a quote looks for the construct by its own name, which is turned off.
  const next = onlyWhere(blockQuote, () => true);
  return {
    ...onlyWhere(blockQuote, function () {
      return !/^>[=\d]/.test(source.slice(this.now().offset, this.now().offset + 2));
    }),
    continuation: {
      tokenize(effects, ok, nok) {
        const attempt: typeof effects.attempt = (_, ...rest) => effects.attempt(next, ...rest);
        return blockQuote.continuation!.tokenize!.call(this, { ...effects, attempt }, ok, nok);
      },
    },
  };
}

/** A dollar that starts no formula, taken as text before the library pairs it with the next one. */
function plainDollar(paragraphAt: ParagraphAt): Construct {
  return {
    name: "plainDollar",
    // The library's own rule, under which the second of two dollars is never offered to its formula.
    previous: (code) => code !== DOLLAR,
    tokenize(effects, ok, nok) {
      const [text, at] = paragraphAt(this.now().offset);
      if (text[at + 1] === "$" || text[at - 1] === "$" || formulaEnd(text, at) >= 0) return nok;
      return (code) => {
        effects.enter("data");
        effects.consume(code);
        effects.exit("data");
        return ok;
      };
    },
  };
}

/** Whether the dollars at `offset` open a formula of several lines: they stand alone on their line, and so does a later pair.
 * The library takes everything up to the end of the text without one, and drops what is written after the dollars. */
function opensFormula(source: string, offset: number): boolean {
  const opening = /^\$\$+[ \t]*(?=\n)/.exec(source.slice(offset, offset + 200));
  return opening !== null && /\n[ \t>]*\$\$+[ \t]*(?:\n|$)/.test(source.slice(offset + opening[0].length));
}

/** The syntax of a description; `formula` is the library's construct of a formula of several lines. */
function syntaxOf(source: string, formula: Construct): Extension {
  const paragraphAt = paragraphsOf(source);
  const inPath = windowsPaths(source);
  const own = withOwnSides(attention, paragraphAt);
  const strike = gfmStrikethrough({ singleTilde: false }).text![TILDE] as Construct;
  return {
    // HTML is shown as text in either case; read as a block, it would keep the marks inside it.
    // An address is linked by the tree's own pass, which leaves the marks beside it to be read.
    disable: { null: [characterEscape.name!, hardBreakEscape.name!, blockQuote.name!, "htmlFlow", formula.name!, "protocolAutolink", "wwwAutolink", "emailAutolink"] },
    text: {
      [DOLLAR]: plainDollar(paragraphAt),
      [ASTERISK]: own,
      [UNDERSCORE]: own,
      [TILDE]: withOwnSides(strike, paragraphAt),
      // A Windows path keeps its backslashes: `C:\_work`.
      [BACKSLASH]: [characterEscape, hardBreakEscape].map((construct) =>
        onlyWhere(construct, function () {
          return inPath[this.now().offset] === 0;
        }),
      ),
    },
    flow: {
      [DOLLAR]: onlyWhere(formula, function () {
        return opensFormula(source, this.now().offset);
      }),
    },
    // In an address the escape is the library's.
    string: { [BACKSLASH]: onlyWhere(characterEscape, () => true) },
    document: { [GREATER]: quoteIn(source) },
  };
}

const isApart = (source: string, from: number, to: number) => /\n[ \t>]*\n/.test(source.slice(from, to));
const text = (value: string): MdNode => ({ type: "text", value });

/** What ends an address standing alone: a letter of a script that is written right after it with no space (Chinese, Japanese
 * and Thai have none between words, and Korean joins its particles on), or punctuation that is not ASCII's, Arabic's and
 * closing quotation marks included. */
const ADDRESS_END = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Bopomofo}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}\p{Script=Hangul}\u00bb\u060c\u061b\u061f\u2014\u2018-\u201f\u2026\u3000-\u303f\u30fb\u30fc\uff01-\uff65]/u;

/** Where an address standing alone ends, which the library reads up to the next space. Like the library, it leaves out the
 * punctuation at the end and a closing bracket with no opening one. */
function addressEnd(address: string): number {
  const cut = address.search(ADDRESS_END);
  if (cut < 0) return address.length;
  let end = cut;
  const count = (mark: string) => address.slice(0, end).split(mark).length - 1;
  let unopened = count(")") - count("(");
  while (/[!"&'),.:;<>?\]}]/.test(address[end - 1])) {
    if (address[end - 1] === ")" && unopened-- <= 0) break;
    end--;
  }
  return end;
}

/** The tree of a description: what only looks like a list, a heading, a definition or a link is the text it was written as. */
function settle(source: string, tree: MdNode): void {
  const from = (node: MdNode) => node.position?.start.offset ?? 0;
  const to = (node: MdNode) => node.position?.end.offset ?? 0;
  const written = (node: MdNode) => source.slice(from(node), to(node));

  // A definition is not shown, so one that nothing uses, or that names no address, would lose its text.
  const used = new Set<string>();
  const defined = new Set<string>();
  const collect = (node: MdNode) => {
    if (node.identifier !== undefined && node.type.endsWith("Reference")) used.add(`${node.type === "footnoteReference"}${node.identifier}`);
    node.children?.forEach(collect);
  };
  collect(tree);
  const isDefinition = (node: MdNode) =>
    used.has(`${node.type === "footnoteDefinition"}${node.identifier}`)
    && (node.type === "footnoteDefinition" || isDataImage(node.url ?? "") || openableAddress(node.url ?? "") !== undefined);
  const define = (node: MdNode) => {
    if (node.type === "definition" && isDefinition(node)) defined.add(node.identifier!);
    node.children?.forEach(define);
  };
  define(tree);

  /** `node`'s own blocks, the first of which runs on from the mark before it (`2026. `). */
  const unmarked = (node: MdNode): MdNode[] => {
    const [first, ...rest] = node.children ?? [];
    // The parser takes a task's box off its text, but starts the paragraph at it.
    const start = typeof node.checked === "boolean" ? first?.children?.[0]?.position?.start.offset : undefined;
    const mark = text(source.slice(from(node), start ?? (first ? from(first) : to(node))));
    if (first?.type === "paragraph") return [{ ...first, position: { start: node.position!.start, end: first.position!.end }, children: [mark, ...first.children!] }, ...rest];
    return [{ type: "paragraph", position: { start: node.position!.start, end: first ? first.position!.start : node.position!.end }, children: [{ ...mark, value: mark.value!.trimEnd() }] }, ...(first ? [first, ...rest] : [])];
  };

  const blocks = (node: MdNode): MdNode[] => {
    switch (node.type) {
      case "list":
        return isList(node.children!.map(written)) ? [node] : node.children!.flatMap(unmarked);
      case "footnoteDefinition":
        return isDefinition(node) ? [node] : unmarked(node);
      case "definition":
        return isDefinition(node) ? [node] : [{ type: "paragraph", position: node.position, children: [text(written(node))] }];
      case "heading": {
        // A line of one or two dashes under a text is a value left out, not a heading's rule.
        const under = /\n[ \t>]*(-{1,2}|={1,2})[ \t]*$/.exec(written(node));
        return under ? [{ ...node, type: "paragraph", children: [...node.children!, text(`\n${under[1]}`)] }] : [node];
      }
      default:
        return [node];
    }
  };

  const inline = (node: MdNode): MdNode[] => {
    switch (node.type) {
      case "emphasis":
      case "strong":
        return isName(written(node)) ? [text(written(node))] : [node];
      case "linkReference":
        return defined.has(node.identifier!) || !node.children?.length ? [node] : [text("["), ...node.children, text(source.slice(to(node.children.at(-1)!), to(node)))];
      case "link": {
        // Without a position it is an address standing alone, which ends where the text around it goes on without a space.
        if (!node.position) {
          const address = node.children![0].value!;
          const end = addressEnd(address);
          if (end === address.length) return [node];
          return [{ ...node, url: node.url!.slice(0, node.url!.length - address.length + end), children: [text(address.slice(0, end))] }, text(address.slice(end))];
        }
        if (openableAddress(node.url ?? "") !== undefined) return [node];
        return source[from(node)] === "<" || isCall(source.slice(0, from(node))) ? [text(written(node))] : [node];
      }
      default:
        return [node];
    }
  };

  const visit = (node: MdNode) => {
    if (!node.children) return;
    node.children.forEach(visit);
    const children: MdNode[] = [];
    for (const child of node.children.flatMap(blocks).flatMap(inline)) {
      const last = children.at(-1);
      // Lines that turned out to be one paragraph with those before them.
      if (last?.type === "paragraph" && child.type === "paragraph" && !isApart(source, to(last), from(child))) {
        children[children.length - 1] = { ...last, position: { start: last.position!.start, end: child.position!.end }, children: [...last.children!, text("\n"), ...child.children!] };
      } else if (last?.type === "text" && child.type === "text") {
        children[children.length - 1] = { ...last, value: `${last.value}${child.value}`, position: undefined };
      } else children.push(child);
    }
    node.children = children;
  };
  visit(tree);
}

/** The remark plugin that reads `source` as a description. It comes after the ones that add syntax, whose constructs its own go before. */
export function readDescription(source: string) {
  return function read(this: { data(): object }) {
    const data = this.data() as { micromarkExtensions?: Extension[] };
    const extensions = data.micromarkExtensions ?? [];
    const formula = extensions.flatMap((extension) => extension.flow?.[DOLLAR] ?? [])[0];
    data.micromarkExtensions = [...extensions, syntaxOf(source, formula)];
    return (tree: object) => settle(source, tree as MdNode);
  };
}

const LISTS = new Set(["ul", "ol"]);
/** The elements that hold blocks, between which the library writes line breaks of its own. */
const HOLDERS = new Set(["div", "blockquote", "li", "section", "ul", "ol"]);
const BLOCKS = new Set(["p", "div", "ul", "ol", "li", "pre", "table", "blockquote", "hr", "section", "h1", "h2", "h3", "h4", "h5", "h6"]);
/** The blocks that stand apart from their neighbours whether or not a blank line is written. */
const APART = new Set(["pre", "table", "blockquote", "hr", "section", "h1", "h2", "h3", "h4", "h5", "h6"]);

/** The rehype plugin that lays a description out, after the sanitizer: `data-gap` marks a block that stands apart from what
 * is before it, and a list's markers are text with a hanging indent, so that they are copied with it. */
export function layOutDescription(source: string) {
  return () => (tree: HastNode) => {
    const visit = (node: HastNode) => {
      if (!node.children) return;
      const { tagName = "div" } = node;
      if (HOLDERS.has(tagName)) node.children = node.children.filter((child, index, all) => !(child.type === "text" && child.value === "\n" && [all[index - 1], all[index + 1]].some((beside) => !beside || BLOCKS.has(beside.tagName ?? ""))));
      node.children = node.children.map((child, index) => child.type === "text" && node.children![index - 1]?.tagName === "br" ? { ...child, value: child.value?.replace(/^\n/, "") } : child);
      let last: HastNode | undefined;
      for (const child of node.children) {
        if (child.type !== "element") {
          // An item's text with no paragraph around it.
          if (child.value?.trim()) last = child;
          continue;
        }
        const end = last?.position?.end.offset;
        const start = child.position?.start.offset;
        const apart = last && (APART.has(last.tagName ?? "") || APART.has(child.tagName!) || (end !== undefined && start !== undefined && isApart(source, end, start)));
        if (apart && HOLDERS.has(tagName)) child.properties = { ...child.properties, dataGap: true };
        last = child;
      }
      node.children.forEach(visit);
      if (LISTS.has(tagName)) markItems(node);
    };
    visit(tree);
  };
}

function markItems(list: HastNode): void {
  const items = list.children!;
  // Without its own markers a list is not one to every screen reader.
  list.properties = { ...list.properties, role: "list" };
  const start = list.tagName === "ol" ? Number(list.properties.start ?? 1) : undefined;
  const { width, mark } = listMarks(items.length, start);
  items.forEach((item, index) => {
    // Its first paragraph runs on from the marker.
    const [first, ...rest] = item.children!;
    if (first?.tagName === "p") item.children = [...first.children!, ...rest];
    if (classNamesOf(item).includes("task-list-item")) return;
    item.properties = { ...item.properties, style: `padding-inline-start: ${width}; text-indent: calc(-1 * ${width})` };
    item.children!.unshift({
      type: "element",
      tagName: "span",
      // The list's role says it is one, so its bullets are not read.
      properties: { ...(start === undefined && { ariaHidden: "true" }), className: ["description-marker"], style: `width: ${width}` },
      children: [{ type: "text", value: mark(index) }],
    });
  });
}
