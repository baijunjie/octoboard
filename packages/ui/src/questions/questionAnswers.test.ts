// @vitest-environment jsdom
import { expect, it } from "vitest";

import { questionSetContent } from "../fixtures/builders";
import { tokenMarker } from "../composer/draftSegments";
import type { ComposerAttachment } from "../composer/composerDrafts";
import { answerIssues, answerSegments, answersHeldBack, sentValues, writtenFields } from "./questionAnswers";

const content = questionSetContent([{ name: "color", label: "Color?", options: [{ value: "red" }] }]);
const file = (id: string, path?: string, image = false): ComposerAttachment => ({ id, name: `${id}.txt`, image, ...(path !== undefined && { path }) });
const mark = (id: string) => tokenMarker({ kind: "attachment", id });
const shownAll = () => true;

it("names the text areas of a set as its written fields", () => {
  expect(writtenFields(content)).toEqual(["color_note", "color_answer"]);
});

it("gives each written field as the text it sends, so an attachment alone is an answer", () => {
  const values = { color: "__other__", color_answer: mark("a") };
  const sent = sentValues(content, values, { color_answer: [file("a", "/a.txt")] });
  expect(sent.color).toBe("__other__");
  expect(String(sent.color_answer)).toContain("a.txt");
  expect(String(sent.color_answer).trim()).not.toBe("");
});

it("goes as segments only for a shown field that holds anything", () => {
  const values = { color_note: "", color_answer: `see ${mark("a")}` };
  const attachments = { color_answer: [file("a", "/a.txt")] };
  expect(answerSegments(content, values, attachments, shownAll)).toEqual({ color_answer: [{ kind: "text", text: "see " }, { kind: "file", path: "/a.txt" }] });
  expect(answerSegments(content, values, attachments, (component) => component.type !== "textarea" || component.name !== "color_answer")).toBeUndefined();
});

it("is held back only while a placed file has no path, however many images the shown fields carry", () => {
  const waiting = { color_answer: mark("w") };
  expect(answersHeldBack(content, waiting, { color_answer: [file("w")] }, shownAll)).toBe("attaching");
  const images = (prefix: string, count: number) => Array.from({ length: count }, (_, index) => file(`${prefix}${index}`, `/${prefix}${index}.png`, true));
  const text = (list: ComposerAttachment[]) => list.map((one) => mark(one.id)).join("");
  const note = images("n", 6);
  const answer = images("a", 5);
  const values = { color_note: text(note), color_answer: text(answer) };
  expect(answersHeldBack(content, values, { color_note: note, color_answer: answer }, shownAll)).toBeUndefined();
  expect(answersHeldBack(content, values, { color_note: note, color_answer: answer }, (component) => component.type !== "textarea" || component.name === "color_note")).toBeUndefined();
  const pathless = { ...answer[0]!, path: undefined };
  expect(answersHeldBack(content, values, { color_note: note, color_answer: [pathless, ...answer.slice(1)] }, shownAll)).toBe("attaching");
});

it("counts only the text of a text area against its length limits, while an attachment alone still answers a required one", () => {
  const notes = questionSetContent([{ title: "Notes", fields: [{ type: "textarea", name: "notes", label: "Notes", required: true, min_length: 2, max_length: 3 }] }]);
  const attached = { notes: [file("a", "/a-rather-long-name.txt")] };
  expect(answerIssues(notes, { notes: `ab${mark("a")}` }, attached, shownAll)).toEqual(new Map());
  expect(answerIssues(notes, { notes: `abcd${mark("a")}` }, attached, shownAll)).toEqual(new Map([["notes", { kind: "maxLength", count: 3 }]]));
  expect(answerIssues(notes, { notes: mark("a") }, attached, shownAll)).toEqual(new Map([["notes", { kind: "minLength", count: 2 }]]));
  expect(answerIssues(notes, { notes: "" }, {}, shownAll)).toEqual(new Map([["notes", { kind: "required" }]]));
});
