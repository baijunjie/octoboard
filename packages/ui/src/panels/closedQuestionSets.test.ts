// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";

import { PREFERENCE_KEYS } from "../preferences/preferenceKeys";
import { closedQuestionSetsPreference, closeQuestionSet, reopenQuestionSet } from "./closedQuestionSets";

afterEach(() => {
  closedQuestionSetsPreference.set([]);
  localStorage.clear();
});

it("records a closed set once, most recent last, and takes it off again when it is reopened", () => {
  closeQuestionSet("a");
  closeQuestionSet("b");
  closeQuestionSet("a");
  expect(closedQuestionSetsPreference.get()).toEqual(["b", "a"]);
  reopenQuestionSet("b");
  expect(closedQuestionSetsPreference.get()).toEqual(["a"]);
  reopenQuestionSet("never-closed");
  expect(closedQuestionSetsPreference.get()).toEqual(["a"]);
});

it("keeps the 200 most recent closed sets", () => {
  for (let i = 0; i < 205; i++) closeQuestionSet(`set-${i}`);
  const kept = closedQuestionSetsPreference.get();
  expect(kept).toHaveLength(200);
  expect(kept[0]).toBe("set-5");
  expect(kept.at(-1)).toBe("set-204");
});

it("is stored under its key, and removes the entry when no set is closed", () => {
  closeQuestionSet("a");
  expect(JSON.parse(localStorage.getItem(PREFERENCE_KEYS.closedQuestionSets)!)).toEqual(["a"]);
  reopenQuestionSet("a");
  expect(localStorage.getItem(PREFERENCE_KEYS.closedQuestionSets)).toBeNull();
});
