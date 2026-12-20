import { expect, it } from "vitest";

import { questionSetContent, questionSetOf } from "../fixtures/builders";
import { defaultValues } from "../forms/formModel";
import { nearestShown, questionDefaults, questionPages, type QuestionChoice } from "./questionPages";

const SPECS = [
  { name: "color", label: "Which color?", options: [{ value: "red" }, { value: "blue" }] },
  { name: "toppings", label: "Which toppings?", multiple: true, options: [{ value: "ham" }] },
];

const choiceOf = (page: { fields: readonly unknown[] }) => page.fields[0] as QuestionChoice;

it("reads the questions in the order asked, each with its choice, note, written answer and the names of its fields", () => {
  const pages = questionPages(questionSetOf("q", "s", questionSetContent(SPECS)));
  expect(pages.map((page) => choiceOf(page).choice.name)).toEqual(["color", "toppings"]);
  expect(pages.map((page) => choiceOf(page).choice.type)).toEqual(["radio", "checkboxes"]);
  expect(choiceOf(pages[0]).note?.name).toBe("color_note");
  expect(choiceOf(pages[0]).answer?.name).toBe("color_answer");
  expect(pages[0].names).toEqual(["color", "color_note", "color_answer"]);
  expect(pages[0].title).toBeUndefined();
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
  expect(questionPages(questionSetOf("q", "s", reordered)).map((page) => choiceOf(page).choice.name)).toEqual(["color", "toppings"]);
  expect(questionPages(questionSetOf("q", "s", { body: [{ type: "text", name: "free", label: "Free" }, { type: "submit" }] }))).toEqual([]);
});

it("reads a question of several fields from its section: its title, description, fields in order, a decision among them, and its images by its first field", () => {
  const image = { url: "data:image/png;base64,AAAA", description: "A chart" };
  const content = questionSetContent([
    SPECS[0],
    {
      title: "Release",
      description: "Pick the **version** and channel.",
      fields: [
        { type: "text", name: "version", label: "Version" },
        { type: "choice", name: "channel", label: "Channel", options: [{ value: "beta" }, { value: "stable" }] },
        { type: "textarea", name: "notes", label: "Release notes" },
      ],
    },
  ]);
  const pages = questionPages(questionSetOf("q", "s", content, { images: { version: [image] } }));
  expect(pages).toHaveLength(2);
  const release = pages[1];
  expect(release.title).toBe("Release");
  expect(release.description).toBe("Pick the **version** and channel.");
  expect(release.images).toEqual([image]);
  expect(release.fields.map((field) => (field.kind === "input" ? field.input.name : field.choice.name))).toEqual(["version", "channel", "notes"]);
  expect(release.names).toEqual(["version", "channel", "channel_note", "channel_answer", "notes"]);
  const channel = release.fields[1] as QuestionChoice;
  expect(channel.note?.name).toBe("channel_note");
  expect(channel.answer?.name).toBe("channel_answer");
});

it("draws no page for a section with no heading or no field", () => {
  const content = { body: [{ type: "section" as const, children: [{ type: "text" as const, name: "a", label: "A" }] }, { type: "section" as const, heading: "Empty", children: [{ type: "markdown" as const, text: "Only text" }] }, { type: "submit" as const }] };
  expect(questionPages(questionSetOf("q", "s", content))).toEqual([]);
});

it("keeps the question the draft is on while it is shown, else takes the nearest shown, the earlier on a tie", () => {
  expect(nearestShown([0, 2, 3], 2)).toBe(2);
  expect(nearestShown([0, 3], 1)).toBe(0);
  expect(nearestShown([0, 3], 2)).toBe(3);
  expect(nearestShown([0, 4], 2)).toBe(0);
});

it("anchors a question on its section, or on the choice of a question that is one decision", () => {
  const content = questionSetContent([SPECS[0], { title: "Release", fields: [{ type: "text", name: "version", label: "Version" }] }]);
  const pages = questionPages(questionSetOf("q", "s", content));
  expect(pages[0].anchor).toBe(content.body[0]);
  expect(pages[1].anchor).toBe(content.body[3]);
});

it("seeds recommendations in option order only for questions, respecting selection limits and explicit defaults", () => {
  const options = [{ value: "a" }, { value: "b", recommended: true }, { value: "c", recommended: true }, { value: "d", recommended: true }];
  const content = questionSetContent([{
    title: "Choices",
    fields: [
      { type: "radio", name: "one", label: "One", options },
      { type: "checkboxes", name: "some", label: "Some", options, max_selected: 2 },
      { type: "checkboxes", name: "all", label: "All", options },
      { type: "radio", name: "preset", label: "Preset", options, default: "a" },
      { type: "checkboxes", name: "none", label: "None", options, default: [] },
      { type: "text", name: "title", label: "Title", default: "Project" },
    ],
  }]);
  expect(questionDefaults(content)).toEqual({ one: "b", some: ["b", "c"], all: ["b", "c", "d"], preset: "a", none: [], title: "Project" });
  expect(defaultValues(content)).toEqual({ one: "", some: [], all: [], preset: "a", none: [], title: "Project" });
});
