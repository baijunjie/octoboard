import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { DOCS_LINKS, docsUrl } from "@octoboard/ui/docs-links";
import { FALLBACK_LANGUAGE, LANGUAGES } from "@octoboard/ui/languages";
import siteConfig, { docsSegment } from "../site.config.ts";

// The application links to these pages and sections by address (`packages/ui/src/docsLinks.ts`), a copy that only this
// test holds to the pages.
const pageFile = (language: string, page: string) =>
  fileURLToPath(new URL(`./content/docs/${language === FALLBACK_LANGUAGE ? "" : `${language}/`}${page}.mdx`, import.meta.url));

/** The id Starlight gives a heading: its text lowercased, punctuation dropped and spaces made hyphens. */
const slug = (heading: string) => heading.trim().toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, "").replace(/\s/g, "-");
const headings = (source: string) => source.split("\n").filter((line) => /^#{1,6} /.test(line)).map((line) => line.replace(/^#+ /, ""));
const anchorSpan = (anchor: string) => `<span id="${anchor}"></span>`;

const links = Object.entries(DOCS_LINKS) as [string, { page: string; anchor?: string }][];

test("the English fallback is spelled as the application's helper spells it", () => {
  assert.equal(FALLBACK_LANGUAGE, "en");
  for (const [, link] of links) assert.equal(new URL(docsUrl(siteConfig.origin, "en", link)).pathname.split("/")[1], docsSegment);
});

test("every link's address is under the segment the docs are served at, with the language's tag for a translation", () => {
  for (const [name, link] of links) {
    for (const language of LANGUAGES) {
      const path = new URL(docsUrl(siteConfig.origin, language, link)).pathname.split("/").filter(Boolean);
      const expected = language === FALLBACK_LANGUAGE ? [docsSegment, link.page] : [docsSegment, language, link.page];
      assert.deepEqual(path, expected, `${name} in ${language}`);
    }
  }
});

test("every link's page exists in English, which stands in for a language that has not translated it", () => {
  for (const [name, link] of links) {
    assert.ok(existsSync(pageFile(FALLBACK_LANGUAGE, link.page)), name);
  }
});

test("the English page has a heading whose id is the anchor, and no element repeating it", () => {
  for (const [name, link] of links) {
    if (!link.anchor) continue;
    const source = readFileSync(pageFile(FALLBACK_LANGUAGE, link.page), "utf8");
    assert.ok(headings(source).some((heading) => slug(heading) === link.anchor), `${name}: no heading with the id ${link.anchor}`);
    assert.ok(!source.includes(anchorSpan(link.anchor)), `${name}: the id ${link.anchor} is also an element`);
  }
});

test("each translation carries the anchor as an element right before a heading", () => {
  for (const [name, link] of links) {
    if (!link.anchor) continue;
    for (const language of LANGUAGES.filter((one) => one !== FALLBACK_LANGUAGE)) {
      const file = pageFile(language, link.page);
      if (!existsSync(file)) continue;
      const source = readFileSync(file, "utf8");
      assert.equal(source.split(anchorSpan(link.anchor)).length - 1, 1, `${name} in ${language}: the anchor appears once`);
      assert.ok(source.includes(`${anchorSpan(link.anchor)}\n\n## `), `${name} in ${language}: no heading right after the anchor`);
    }
  }
});
