// @vitest-environment jsdom
// The report form's field views as the Questions card draws them in a question of several fields: what the user enters,
// how each field is checked before the answers go, and what they are sent as.
import { format, messageText } from "../i18n/catalog";
import "../input/focusGuard";
import { act } from "react";
import { expect, it } from "vitest";

import type { FieldsQuestionSpec } from "../fixtures/builders";
import { partSelector } from "../primitives/parts";
import { click, clearSegment, segmentOf, type, typeSegment } from "../test/dom";
import { buttonNamed, fieldError, installPatternWorker, mount, settle, slot, text } from "./questionsPanelTestSupport";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** The panel of a set of one question holding `fields`, loaded. */
async function ask(fields: FieldsQuestionSpec["fields"], options: Parameters<typeof mount>[1] = {}) {
  installPatternWorker();
  const panel = mount([{ title: "Form", fields }], options);
  await settle();
  return panel;
}

const field = (label: string) => [...document.querySelectorAll<HTMLInputElement>("[data-question-page] input")].find((element) => element.labels?.[0]?.textContent === label)!;
const checkbox = (label: string) => [...document.querySelectorAll<HTMLInputElement>("[data-question-page] input[type=checkbox]")].find((element) => element.closest("label")?.textContent === label)!;
const submit = () => click(buttonNamed("Submit"));
/** Presses Submit and lets the tests of the patterns settle. */
const submitted = async () => {
  await submit();
  await settle();
  await settle();
};
const data = (panel: ReturnType<typeof mount>) => (panel.submits().at(-1) as { data: Record<string, unknown> } | undefined)?.data;
const segmentTexts = (scope: ParentNode) => [...scope.querySelectorAll("[role=spinbutton]")].map((segment) => segment.textContent).join(" ");
const dayCell = (label: string) => [...document.body.querySelectorAll<HTMLElement>("[role=gridcell] [role=button]")].find((candidate) => candidate.textContent === label)!;
const leave = (element: Element) => act(async () => void element.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));

const WHEN: FieldsQuestionSpec["fields"] = [
  { type: "date", name: "day", label: "Day", default: "2026-11-20" },
  { type: "time", name: "at", label: "At", default: "07:05" },
  { type: "datetime", name: "when", label: "When", default: "2026-11-20T21:30" },
];

it("refuses the answers with a wrong field, says what is wrong under it, focuses it and sends nothing; fixing it clears the message", async () => {
  const panel = await ask([
    { type: "text", name: "email", label: "Email", required: true, pattern: ".+@.+" },
    { type: "number", name: "age", label: "Age", min: 18 },
    { type: "checkboxes", name: "tags", label: "Tags", options: [{ value: "a" }, { value: "b" }], required: true },
    { type: "select", name: "pick", label: "Pick", options: [{ value: "a" }], required: true },
    { type: "radio", name: "r", label: "R", options: [{ value: "a" }], required: true },
  ]);
  await submitted();
  expect(panel.submits()).toHaveLength(0);
  expect(fieldError("email")).toBe(format("en", "report.invalid.required"));
  expect(fieldError("tags")).toBe(messageText("en", "report.invalid.requiredSelection"));
  expect(fieldError("pick")).toBe(messageText("en", "report.invalid.requiredChoice"));
  expect(fieldError("r")).toBe(messageText("en", "report.invalid.requiredChoice"));
  expect(document.activeElement).toBe(field("Email"));

  // The pattern is tested when the field is left, not as it is typed into.
  type(field("Email"), "nope");
  expect(fieldError("email")).toBeUndefined();
  await leave(field("Email"));
  await settle();
  expect(fieldError("email")).toBe(messageText("en", "report.invalid.pattern"));
  type(field("Email"), "a@b.c");
  expect(fieldError("email")).toBeUndefined();
  type(field("Age"), "17");
  expect(fieldError("age")).toBe("Enter \u206818\u2069 or more.");
});

it("tests a pattern only when the field is left before any press on Submit, and the error goes as the value is edited", async () => {
  await ask([{ type: "text", name: "e", label: "E", pattern: "\\d+" }]);
  type(field("E"), "abc");
  expect(fieldError("e")).toBeUndefined();
  await leave(field("E"));
  await settle();
  expect(fieldError("e")).toBe(messageText("en", "report.invalid.pattern"));
  type(field("E"), "abcd");
  expect(fieldError("e")).toBeUndefined();
});

it("tests every pattern before the answers go, sending them once each matches and nothing while one does not", async () => {
  const panel = await ask([
    { type: "text", name: "a", label: "A", pattern: "\\d+" },
    { type: "text", name: "b", label: "B", pattern: "[a-z]+" },
    { type: "text", name: "empty", label: "Empty", pattern: "\\d+" },
  ]);
  type(field("A"), "1");
  type(field("B"), "X");
  await submitted();
  expect(panel.submits()).toHaveLength(0);
  expect(fieldError("a")).toBeUndefined();
  expect(fieldError("b")).toBe(messageText("en", "report.invalid.pattern"));
  type(field("B"), "x");
  await submitted();
  expect(data(panel)).toEqual({ a: "1", b: "x" });
});

it("sends the values as strings, numbers, a boolean and a selection in option order, leaving out what was left empty", async () => {
  const panel = await ask([
    { type: "text", name: "name", label: "Name" },
    { type: "number", name: "count", label: "Count" },
    { type: "toggle", name: "urgent", label: "Urgent" },
    { type: "checkboxes", name: "tags", label: "Tags", options: [{ value: "a", label: "Alpha" }, { value: "b", label: "Beta" }] },
    { type: "text", name: "skipped", label: "Skipped" },
    { type: "slider", name: "level", label: "Level", min: 0, max: 10, step: 2, default: 4 },
  ]);
  type(field("Name"), "Ada");
  type(field("Count"), "3");
  await click(document.querySelector('[data-question-page] [role="switch"] input, [data-question-page] input[role="switch"]'));
  await click(checkbox("Beta"));
  await click(checkbox("Alpha"));
  await submitted();
  expect(data(panel)).toEqual({ name: "Ada", count: 3, urgent: true, tags: ["a", "b"], level: 4 });
  expect(Object.keys(data(panel)!)).toEqual(["name", "count", "urgent", "tags", "level"]);
});

it("holds a date, a time and a date and time as YYYY-MM-DD, HH:MM and YYYY-MM-DDTHH:MM, from the defaults to what is sent", async () => {
  const panel = await ask(WHEN);
  expect(segmentTexts(slot("day"))).toBe("11 20 2026");
  expect(segmentTexts(slot("at"))).toBe("7 05 AM");
  expect(segmentTexts(slot("when"))).toBe("11 20 2026 9 30 PM");
  typeSegment(segmentOf(slot("day"), "day"), "3");
  typeSegment(segmentOf(slot("at"), "hour"), "11");
  typeSegment(segmentOf(slot("when"), "month"), "12");
  await submitted();
  expect(data(panel)).toEqual({ day: "2026-11-03", at: "11:05", when: "2026-12-20T21:30" });
});

it("sends a date, a time and a date and time left empty, or half filled, as nothing", async () => {
  const panel = await ask(WHEN.map((component) => ({ ...component, default: undefined })) as FieldsQuestionSpec["fields"]);
  const day = slot("day");
  typeSegment(segmentOf(day, "month"), "12");
  typeSegment(segmentOf(day, "day"), "3");
  await act(async () => void segmentOf(day, "year").focus());
  await act(async () => void segmentOf(day, "year").blur());
  const at = slot("at");
  typeSegment(segmentOf(at, "hour"), "9");
  typeSegment(segmentOf(at, "minute"), "15");
  clearSegment(segmentOf(at, "minute"));
  await act(async () => void segmentOf(at, "minute").blur());
  await submitted();
  expect(data(panel)).toEqual({});
});

it("refuses a required date, time or date and time left empty, or one outside its min and max, and focuses its first segment", async () => {
  const panel = await ask([
    { type: "date", name: "day", label: "Day", required: true },
    { type: "time", name: "at", label: "At", min: "09:00", max: "17:00", default: "18:30" },
    { type: "datetime", name: "when", label: "When", max: "2026-11-20T10:00", default: "2026-11-21T10:00" },
  ]);
  await submitted();
  expect(panel.submits()).toHaveLength(0);
  expect(fieldError("day")).toBe(format("en", "report.invalid.required"));
  expect(fieldError("at")).toBeDefined();
  expect(fieldError("when")).toBeDefined();
  expect(slot("day").querySelector("[role=spinbutton]")?.getAttribute("aria-required")).toBe("true");
  expect(document.activeElement).toBe(slot("day").querySelector("[role=spinbutton]"));
  typeSegment(segmentOf(slot("day"), "month"), "12");
  typeSegment(segmentOf(slot("day"), "day"), "3");
  typeSegment(segmentOf(slot("day"), "year"), "2026");
  expect(fieldError("day")).toBeUndefined();
});

it("still holds a typed out-of-range date and refuses it on Submit with the form's own message, marking nothing invalid before", async () => {
  const panel = await ask([{ type: "date", name: "day", label: "Day", default: "2026-11-15", max: "2026-11-20" }]);
  const day = slot("day");
  typeSegment(segmentOf(day, "day"), "25");
  expect(day.querySelector("[aria-invalid=true], [data-invalid=true]")).toBeNull();
  expect(fieldError("day")).toBeUndefined();
  await submitted();
  expect(panel.submits()).toHaveLength(0);
  expect(fieldError("day")).toContain("20");
  expect(day.querySelectorAll("[role=alert]")).toHaveLength(1);
});

it("shows a date and time field's description and label, and takes the day from the calendar its button opens", async () => {
  const panel = await ask([{ type: "datetime", name: "when", label: "When", description: "Local time", default: "2026-11-20T21:30" }]);
  expect(text()).toContain("Local time");
  expect(slot("when").querySelector(partSelector.fieldLabel)?.textContent).toBe("When");
  await click(slot("when").querySelector("button"));
  await click(dayCell("5"));
  await submitted();
  expect(data(panel)).toEqual({ when: "2026-11-05T21:30" });
});

it("greys out the calendar's days outside a date field's min and max, and a datetime field's only when the whole day is out", async () => {
  await ask([
    { type: "date", name: "day", label: "Day", default: "2026-11-15", min: "2026-11-10", max: "2026-11-20" },
    { type: "datetime", name: "when", label: "When", default: "2026-11-15T10:00", min: "2026-11-10T12:00", max: "2026-11-20T09:00" },
  ]);
  await click(slot("day").querySelector("button"));
  expect(dayCell("9").getAttribute("aria-disabled")).toBe("true");
  expect(dayCell("10").getAttribute("aria-disabled")).toBeNull();
  expect(dayCell("20").getAttribute("aria-disabled")).toBeNull();
  expect(dayCell("21").getAttribute("aria-disabled")).toBe("true");
  await act(async () => void document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  await click(slot("when").querySelector("button"));
  expect(dayCell("9").getAttribute("aria-disabled")).toBe("true");
  expect(dayCell("10").getAttribute("aria-disabled")).toBeNull();
  expect(dayCell("20").getAttribute("aria-disabled")).toBeNull();
  expect(dayCell("21").getAttribute("aria-disabled")).toBe("true");
});

it("keeps HeroUI's colour for the description of a choice among a question's fields, which is the field's own", async () => {
  await ask([{ type: "choice", name: "tone", label: "Tone", description: "How it should read.", options: [{ value: "calm", label: "Calm", recommended: true }, { value: "bold", label: "Bold" }] }]);
  const description = [...document.querySelectorAll(`[data-question-page] ${partSelector.fieldDescription}`)].find((element) => element.textContent === "How it should read.");
  expect(description).toBeDefined();
  expect(description!.closest(".text-app-muted")).toBeNull();
});

it("draws the description of a single and of a multiple choice's option at the body size, not a hint's", async () => {
  await ask([
    { type: "radio", name: "r", label: "R", options: [{ value: "a", description: "What a does" }] },
    { type: "checkboxes", name: "c", label: "C", options: [{ value: "b", description: "What b does" }] },
  ]);
  const descriptions = [...document.querySelectorAll(`[data-question-page] ${partSelector.fieldDescription} > span`)];
  expect(descriptions.map((description) => description.textContent)).toEqual(["What a does", "What b does"]);
  for (const description of descriptions) expect(description.className).toContain("text-sm");
});

it("spaces a multiple choice's options as HeroUI spaces a single choice's, leaving the group's label and error out of it", async () => {
  await ask([{ type: "checkboxes", name: "c", label: "C", required: true, options: [{ value: "a" }, { value: "b" }] }]);
  await submitted();
  const options = checkbox("a").closest(partSelector.optionControl)!.parentElement!;
  expect(options.className).toBe("flex flex-col gap-4 pt-2.5");
  expect([...options.children].map((option) => option.textContent)).toEqual(["a", "b"]);
});

it("marks a required field as required for assistive technology, with no mark drawn", async () => {
  await ask([
    { type: "text", name: "a", label: "A", required: true },
    { type: "number", name: "c", label: "C" },
    { type: "radio", name: "d", label: "D", required: true, options: [{ value: "x" }] },
    { type: "date", name: "e", label: "E", required: true },
    { type: "time", name: "f", label: "F", required: true },
    { type: "datetime", name: "g", label: "G", required: true },
  ]);
  for (const name of ["e", "f", "g"]) expect(slot(name).querySelector("[role=spinbutton]")?.getAttribute("aria-required")).toBe("true");
  expect(field("A").getAttribute("aria-required")).toBe("true");
  expect(field("C").hasAttribute("aria-required")).toBe(false);
  expect(document.querySelector('[data-question-page] [role="radiogroup"]')?.getAttribute("aria-required")).toBe("true");
  expect(document.querySelector("[data-question-page]")?.textContent).not.toContain("*");
});

it("disables every kind of field outright while the answers are being sent", async () => {
  const panel = await ask(
    [
      { type: "text", name: "name", label: "Name" },
      { type: "number", name: "count", label: "Count" },
      ...WHEN,
      { type: "select", name: "pick", label: "Pick", options: [{ value: "a" }] },
      { type: "toggle", name: "urgent", label: "Urgent" },
      { type: "slider", name: "level", label: "Level", min: 0, max: 4 },
    ],
    { questionSetSubmit: "pending" },
  );
  await submitted();
  expect(panel.submits()).toHaveLength(1);
  expect(field("Name").disabled).toBe(true);
  expect(field("Count").disabled).toBe(true);
  for (const name of ["day", "at", "when"]) expect(slot(name).querySelector("[role=spinbutton]")?.getAttribute("aria-disabled")).toBe("true");
  expect(slot("pick").querySelector("button")?.disabled).toBe(true);
  expect(slot("urgent").querySelector("input")?.getAttribute("aria-disabled") ?? String(slot("urgent").querySelector("input")?.disabled)).toBe("true");
  expect(slot("level").querySelector("input")?.disabled).toBe(true);
});

it("draws the Markdown of labels, descriptions and options, names the controls without the marks, and sends the values as given", async () => {
  const panel = await ask([
    { type: "text", name: "version", label: "**Version**", description: "As `1.4.0`\n- no **v**\n- [rules](https://example.com/)", default: "**1**" },
    { type: "radio", name: "mode", label: "Mode", options: [{ value: "**on**", label: "**On**", description: "Then:\n- [a](https://example.com/)\n- b" }, { value: "off" }] },
    { type: "toggle", name: "notify", label: "**Notify** all" },
  ]);
  expect(field("Version").value).toBe("**1**");
  expect(slot("version").querySelector("label strong")?.textContent).toBe("Version");
  expect(slot("version").querySelectorAll(":is(li, [role=listitem])")).toHaveLength(2);
  expect(slot("version").querySelector("a")?.getAttribute("href")).toBe("https://example.com/");
  // An option's description describes a control, so nothing in it is a control or a structure of its own.
  expect(slot("mode").querySelector("a, [role=list]")).toBeNull();
  expect(slot("notify").querySelector("[role=switch]")?.getAttribute("aria-label") ?? slot("notify").textContent).toBe("Notify all");
  await click(slot("mode").querySelector("label strong"));
  await submitted();
  expect(data(panel)).toMatchObject({ version: "**1**", mode: "**on**" });
});
