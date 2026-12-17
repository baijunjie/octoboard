// @vitest-environment jsdom
import { describe, expect, it } from "vitest";

import { sessionOf } from "../fixtures/builders";
import { applyDaemonEvent, createStateStore } from "../store";
import type { ComposerAttachment } from "../composer/composerDrafts";
import { tokenMarker } from "../composer/draftSegments";
import { heldQuestionDraft, questionSlot, registerQuestionEditor, setQuestionPhase, updateQuestionDraft } from "./questionDrafts";

const asking = (id: string | undefined, session = "s") =>
  sessionOf(session, "c", "p", "T", id ? "waiting_user" : "idle", id ? { pending_question_set: { id, status_beneath: "idle" } } : {});

function open(...sessions: ReturnType<typeof asking>[]) {
  const store = createStateStore({ sessions: new Map(sessions.map((session) => [session.id, session])) });
  return store;
}

it("holds the values entered and the question shown by set, and starts every set at its first question with nothing entered", () => {
  const store = open(asking("q1"));
  expect(heldQuestionDraft(store, "q1")).toEqual({ values: undefined, attachments: {}, index: 0, phase: "editing" });
  updateQuestionDraft(store, "q1", (held) => ({ ...held, index: 2 }));
  updateQuestionDraft(store, "q1", (held) => ({ ...held, values: { color: "red" } }));
  expect(heldQuestionDraft(store, "q1")).toEqual({ values: { color: "red" }, attachments: {}, index: 2, phase: "editing" });
  expect(heldQuestionDraft(store, "other")).toEqual({ values: undefined, attachments: {}, index: 0, phase: "editing" });
});

it("keeps a draft while a record names its set, whatever else changes", () => {
  const store = open(asking("q1"), asking("q9", "t"));
  updateQuestionDraft(store, "q1", (held) => ({ ...held, index: 1 }));
  applyDaemonEvent(store, { type: "session_upserted", session: { ...asking("q1"), title: "Renamed" } });
  applyDaemonEvent(store, { type: "session_upserted", session: asking(undefined, "t") });
  expect(heldQuestionDraft(store, "q1").index).toBe(1);
});

it("drops a draft once no record carries its set: answered, replaced, or its session gone", () => {
  const store = open(asking("q1"), asking("a", "t"), asking("b", "u"));
  for (const id of ["q1", "a", "b"]) updateQuestionDraft(store, id, (held) => ({ ...held, index: 1 }));
  applyDaemonEvent(store, { type: "session_upserted", session: asking(undefined) });
  applyDaemonEvent(store, { type: "session_upserted", session: asking("a2", "t") });
  applyDaemonEvent(store, { type: "session_deleted", session: "u" });
  expect(heldQuestionDraft(store, "q1").index).toBe(0);
  expect(heldQuestionDraft(store, "a").index).toBe(0);
  expect(heldQuestionDraft(store, "b").index).toBe(0);
});

it("holds the phase of a submission with the draft, and leaves a set no record names alone, which a request that outlived the card must not bring back", () => {
  const store = open(asking("q1"));
  setQuestionPhase(store, "q1", "sending");
  expect(heldQuestionDraft(store, "q1").phase).toBe("sending");
  applyDaemonEvent(store, { type: "session_upserted", session: asking(undefined) });
  setQuestionPhase(store, "q1", "sent");
  expect(heldQuestionDraft(store, "q1").phase).toBe("editing");
});

describe("the slot of a written field", () => {
  const attachment = (id: string, path?: string): ComposerAttachment => ({ id, name: `${id}.txt`, image: false, ...(path !== undefined && { path }) });

  it("places the chips of the files it adds in the editor on screen for the field, none in another", () => {
    const store = open(asking("q1"));
    const placed: string[] = [];
    const stop = registerQuestionEditor(store, "q1", "color_note", { place: (text) => placed.push(text) });
    questionSlot(store, "q1", "color_note", "s", () => ({})).place([attachment("a")]);
    questionSlot(store, "q1", "color_answer", "s", () => ({})).place([attachment("b")]);
    expect(placed).toEqual([tokenMarker({ kind: "attachment", id: "a" })]);
    expect(heldQuestionDraft(store, "q1").attachments).toEqual({ color_note: [attachment("a")], color_answer: [attachment("b")] });
    stop();
    questionSlot(store, "q1", "color_note", "s", () => ({})).place([attachment("c")]);
    expect(placed).toHaveLength(1);
    // With no editor on screen the chip goes at the end of the field's text, so it shows with the question and is sent.
    expect(heldQuestionDraft(store, "q1").values).toMatchObject({ color_note: tokenMarker({ kind: "attachment", id: "c" }) });
  });

  it("fills in the path of a file for a question that is not shown, and takes a refused one out with its token", () => {
    const store = open(asking("q1"));
    const slot = questionSlot(store, "q1", "color_note", "s", () => ({}));
    slot.add([attachment("a"), attachment("b")]);
    const mark = tokenMarker({ kind: "attachment", id: "a" });
    updateQuestionDraft(store, "q1", (held) => ({ ...held, values: { color_note: `see ${mark}` } }));
    slot.change((list) => list.map((one) => (one.id === "b" ? { ...one, path: "/b.txt" } : one)));
    slot.removeWaiting(new Set(["a", "b"]));
    const draft = heldQuestionDraft(store, "q1");
    expect(draft.attachments.color_note).toEqual([attachment("b", "/b.txt")]);
    expect(draft.values).toEqual({ color_note: "see " });
    expect(slot.holds("b")).toBe(true);
    expect(slot.holds("a")).toBe(false);
  });

  it("does not bring a dropped draft back when a file arrives after its set went", () => {
    const store = open(asking("q1"));
    const slot = questionSlot(store, "q1", "color_note", "s", () => ({}));
    slot.add([attachment("a")]);
    applyDaemonEvent(store, { type: "session_upserted", session: asking(undefined) });
    expect(heldQuestionDraft(store, "q1").attachments).toEqual({});
    expect(slot.holds("a")).toBe(false);
    slot.change((list) => list.map((one) => ({ ...one, path: "/a.txt" })));
    slot.removeWaiting(new Set(["a"]));
    expect(heldQuestionDraft(store, "q1").attachments).toEqual({});
  });
});
