// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";

import { PREFERENCE_KEYS } from "../preferences/preferenceKeys";
import { collapsedQuestionSetsPreference, collapseQuestionSet, expandQuestionSet } from "./collapsedQuestionSets";

afterEach(() => {
  collapsedQuestionSetsPreference.set([]);
  localStorage.clear();
});

it("records a collapsed set once, most recent last, and takes it off again when it is expanded", () => {
  collapseQuestionSet("a");
  collapseQuestionSet("b");
  collapseQuestionSet("a");
  expect(collapsedQuestionSetsPreference.get()).toEqual(["b", "a"]);
  expandQuestionSet("b");
  expect(collapsedQuestionSetsPreference.get()).toEqual(["a"]);
  expandQuestionSet("never-collapsed");
  expect(collapsedQuestionSetsPreference.get()).toEqual(["a"]);
});

it("keeps the 200 most recent collapsed sets", () => {
  for (let i = 0; i < 205; i++) collapseQuestionSet(`set-${i}`);
  const kept = collapsedQuestionSetsPreference.get();
  expect(kept).toHaveLength(200);
  expect(kept[0]).toBe("set-5");
  expect(kept.at(-1)).toBe("set-204");
});

it("is stored under its key, and removes the entry when no set is collapsed", () => {
  collapseQuestionSet("a");
  expect(JSON.parse(localStorage.getItem(PREFERENCE_KEYS.collapsedQuestionSets)!)).toEqual(["a"]);
  expandQuestionSet("a");
  expect(localStorage.getItem(PREFERENCE_KEYS.collapsedQuestionSets)).toBeNull();
});

it("takes over the sets whose earlier Questions panel was closed, once, when none is stored yet", async () => {
  localStorage.setItem(PREFERENCE_KEYS.closedQuestionSets, JSON.stringify(["old"]));
  vi.resetModules();
  const fresh = await import("./collapsedQuestionSets");
  expect(fresh.collapsedQuestionSetsPreference.get()).toEqual(["old"]);
  expect(localStorage.getItem(PREFERENCE_KEYS.closedQuestionSets)).toBeNull();
  expect(JSON.parse(localStorage.getItem(PREFERENCE_KEYS.collapsedQuestionSets)!)).toEqual(["old"]);
});
