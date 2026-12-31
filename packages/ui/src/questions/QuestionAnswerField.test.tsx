// @vitest-environment jsdom
import { messageText } from "../i18n/catalog";
import { act } from "react";
import { expect, it } from "vitest";

import { editorHeightOfRows } from "../composer/composerHeight";
import { questionSetContent, sessionOf, snapshotState } from "../fixtures/builders";
import { createFixtureDaemon } from "../fixtures/fixtureDaemon";
import { PageFormContext, type PageFormState } from "../forms/PageFormContext";
import { TEXT_AREA_MAX_ROWS } from "../primitives";
import type { Component } from "../protocol";
import { editorField, typeInEditor } from "../test/composerEditor";
import { BROWSER_HOST } from "../test/hosts";
import { mountHost } from "../test/mountHost";
import { QuestionAnswerField } from "./QuestionAnswerField";
import { heldQuestionDraft } from "./questionDrafts";

const ANSWER = questionSetContent([{ name: "color", label: "Which color?", options: [{ value: "red" }] }]).body.find((component) => component.type === "textarea" && component.name === "color_answer") as Extract<Component, { type: "textarea" }>;

/** The field in a form of its own: `state` overrides what the form says, `written` records what the user typed. */
function setUp(state: Partial<PageFormState> = {}, component: Extract<Component, { type: "textarea" }> = ANSWER, takesImages = true, decision = true) {
  const base = snapshotState({ sessions: [sessionOf("s", "c", "p", "Work", "idle")] });
  const providers = base.providers!.map((provider) => ({ ...provider, capabilities: { ...provider.capabilities, message_images: takesImages } }));
  const daemon = createFixtureDaemon({ state: { ...base, providers } });
  const written: string[] = [];
  const form: PageFormState = {
    values: {},
    setValue: (_name, value) => void written.push(String(value)),
    issues: new Map(),
    locked: false,
    submission: null,
    isShown: () => true,
    answerNames: new Set(["color_answer"]),
    checkPattern: () => {},
    renderDescription: (text) => text,
    ...state,
  };
  const session = daemon.store.getState().sessions.get("s")!;
  const container = mountHost(
    <PageFormContext.Provider value={form}>
      <QuestionAnswerField component={component} decision={decision} session={session} setId="q1" />
    </PageFormContext.Provider>,
    { daemon, platform: { kind: "browser", host: BROWSER_HOST } },
  );
  return { container, written, field: () => editorField(container), daemon };
}

it("names the editor by the visible label, which also names the question for assistive technology, and describes it", () => {
  const { container, field } = setUp({}, { ...ANSWER, description: "Say it in your own words." });
  const label = container.querySelector(`[id="${field().getAttribute("aria-labelledby")}"]`)!;
  expect(label.textContent).toContain("Your answer");
  expect(label.textContent).toContain("Which color?");
  expect(field().getAttribute("aria-required")).toBe("true");
  const description = container.querySelector(`[id="${field().getAttribute("aria-describedby")}"]`)!;
  expect(description.textContent).toBe("Say it in your own words.");
  // A field's own description keeps HeroUI's colour, as every field view's does.
  expect(description.classList.contains("text-app-muted")).toBe(false);
});

it("describes the editor by its error and marks it invalid while the form says the field is", () => {
  const { container, field } = setUp({ issues: new Map([["color_answer", { kind: "required" }]]) });
  expect(field().getAttribute("aria-invalid")).toBe("true");
  const error = container.querySelector(`[id="${field().getAttribute("aria-describedby")}"]`)!;
  expect(error.textContent).toBe(messageText("en", "report.invalid.required"));
});

it("reports the user's edits as the field's value", () => {
  const { written, field } = setUp();
  typeInEditor(field(), "Teal");
  expect(written).toEqual(["Teal"]);
});

// Rows 6 starts at six lines and grows to the most a text area shows; none means four; past that it never grows.
it.each<[number | undefined, number, number]>([
  [6, 6, TEXT_AREA_MAX_ROWS],
  [undefined, 4, TEXT_AREA_MAX_ROWS],
  [20, 20, 20],
])("grows with its text from rows %s: %s lines to %s lines", (rows, minRows, maxRows) => {
  const { rows: _rows, ...withoutRows } = ANSWER;
  const frame = setUp({}, rows === undefined ? withoutRows : { ...ANSWER, rows }).container.querySelector<HTMLElement>(".composer-editor")!;
  expect(frame.getAttribute("data-grow")).toBe("true");
  expect(frame.style.height).toBe("");
  expect(frame.style.minHeight).toBe(`${editorHeightOfRows(minRows)}px`);
  expect(frame.style.maxHeight).toBe(`${editorHeightOfRows(maxRows)}px`);
});

it("is disabled with the form's other fields, taking no paste", () => {
  const { container, field, daemon } = setUp({ disabled: true });
  expect(field().getAttribute("aria-disabled")).toBe("true");
  expect(container.querySelector("button")!.hasAttribute("disabled")).toBe(true);
  const event = new Event("paste", { bubbles: true, cancelable: true }) as ClipboardEvent;
  Object.defineProperty(event, "clipboardData", { value: { files: [new File(["x"], "a.txt")], getData: () => "" } });
  act(() => {
    field().dispatchEvent(event);
  });
  expect(heldQuestionDraft(daemon.store, "q1").attachments).toEqual({});
});

it("attaches an image as an image where the agent takes images, and as a file where it takes none", async () => {
  for (const takesImages of [true, false]) {
    const { field, daemon } = setUp({}, ANSWER, takesImages);
    const event = new Event("paste", { bubbles: true, cancelable: true }) as ClipboardEvent;
    Object.defineProperty(event, "clipboardData", { value: { files: [new File([new Uint8Array([137, 80, 78, 71])], "shot.png", { type: "image/png" })], getData: () => "" } });
    act(() => {
      field().dispatchEvent(event);
    });
    const [attachment] = heldQuestionDraft(daemon.store, "q1").attachments.color_answer ?? [];
    expect(attachment?.image).toBe(takesImages);
  }
});

it("puts focus in the editor when the visible label is pressed, unless the form is disabled", () => {
  const { container, field } = setUp();
  const label = container.querySelector("label")!;
  act(() => label.click());
  expect(document.activeElement).toBe(field());
  const off = setUp({ disabled: true });
  (document.activeElement as HTMLElement).blur();
  act(() => off.container.querySelector("label")!.click());
  expect(document.activeElement).not.toBe(off.field());
});

it("hints that a note or files can be added where the agent gave no placeholder, by what the field is, and gives a question's own text area only its own", () => {
  setUp();
  expect(document.body.textContent).toContain(messageText("en", "questions.answerPlaceholder"));
  const note = { ...ANSWER, name: "color_note", label: "Add a note (optional)", required: false };
  setUp({ answerNames: new Set() }, note);
  expect(document.body.textContent).toContain(messageText("en", "questions.notePlaceholder"));
  setUp({}, { ...ANSWER, placeholder: "Say it" });
  expect(document.body.textContent).toContain("Say it");
  const notes = { type: "textarea" as const, name: "notes", label: "Release notes" };
  const plain = setUp({ answerNames: new Set() }, notes, true, false).container;
  expect(plain.textContent).not.toContain("attach files");
  expect(setUp({ answerNames: new Set() }, { ...notes, placeholder: "What changed" }, true, false).container.textContent).toContain("What changed");
});

it("dims a disabled form's input with a veil in the Questions card's own colour", () => {
  const veil = (container: HTMLElement) => container.querySelector<HTMLElement>("[class*='after:bg-panel-sidebar/55']");
  const on = setUp({ disabled: true }).container;
  expect(veil(on)!.hasAttribute("data-disabled")).toBe(true);
  expect(veil(on)!.classList.contains("data-disabled:after:bg-panel-sidebar/55")).toBe(true);
  expect(setUp().container.querySelector("[data-disabled]")).toBeNull();
});
