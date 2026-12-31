// @vitest-environment jsdom
// Conditional display in a question set: a field shown only for the answer that needs it, and a question skipped while its
// condition is not met.
import { messageText } from "../i18n/catalog";
import "../input/focusGuard";
import { act } from "react";
import { expect, it } from "vitest";

import type { FieldsQuestionSpec, QuestionSpec } from "../fixtures/builders";
import { click, type } from "../test/dom";
import { expandText, tokenMarker } from "../composer/draftSegments";
import { updateQuestionDraft } from "./questionDrafts";
import { buttonNamed, mount, option, position, settle, shownQuestion, slot, text } from "./questionsPanelTestSupport";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const COLOR: QuestionSpec = { name: "color", label: "Which color?", options: [{ value: "red", label: "Red", recommended: true }, { value: "blue", label: "Blue" }] };
/** Asked only when blue is chosen. */
const SHADE: FieldsQuestionSpec = { title: "Shade", visible_when: { field: "color", equals: "blue" }, fields: [{ type: "text", name: "shade", label: "Shade", required: true }] };
/** A width asked only while a custom size is on. */
const SIZE: FieldsQuestionSpec = {
  title: "Size",
  fields: [
    { type: "toggle", name: "custom", label: "Custom" },
    { type: "number", name: "width", label: "Width", required: true, visible_when: { field: "custom", equals: true } },
  ],
};

const field = (label: string) => [...document.querySelectorAll<HTMLInputElement>("[data-question-page] input")].find((element) => element.labels?.[0]?.textContent === label)!;
const toggle = () => click(document.querySelector('[data-question-page] [role="switch"] input, [data-question-page] input[role="switch"]'));
const data = (panel: ReturnType<typeof mount>) => (panel.submits().at(-1) as { data: Record<string, unknown> } | undefined)?.data;

it("skips a question whose condition is not met, in Back, Next and the position, which follow the answers", async () => {
  mount([COLOR, SHADE, SIZE]);
  await settle();
  expect(position()).toBe("1 / 2");
  await click(option("Red"));
  await click(buttonNamed("Next"));
  expect(shownQuestion()).toBe("custom");
  expect(position()).toBe("2 / 2");
  await click(buttonNamed("Back"));
  await click(option("Blue"));
  expect(position()).toBe("1 / 3");
  await click(buttonNamed("Next"));
  expect(shownQuestion()).toBe("shade");
  expect(text()).toContain("Shade");
  expect(position()).toBe("2 / 3");
  await click(buttonNamed("Next"));
  expect(shownQuestion()).toBe("custom");
  expect(position()).toBe("3 / 3");
});

it("shows a field only while its condition holds, checks and sends it only then, and keeps what was entered while it was hidden", async () => {
  const panel = mount([SIZE]);
  await settle();
  expect(slot("width")).toBeNull();
  await toggle();
  expect(slot("width")).not.toBeNull();
  type(field("Width"), "12");
  await toggle();
  expect(slot("width")).toBeNull();
  await click(buttonNamed("Submit"));
  expect(data(panel)).toEqual({ custom: false });
});

it("checks a field that a condition shows, and keeps its draft across hiding and showing", async () => {
  const panel = mount([SIZE]);
  await settle();
  await toggle();
  type(field("Width"), "12");
  await toggle();
  await toggle();
  expect(field("Width").value).toBe("12");
  type(field("Width"), "");
  await click(buttonNamed("Submit"));
  expect(panel.submits()).toHaveLength(0);
  expect(text()).toContain(messageText("en", "report.invalid.required"));
  type(field("Width"), "7");
  await click(buttonNamed("Submit"));
  expect(data(panel)).toEqual({ custom: true, width: 7 });
});

it("neither checks nor sends a skipped question, and keeps its draft for an answer changed back", async () => {
  const panel = mount([COLOR, SHADE]);
  await settle();
  await click(option("Blue"));
  await click(buttonNamed("Next"));
  type(field("Shade"), "Navy");
  await click(buttonNamed("Back"));
  await click(option("Red"));
  expect(buttonNamed("Next")).toBeUndefined();
  expect(position()).toBeUndefined();
  await click(option("Blue"));
  await click(buttonNamed("Next"));
  expect(field("Shade").value).toBe("Navy");
  await click(buttonNamed("Back"));
  await click(option("Red"));
  await click(buttonNamed("Submit"));
  expect(data(panel)).toEqual({ color: "red" });
});

it("moves to the nearest question still shown when the one the draft is on is skipped", async () => {
  const panel = mount([COLOR, SHADE, SIZE]);
  await settle();
  await click(option("Red"));
  // The draft names the skipped question, as one kept from before the answer changed would.
  act(() => updateQuestionDraft(panel.daemon.store, "q1", (held) => ({ ...held, index: 1 })));
  expect(shownQuestion()).toBe("color");
  expect(position()).toBe("1 / 2");
});

/** Several tags can be ticked; the question after asks about one of them. */
const TAGS: FieldsQuestionSpec = {
  title: "Tags",
  fields: [{ type: "checkboxes", name: "tags", label: "Tags", options: [{ value: "a", label: "Alpha" }, { value: "b", label: "Beta" }] }],
};
/** A short question asked only while Beta is among the tags. */
const BETA_ONLY: QuestionSpec = { name: "beta", label: "Which beta?", visible_when: { field: "tags", equals: "b" }, options: [{ value: "one", label: "One", recommended: true }, { value: "two", label: "Two" }] };
/** A decision among the fields of a question, asked only while a toggle is on. */
const EXTRA: FieldsQuestionSpec = {
  title: "Extra",
  fields: [
    { type: "toggle", name: "extra", label: "Extra" },
    { type: "choice", name: "size", label: "Size", visible_when: { field: "extra", equals: true }, options: [{ value: "s", label: "Small", recommended: true }, { value: "l", label: "Large" }] },
  ],
};

it("skips a short question until the selection of a checkboxes field holds the value its condition names", async () => {
  const panel = mount([TAGS, BETA_ONLY]);
  await settle();
  expect(position()).toBeUndefined();
  expect(buttonNamed("Next")).toBeUndefined();
  await click(option("Alpha"));
  expect(position()).toBeUndefined();
  await click(option("Beta"));
  expect(position()).toBe("1 / 2");
  await click(buttonNamed("Next"));
  expect(shownQuestion()).toBe("beta");
  await click(option("One"));
  await click(buttonNamed("Submit"));
  expect(data(panel)).toEqual({ tags: ["a", "b"], beta: "one" });
});

it("leaves a short question out of the answers once the selection no longer holds its value", async () => {
  const panel = mount([TAGS, BETA_ONLY]);
  await settle();
  await click(option("Beta"));
  await click(buttonNamed("Next"));
  await click(option("One"));
  await click(buttonNamed("Back"));
  await click(option("Beta"));
  expect(position()).toBeUndefined();
  await click(buttonNamed("Submit"));
  expect(data(panel)).toEqual({});
});

it("draws a decision among a question's fields only while its condition holds, and keeps its draft while it is hidden", async () => {
  const panel = mount([EXTRA]);
  await settle();
  expect(slot("size")).toBeNull();
  expect(slot("size_note")).toBeNull();
  await toggle();
  expect(slot("size")).not.toBeNull();
  await click(option("Large"));
  expect(slot("size_note")).not.toBeNull();
  await toggle();
  expect(slot("size")).toBeNull();
  expect(slot("size_note")).toBeNull();
  await toggle();
  expect(option("Large").checked).toBe(true);
  await click(buttonNamed("Submit"));
  expect(data(panel)).toEqual({ extra: true, size: "l" });
});

it("sends no decision among a question's fields while its condition is not met, though one was chosen", async () => {
  const panel = mount([EXTRA]);
  await settle();
  await toggle();
  await click(option("Large"));
  await toggle();
  await click(buttonNamed("Submit"));
  expect(data(panel)).toEqual({ extra: false });
});

it("reads a condition on a written field from the text the field sends, as the daemon does, not the editor's markers", async () => {
  const attachment = { id: "w1", name: "notes.txt", image: false, path: "/notes.txt" };
  const draft = tokenMarker({ kind: "attachment", id: "w1" });
  const sent = expandText(draft, [attachment]);
  const why: FieldsQuestionSpec = { title: "Why", fields: [{ type: "textarea", name: "why", label: "Why" }] };
  const follow: FieldsQuestionSpec = { title: "Follow-up", visible_when: { field: "why", equals: sent }, fields: [{ type: "text", name: "more", label: "More" }] };
  const panel = mount([why, follow]);
  await settle();
  expect(position()).toBeUndefined();
  updateQuestionDraft(panel.daemon.store, "q1", (held) => ({ ...held, values: { why: draft }, attachments: { why: [attachment] } }));
  await settle();
  expect(position()).toBe("1 / 2");
});
