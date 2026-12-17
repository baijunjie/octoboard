import { expect, it } from "vitest";

import { questionSetContent, questionSetOf } from "../fixtures/builders";
import { questionPages } from "./questionPages";

const SPECS = [
  { name: "color", label: "Which color?", options: [{ value: "red" }, { value: "blue" }] },
  { name: "toppings", label: "Which toppings?", multiple: true, options: [{ value: "ham" }] },
];

it("reads the questions in the order asked, each with its choice, note, written answer and the names of its fields", () => {
  const pages = questionPages(questionSetOf("q", "s", questionSetContent(SPECS)));
  expect(pages.map((page) => page.choice.name)).toEqual(["color", "toppings"]);
  expect(pages.map((page) => page.choice.type)).toEqual(["radio", "checkboxes"]);
  expect(pages[0].note?.name).toBe("color_note");
  expect(pages[0].answer?.name).toBe("color_answer");
  expect(pages[0].names).toEqual(["color", "color_note", "color_answer"]);
});

it("gives each question its own images, none for a question with none, and draws nothing for the generated submit", () => {
  const image = { url: "data:image/png;base64,AAAA", description: "A chart" };
  const pages = questionPages(questionSetOf("q", "s", questionSetContent(SPECS), { images: { toppings: [image] } }));
  expect(pages[0].images).toEqual([]);
  expect(pages[1].images).toEqual([image]);
  expect(pages).toHaveLength(2);
});

it("recognises a question by its Other option, not by its place, and finds no question in content without one", () => {
  const content = questionSetContent(SPECS);
  const reordered = { body: [content.body[6], ...content.body.slice(0, 6)] };
  expect(questionPages(questionSetOf("q", "s", reordered)).map((page) => page.choice.name)).toEqual(["color", "toppings"]);
  expect(questionPages(questionSetOf("q", "s", { body: [{ type: "text", name: "free", label: "Free" }, { type: "submit" }] }))).toEqual([]);
});
