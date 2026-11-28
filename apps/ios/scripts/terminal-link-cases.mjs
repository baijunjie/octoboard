// The case table of the web addresses in a terminal's plain text (`terminal-link-cases.json`, see "Web addresses" in
// `docs/product/terminal-links.md`): for each case's rows, the addresses the desktop window finds in them, from
// `packages/ui/src/terminal/links/terminalLinks.ts`. The app's port (`WebLinks.matches`) runs the same table in a Swift
// test (`WebLinksCaseTests`), and `terminal-link-cases.test.mjs` holds the committed table to a fresh run, so a change to the
// desktop's rules fails until the table, and with it the app, follows.
//
// Each case gives its `rule`, the terminal's width (`cols`) and its `rows` from the top of the buffer: `text` without the
// blanks that fill the row, `wrapped` for the terminal's own soft wrap, and `padded` where the last cell is the empty one
// a double-width character left when it moved to the next row. From the desktop, `addresses` gives each address's `url`
// and `cells`, one `[row, column, width]` per row it fills (the row from 1, the column from 0). A case where the app does
// otherwise on purpose gives the app's whole result in `ios`, with the reason in `difference`.
//
// Regenerate with `pnpm --filter @octoboard/ios generate:terminal-link-cases` after adding a case or changing the desktop.
import { writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

export const TABLE = fileURLToPath(new URL("./terminal-link-cases.json", import.meta.url));
// Run with every module it imports, which the verify scope derives from it (`IOS_TERMINAL_LINKS`).
const linksModule = fileURLToPath(new URL("../../../packages/ui/src/terminal/links/terminalLinks.ts", import.meta.url));
const uiDir = path.resolve(path.dirname(linksModule), "../../..");

// The characters laid out two cells wide, as the app's `TerminalRow(text:)` lays out those the cases hold.
const WIDE = /[\u2e80-\u303e\u3041-\u33ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]/;

/** A row of the table as the cells across it: the second cell of a wide character is empty, a blank one is `" "`. */
function cellsOf({ text, padded }, cols) {
  const cells = [...text].flatMap((character) => (WIDE.test(character) ? [character, ""] : [character]));
  if (cells.length > cols) throw new Error(`${JSON.stringify(text)} is wider than ${cols} columns`);
  return [...cells, ...Array(cols - cells.length).fill(padded ? "" : " ")];
}

/** The rows of a case: each a text, or `{ text, wrapped, padded }`. */
const screen = (cols, rows) => ({ cols, rows: rows.map((row) => (typeof row === "string" ? { text: row } : row)) });
/** A terminal 24 columns wide. */
const at24 = (...rows) => screen(24, rows);
const wrap = (text) => ({ text, wrapped: true });

/** `shown` with `thumb` in the last column, where a full-screen program draws its scrollbar. */
function withThumb({ cols, rows }, thumb = "█") {
  return { cols, rows: rows.map((row) => ({ ...row, text: cellsOf(row, cols).slice(0, -1).join("") + thumb })) };
}

/** `shown` as a terminal `cols` wide shows it once it has soft-wrapped each row: a wide character that does not fit a
 * row's last column moves to the next row and leaves that column padded. */
function narrowed(shown, cols) {
  const rows = shown.rows.flatMap((source) => {
    const cells = cellsOf(source, shown.cols);
    const out = [];
    let current = [];
    const push = (padded) => {
      const text = current.join("");
      out.push({ text: padded ? text : text.trimEnd(), ...(out.length > 0 && { wrapped: true }), ...(padded && { padded }) });
    };
    for (let i = 0; i < cells.length; ) {
      const width = cells[i + 1] === "" ? 2 : 1;
      if (current.length + width > cols) {
        push(current.length < cols);
        current = [];
      }
      current.push(...cells.slice(i, i + width));
      i += width;
    }
    push(false);
    return out;
  });
  return { cols, rows };
}

/** `texts` as a ruled table 80 columns wide, its first `header` rows ruled off from the rest. */
function ruled(texts, header = 0) {
  const widths = texts[0].split("│").slice(1, -1).map((cell) => cell.length);
  const rule = (left, mid, right) => left + widths.map((width) => "─".repeat(width)).join(mid) + right;
  const body = header > 0 ? [...texts.slice(0, header), rule("├", "┼", "┤"), ...texts.slice(header)] : texts;
  return screen(80, [rule("┌", "┬", "┐"), ...body, rule("└", "┴", "┘")]);
}

// A table as Claude Code draws one: each cell padded with a blank on both sides, and text too long for its cell wrapped
// inside it, filling the cell before it breaks.
const TABLE_ROWS = [
  "┌──────┬──────────────────────────────────────────────┬──────────────────────────────────────────────┐",
  "│ 主色 │ http://localhost:5480/gallery.html?scenario= │ http://localhost:5480/gallery.html?scenario= │",
  "│ (45% │ focus-context-tooltip-limit&theme=light&lang │ focus-context-tooltip-limit&theme=dark&lang= │",
  "│ )    │ =zh-Hans                                     │ zh-Hans                                      │",
  "├──────┼──────────────────────────────────────────────┼──────────────────────────────────────────────┤",
  "│ 辅色 │ http://localhost:5480/gallery.html?s=a&la    │ see                                          │",
  "│      │ ng=en                                        │ http://localhost:5480/gallery.html?scenario= │",
  "│      │                                              │ x&theme=dark                                 │",
  "└──────┴──────────────────────────────────────────────┴──────────────────────────────────────────────┘",
];

const FILLED = "http://localhost:3000/api?id=12345";
const LISTED = "http://localhost:3000/web/ap";
/** A table that rules off its header alone, so its body is one record however many it lists. */
const listed = (next) => ruled([`│ Name │ ${"URL".padEnd(LISTED.length)} │`, `│ web  │ ${LISTED} │`, `│ docs │ ${next.padEnd(LISTED.length)} │`], 1);
/** A record of `count` rows of a ruled table, `first` in the first and 40 of `filler`'s letter in each other. */
const record = (count, first, filler) => ruled(Array.from({ length: count }, (_, i) => `│ a │ ${i === 0 ? first : filler(i).repeat(40)} │`));
const WIDE_RULE = (left, mid, right) => `${left}${"─".repeat(8)}${mid}${"─".repeat(26)}${right}`;

const INPUTS = [
  // Where an address starts and ends, each on a row of its own width.
  ...[
    ["ends at a full-width bracket", "看 http://localhost:5301/a.html?s=x（加&t=d"],
    ["ends at a CJK character", "http://localhost:5301/a.html看深色"],
    ["leaves trailing punctuation out", "see http://a.dev/x, then http://a.dev/y?!"],
    ["ends at quotes and brackets", '"http://a.dev/q" <http://a.dev/r> {http://a.dev/s}'],
    ["takes an IPv6 host with a port and a path", "open http://[::1]:59302/remote.txt now"],
    ["takes an IPv6 host with a port", "Local: http://[::1]:5173"],
    ["ends at an IPv6 host's bracket", "Local: http://[::1]"],
    ["takes an IPv6 host in parentheses", "(http://[::]:4000/)"],
    ["leaves a period after an IPv6 host out", "http://[fe80::1]."],
    ["leaves a bracket that closes no host out", "http://a.dev/x]"],
    ["takes a scheme in upper case", "HTTP://A.DEV/x"],
    ["takes no other scheme, no bare host and no non-ASCII one", "http://例え.jp https:// ftp://a.dev file:///tmp/x www.a.dev"],
    ["is measured in cells past a double-width character", "看 http://a.dev/x, ok"],
    ["takes the highest port there is", "http://a.dev:65535/"],
    ["takes no port out of range", "http://a.dev:99999/"],
  ].map(([rule, text]) => ({ rule, ...screen(100, [text]) })),
  {
    rule: "keeps a numeric host as written",
    ...screen(100, ["see http://127.1/ now"]),
    ios: [{ url: "http://127.1/", cells: [[1, 4, 13]] }],
    difference: "The desktop drops a match whose host `new URL` rewrites (`127.1` to `127.0.0.1`); the app keeps it and opens what is written.",
  },

  // Rows the program broke.
  { rule: "joins a break at the last column", ...at24("see http://a.dev/x?l=zh-", "  Hans and more") },
  { rule: "joins a break short of the last column", ...at24("http://a.dev/sel-", "  account&x=1") },
  { rule: "measures a joined address in cells past a double-width character", ...at24("看http://a.dev/xyzxyzxyz", "  &t=1") },
  { rule: "chains over every row that reaches the last column", ...at24("http://a.dev/aaaaaaaaaaa", "  bbbbbbbbbbbbbbbbbbbbbb", "  cc") },
  { rule: "joins the first address of a row that reaches the last column", ...at24("http://a.b/http://c.d/xx", "  yy") },
  { rule: "leaves an address inside another one's continuation to the outer one", ...at24("see http://a.b/xxxxxxxxx", "  web/http://c.d/yyyyyyy", "  zz") },
  { rule: "finds the address a row ends and the one it starts", ...at24("http://a.dev/aaaaaaaaaaa", "  bb http://c.dev/cccccc", "  dd") },
  { rule: "stops before a separate word short of the width", ...at24("http://a.dev/x", "  Hans") },
  { rule: "stops before a longer separate word", ...at24("http://a.dev/docs", "  frame") },
  { rule: "stops before the next row's own address", ...at24("http://a.dev/x", "  http://b.dev/y") },
  { rule: "stops before a list item", ...at24("http://a.dev/?l=zh-Hans", "  - Show it") },
  { rule: "stops before a numbered item", ...at24("http://a.dev/?l=zh-Hans", "  1. Show it") },
  { rule: "stops before a lettered item", ...at24("http://a.dev/?l=zh-Hans", "  b. Show it") },
  { rule: "stops before a roman-numbered item", ...at24("http://a.dev/?l=zh-Hans", "  iv. Show it") },
  { rule: "stops before an upper-case item", ...at24("http://a.dev/?l=zh-Hans", "  IV. Show it") },
  { rule: "stops where other text follows on its row", ...at24("http://a.dev/sel- now", "  account&x=1") },
  { rule: "stops at a border after it", ...at24("http://a.dev/sel-│", "  account&x=1") },
  { rule: "stops at an empty row", ...at24("http://a.dev/xxxxxxxxxxx", "") },
  { rule: "stops at a delimiter", ...at24("http://a.dev/xxxxxxxxxxx", "  (Hans)") },
  { rule: "stops at a shell prompt at the left edge", ...at24("http://localhost:5/r", "me@mac-mini ~ %") },
  { rule: "stops at a path at the left edge", ...at24("http://a.dev/x", "docs/a-b&c=d") },
  { rule: "ends at the indent of the terminal's own wrap", ...at24("http://a.dev/xxxxxxxxxxx", wrap("  Hans")) },
  { rule: "joins a short address onto a word after a mark", ...at24("http://a.dev/sel-", "  Hans") },
  { rule: "joins a continuation that is no plain word", ...at24("http://a.dev/docs", "  frame.html?x=1") },
  { rule: "joins up to a sentence's end", ...at24("http://a.dev/sel-", "  Hans. Next") },
  { rule: "joins a lower-case word that ends a sentence", ...at24("http://a.dev/sel-", "  mid. Next") },
  { rule: "chains a short break over every row that carries it on", ...at24("http://a.dev/sel-", "  account&theme=", "  light&lang=zh-Hans") },
  { rule: "stops a short chain at a separate word", ...at24("http://a.dev/docs", "  frame.html", "  today") },

  // Rows the terminal wrapped.
  { rule: "takes a wrapped address whole", ...at24("see http://a.dev/xxxxxxx", wrap("yyyy and more")) },
  { rule: "joins output replayed into a narrower terminal", ...screen(20, ["  https://ex.dev/aaa", wrap("aaaaaa"), "  bbb/ccc next"]) },
  { rule: "joins a continuation that is no plain word after a wrap", ...screen(20, ["  https://ex.dev/aaa", wrap("aaaaaa"), "  b.html"]) },
  { rule: "stops where a wrapped line stops short and a word follows", ...screen(20, ["some prose words to ", wrap("see https://a.dev/x"), "  Next thing"]) },
  {
    rule: "joins over every row though a wrapped piece stops short",
    ...screen(30, ["  https://example.com/aaaaaaaa", wrap("a/bbbbbbb"), "  bbb/cccccccccc/01234 next"]),
  },
  { rule: "joins at the width though a longer wrapped line is in its block", ...at24("http://a.dev/aaaaaaaaaaa", "  bbb", "a line that fills up row", wrap("and goes on")) },
  { rule: "stops short of the width before a word", ...screen(60, ["  https://github.com/org/repo/commit/0123456789ab", "  cdef0123 next"]) },

  // Tables.
  { rule: "joins an address wrapped inside a table cell, in every column", ...screen(110, TABLE_ROWS) },
  {
    rule: "stops a cell's address at a row border",
    ...screen(110, [TABLE_ROWS[1], TABLE_ROWS[4], "│ more │ focus-context                                │ x                                            │"]),
  },
  {
    rule: "stops a cell's address short of the cell's end before a word",
    ...screen(110, [
      "│ a    │ http://localhost:5480/gallery.html           │ b                                            │",
      "│      │ today                                        │                                              │",
    ]),
  },
  { rule: "joins in a table row the terminal wrapped after it narrowed", ...narrowed(screen(120, TABLE_ROWS.slice(0, 5)), 60) },
  {
    rule: "joins in a table row wrapped where a wide character left a padded column",
    ...narrowed(
      screen(40, [WIDE_RULE("┌", "┬", "┐"), "│ 一二三 │ http://a.dev/aaaaaaaaaaa │", "│        │ bbbbbbbbbbbb             │", WIDE_RULE("└", "┴", "┘")]),
      5,
    ),
  },
  { rule: "joins a word onto an address that fills its cell in a ruled record", ...ruled([`│ id │ ${FILLED} │`, `│    │ ${"678".padEnd(FILLED.length)} │`]) },
  { rule: "leaves a filled address alone in a box", ...screen(80, [`┌${"─".repeat(33)}┐`, "│ Docs: http://localhost:3000/api │", "│ Press q to quit                 │", `└${"─".repeat(33)}┘`]) },
  { rule: "leaves a filled address alone where records are not ruled apart", ...screen(80, [`│ id │ ${FILLED} │`, `│    │ ${"678".padEnd(FILLED.length)} │`]) },
  {
    rule: "leaves a filled address alone before a record with its own",
    ...screen(80, ["│ Name │ URL                          │", "│ web  │ http://localhost:3000/web/ap │", "│ docs │ https://x.dev                │"]),
  },
  { rule: "joins no filled address onto a row that starts its own", ...listed("https://x.dev") },
  // A limit of the desktop's, not a wish: the body is one record, so the next record's word is taken along.
  { rule: "takes the next record's word where only the header is ruled off", ...listed("pending") },
  { rule: "takes a record taller than the rows read around it as not ruled", ...record(30, `http://a.dev/${"a".repeat(26)}-`, (i) => String.fromCharCode(98 + (i % 20))) },
  { rule: "joins in a box where the piece ends in a mark", ...screen(40, ["│ see http://a.dev/sel- │", "│ account&x=1           │"]) },
  { rule: "stops a cell's address before a list item", ...ruled([`│ a │ ${"http://a.dev/?l=zh-Hans".padEnd(30)} │`, `│   │ ${"- item".padEnd(30)} │`]) },
  { rule: "stops a cell's address before a numbered item", ...ruled([`│ a │ ${"http://a.dev/?l=zh-Hans".padEnd(30)} │`, `│   │ ${"1. item".padEnd(30)} │`]) },
  { rule: "ends a cell's address where the borders stand at other columns", ...screen(80, [`│ id   │ ${FILLED} │`, `│      │ ${"x".padEnd(FILLED.length)}│`]) },
  { rule: "ends a cell's address where a cell holds a border of its own", ...screen(80, [`│ id   │ ${FILLED} │`, `│      │ ab │ ${"x".padEnd(FILLED.length - 5)} │`]) },
  { rule: "joins no row outside a table onto a cell's address", ...screen(40, ["│ x │ http://a.dev/sel- │", "  account&x=1"]) },
  { rule: "stops at 2048 characters, each row counted at the terminal's width", ...record(26, `http://a.dev/${"a".repeat(27)}`, () => "b") },

  // Beside a scrollbar's thumb.
  { rule: "joins beside a thumb", ...withThumb(at24("see http://a.dev/sel-", "  account&x=1 more")) },
  { rule: "chains over every row that carries a thumb", ...withThumb(at24("http://a.dev/sel-", "  account&theme=", "  light&lang=zh-Hans")) },
  {
    rule: "joins a paragraph's address beside a thumb",
    ...withThumb(screen(107, [
      "     A plain paragraph: see http://localhost:5180/gallery.html?scenario=sidebar-console-",
      "     session-menu-handoff-and-more&theme=light&lang=zh-Hans for details.",
    ])),
  },
  {
    rule: "joins a bullet item's address beside a thumb",
    ...withThumb(screen(107, ["     • 项目会话： http://localhost:5180/gallery.html?scenario=sidebar-session-menu-", "     handoff&theme=light&lang=zh-Hans"])),
  },
  { rule: "stops before a separate word beside a thumb", ...withThumb(at24("http://a.dev/x", "  Hans")) },
  { rule: "stops where other text follows on its row beside a thumb", ...withThumb(at24("http://a.dev/sel- now", "  account&x=1")) },
  { rule: "takes a border in the last column for no thumb", ...withThumb(at24("http://a.dev/sel-", "  account&x=1"), "│") },
  { rule: "takes a block element that text runs into for no thumb", ...at24("http://a.dev/sel-aaaaaa█", "  account&x=1") },
  { rule: "joins a filled address in a ruled table with a thumb on every row", ...withThumb(ruled([`│ id │ ${FILLED} │`, `│    │ ${"678".padEnd(FILLED.length)} │`])) },
];

/** The addresses the desktop finds on `rows`, each with its cells. It gives the cells of all of them together and, apart
 * from those, the addresses the program broke with where each stands, so the cells are told apart here. Throws where the
 * two do not account for each other. */
function addressesOf({ brokenUrlsAt, linkSegmentsIn, TERMINAL_URL_REGEX }, cols, rows, rule) {
  const fail = (message) => {
    throw new Error(`${rule}: ${message}`);
  };
  const read = (y) => rows[y - 1];
  const segments = linkSegmentsIn(read, 1, rows.length);
  const textOf = (cells) => cells.map(({ y, col, width }) => rows[y - 1].cells.slice(col, col + width).join("")).join("");
  const broken = new Map();
  for (let y = 1; y <= rows.length; y++) {
    if (!isDeepStrictEqual(linkSegmentsIn(read, y, y), segments.filter((segment) => segment.y === y))) fail(`row ${y} read alone has other cells`);
    for (const { url, range } of brokenUrlsAt(read, y)) {
      const inside = segments.filter(
        (segment) =>
          (segment.y > range.start.y || (segment.y === range.start.y && segment.col >= range.start.x - 1)) &&
          (segment.y < range.end.y || (segment.y === range.end.y && segment.col + segment.width <= range.end.x)),
      );
      broken.set(url, new Set([...(broken.get(url) ?? []), ...inside]));
    }
  }
  const addresses = [];
  const claimed = new Set();
  for (const [url, pieces] of broken) {
    let cells = [];
    // In reading order; the same address twice is cut where its text is whole.
    for (const segment of segments.filter((each) => pieces.has(each))) {
      cells.push(segment);
      claimed.add(segment);
      if (textOf(cells) === url) {
        addresses.push({ url, cells });
        cells = [];
      }
    }
    if (cells.length > 0) fail(`the pieces of ${url} do not spell it`);
  }
  // The rest stand on one line each, over the terminal's own wrap.
  const lines = [];
  for (const segment of segments.filter((each) => !claimed.has(each))) {
    const last = lines.at(-1)?.at(-1);
    if (last && last.col + last.width === cols && segment.y === last.y + 1 && segment.col === 0 && rows[segment.y - 1].wrapped) {
      lines.at(-1).push(segment);
    } else lines.push([segment]);
  }
  for (const cells of lines) {
    const url = textOf(cells);
    if (TERMINAL_URL_REGEX.exec(url)?.[0] !== url) fail(`${JSON.stringify(url)} is not one address`);
    addresses.push({ url, cells });
  }
  return addresses
    .sort((a, b) => a.cells[0].y - b.cells[0].y || a.cells[0].col - b.cells[0].col)
    .map(({ url, cells }) => ({ url, cells: cells.map(({ y, col, width }) => [y, col, width]) }));
}

/** The table as the desktop's functions answer it now. */
export async function regenerate() {
  const { runnerImport } = await import("vite");
  const { module } = await runnerImport(linksModule, { configFile: false, root: uiDir, mode: "production", logLevel: "error" });
  const cases = INPUTS.map(({ rule, cols, rows, ios, difference }) => {
    const read = rows.map((row) => ({ cells: cellsOf(row, cols), wrapped: row.wrapped ?? false, ...(row.padded && { padded: true }) }));
    return {
      rule,
      cols,
      rows,
      addresses: addressesOf(module, cols, read, rule),
      ...(ios !== undefined && { ios, difference }),
    };
  });
  return {
    description: "The web addresses the desktop window finds in the plain text of a terminal's rows (packages/ui/src/terminal/links/terminalLinks.ts), which the iOS app ports. Generated by apps/ios/scripts/terminal-link-cases.mjs, which says what each field is, held to a fresh run by terminal-link-cases.test.mjs, and run through the port by a Swift test of the app (WebLinksCaseTests), so the two cannot drift.",
    cases,
  };
}

/** The table as committed: a case to a line. */
export const format = (table) =>
  `{\n  "description": ${JSON.stringify(table.description)},\n  "cases": [\n${table.cases.map((entry) => `    ${JSON.stringify(entry)}`).join(",\n")}\n  ]\n}\n`;

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  writeFileSync(TABLE, format(await regenerate()));
  process.exit(0);
}
