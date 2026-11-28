// The Markdown of short texts. Every case both ends read alike is in the shared table
// (`apps/ios/scripts/text-markdown-cases.json`), held to this module by a test beside it; here is what the rules are for.
import { describe, expect, it } from "vitest";

import { type InlineNode, linesWithoutInlineMarks, parseInline, parseText, type TextBlock, withoutMarks } from "./textMarkdown";

/** The nodes as tagged text, so an expectation reads as what is drawn. */
const drawn = (nodes: readonly InlineNode[]): string =>
  nodes.map((node) => {
    if (node.kind === "text") return node.text;
    if (node.kind === "code") return `<code>${node.text}</code>`;
    return `<${node.kind}${node.kind === "link" && node.href !== undefined ? ` ${node.href}` : ""}>${drawn(node.children)}</${node.kind}>`;
  }).join("");
const blocks = (list: readonly TextBlock[]): unknown[] =>
  list.map((block) => (block.kind === "text" ? drawn(block.children) : { start: block.start, items: block.items.map(blocks) }));

describe("the inline marks", () => {
  it("draws bold, italic, strikethrough, code and links, nested as written", () => {
    expect(drawn(parseInline("**a *b*** ~~c~~ `d*` [**e**](https://example.com)"))).toBe("<strong>a <emphasis>b</emphasis></strong> <strike>c</strike> <code>d*</code> <link https://example.com><strong>e</strong></link>");
  });

  it.each([
    ["**可能误报：** 文字", "<strong>可能误报：</strong> 文字"],
    ["**可能误报：**文字", "<strong>可能误报：</strong>文字"],
    ["他说**“可以”**了", "他说<strong>“可以”</strong>了"],
    ["auf **„Speichern“** und **»Ja«**", "auf <strong>„Speichern“</strong> und <strong>»Ja«</strong>"],
    ["见**（附录）**一节，**甲：**一", "见<strong>（附录）</strong>一节，<strong>甲：</strong>一"],
  ])("closes marks that touch Chinese punctuation: %s", (text, expected) => {
    expect(drawn(parseInline(text))).toBe(expected);
  });

  it.each([
    "snake_case_name", "__init__", "a * b * c", "2*3*4", "a**b**c", "~/path and ~/other", "*.ts and *.tsx", "*.ts、*.lock", "src/**/*.ts, lib/**", "**a", "a ` b", "5* hotel",
    "姓名*（必填）、电话*（必填）", "*.*", "*.{ts,tsx} src/*", "*-spec.ts, dist/*", "*-spec.ts, test-*.ts",
    "“*”和“*”", "价格*1、送料*2", "**/*.ts、**/node_modules/**", "**/a.ts, src/**", "**/dist和**/build",
    "f(*args, **kwargs)", "* 必填", "$a*b*c$", "\\*a\\*", "a &amp; b", "https://example.com/a_b_c", "![a](https://example.com/a.png)", "<b>a</b><script>alert(1)</script>",
  ])("leaves %s as written", (text) => {
    expect(drawn(parseInline(text))).toBe(text);
    expect(withoutMarks(text)).toBe(text);
  });

  it.each(["javascript:alert(1)", "data:text/html,x", "file:///etc/passwd", "docs/a.md", "#a"])("gives a link to %s its text and no address", (href) => {
    expect(parseInline(`[a](${href})`)).toEqual([{ kind: "link", children: [{ kind: "text", text: "a" }] }]);
  });

  it("closes one asterisk before a full stop, and still opens a bold path", () => {
    expect(drawn(parseInline("This is *new*. See **src/** and **/clear**"))).toBe("This is <emphasis>new</emphasis>. See <strong>src/</strong> and <strong>/clear</strong>");
  });

  it("takes a line break for a space, except where a string may have several lines", () => {
    expect(drawn(parseInline("a \r\n\n**b\nc**"))).toBe("a <strong>b c</strong>");
    expect(withoutMarks("a\n**b**")).toBe("a b");
    expect(linesWithoutInlineMarks("a\n**b**")).toBe("a\nb");
  });

  it("gives a name its text without the marks", () => {
    expect(withoutMarks("**注意：**见 [`a`](https://example.com)")).toBe("注意：见 a");
  });
});

describe("the blocks", () => {
  it("keeps line breaks, and sets a block apart once however many blank lines precede it", () => {
    const text = parseText("a\nb\n\n\n**c**\n- d\n- e\n\nf");
    expect(blocks(text)).toEqual(["a\nb", "<strong>c</strong>", { start: undefined, items: [["d"], ["e"]] }, "f"]);
    expect(text.map((block) => block.gap)).toEqual([false, true, false, true]);
  });

  it("sets a list's items apart only where a blank line is written between them", () => {
    const [list] = parseText("- a\n- b\n\n- c");
    expect(list.kind === "list" && list.items.map(([block]) => block.gap)).toEqual([false, false, true]);
  });

  it("leaves numbers that are no sequence, and a heading's underline, as written", () => {
    for (const text of ["24. Dezember: a\n31. Dezember: b", " 24. a\n 31. b", "31. März\n31. Mai", "**a**\n---"]) expect(blocks(parseText(text))).toEqual([text]);
    expect(blocks(parseText("1. a\n1. b"))).toEqual([{ start: 1, items: [["a"], ["b"]] }]);
    expect(blocks(parseText("a\n 1. b\n 2. c"))).toEqual(["a", { start: 1, items: [["b"], ["c"]] }]);
  });

  it("reads bulleted and ordered lists, nested, from the number they start at", () => {
    expect(blocks(parseText("x:\n\n3. a\n   - b\n   - c\n4. d"))).toEqual(["x:", { start: 3, items: [["a", { start: undefined, items: [["b"], ["c"]] }], ["d"]] }]);
  });

  it("shows a task's box as its text", () => {
    expect(blocks(parseText("- [ ] a\n- [x] b"))).toEqual([{ start: undefined, items: [["[ ] a"], ["[x] b"]] }]);
  });

  it.each(["2026. 年", "始于\n2026. 年", "- 5 度", "1.", "-", "a\n-", "* 仅供参考", "-a\n-b", "1.2.3\n1.2.4"])("reads no list in %j", (text) => {
    expect(blocks(parseText(text))).toEqual([text]);
  });

  it.each(["# a **b**", "| a | b |\n|---|---|\n| **c** | d |", "> **a**", "```\n**a**\n```", "---"])("shows %j as written", (text) => {
    expect(blocks(parseText(text))).toEqual([text]);
  });

  it("reads no block in a place of one line", () => {
    expect(drawn(parseInline("- a\n- **b**"))).toBe("- a - <strong>b</strong>");
  });
});
