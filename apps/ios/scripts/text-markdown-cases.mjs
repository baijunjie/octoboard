// The case table of the Markdown in short texts and in descriptions (`text-markdown-cases.json`, see `docs/product/text-markdown.md`): for
// each case's text, what the desktop makes of it, from `packages/ui/src/format/textMarkdown.ts`. The app's port
// (`TextMarkdown`) runs the same table in a Swift test, and `text-markdown-cases.test.mjs` holds the committed table to a
// fresh run, so a change to the desktop's rules or a new version of its parser fails until the table, and with it the
// app, follows.
//
// Each case gives a rule, its text (`input`) and, from the desktop:
// - `line`: its nodes in a place of one line. A string is plain text, and an object has one of `strong`, `emphasis`,
//   `strike` and `link` with its nodes (a link that opens also has its `href`), or `code` with its text;
// - `plain`: the same without the marks, as a name or a tooltip has it;
// - `blocks`: its blocks in a place of several lines: `text` with its nodes, or `list` with each item's blocks and, where
//   ordered, its first number as `start`. `gap` marks a block with blank lines before it, on an
//   item's first block before the item;
// - `description`: its blocks as the description of a question or a field, where they are not `blocks`, from the plugins
//   that read it (`packages/ui/src/viewer/markdown/documentPlugins.ts`). Besides those of `blocks` it has the blocks
//   `heading` (its level) with its `text`, `quote` with its blocks, `code` with its text and `language`, `formula`,
//   `table` with its rows of cells, the first the header, and each column's `align`, and `rule`; and the nodes `image`
//   (its description), `formula` and `checked`, a task's box.
//
// Regenerate with `pnpm --filter @octoboard/ios generate:text-markdown-cases` after adding a case (a `rule` and an `input`).
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

export const TABLE = fileURLToPath(new URL("./text-markdown-cases.json", import.meta.url));
// Run with every module they import, which the verify scope derives from them (`IOS_TEXT_MARKDOWN`).
const source = fileURLToPath(new URL("../../../packages/ui/src/format/textMarkdown.ts", import.meta.url));
const pluginsSource = fileURLToPath(new URL("../../../packages/ui/src/viewer/markdown/documentPlugins.ts", import.meta.url));
const addressSource = fileURLToPath(new URL("../../../packages/ui/src/format/openableAddress.ts", import.meta.url));
const uiDir = path.resolve(path.dirname(source), "../..");

const node = ({ kind, text, children, href }) => {
  if (kind === "text") return text;
  if (kind === "code") return { code: text };
  return { [kind]: children.map(node), ...(href !== undefined && { href }) };
};
const block = ({ kind, gap, children, start, items }) => ({
  ...(kind === "text" ? { text: children.map(node) } : { list: items.map((item) => item.map(block)), ...(start !== undefined && { start }) }),
  ...(gap && { gap }),
});

const textOf = (at) => (at.type === "text" ? at.value : (at.children ?? []).map(textOf).join(""));
const hasClass = (at, name) => [at.properties?.className ?? []].flat().includes(name);
const elementsOf = (at, ...tags) => at.children.filter((child) => tags.includes(child.tagName));

/** Adds `node` to `nodes`, joining text to the text before it. */
function add(nodes, node) {
  if (typeof node === "string" && typeof nodes.at(-1) === "string") nodes[nodes.length - 1] += node;
  else if (node !== "") nodes.push(node);
}

/** The nodes of `children` of the tree a description is drawn from. */
function inlineOf(children, openableAddress) {
  const nodes = [];
  const within = (at) => inlineOf(at.children, openableAddress);
  for (const at of children) {
    if (at.type === "text") add(nodes, at.value);
    else if (at.tagName === "strong") nodes.push({ strong: within(at) });
    else if (at.tagName === "em") nodes.push({ emphasis: within(at) });
    else if (at.tagName === "del") nodes.push({ strike: within(at) });
    else if (at.tagName === "code") nodes.push(hasClass(at, "math-inline") ? { formula: textOf(at) } : { code: textOf(at) });
    else if (at.tagName === "br") add(nodes, "\n");
    else if (at.tagName === "img") nodes.push({ image: at.properties.alt ?? "" });
    else if (at.tagName === "input") nodes.push({ checked: Boolean(at.properties.checked) });
    else if (at.tagName === "a") nodes.push({ link: within(at), ...(openableAddress(at.properties.href ?? "") !== undefined && { href: at.properties.href }) });
    else throw new Error(`the table has no node for <${at.tagName}>`);
  }
  return nodes;
}

const BLOCK_TAGS = new Set(["p", "ul", "ol", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "pre", "hr", "table"]);

/** The blocks of `children` of the tree a description is drawn from; text beside blocks is one of its own. */
function blocksOf(children, openableAddress) {
  const blocks = [];
  let run = [];
  const inline = (nodes) => inlineOf(nodes, openableAddress);
  const flush = () => {
    const nodes = inline(run);
    if (nodes.length > 0) blocks.push({ text: nodes });
    run = [];
  };
  for (const at of children) {
    if (!BLOCK_TAGS.has(at.tagName)) {
      run.push(at);
      continue;
    }
    flush();
    const gap = at.properties?.dataGap ? { gap: true } : {};
    if (at.tagName === "p") blocks.push({ text: inline(at.children), ...gap });
    else if (at.tagName === "ul" || at.tagName === "ol") {
      const items = elementsOf(at, "li").map((item) => {
        // The marker is the list's, not the item's text.
        const [first, ...rest] = blocksOf(item.children.filter((child) => !hasClass(child, "description-marker")), openableAddress);
        return [{ ...(first ?? { text: [] }), ...(item.properties?.dataGap && { gap: true }) }, ...rest];
      });
      blocks.push({ list: items, ...(at.tagName === "ol" && { start: at.properties.start ?? 1 }), ...gap });
    } else if (at.tagName === "blockquote") blocks.push({ quote: blocksOf(at.children, openableAddress), ...gap });
    else if (at.tagName === "hr") blocks.push({ rule: true, ...gap });
    else if (at.tagName === "pre") {
      const [code] = elementsOf(at, "code");
      const language = [code.properties?.className ?? []].flat().find((name) => name.startsWith("language-"))?.slice("language-".length);
      const written = textOf(code).replace(/\n$/, "");
      blocks.push(hasClass(code, "math-display") ? { formula: written, ...gap } : { code: written, ...(language && { language }), ...gap });
    } else if (at.tagName === "table") {
      const rows = elementsOf(at, "thead", "tbody").flatMap((part) => elementsOf(part, "tr")).map((row) => elementsOf(row, "th", "td"));
      const align = rows[0].map((cell) => cell.properties?.align ?? null);
      blocks.push({ table: rows.map((row) => row.map((cell) => inline(cell.children))), ...(align.some(Boolean) && { align }), ...gap });
    } else blocks.push({ heading: Number(at.tagName.slice(1)), text: inline(at.children), ...gap });
  }
  flush();
  return blocks;
}

/** What reads the blocks of a description as the desktop does. */
async function descriptionReader(load) {
  const [{ documentPlugins }, { openableAddress }] = await Promise.all([load(pluginsSource), load(addressSource)]);
  const { default: Markdown, defaultUrlTransform } = await import(pathToFileURL(createRequire(path.join(uiDir, "package.json")).resolve("react-markdown")).href);
  return (written) => {
    // As `DescriptionDocument` passes it on.
    const input = written.replace(/\r\n?/g, "\n");
    let root;
    const { remarkPlugins, rehypePlugins } = documentPlugins({ text: input, path: "", embedded: true, untrusted: true, description: true, style: "tailwind", direction: "ltr", idScope: "", idPrefix: "" });
    const keep = () => (tree) => void (root = structuredClone(tree.children[0]));
    Markdown({ children: input, remarkPlugins, rehypePlugins: [...rehypePlugins, keep], urlTransform: defaultUrlTransform });
    return blocksOf(root.children, openableAddress);
  };
}

/** The table with every result taken afresh from the desktop. */
export async function regenerate(table) {
  const { runnerImport } = await import("vite");
  const load = async (file) => (await runnerImport(file, { configFile: false, root: uiDir, mode: "production", logLevel: "error" })).module;
  const [module, describe] = await Promise.all([load(source), descriptionReader(load)]);
  return {
    description: table.description,
    cases: table.cases.map(({ rule, input }) => {
      const blocks = module.parseText(input).map(block);
      const description = describe(input);
      return {
        rule,
        input,
        line: module.parseInline(input).map(node),
        plain: module.withoutMarks(input),
        blocks,
        ...(!isDeepStrictEqual(description, blocks) && { description }),
      };
    }),
  };
}

/** One case to a line, so that a change shows as the cases it changes. */
export const format = ({ description, cases }) =>
  `{\n  "description": ${JSON.stringify(description)},\n  "cases": [\n${cases.map((entry) => `    ${JSON.stringify(entry)}`).join(",\n")}\n  ]\n}\n`;

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  writeFileSync(TABLE, format(await regenerate(JSON.parse(readFileSync(TABLE, "utf8")))));
}
