// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { questionSetContent, questionSetOf, sessionOf } from "../fixtures/builders";
import { applyDaemonEvent, createStateStore } from "../store";
import { collapsedQuestionSetsPreference } from "./collapsedQuestionSets";
import { heldQuestionDraft, updateQuestionDraft } from "./questionDrafts";
import { watchQuestionReplacements } from "./questionReplacements";

const asking = (id: string | undefined, session = "s") =>
  sessionOf(session, "c", "p", "T", id ? "waiting_user" : "idle", id ? { pending_question_set: { id, status_beneath: "idle" } } : {});

const content = (...values: string[]) => questionSetContent([{ name: "color", label: "Color", options: values.map((value) => ({ value })) }]);

function open(first: string) {
  const store = createStateStore({ sessions: new Map([["s", asking(first)]]) });
  const stop = watchQuestionReplacements(store);
  return { store, stop };
}

/** The session's record names `id` (replacing `supersedes`); with `set`, the set's content arrives too. */
function arrive(store: ReturnType<typeof createStateStore>, id: string, set?: ReturnType<typeof content>, supersedes?: string) {
  applyDaemonEvent(store, { type: "session_upserted", session: { ...asking(id), pending_question_set: { id, status_beneath: "idle", ...(supersedes && { supersedes }) } } });
  if (set) applyDaemonEvent(store, { type: "question_set", id: null, session: "s", question_set: questionSetOf(id, "s", set) });
}

beforeEach(() => collapsedQuestionSetsPreference.set([]));
afterEach(() => collapsedQuestionSetsPreference.set([]));

describe("a replacing set", () => {
  it("takes the values entered into the set it replaces, which the new set's own fields validate, and drops the old draft", () => {
    const { store } = open("q1");
    arrive(store, "q1", content("red", "blue"));
    updateQuestionDraft(store, "q1", (held) => ({ ...held, values: { color: "blue", color_note: "n", color_answer: "" } }));
    arrive(store, "q2", content("blue", "green"), "q1");
    expect(heldQuestionDraft(store, "q2").values).toMatchObject({ color: "blue", color_note: "n" });
    expect(heldQuestionDraft(store, "q1").values).toBeUndefined();
  });

  it("carries nothing for a set that replaces none, and collapses the new set's card as the replaced one's was", () => {
    collapsedQuestionSetsPreference.set(["q1"]);
    const { store } = open("q1");
    arrive(store, "q1", content("red"));
    updateQuestionDraft(store, "q1", (held) => ({ ...held, values: { color: "red", color_note: "", color_answer: "" } }));
    arrive(store, "q2", content("red"), "q1");
    expect(collapsedQuestionSetsPreference.get()).toContain("q2");
    collapsedQuestionSetsPreference.set([]);
    arrive(store, "q3", content("red"));
    expect(heldQuestionDraft(store, "q3").values).toBeUndefined();
    expect(collapsedQuestionSetsPreference.get()).toEqual([]);
  });

  it("carries what was entered through a second replacement, the set in between having been edited meanwhile", () => {
    const { store } = open("q1");
    arrive(store, "q1", content("red", "blue", "green"));
    updateQuestionDraft(store, "q1", (held) => ({ ...held, values: { color: "red", color_note: "", color_answer: "" } }));
    arrive(store, "q2", content("red", "blue", "green"), "q1");
    updateQuestionDraft(store, "q2", (held) => ({ ...held, values: { ...held.values!, color: "green" } }));
    arrive(store, "q3", content("green", "yellow"), "q2");
    expect(heldQuestionDraft(store, "q3").values).toMatchObject({ color: "green" });
    expect(heldQuestionDraft(store, "q2").values).toBeUndefined();
  });

  it("carries what was entered through two replacements before the middle set's content arrived", () => {
    const { store } = open("q1");
    arrive(store, "q1", content("red", "blue"));
    updateQuestionDraft(store, "q1", (held) => ({ ...held, values: { color: "blue", color_note: "", color_answer: "" } }));
    arrive(store, "q2", undefined, "q1");
    arrive(store, "q3", content("blue", "green"), "q2");
    expect(heldQuestionDraft(store, "q3").values).toMatchObject({ color: "blue" });
  });

  it("collapses the new set from the record's move alone, the replaced set's content never having been fetched", () => {
    collapsedQuestionSetsPreference.set(["q1"]);
    const { store } = open("q1");
    arrive(store, "q2", undefined, "q1");
    expect(collapsedQuestionSetsPreference.get()).toContain("q2");
  });

  it("does not collapse again a set the user expanded, on a later change to its record or when the window is reopened on it", () => {
    collapsedQuestionSetsPreference.set(["q1"]);
    const { store, stop } = open("q1");
    arrive(store, "q2", content("red"), "q1");
    collapsedQuestionSetsPreference.set([]);
    applyDaemonEvent(store, { type: "session_upserted", session: { ...asking("q2"), pending_question_set: { id: "q2", status_beneath: "idle", supersedes: "q1" }, title: "Renamed" } });
    expect(collapsedQuestionSetsPreference.get()).toEqual([]);
    stop();
    collapsedQuestionSetsPreference.set(["q1"]);
    const reopened = createStateStore({ sessions: new Map([["s", { ...asking("q2"), pending_question_set: { id: "q2", status_beneath: "idle", supersedes: "q1" } }]]) });
    watchQuestionReplacements(reopened);
    applyDaemonEvent(reopened, { type: "session_upserted", session: { ...asking("q2"), pending_question_set: { id: "q2", status_beneath: "idle", supersedes: "q1" }, title: "Renamed" } });
    expect(collapsedQuestionSetsPreference.get()).toEqual(["q1"]);
  });

  it("stops following when stopped", () => {
    collapsedQuestionSetsPreference.set(["q1"]);
    const { store, stop } = open("q1");
    stop();
    arrive(store, "q2", undefined, "q1");
    expect(collapsedQuestionSetsPreference.get()).toEqual(["q1"]);
  });
});
