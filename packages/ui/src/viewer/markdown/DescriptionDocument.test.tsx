// @vitest-environment jsdom
import { act } from "react";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";

import { stubWindow } from "../../appTestSupport";
import { ThemeProvider } from "../../preferences/theme";
import { mountHost } from "../../test/mountHost";
import { DescriptionMarkdown } from "../../components/text/TextMarkdown";
import { DescriptionDocument } from "./DescriptionDocument";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const TAGS = new Set(["strong", "em", "del", "code", "a", "table", "h4", "h5", "h6", "blockquote", "hr", "pre", "th", "td"]);

/** What `node` shows, written so that two ways of marking the same thing up read alike: `|` between blocks and `¶` for the
 * gap of a blank line. */
function shown(node: Node): string {
  const write = (at: Node): string => {
    if (at.nodeType === Node.TEXT_NODE) return at.textContent!;
    const element = at as Element;
    const tag = element.tagName.toLowerCase();
    if (tag === "svg" || tag === "annotation" || tag === "mrow") return "";
    if (tag === "input") return (element as HTMLInputElement).checked ? "☑" : "☐";
    const inner = [...element.childNodes].map(write).join("");
    const gap = element.matches("[data-gap], .mt-2") ? "¶" : "";
    if (TAGS.has(tag)) return `${gap}<${tag}>${inner}</${tag}>`;
    return ["p", "li", "ul", "ol"].includes(tag) || element.matches(".block") ? `|${gap}${inner}|` : `${gap}${inner}`;
  };
  // A list's first text is a box of its own in one and not in the other.
  return write(node).replace(/(•|\d+\.) \|+/g, "$1 ").replace(/[|¶]*\|[|¶]*/g, (run) => (run.includes("¶") ? "|¶" : "|")).replace(/^\||\|$/g, "").replace(/ $/, "");
}

/** The description once its renderer is loaded. */
async function describeText(text: string): Promise<HTMLElement> {
  const host = mountHost(<ThemeProvider><DescriptionDocument text={text} /></ThemeProvider>);
  await act(async () => {});
  expect(host.querySelector("[data-markdown-document]")).not.toBeNull();
  return host;
}

// The renderer loads lazily; loaded here, it is there at the first look.
beforeAll(async () => void (await import("./MarkdownDocument")));
beforeEach(() => stubWindow());

describe("ordinary text", () => {
  // Every rule of the short texts is held for descriptions by the shared case table
  // (`apps/ios/scripts/text-markdown-cases.json`); here, that both draw it alike.
  it.each([
    "**注意：**文字 `a_b` ~~c~~ [d](https://example.com)",
    "a\nb\n\nc",
    "前\n- a\n- **b**\n  1. c\n  2. d\n\n后",
    "价格*1、送料*2\n24. Dezember\n31. Dezember",
  ])("draws %j as the short texts do", async (text) => {
    expect(shown(await describeText(text))).toBe(shown(mountHost(<DescriptionMarkdown text={text} links />)));
  });

  it.each([
    ["数量 >5\n>=3 时提醒\n>5 人", "数量 >5\n>=3 时提醒\n>5 人"],
    ["费用 $5、**$6** 和 $7", "费用 $5、<strong>$6</strong> 和 $7"],
    ["放在 C:\\_work\\*.log 里", "放在 C:\\_work\\*.log 里"],
    ["见 https://example.com/a。然后**继续**", "见 <a>https://example.com/a</a>。然后<strong>继续</strong>"],
    ["见(https://example.com/a)。", "见(<a>https://example.com/a</a>)。"],
    ["https://example.com/wiki/Café_au_lait", "<a>https://example.com/wiki/Café_au_lait</a>"],
    ["https://example.com에서 확인", "<a>https://example.com</a>에서 확인"],
    ["https://example.com/c، ثم", "<a>https://example.com/c</a>، ثم"],
    ["a $$ b", "a $$ b"],
    ["$$ 100 off\nb", "$$ 100 off\nb"],
    ["$$\nx", "$$\nx"],
    ["C:\\work\\\nb", "C:\\work\\\nb"],
    ["见$$，再看$A", "见$$，再看$A"],
    ["a $$5，b$，c", "a $$5，b$，c"],
    ["[注]: 请先备份", "[注]: 请先备份"],
    ["见[注]。\n\n[注]: 请先备份", "见[注]。|¶[注]: 请先备份"],
    ["[^1]: 只看一次", "[^1]: 只看一次"],
    ["- **a** *b*\n- c", "• <strong>a</strong> <em>b</em>|• c"],
    ["> a\n>\n> - 5 度", "<blockquote>|a|¶- 5 度|</blockquote>"],
    ["<path> 和 <foo:bar>", "<path> 和 <foo:bar>"],
  ])("keeps %j as it reads", async (text, expected) => {
    expect(shown(await describeText(text))).toBe(expected);
  });
});

it("keeps the backslashes and marks of a long line of paths", async () => {
  const text = `D:\\${"_a*\\ ".repeat(4000)}${"C:\\_b ".repeat(4000)}`.trim();
  expect((await describeText(text)).textContent).toBe(text);
});

describe("what an agent wrote is not trusted", () => {
  it("shows HTML as text, opens no script and requests no image", async () => {
    const host = await describeText('<img src="https://example.com/a.png" onerror="b">\n\n<script>c</script>\n\n[d](javascript:e) ![f](https://example.com/g.png)');
    expect(host.querySelector("img, script, a")).toBeNull();
    expect(host.textContent).toContain('<img src="https://example.com/a.png" onerror="b">');
    expect(host.textContent).toContain("<script>c</script>");
    expect(host.textContent).toContain("d f");
  });
});

it("takes the direction of its own text and draws its headings from the level given", async () => {
  const host = mountHost(<ThemeProvider><DescriptionDocument muted headingLevel={6} text={"# שלום\n\n| a |\n|---|"} /></ThemeProvider>);
  await act(async () => {});
  expect(host.querySelector("h6")?.getAttribute("dir")).toBe("rtl");
  expect(host.querySelector("[data-markdown-document]")?.getAttribute("dir")).toBe("rtl");
  expect(host.querySelector(".report-markdown")?.classList.contains("text-app-muted")).toBe(true);
});
