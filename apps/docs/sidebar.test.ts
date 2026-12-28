import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import test from "node:test";
import { LANGUAGES } from "@octoboard/ui/languages";
import { sidebar } from "./sidebar.ts";

interface Group {
  label: string;
  translations: Record<string, string>;
  items: (string | Group)[];
}

const docs = new URL("./src/content/docs/", import.meta.url);
const isGroup = (item: unknown): item is Group => typeof item === "object" && item !== null && "items" in item;
const topGroups = (sidebar as unknown[]).filter(isGroup);
const slugsOf = (group: Group): string[] => group.items.flatMap((item) => (isGroup(item) ? slugsOf(item) : [item]));
const featuresGroup = topGroups.find((group) => group.label === "Features");
const subgroups = (featuresGroup?.items ?? []).filter(isGroup);
const featureSlugs = featuresGroup ? slugsOf(featuresGroup) : [];

const pageExists = (directory: string, slug: string) => existsSync(new URL(`${directory}${slug}.mdx`, docs)) || existsSync(new URL(`${directory}${slug}.md`, docs));
const pagesIn = (directory: string) =>
  readdirSync(new URL(directory, docs))
    .filter((file) => /\.mdx?$/.test(file))
    .map((file) => `features/${file.replace(/\.mdx?$/, "")}`)
    .sort();

test("the sidebar has a Features group of six subgroups, and no page appears in it twice", () => {
  assert.ok(featuresGroup, "a top-level group labelled Features");
  assert.equal(subgroups.length, 6);
  assert.equal(featuresGroup.items.length, 6, "the group holds only its subgroups");
  assert.equal(featureSlugs.length, 22);
  assert.equal(new Set(featureSlugs).size, featureSlugs.length);
  const all = topGroups.flatMap(slugsOf);
  assert.equal(new Set(all).size, all.length, "a page is listed once in the whole sidebar");
});

test("Start here introduces collaboration immediately after the introduction, and Features precedes remote setup", () => {
  assert.deepEqual(topGroups.map(({ label }) => label), ["Start here", "Installation", "Features", "Remote connections"]);
  assert.deepEqual(topGroups[0]?.items, ["index", "first-collaboration", "your-system"]);
});

test("the iOS installation and Direct connection guides are in their respective sidebar groups", () => {
  for (const [label, slug] of [["Installation", "install/ios"], ["Remote connections", "direct-connection"]]) {
    const group = topGroups.find((candidate) => candidate.label === label);
    assert.ok(group, label);
    assert.ok(slugsOf(group).includes(slug), `${slug} is listed in ${label}`);
  }
});

test("every sidebar page is translated and every feature guide is listed in each language", () => {
  const listed = [...featureSlugs].sort();
  const all = topGroups.flatMap(slugsOf);
  for (const language of LANGUAGES) {
    const directory = language === "en" ? "" : `${language}/`;
    for (const slug of all) assert.ok(pageExists(directory, slug), `${slug} has no ${language} page`);
    assert.deepEqual(pagesIn(`${directory}features/`), listed, language);
  }
});

test("every group is labelled in every language of the application, with English as its own label", () => {
  for (const group of [...topGroups, ...subgroups]) {
    assert.deepEqual(Object.keys(group.translations).sort(), [...LANGUAGES].sort(), group.label);
    assert.equal(group.label, group.translations.en);
  }
});
