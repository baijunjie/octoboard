// The case table of the composer's live Markdown (`markdown-cases.json`): for each case's text, what the desktop's
// editor makes of it, from `packages/ui/src/composer/editor/liveMarkdown.ts` run with `@lezer/markdown` as the desktop
// configures it. The app's ports (`MarkdownTree`, `MarkdownInline`, `LiveMarkdown`) run the same table in a Swift test
// (`MarkdownDesktopCaseTests`), and `markdown-cases.test.mjs` holds the committed table to a fresh run, so a change to
// the desktop's editor or a new version of its parser fails until the table, and with it the app, follows.
//
// Each case gives a rule, its text and, from the desktop, unfocused:
// - `tree`: the block nodes of its syntax tree the app's tree models, each as `Name from-to` with its children in
//   parentheses;
// - `hidden`: the ranges its rendering hides (a list item's mark, drawn as a widget, is not hidden);
// - `styles`: the ranges of each style the app draws too: `emphasis`, `strong`, `strike` and `link` as the highlighter
//   gives them, `code` as inline code's tint;
// - `quoted`, where any: the lines (from 0) with any character under the quote's tag (`md-quote`) and outside text
//   read as typed (`md-plain`).
// Ranges count UTF-16 units and are merged where they touch. A case where the app does otherwise on purpose gives the
// app's result in `ios`, field by field, with the reason in `difference`; regenerating keeps both. A case's text holds
// no carriage return: the editor turns each line break into a line feed, so the offsets would not be the text's; the
// app's Swift tests pin how a carriage return ends a line.
//
// Regenerate with `pnpm --filter @octoboard/ios generate:markdown-cases` after adding a case (a `rule` and an `input`).
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const TABLE = fileURLToPath(new URL("./markdown-cases.json", import.meta.url));
// Run with every module it imports, which the verify scope derives from it (`IOS_LIVE_MARKDOWN`).
const liveModule = fileURLToPath(new URL("../../../packages/ui/src/composer/editor/liveMarkdown.ts", import.meta.url));
const uiDir = path.resolve(path.dirname(liveModule), "../../..");

/** The block nodes the app's tree (`MarkdownTree.Kind`) models. */
const BLOCKS = new Set([
  "Document", "Blockquote", "BulletList", "OrderedList", "ListItem", "Paragraph", "Task", "Table", "FencedCode",
  "CodeBlock", "HorizontalRule", "QuoteMark", "ListMark", "HeaderMark", "TaskMarker",
  ...[1, 2, 3, 4, 5, 6].flatMap((level) => [`ATXHeading${level}`, `SetextHeading${level}`]),
]);
const STYLES = { "md-em": "emphasis", "md-strong": "strong", "md-strike": "strike", "md-link": "link" };

/** A package as the UI's modules import it: its ES module build, so the editor's module and this one share it. */
async function fromUi(name) {
  // Its CommonJS entry, from which its manifest is found: the manifest does not export itself.
  let directory = path.dirname(createRequire(path.join(uiDir, "package.json")).resolve(name));
  while (!existsSync(path.join(directory, "package.json"))) directory = path.dirname(directory);
  const manifest = path.join(directory, "package.json");
  const { exports, module } = JSON.parse(readFileSync(manifest, "utf8"));
  const entry = exports?.import ?? exports?.["."]?.import ?? module;
  return import(pathToFileURL(path.join(path.dirname(manifest), typeof entry === "string" ? entry : entry.default)).href);
}

let editor;
async function load() {
  if (editor) return editor;
  const { runnerImport } = await import("vite");
  const { module } = await runnerImport(liveModule, { configFile: false, root: uiDir, mode: "production", logLevel: "error" });
  const [{ EditorState }, { EditorView }, { ensureSyntaxTree, highlightingFor }, { highlightTree }] = await Promise.all(
    ["@codemirror/state", "@codemirror/view", "@codemirror/language", "@lezer/highlight"].map(fromUi),
  );
  editor = { liveMarkdown: module.liveMarkdown, EditorState, EditorView, ensureSyntaxTree, highlightingFor, highlightTree };
  return editor;
}

const merge = (ranges) => {
  const merged = [];
  for (const [from, to] of [...ranges].sort((a, b) => a[0] - b[0] || a[1] - b[1])) {
    if (to <= from) continue;
    const last = merged.at(-1);
    if (last && from <= last[1]) last[1] = Math.max(last[1], to);
    else merged.push([from, to]);
  }
  return merged;
};

/** A block node and those under it the app's tree models: a quote's mark inside an inline element (which the desktop's
 * tree nests in an element spanning it) counts as its leaf's. */
function tree(node) {
  const children = [];
  const gather = (parent) => {
    for (let child = parent.firstChild; child; child = child.nextSibling) {
      if (child.name === "CodeMark" && parent.name === "FencedCode") children.push(`CodeMark ${child.from}-${child.to}`);
      else if (BLOCKS.has(child.name)) children.push(tree(child));
      else gather(child);
    }
  };
  gather(node);
  return `${node.name} ${node.from}-${node.to}${children.length ? ` (${children.join(" ")})` : ""}`;
}

/** What the desktop's editor, unfocused, makes of `input`. */
export async function desktop(input) {
  if (input.includes("\r")) throw new Error(`A case's text cannot hold a carriage return: ${JSON.stringify(input)}`);
  const { liveMarkdown, EditorState, EditorView, ensureSyntaxTree, highlightingFor, highlightTree } = await load();
  let state = EditorState.create({ doc: input, extensions: [liveMarkdown()] });
  const syntax = ensureSyntaxTree(state, input.length, 10_000);
  // Rendered again over the whole tree.
  state = state.update({}).state;
  const hidden = [];
  const plain = [];
  const quote = [];
  const styles = { emphasis: [], strong: [], strike: [], code: [], link: [] };
  for (const source of state.facet(EditorView.decorations)) {
    if (typeof source === "function") continue;
    source.between(0, input.length, (from, to, decoration) => {
      const { widget, class: className, attributes } = decoration.spec;
      if (className === "md-inline-code") styles.code.push([from, to]);
      else if (className === "md-plain") plain.push([from, to]);
      else if (!widget && !className && !attributes && to > from) hidden.push([from, to]);
    });
  }
  highlightTree(syntax, { style: (tags) => highlightingFor(state, tags) }, (from, to, classes) => {
    for (const name of classes.split(" ")) if (STYLES[name]) styles[STYLES[name]].push([from, to]);
    if (classes.split(" ").includes("md-quote")) quote.push([from, to]);
  });
  const quoted = new Set();
  for (const [from, to] of quote) {
    for (let at = from; at < to; at++) {
      if (input[at] !== "\n" && !plain.some(([start, end]) => at >= start && at < end)) quoted.add(input.slice(0, at).split("\n").length - 1);
    }
  }
  return {
    tree: tree(syntax.topNode),
    hidden: merge(hidden),
    styles: Object.fromEntries(Object.entries(styles).map(([name, ranges]) => [name, merge(ranges)]).filter(([, ranges]) => ranges.length)),
    ...(quoted.size ? { quoted: [...quoted].sort((a, b) => a - b) } : {}),
  };
}

/** `table` with each case's desktop results run afresh, its rule, input and app results kept. */
export async function regenerate(table) {
  const cases = [];
  for (const { rule, input, ios, difference } of table.cases) {
    cases.push({ rule, input, ...(await desktop(input)), ...(ios ? { ios, difference } : {}) });
  }
  return { ...table, cases };
}

/** `value` as JSON with every character outside ASCII escaped, so that none of the cases' invisible ones go unseen. */
const ascii = (value) => JSON.stringify(value).replace(/[^\x20-\x7e]/gu, (character) =>
  character.split("").map((unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`).join(""));

/** The table as committed: a case to a line. */
export const format = (table) =>
  `{\n  "description": ${ascii(table.description)},\n  "cases": [\n${table.cases.map((entry) => `    ${ascii(entry)}`).join(",\n")}\n  ]\n}\n`;

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const table = JSON.parse(readFileSync(TABLE, "utf8"));
  writeFileSync(TABLE, format(await regenerate(table)));
  process.exit(0);
}
