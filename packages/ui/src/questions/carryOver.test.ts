import { describe, expect, it } from "vitest";

import { questionSetContent, questionSetOf } from "../fixtures/builders";
import type { ComposerAttachment } from "../composer/composerDrafts";
import { carryDraft } from "./carryOver";
import type { QuestionDraft } from "./questionDrafts";

const set = (...questions: Parameters<typeof questionSetContent>[0]) => questionSetOf("q", "s", questionSetContent(questions));
const choice = (name: string, ...values: string[]) => ({ name, label: name, options: values.map((value) => ({ value })) });
const draft = (values: QuestionDraft["values"], extra: Partial<QuestionDraft> = {}): QuestionDraft => ({ values, attachments: {}, index: 0, phase: "editing", ...extra });
const file = { id: "att" } as ComposerAttachment;

describe("carryDraft", () => {
  it("keeps the value of a field that keeps its name and kind, and gives a new field its default", () => {
    const old = set(choice("color", "red", "blue"));
    const next = set(choice("color", "red", "blue"), { name: "size", label: "Size", options: [{ value: "s" }, { value: "m" }] });
    const carried = carryDraft(draft({ color: "blue", color_note: "dark", color_answer: "", size: "" }), old, next);
    expect(carried.values).toMatchObject({ color: "blue", color_note: "dark", size: "" });
    expect(carried.phase).toBe("editing");
  });

  it("seeds new choices without overwriting edits or restoring a cleared recommendation", () => {
    const options = [{ value: "a", recommended: true }, { value: "b" }];
    const one = { name: "one", label: "One", options };
    const many = { name: "many", label: "Many", multiple: true, options };
    const next = set(one, many, { name: "added", label: "Added", options });
    const carried = carryDraft(draft({ one: "b", many: [] }), set(one, many), next);
    expect(carried.values).toMatchObject({ one: "b", many: [], added: "a" });
  });

  it("drops the value of a field that is gone or whose kind changed", () => {
    const old = set(choice("color", "red"), { ...choice("shape", "round"), multiple: true });
    const next = set(choice("shape", "round"));
    const carried = carryDraft(draft({ color: "red", color_note: "", color_answer: "", shape: ["round"], shape_note: "", shape_answer: "" }), old, next);
    expect(carried.values).not.toHaveProperty("color");
    // `shape` was checkboxes and is a radio now: back to its default.
    expect(carried.values!.shape).toBe("");
  });

  it("keeps only the selected options that still exist in a choice", () => {
    const old = set({ ...choice("tags", "a", "b", "c"), multiple: true });
    const next = set({ ...choice("tags", "b", "c", "d"), multiple: true });
    expect(carryDraft(draft({ tags: ["a", "b", "c"], tags_note: "", tags_answer: "" }), old, next).values!.tags).toEqual(["b", "c"]);
    const radio = carryDraft(draft({ pick: "a", pick_note: "n", pick_answer: "" }), set(choice("pick", "a", "b")), set(choice("pick", "b", "c")));
    expect(radio.values!.pick).toBe("");
    // The note goes with a choice that is kept only.
    expect(radio.values!.pick_note).toBe("");
  });

  it("keeps a choice's note and written answer with the choice, and a written field's attachments with the field", () => {
    const old = set(choice("pick", "a"), { title: "More", fields: [{ type: "textarea", name: "why", label: "Why" }] });
    const next = set(choice("pick", "a"), { title: "More", fields: [{ type: "textarea", name: "why", label: "Why" }] });
    const carried = carryDraft(draft({ pick: "__other__", pick_note: "", pick_answer: "mine", why: "text" }, { attachments: { why: [file], gone: [file] } }), old, next);
    expect(carried.values).toMatchObject({ pick: "__other__", pick_answer: "mine", why: "text" });
    expect(carried.attachments).toEqual({ why: [file] });
  });

  it("drops the attachments of a field that is not kept", () => {
    const old = set({ title: "More", fields: [{ type: "textarea", name: "why", label: "Why" }] });
    const next = set({ title: "More", fields: [{ type: "text", name: "why", label: "Why" }] });
    const carried = carryDraft(draft({ why: "text" }, { attachments: { why: [file] } }), old, next);
    expect(carried.values!.why).toBe("");
    expect(carried.attachments).toEqual({});
  });

  it("keeps the attachments of a choice's written answer with the choice, and drops them with it", () => {
    const old = set(choice("pick", "a", "b"));
    const answered = draft({ pick: "__other__", pick_note: "", pick_answer: "mine" }, { attachments: { pick_answer: [file] } });
    expect(carryDraft(answered, old, set(choice("pick", "a", "b"))).attachments).toEqual({ pick_answer: [file] });
    const chosen = draft({ pick: "a", pick_note: "n", pick_answer: "" }, { attachments: { pick_answer: [file] } });
    expect(carryDraft(chosen, old, set(choice("pick", "b", "c"))).attachments).toEqual({});
  });

  it("shows the question holding the same first field, else the same place clamped", () => {
    const old = set(choice("a", "x"), choice("b", "x"), choice("c", "x"));
    expect(carryDraft(draft(undefined, { index: 2 }), old, set(choice("c", "x"), choice("a", "x"))).index).toBe(0);
    expect(carryDraft(draft(undefined, { index: 1 }), old, set(choice("a", "x"), choice("c", "x"), choice("b", "x"))).index).toBe(2);
    expect(carryDraft(draft(undefined, { index: 2 }), old, set(choice("p", "x"), choice("q", "x"))).index).toBe(1);
  });

  it("carries nothing entered when the replaced set had nothing entered", () => {
    expect(carryDraft(draft(undefined), set(choice("a", "x")), set(choice("a", "x"))).values).toBeUndefined();
  });

  it("takes a value by its shape when the replaced set's content is not known", () => {
    const carried = carryDraft(draft({ pick: "a", pick_note: "", pick_answer: "", gone: "x" }), undefined, set(choice("pick", "a")));
    expect(carried.values).toMatchObject({ pick: "a" });
    expect(carried.values).not.toHaveProperty("gone");
  });
});
