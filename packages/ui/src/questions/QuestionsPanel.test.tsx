// @vitest-environment jsdom
import { messageText } from "../i18n/catalog";
import "../input/focusGuard";
import { act } from "react";
import { expect, it, vi } from "vitest";

import { errorAlerts } from "../components/alerts/errorAlerts";
import { type FieldsQuestionSpec, type QuestionSpec } from "../fixtures/builders";
import { FIRST_WRITE_DELAY_MS } from "../components/announce/StatusAnnouncer";
import { editorField, editorValue, typeInEditor } from "../test/composerEditor";
import { chooseItem, menuEntries, recordSelections, rightClick } from "../viewer/viewerTestSupport";
import { click } from "../test/dom";
import { IS_MAC } from "../test/hosts";
import { partSelector } from "../primitives/parts";
import { buttonNamed, mount, option, position, settle, shownQuestion, slot, text } from "./questionsPanelTestSupport";
import { tokenMarker } from "../composer/draftSegments";
import { heldQuestionDraft, setQuestionPhase, updateQuestionDraft } from "./questionDrafts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const COLOR: QuestionSpec = {
  name: "color",
  label: "Which color?",
  description: "Pick the theme color.",
  options: [{ value: "red", label: "Red", recommended: true, description: "Warm." }, { value: "blue", label: "Blue" }],
};
const SIZE: QuestionSpec = { name: "size", label: "Which size?", options: [{ value: "s", label: "Small" }, { value: "l", label: "Large" }] };
const TOPPINGS: QuestionSpec = { name: "toppings", label: "Which toppings?", multiple: true, options: [{ value: "ham", label: "Ham" }, { value: "egg", label: "Egg" }] };


async function questionMenu(fields: FieldsQuestionSpec["fields"]) {
  const quote = vi.fn();
  const revealInput = vi.fn();
  const panel = mount([{ title: "What changed?", fields }, SIZE], {
    quoteTarget: { blocked: () => undefined, quote, revealInput, project: () => undefined, contextBlocked: () => false, addContext: () => {} },
  });
  await settle();
  return { ...panel, title: panel.card.querySelector("h3")!, quote, revealInput };
}

it.each(["first", "last focused"])("appends a quote to the %s written answer and focuses it without sending or using the session input", async (target) => {
  const panel = await questionMenu([
    { type: "textarea", name: "notes", label: "Notes", default: "Draft" },
    { type: "textarea", name: "details", label: "Details", default: "Draft" },
  ]);
  const first = editorField(slot("notes"));
  const second = editorField(slot("details"));
  const useSecond = target === "last focused";
  if (useSecond) act(() => second.focus());
  document.getSelection()!.selectAllChildren(panel.title);
  await rightClick(panel.title);
  expect(menuEntries()).toEqual(["Copy", "Quote", "Select all"]);
  await chooseItem("Quote");
  expect(editorValue(useSecond ? second : first)).toBe("Draft\n> What changed?\n");
  expect(editorValue(useSecond ? first : second)).toBe("Draft");
  expect(document.activeElement).toBe(useSecond ? second : first);
  expect(panel.submits()).toHaveLength(0);
  expect(panel.quote).not.toHaveBeenCalled();
  expect(panel.revealInput).not.toHaveBeenCalled();
});

it("quotes the whole question with visible options and descriptions but without drafts, placeholders or hidden options", async () => {
  const panel = await questionMenu([
    { type: "textarea", name: "notes", label: "Notes", default: "My draft" },
    { type: "textarea", name: "details", label: "Details", placeholder: "Give details here" },
    { type: "choice", ...COLOR },
    { type: "select", name: "finish", label: "Finish", options: [{ value: "matte", label: "Matte" }, { value: "gloss", label: "Glossy" }] },
  ]);
  const region = panel.title.closest<HTMLElement>('[role="region"]')!;
  act(() => region.focus());
  expect(region.textContent).toContain("Give details here");
  expect(slot("finish").querySelector("select")?.textContent).toContain("Glossy");
  const select = new KeyboardEvent("keydown", { key: "a", metaKey: IS_MAC, ctrlKey: !IS_MAC, bubbles: true, cancelable: true });
  act(() => void region.dispatchEvent(select));
  expect(select.defaultPrevented).toBe(true);
  await rightClick(panel.title);
  await chooseItem("Quote");
  const answer = editorValue(editorField(slot("notes")));
  expect(answer).toMatch(/^My draft\n> What changed\?/);
  expect(answer).toContain("Pick the theme color.");
  expect(answer).toContain("Red");
  expect(answer).toContain("Warm.");
  expect(answer).toContain("Blue");
  expect(answer.match(/My draft/g)).toHaveLength(1);
  expect(answer).not.toContain("Give details here");
  expect(answer).toContain("Finish");
  expect(answer).not.toContain("Glossy");
});

it.each(["absent", "disabled"])("keeps Copy and Select all without offering a session quote when the answer editor is %s", async (state) => {
  const panel = await questionMenu([{ type: state === "absent" ? "text" : "textarea", name: "notes", label: "Notes" }]);
  if (state === "disabled") act(() => setQuestionPhase(panel.daemon.store, "q1", "sending"));
  document.getSelection()!.selectAllChildren(panel.title);
  await rightClick(panel.title);
  expect(menuEntries()).toEqual(["Copy", "Select all"]);
});

it("leaves editing to the answer input and confines keyboard menu selection to the current question", async () => {
  const panel = await questionMenu([{ type: "textarea", name: "notes", label: "Notes" }]);
  expect((await rightClick(editorField(panel.card))).defaultPrevented).toBe(false);
  const region = panel.title.closest<HTMLElement>('[role="region"]')!;
  act(() => region.focus());
  document.getSelection()!.removeAllRanges();
  const selections = recordSelections();
  await act(async () => { region.dispatchEvent(new KeyboardEvent("keydown", { key: "F10", shiftKey: true, bubbles: true, cancelable: true })); });
  expect(menuEntries()).toEqual(["Select all"]);
  await chooseItem("Select all");
  expect(selections).toEqual([expect.stringContaining("What changed?")]);
  expect(selections[0]).not.toContain("Next");
});

it("loads the set and shows the first question: label, description and the options with the recommended badge, no pager for one question", async () => {
  const panel = mount([COLOR]);
  await settle();
  expect(panel.sent[0]).toEqual({ type: "get_question_set", session: "s" });
  expect(shownQuestion()).toBe("color");
  expect(text()).toContain("Which color?");
  expect(text()).toContain("Pick the theme color.");
  expect(text()).toContain("Recommended");
  expect(text()).toContain("Warm.");
  expect(position()).toBeUndefined();
  expect(buttonNamed("Back")).toBeUndefined();
  expect(buttonNamed("Next")).toBeUndefined();
  expect(buttonNamed("Submit")).toBeDefined();
});

it("submits untouched recommendations, including a question they make visible", async () => {
  const panel = mount([COLOR, { ...TOPPINGS, visible_when: { field: "color", equals: "red" }, options: TOPPINGS.options.map((item) => ({ ...item, recommended: true })) }]);
  await settle();
  expect(position()).toBe("1 / 2");
  await click(buttonNamed("Next"));
  expect(option("Ham").checked).toBe(true);
  expect(option("Egg").checked).toBe(true);
  await click(buttonNamed("Submit"));
  expect(panel.submits()).toMatchObject([{ data: { color: "red", toppings: ["ham", "egg"] } }]);
});

it("leaves a cleared recommendation empty when returning to the question", async () => {
  const panel = mount([{ ...TOPPINGS, options: [{ value: "ham", label: "Ham", recommended: true }, { value: "egg", label: "Egg" }] }]);
  await settle();
  expect(option("Ham").checked).toBe(true);
  await click(option("Ham"));
  panel.close();
  panel.show();
  await settle();
  expect(option("Ham").checked).toBe(false);
  await click(buttonNamed("Submit"));
  expect(panel.submits()).toHaveLength(0);
  expect(text()).toContain(messageText("en", "report.invalid.requiredSelection"));
});

it("draws a short question as the page's heading, with its description quieter under it, and names and describes its options by them", async () => {
  mount([COLOR, TOPPINGS, { title: "Form", fields: [{ type: "text", name: "note", label: "Note" }] }]);
  await settle();
  const heading = document.querySelector<HTMLElement>("[data-question-page] h3")!;
  expect(heading.textContent).toBe("Which color?");
  expect(heading.className).toContain("text-lg font-semibold");
  // The question's text is drawn once, as the heading: the options' group has no label of its own.
  expect([...document.querySelectorAll("[data-question-page] *")].filter((element) => element.children.length === 0 && element.textContent === "Which color?")).toEqual([heading]);
  const group = document.querySelector<HTMLElement>('[data-question-page] [role="radiogroup"]')!;
  expect(group.getAttribute("aria-labelledby")).toBe(heading.id);
  const description = document.getElementById(group.getAttribute("aria-describedby")!.split(" ")[0]!)!;
  expect(description.textContent).toBe("Pick the theme color.");
  expect(description.classList.contains("text-app-muted")).toBe(true);
  expect(heading.compareDocumentPosition(description) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(description.compareDocumentPosition(group) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  // A short question of several selections in a set that mixes in a question of fields, the same.
  await click(buttonNamed("Next"));
  const multiple = document.querySelector<HTMLElement>("[data-question-page] h3")!;
  expect(multiple.textContent).toBe("Which toppings?");
  expect(document.querySelector('[data-question-page] [role="group"]')?.getAttribute("aria-labelledby")).toBe(multiple.id);
  expect([...document.querySelectorAll("[data-question-page] *")].filter((element) => element.children.length === 0 && element.textContent === "Which toppings?")).toEqual([multiple]);
});

it("pages one question at a time with the footer's Back, Next and Submit and the header's position, never validating on a move", async () => {
  mount([COLOR, SIZE, TOPPINGS]);
  await settle();
  expect(position()).toBe("1 / 3");
  expect(buttonNamed("Back")).toBeUndefined();
  expect(buttonNamed("Next")).toBeDefined();
  expect(buttonNamed("Submit")).toBeUndefined();
  expect(buttonNamed("Previous question")).toBeUndefined();
  expect(buttonNamed("Next question")).toBeUndefined();
  // A question can be skipped.
  await click(buttonNamed("Next"));
  expect(shownQuestion()).toBe("size");
  expect(position()).toBe("2 / 3");
  expect(text()).not.toContain(messageText("en", "report.invalid.requiredChoice"));
  await click(buttonNamed("Next"));
  expect(shownQuestion()).toBe("toppings");
  expect(buttonNamed("Next")).toBeUndefined();
  expect(buttonNamed("Back")).toBeDefined();
  expect(buttonNamed("Submit")).toBeDefined();
  await click(buttonNamed("Back"));
  expect(shownQuestion()).toBe("size");
});

it("puts focus on the first control of the question a footer move shows", async () => {
  mount([COLOR, SIZE]);
  await settle();
  act(() => (buttonNamed("Next") as HTMLElement).focus());
  await click(buttonNamed("Next"));
  expect(document.activeElement?.closest("[data-page-field]")?.getAttribute("data-page-field")).toBe("size");
  await click(buttonNamed("Back"));
  expect(shownQuestion()).toBe("color");
  expect(document.activeElement).toBe(document.querySelector("[data-page-field=color] input"));
});

it("draws a question's images as thumbnails that open in the image dialog, and a non-embedded address as its description alone", async () => {
  const embedded = { url: "data:image/png;base64,AAAA", description: "The current layout" };
  const remote = { url: "https://example.com/a.png", description: "A remote picture" };
  const panel = mount([COLOR], { images: { color: [embedded, remote] } });
  await settle();
  const thumbnail = document.querySelector<HTMLButtonElement>('button[aria-label="The current layout"]')!;
  expect(thumbnail.querySelector("img")?.getAttribute("src")).toBe(embedded.url);
  expect(text()).toContain("The current layout");
  expect(text()).toContain("A remote picture");
  expect(document.querySelector('button[aria-label="A remote picture"]')).toBeNull();
  expect(thumbnail.closest("ul")!.querySelectorAll("img")).toHaveLength(1);
  expect(document.querySelector(`img[src="${remote.url}"]`)).toBeNull();
  // Between the description and the options.
  const group = document.querySelector("[data-question-page]")!;
  expect(group.textContent!.indexOf("Pick the theme color.")).toBeLessThan(group.textContent!.indexOf("The current layout"));
  expect(group.textContent!.indexOf("The current layout")).toBeLessThan(group.textContent!.indexOf("Red"));
  await click(thumbnail);
  expect(document.querySelector("[role=dialog]")).not.toBeNull();
  expect(panel.sent.some((body) => body.type === "submit_question_set")).toBe(false);
});

it("shows no error before the first Submit, then sends nothing and lands on the first unanswered question with its error shown", async () => {
  const panel = mount([COLOR, SIZE, TOPPINGS]);
  await settle();
  await click(option("Red"));
  await click(buttonNamed("Next"));
  await click(buttonNamed("Next"));
  expect(text()).not.toContain("Choose");
  await click(buttonNamed("Submit"));
  expect(panel.submits()).toHaveLength(0);
  expect(shownQuestion()).toBe("size");
  expect(text()).toContain(messageText("en", "report.invalid.requiredChoice"));
  expect(document.activeElement?.closest("[data-page-field]")?.getAttribute("data-page-field")).toBe("size");
  // From then on each question shows its own errors as its fields change.
  await click(option("Small"));
  expect(text()).not.toContain(messageText("en", "report.invalid.requiredChoice"));
  await click(buttonNamed("Next"));
  expect(text()).toContain(messageText("en", "report.invalid.requiredSelection"));
});

it("requires the written answer while Other is chosen, and shows the note while a preset is", async () => {
  const panel = mount([COLOR]);
  await settle();
  expect(option("Red").checked).toBe(true);
  expect(text()).toContain("Add a note (optional)");
  await click(option("Other"));
  expect(text()).not.toContain("Add a note");
  expect(text()).toContain(messageText("en", "report.yourAnswer"));
  await click(buttonNamed("Submit"));
  expect(panel.submits()).toHaveLength(0);
  expect(text()).toContain(messageText("en", "report.invalid.required"));
  typeInEditor(editorField(document.querySelector("[data-page-field=color_answer]")!), "Green");
  await click(buttonNamed("Submit"));
  expect(panel.submits()).toEqual([{ type: "submit_question_set", question_set: "q1", data: { color: "__other__", color_answer: "Green" }, segments: { color_answer: [{ kind: "text", text: "Green" }] } }]);
});

it("submits the answers once with the set's id, locking the fields and showing Submit sending until the panel goes", async () => {
  const panel = mount([COLOR, TOPPINGS], { questionSetSubmit: "pending" });
  await settle();
  await click(option("Blue"));
  typeInEditor(editorField(document.querySelector("[data-page-field=color_note]")!), "Soon");
  await click(buttonNamed("Next"));
  await click(option("Egg"));
  await click(option("Ham"));
  await click(buttonNamed("Submit"));
  expect(panel.submits()).toEqual([{ type: "submit_question_set", question_set: "q1", data: { color: "blue", color_note: "Soon", toppings: ["ham", "egg"] }, segments: { color_note: [{ kind: "text", text: "Soon" }] } }]);
  const submit = document.getElementById("questions-submit")!;
  expect(submit.getAttribute("aria-busy")).toBe("true");
  await click(submit);
  expect(panel.submits()).toHaveLength(1);
  act(() => void vi.advanceTimersByTime(FIRST_WRITE_DELAY_MS));
  expect([...document.querySelectorAll("[role=status]")].map((region) => region.textContent)).toContain("Submitting…");
});

/** The fields of the question shown: its inputs, its editors and its Attach buttons, each with whether it is disabled. */
const fields = () =>
  [...document.querySelectorAll<HTMLElement>("[data-question-page] input:not([type=hidden]), [data-question-page] .cm-content, [data-question-page] [data-page-field] button")].map((element) => ({
    disabled: element instanceof HTMLInputElement || element instanceof HTMLButtonElement ? element.disabled : element.getAttribute("aria-disabled") === "true",
    readOnly: element instanceof HTMLInputElement ? element.readOnly : false,
  }));

it("disables every field outright while the set is being sent, the footer's paging with them", async () => {
  mount([COLOR, TOPPINGS], { questionSetSubmit: "pending" });
  await settle();
  await click(option("Blue"));
  await click(buttonNamed("Next"));
  await click(option("Egg"));
  expect(fields().every((field) => !field.disabled)).toBe(true);
  await click(buttonNamed("Submit"));
  expect(fields().length).toBeGreaterThan(0);
  expect(fields().every((field) => field.disabled)).toBe(true);
  // Nor can the footer move the question while the set is out.
  expect((buttonNamed("Back") as HTMLButtonElement).disabled).toBe(true);
  // The look is a disabled control's, with nothing of a submitted page's locked fields.
  expect(document.querySelector(`[data-question-page] :is(${partSelector.optionControl})`)?.hasAttribute("data-disabled")).toBe(true);
  expect(fields().some((field) => field.readOnly)).toBe(false);
});

it("disables the note's editor too while the set is out", async () => {
  mount([COLOR], { questionSetSubmit: "pending" });
  await settle();
  await click(option("Red"));
  await click(buttonNamed("Submit"));
  expect(document.querySelector("[data-page-field=color_note] .cm-content")!.getAttribute("aria-disabled")).toBe("true");
});

it("enables the fields again after a refusal that keeps the draft", async () => {
  const refusal = { code: "session_not_running", params: { session: "s" }, message: "This session is not running." };
  mount([COLOR], { questionSetSubmit: { error: refusal, delivered: false } });
  await settle();
  await click(option("Red"));
  await click(buttonNamed("Submit"));
  await settle();
  expect(fields().every((field) => !field.disabled)).toBe(true);
});

it("takes nothing more upon acceptance: the record arrives without the set and the panel goes by itself", async () => {
  const panel = mount([COLOR]);
  await settle();
  await click(option("Red"));
  await click(buttonNamed("Submit"));
  await settle();
  expect(panel.daemon.store.getState().sessions.get("s")?.pending_question_set).toBeUndefined();
  expect(errorAlerts.getSnapshot()).toEqual([]);
  expect(document.querySelector("[data-question-page]")).toBeNull();
  expect(panel.submits()).toHaveLength(1);
});

it("raises the error, unlocks the fields and keeps the draft when the delivery certainly failed", async () => {
  const refusal = { code: "session_not_running", params: { session: "s" }, message: "This session is not running." };
  const panel = mount([COLOR], { questionSetSubmit: { error: refusal, delivered: false } });
  await settle();
  await click(option("Blue"));
  await click(buttonNamed("Submit"));
  await settle();
  expect(errorAlerts.getSnapshot()).toHaveLength(1);
  expect(errorAlerts.getSnapshot()[0].title).toBe(messageText("en", "questions.submitFailedTitle"));
  expect(errorAlerts.getSnapshot()[0].error).toMatchObject({ code: "session_not_running" });
  expect(document.getElementById("questions-submit")?.getAttribute("aria-busy")).not.toBe("true");
  expect(option("Blue").checked).toBe(true);
  expect(heldQuestionDraft(panel.daemon.store, "q1").values).toMatchObject({ color: "blue" });
  await click(buttonNamed("Submit"));
  expect(panel.submits()).toHaveLength(2);
});

it("says the answers may not have arrived when the acceptance is unconfirmed, the daemon having used the set up", async () => {
  const unconfirmed = { code: "message_acceptance_unconfirmed", params: { agent: "Codex" }, message: "Codex did not confirm that it accepted a message." };
  const panel = mount([COLOR], { questionSetSubmit: { error: unconfirmed, delivered: true } });
  await settle();
  await click(option("Red"));
  await click(buttonNamed("Submit"));
  await settle();
  expect(errorAlerts.getSnapshot()).toHaveLength(1);
  expect(String((errorAlerts.getSnapshot()[0].error as Error).message)).toContain("may already be queued");
  expect(document.querySelector("[data-question-page]")).toBeNull();
  expect(panel.submits()).toHaveLength(1);
});

it("keeps the draft and the question shown across the panel going away and coming back", async () => {
  const first = mount([COLOR, SIZE]);
  await settle();
  await click(option("Blue"));
  await click(buttonNamed("Next"));
  const { daemon } = first;
  first.close();
  expect(heldQuestionDraft(daemon.store, "q1")).toEqual({ values: expect.objectContaining({ color: "blue" }), attachments: {}, index: 1, phase: "editing" });
});

it("shows the failure card with Try again when the set cannot be loaded, and loads it on retry", async () => {
  const panel = mount([COLOR], { refuseLoad: true });
  await settle();
  expect(text()).toContain(messageText("en", "questions.loadFailed"));
  expect(document.querySelector("[data-question-page]")).toBeNull();
  panel.control.refuseLoad = false;
  await click(buttonNamed("Try again"));
  await settle();
  expect(text()).toContain("Which color?");
});

it("comes back locked and sending when the panel was closed while the submission was out", async () => {
  const panel = mount([COLOR], { questionSetSubmit: "pending" });
  await settle();
  await click(option("Red"));
  await click(buttonNamed("Submit"));
  panel.close();
  expect(heldQuestionDraft(panel.daemon.store, "q1").phase).toBe("sending");
  panel.show();
  await settle();
  expect(document.getElementById("questions-submit")?.getAttribute("aria-busy")).toBe("true");
  await click(document.getElementById("questions-submit"));
  expect(panel.submits()).toHaveLength(1);
});

it("comes back unlocked, with the draft, when the delivery certainly failed while the panel was closed", async () => {
  const refusal = { code: "session_not_running", params: { session: "s" }, message: "This session is not running." };
  const panel = mount([COLOR], { questionSetSubmit: { error: refusal, delivered: false } });
  await settle();
  await click(option("Blue"));
  await click(buttonNamed("Submit"));
  panel.close();
  await settle();
  expect(heldQuestionDraft(panel.daemon.store, "q1").phase).toBe("editing");
  panel.show();
  await settle();
  expect(document.getElementById("questions-submit")?.getAttribute("aria-busy")).not.toBe("true");
  expect(option("Blue").checked).toBe(true);
});

/** Pastes `files` into the editor of written field `name`, as a paste of files into the composer does. */
function pasteInto(name: string, ...files: File[]) {
  const event = new Event("paste", { bubbles: true, cancelable: true }) as ClipboardEvent;
  Object.defineProperty(event, "clipboardData", { value: { files, getData: () => "" } });
  act(() => {
    editorField(document.querySelector(`[data-page-field=${name}]`)!).dispatchEvent(event);
  });
}

/** Waits until every attachment of the set's draft has its path. */
const arrived = (store: ReturnType<typeof mount>["daemon"]["store"], count: number) =>
  act(async () => {
    await vi.waitFor(() => {
      const held = Object.values(heldQuestionDraft(store, "q1").attachments).flat();
      expect(held).toHaveLength(count);
      expect(held.every((attachment) => attachment.path !== undefined)).toBe(true);
    });
  });

const ATTACHED = "/Users/dev/.octoboard/run/s/attachments/notes.txt";

it("lets an attachment alone answer a required written field, sending it as segments beside the text it stands for", async () => {
  const panel = mount([COLOR]);
  await settle();
  await click(option("Other"));
  pasteInto("color_answer", new File(["hello"], "notes.txt", { type: "text/plain" }));
  await arrived(panel.daemon.store, 1);
  await click(buttonNamed("Submit"));
  const [request] = panel.submits();
  expect(request).toMatchObject({ type: "submit_question_set", question_set: "q1", segments: { color_answer: [{ kind: "file", path: expect.stringContaining("notes.txt") }] } });
  expect((request as { data: { color_answer: string } }).data.color_answer).toContain("notes.txt");
});

it("holds Submit back while a file is still being attached", async () => {
  const panel = mount([COLOR]);
  await settle();
  // A file whose path has not arrived (a seeded draft keeps the window's upload queue free for the other tests).
  const waiting = { id: "w1", name: "notes.txt", image: false };
  updateQuestionDraft(panel.daemon.store, "q1", (held) => ({ ...held, values: { color: "__other__", color_answer: tokenMarker({ kind: "attachment", id: "w1" }) }, attachments: { color_answer: [waiting] } }));
  await settle();
  const submit = document.getElementById("questions-submit")!;
  expect(submit.getAttribute("aria-disabled")).toBe("true");
  await click(submit);
  expect(panel.submits()).toHaveLength(0);
  updateQuestionDraft(panel.daemon.store, "q1", (held) => ({ ...held, attachments: { color_answer: [{ ...waiting, path: "/notes.txt" }] } }));
  await settle();
  await click(buttonNamed("Submit"));
  expect(panel.submits()).toHaveLength(1);
});

it("submits any number of images over the shown field, wherever the editor's content has moved from", async () => {
  const panel = mount([COLOR]);
  await settle();
  const images = Array.from({ length: 11 }, (_, index) => ({ id: `i${index}`, name: `i${index}.png`, image: true, path: `/i${index}.png` }));
  const text = images.map((image) => tokenMarker({ kind: "attachment", id: image.id })).join("");
  const imageSegments = (count: number) => images.slice(0, count).map((image) => ({ kind: "image", path: image.path }));
  updateQuestionDraft(panel.daemon.store, "q1", (held) => ({ ...held, values: { color: "__other__", color_answer: text }, attachments: { color_answer: images } }));
  await settle();
  expect(document.getElementById("questions-submit")!.getAttribute("aria-disabled")).not.toBe("true");
  await click(buttonNamed("Submit"));
  expect(panel.submits()).toHaveLength(1);
  expect((panel.submits()[0] as { segments: Record<string, unknown[]> }).segments.color_answer).toEqual(imageSegments(11));
});

it("carries the images along with the editor to another choice's note, and submits them all there", async () => {
  const panel = mount([COLOR]);
  await settle();
  const images = Array.from({ length: 11 }, (_, index) => ({ id: `i${index}`, name: `i${index}.png`, image: true, path: `/i${index}.png` }));
  const text = images.map((image) => tokenMarker({ kind: "attachment", id: image.id })).join("");
  updateQuestionDraft(panel.daemon.store, "q1", (held) => ({ ...held, values: { color: "__other__", color_answer: text }, attachments: { color_answer: images } }));
  await settle();
  await click(option("Red"));
  await click(buttonNamed("Submit"));
  expect(panel.submits()).toHaveLength(1);
  const [request] = panel.submits() as Array<{ segments: Record<string, Array<{ kind: string }>> }>;
  expect(request!.segments.color_note?.filter((segment) => segment.kind === "image")).toHaveLength(11);
});

const editors = () => document.querySelectorAll("[data-question-page] .cm-content");

it("serves the note and the written answer with one editor, switching its label and required state with the selection and carrying what was written", async () => {
  const panel = mount([COLOR]);
  await settle();
  expect(editors()).toHaveLength(1);
  const editor = editors()[0]!;
  const labelOf = () => document.getElementById(editor.getAttribute("aria-labelledby")!)!.textContent;
  expect(labelOf()).toContain("Add a note");
  expect(editor.getAttribute("aria-required")).toBeNull();
  typeInEditor(editor, "a note");
  pasteInto("color_note", new File(["hello"], "notes.txt", { type: "text/plain" }));
  await arrived(panel.daemon.store, 1);
  await click(option("Other"));
  // The same editor, now the required answer, holding what was written.
  expect(editors()).toHaveLength(1);
  expect(editors()[0]).toBe(editor);
  expect(document.querySelector("[data-page-field=color_answer]")).not.toBeNull();
  expect(document.querySelector("[data-page-field=color_note]")).toBeNull();
  expect(labelOf()).toContain("Your answer");
  expect(editor.getAttribute("aria-required")).toBe("true");
  expect(editor.textContent).toContain("a note");
  expect(document.querySelector("[data-page-field=color_answer] [data-attachment-chip]")).not.toBeNull();
  const held = heldQuestionDraft(panel.daemon.store, "q1");
  expect(held.values).toMatchObject({ color_note: "" });
  expect(held.attachments.color_note).toEqual([]);
  expect(held.attachments.color_answer).toHaveLength(1);
  await click(buttonNamed("Submit"));
  const [request] = panel.submits() as Array<{ data: Record<string, unknown>; segments: Record<string, unknown[]> }>;
  expect(Object.keys(request!.segments)).toEqual(["color_answer"]);
  expect(request!.segments.color_answer).toEqual([{ kind: "text", text: "a note" }, { kind: "file", path: ATTACHED }]);
  expect(request!.data).not.toHaveProperty("color_note");
});

it("keeps a field's files with the set across paging, the panel going away and a refusal", async () => {
  const refusal = { code: "session_not_running", params: { session: "s" }, message: "This session is not running." };
  const first = mount([COLOR, SIZE], { questionSetSubmit: { error: refusal, delivered: false } });
  await settle();
  await click(option("Other"));
  pasteInto("color_answer", new File(["hello"], "notes.txt", { type: "text/plain" }));
  await arrived(first.daemon.store, 1);
  await click(buttonNamed("Next"));
  first.close();
  first.show();
  await settle();
  await click(buttonNamed("Back"));
  expect(document.querySelector("[data-page-field=color_answer] [data-attachment-chip]")).not.toBeNull();
  await click(buttonNamed("Next"));
  await click(option("Small"));
  await click(buttonNamed("Submit"));
  await settle();
  expect(heldQuestionDraft(first.daemon.store, "q1").attachments.color_answer?.[0]?.path).toBe(ATTACHED);
  expect(first.submits()).toHaveLength(1);
});

it("submits the images of every shown written field together, however many they are over the set", async () => {
  const panel = mount([COLOR, SIZE]);
  await settle();
  const images = (prefix: string, count: number) => Array.from({ length: count }, (_, index) => ({ id: `${prefix}${index}`, name: `${prefix}${index}.png`, image: true, path: `/${prefix}${index}.png` }));
  const markers = (list: ReturnType<typeof images>) => list.map((image) => tokenMarker({ kind: "attachment", id: image.id })).join("");
  const first = images("a", 6);
  const second = images("b", 5);
  updateQuestionDraft(panel.daemon.store, "q1", (held) => ({
    ...held,
    values: { color: "__other__", color_answer: markers(first), size: "__other__", size_answer: markers(second) },
    attachments: { color_answer: first, size_answer: second },
  }));
  await settle();
  // Eleven images over two questions, in one submission.
  await click(buttonNamed("Next"));
  expect(document.getElementById("questions-submit")!.getAttribute("aria-disabled")).not.toBe("true");
  await click(buttonNamed("Submit"));
  expect(panel.submits()).toHaveLength(1);
  const [request] = panel.submits() as Array<{ segments: Record<string, Array<{ kind: string; path?: string }>> }>;
  const paths = (field: string) => request!.segments[field]?.filter((segment) => segment.kind === "image").map((segment) => segment.path);
  expect(paths("color_answer")).toEqual(first.map((image) => image.path));
  expect(paths("size_answer")).toEqual(second.map((image) => image.path));
});

it("sends a written answer of text alone as the question's text, with no file in it", async () => {
  const panel = mount([COLOR]);
  await settle();
  await click(option("Other"));
  typeInEditor(editorField(document.querySelector("[data-page-field=color_answer]")!), "my own words");
  await click(buttonNamed("Submit"));
  const [request] = panel.submits() as Array<{ data: Record<string, unknown>; segments: Record<string, unknown[]> }>;
  expect(request!.data).toMatchObject({ color: "__other__", color_answer: "my own words" });
  expect(request!.segments).toEqual({ color_answer: [{ kind: "text", text: "my own words" }] });
});

it("keeps every field disabled once the answers are sent, until the panel closes: the editor and its Attach included", async () => {
  const panel = mount([COLOR]);
  await settle();
  await click(option("Red"));
  setQuestionPhase(panel.daemon.store, "q1", "sent");
  await settle();
  expect(fields().length).toBeGreaterThan(0);
  expect(fields().every((field) => field.disabled)).toBe(true);
  const frame = document.querySelector("[data-page-field=color_note] .composer-editor");
  expect(frame?.getAttribute("data-disabled")).toBe("true");
  expect(document.querySelector(`[data-question-page] :is(${partSelector.optionControl})`)?.hasAttribute("data-disabled")).toBe(true);
  expect(document.querySelector("[data-page-field=color_note] button")?.hasAttribute("disabled")).toBe(true);
});

/** A question of several fields holding every field type a question takes. */
const RELEASE: FieldsQuestionSpec = {
  title: "Release",
  description: "Pick what ships **next**.",
  fields: [
    { type: "text", name: "version", label: "Version", required: true, pattern: "\\d+\\.\\d+" },
    { type: "choice", name: "channel", label: "Channel", options: [{ value: "beta", label: "Beta", recommended: true }, { value: "stable", label: "Stable" }] },
    { type: "number", name: "count", label: "Count", required: true, min: 1, max: 10, step: 1 },
    { type: "date", name: "day", label: "Day" },
    { type: "time", name: "at", label: "At" },
    { type: "datetime", name: "stamp", label: "Stamp" },
    { type: "radio", name: "mode", label: "Mode", required: true, options: [{ value: "fast", label: "Fast" }, { value: "safe", label: "Safe" }] },
    { type: "select", name: "region", label: "Region", options: [{ value: "eu" }, { value: "us" }] },
    { type: "checkboxes", name: "extras", label: "Extras", max_selected: 1, options: [{ value: "docs", label: "Docs" }, { value: "logs", label: "Logs" }] },
    { type: "toggle", name: "notify", label: "Notify" },
    { type: "slider", name: "level", label: "Level", min: 0, max: 4 },
    { type: "textarea", name: "notes", label: "Release notes", max_length: 5 },
  ],
};

/** Sets what the user entered into set `q1`, as the fields themselves would. */
const enter = (panel: ReturnType<typeof mount>, values: Record<string, unknown>) =>
  act(() => updateQuestionDraft(panel.daemon.store, "q1", (held) => ({ ...held, values: { ...(held.values ?? {}), ...values } as never })));

it("draws a question of several fields under its title, description and images, every field type with the report form's views and the text area as a rich text input", async () => {
  const image = { url: "data:image/png;base64,AAAA", description: "The plan" };
  mount([COLOR, RELEASE], { images: { version: [image] } });
  await settle();
  await click(buttonNamed("Next"));
  const page = document.querySelector("[data-question-page]")!;
  expect(page.querySelector("h3")?.textContent).toBe("Release");
  expect(page.textContent).toContain("Pick what ships");
  // The description reads one step quieter than the title, the colour on the Markdown's own root, not a wrapper's.
  const markdown = [...page.querySelectorAll(".text-app-muted")].find((element) => element.textContent?.includes("Pick what ships"));
  expect(markdown).toBeDefined();
  expect(markdown!.classList.contains("report-markdown") || markdown!.tagName === "P").toBe(true);
  // A field's choice keeps its label: only a short question's choice draws its question as the heading.
  expect(page.querySelector("[data-page-field=channel]")?.textContent).toContain("Channel");
  expect(page.querySelector('button[aria-label="The plan"]')).not.toBeNull();
  const names = [...page.querySelectorAll("[data-page-field]")].map((field) => field.getAttribute("data-page-field"));
  expect(names).toEqual(["version", "channel", "channel_note", "count", "day", "at", "stamp", "mode", "region", "extras", "notify", "level", "notes"]);
  expect(page.querySelector("[data-page-field=notes] .cm-content")).not.toBeNull();
  expect(page.querySelector("[data-page-field=notes] textarea")).toBeNull();
  expect(option("Beta").checked).toBe(true);
});

it("checks every field of a question of several fields before sending, then sends one answer per field in the set's order", async () => {
  const panel = mount([COLOR, RELEASE]);
  await settle();
  await click(option("Blue"));
  await click(buttonNamed("Next"));
  enter(panel, { channel: "stable", count: "20", mode: "safe", extras: ["docs", "logs"] });
  await click(buttonNamed("Submit"));
  expect(panel.submits()).toHaveLength(0);
  expect(text()).toContain(messageText("en", "report.invalid.required"));
  expect(text()).toMatch(/Enter \u2068?10\u2069? or less\./);
  expect(text()).toContain("Choose 1 or fewer.");
  expect(document.activeElement?.closest("[data-page-field]")?.getAttribute("data-page-field")).toBe("version");
  // A pattern that cannot be tested here (no worker) counts as not matching.
  enter(panel, { version: "1.2", count: "3", extras: ["logs"], day: "2026-12-24", notify: true, level: 2, notes: "Hi" });
  await click(buttonNamed("Submit"));
  await settle();
  expect(panel.submits()).toHaveLength(0);
  expect(text()).toContain(messageText("en", "report.invalid.patternUnchecked"));
});

it("sends a question of several fields once its pattern is gone, every answer in the set's order and the text area as segments", async () => {
  const release = { ...RELEASE, fields: RELEASE.fields.map((field) => (field.name === "version" ? { type: "text" as const, name: "version", label: "Version", required: true } : field)) };
  const panel = mount([COLOR, release]);
  await settle();
  await click(option("Blue"));
  await click(buttonNamed("Next"));
  enter(panel, { version: "1.2", channel: "stable", count: "3", mode: "safe", extras: ["logs"], day: "2026-12-24", notify: true, level: 2 });
  typeInEditor(editorField(document.querySelector("[data-page-field=notes]")!), "Hi");
  await click(buttonNamed("Submit"));
  const [request] = panel.submits() as Array<{ data: Record<string, unknown>; segments: unknown }>;
  expect(Object.keys(request.data)).toEqual(["color", "version", "channel", "count", "day", "mode", "extras", "notify", "level", "notes"]);
  expect(request.data).toMatchObject({ count: 3, notify: true, level: 2, extras: ["logs"], notes: "Hi" });
  expect(request.segments).toEqual({ notes: [{ kind: "text", text: "Hi" }] });
});

it("counts only the text of a text area against its length limits, not the files attached to it", async () => {
  const panel = mount([{ title: "Notes", fields: [{ type: "textarea", name: "notes", label: "Notes", max_length: 3 }] }]);
  await settle();
  pasteInto("notes", new File(["hello"], "a-rather-long-file-name.txt", { type: "text/plain" }));
  await arrived(panel.daemon.store, 1);
  await click(buttonNamed("Submit"));
  expect(text()).not.toContain("Enter at most 3 characters.");
  expect(panel.submits()).toHaveLength(1);
});
