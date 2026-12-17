// @vitest-environment jsdom
import { expect, it } from "vitest";

import { questionSetContent } from "../fixtures/builders";
import { tokenMarker } from "../composer/draftSegments";
import type { ComposerAttachment } from "../composer/composerDrafts";
import { answerSegments, answersHeldBack, sentValues, writtenFields } from "./questionAnswers";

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

it("is held back while a placed file has no path, and over ten images in all the shown fields", () => {
  const waiting = { color_answer: mark("w") };
  expect(answersHeldBack(content, waiting, { color_answer: [file("w")] }, shownAll)).toBe("attaching");
  const images = (prefix: string, count: number) => Array.from({ length: count }, (_, index) => file(`${prefix}${index}`, `/${prefix}${index}.png`, true));
  const text = (list: ComposerAttachment[]) => list.map((one) => mark(one.id)).join("");
  const note = images("n", 6);
  const answer = images("a", 5);
  const values = { color_note: text(note), color_answer: text(answer) };
  expect(answersHeldBack(content, values, { color_note: note, color_answer: answer }, shownAll)).toBe("tooManyImages");
  expect(answersHeldBack(content, values, { color_note: note, color_answer: answer }, (component) => component.type !== "textarea" || component.name === "color_note")).toBeUndefined();
});
