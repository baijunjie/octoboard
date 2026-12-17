// @vitest-environment jsdom
import "../input/focusGuard";
import { act, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, onTestFinished, vi } from "vitest";

import { CodedError } from "../errors/codedError";
import { t } from "../i18n/language";
import { errorAlerts } from "../components/alerts/errorAlerts";
import { PanelFrameProvider } from "../components/panel/PanelHeader";
import { createFixtureDaemon } from "../fixtures/fixtureDaemon";
import type { Fixture } from "../fixtures/fixture";
import { questionSetContent, questionSetOf, sessionOf, snapshotState, type QuestionSpec } from "../fixtures/builders";
import { PlatformProvider } from "../platform/react";
import type { ClientRequestBody, QuestionImage, Session } from "../protocol";
import { DaemonProvider } from "../store";
import { FIRST_WRITE_DELAY_MS } from "../components/announce/StatusAnnouncer";
import { editorField, typeInEditor } from "../test/composerEditor";
import { click } from "../test/dom";
import { BROWSER_HOST } from "../test/hosts";
import { fakeTimers } from "../test/clock";
import { stubWindow } from "../appTestSupport";
import { useDaemonStore } from "../store";
import { partSelector } from "../primitives/parts";
import { QuestionsPanel } from "./QuestionsPanel";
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

/** The panel while the session's record names its set, as the card shows it, so it goes when the record loses it. */
function Card({ session }: { session: Session }) {
  const id = useDaemonStore((state) => state.sessions.get(session.id)?.pending_question_set?.id);
  return id === undefined ? null : <QuestionsPanel session={session} setId={id} />;
}

/** The panel of a daemon holding a set of `questions` for session `s`, in the providers and strict mode the app renders it
 * in, with the requests it sends recorded. */
function mount(questions: QuestionSpec[], { images, refuseLoad = false, ...scenario }: Partial<Fixture> & { images?: Record<string, QuestionImage[]>; refuseLoad?: boolean } = {}) {
  fakeTimers();
  stubWindow();
  const daemon = createFixtureDaemon({ state: snapshotState({ sessions: [sessionOf("s", "c", "p", "Work", "idle")] }), ...scenario });
  daemon.askQuestions(questionSetOf("q1", "s", questionSetContent(questions), { images }));
  const sent: ClientRequestBody[] = [];
  const request = daemon.request;
  const control = { refuseLoad };
  daemon.request = ((body: ClientRequestBody) => {
    sent.push(body);
    return control.refuseLoad && body.type === "get_question_set" ? Promise.reject(new CodedError(t("connection.error.connectionIsClosed"), "connection_closed", {})) : request(body);
  }) as typeof daemon.request;
  const session = daemon.store.getState().sessions.get("s")!;
  /** Renders the panel in a card of its own, as opening the Questions panel does; `close` unmounts it. */
  const show = () => {
    const container = document.body.appendChild(document.createElement("section"));
    container.dataset.region = "panel-questions";
    const card = container.appendChild(document.createElement("div"));
    const root = createRoot(card);
    let open = true;
    const close = () => {
      if (!open) return;
      open = false;
      act(() => root.unmount());
      container.remove();
    };
    onTestFinished(close);
    act(() => root.render(
      <StrictMode>
        <PlatformProvider value={{ kind: "browser", host: BROWSER_HOST }}>
          <DaemonProvider value={daemon}>
            <PanelFrameProvider value={{ canMaximize: false, maximized: false, onToggleMaximized: () => {}, onClose: () => {} }}>
              <Card session={session} />
            </PanelFrameProvider>
          </DaemonProvider>
        </PlatformProvider>
      </StrictMode>,
    ));
    return { card, close };
  };
  const { card, close } = show();
  onTestFinished(() => act(() => { while (errorAlerts.getSnapshot().length > 0) errorAlerts.acknowledge(); }));
  return {
    daemon,
    control,
    card,
    close,
    show,
    sent,
    submits: () => sent.filter((body) => body.type === "submit_question_set"),
  };
}

const settle = () => act(async () => { await Promise.resolve(); });
const buttonNamed = (name: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === name || button.getAttribute("aria-label") === name);
const option = (label: string) => [...document.querySelectorAll<HTMLInputElement>("input[type=radio], input[type=checkbox]")].find((input) => input.closest("label")?.textContent?.startsWith(label))!;
const text = () => document.body.textContent ?? "";
const shownQuestion = () => document.querySelector("[data-question-page] [data-page-field]")?.getAttribute("data-page-field");
const position = () => document.querySelector<HTMLElement>("span[dir=ltr]")?.textContent;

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
  expect(text()).not.toContain("Choose an option.");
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
  expect(document.querySelectorAll("img")).toHaveLength(1);
  // Between the description and the options.
  const group = document.querySelector("[data-page-field=color]")!;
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
  expect(text()).toContain("Choose an option.");
  expect(document.activeElement?.closest("[data-page-field]")?.getAttribute("data-page-field")).toBe("size");
  // From then on each question shows its own errors as its fields change.
  await click(option("Small"));
  expect(text()).not.toContain("Choose an option.");
  await click(buttonNamed("Next"));
  expect(text()).toContain("Choose at least one option.");
});

it("requires the written answer while Other is chosen, and shows the note while a preset is", async () => {
  const panel = mount([COLOR]);
  await settle();
  expect(text()).not.toContain("Add a note");
  await click(option("Red"));
  expect(text()).toContain("Add a note (optional)");
  await click(option("Other"));
  expect(text()).not.toContain("Add a note");
  expect(text()).toContain("Your answer (required)");
  await click(buttonNamed("Submit"));
  expect(panel.submits()).toHaveLength(0);
  expect(text()).toContain("Enter a value.");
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
  await click(option("Red"));
  await click(buttonNamed("Submit"));
  await settle();
  expect(errorAlerts.getSnapshot()).toHaveLength(1);
  expect(errorAlerts.getSnapshot()[0].title).toBe("Could not submit the answers");
  expect(errorAlerts.getSnapshot()[0].error).toMatchObject({ code: "session_not_running" });
  expect(document.getElementById("questions-submit")?.getAttribute("aria-busy")).not.toBe("true");
  expect(option("Red").checked).toBe(true);
  expect(heldQuestionDraft(panel.daemon.store, "q1").values).toMatchObject({ color: "red" });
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
  expect(text()).toContain("Could not load these questions");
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
  await click(option("Red"));
  await click(buttonNamed("Submit"));
  panel.close();
  await settle();
  expect(heldQuestionDraft(panel.daemon.store, "q1").phase).toBe("editing");
  panel.show();
  await settle();
  expect(document.getElementById("questions-submit")?.getAttribute("aria-busy")).not.toBe("true");
  expect(option("Red").checked).toBe(true);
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

it("holds Submit back for more than ten images over the shown field, wherever the editor's content has moved from", async () => {
  const panel = mount([COLOR]);
  await settle();
  const images = Array.from({ length: 11 }, (_, index) => ({ id: `i${index}`, name: `i${index}.png`, image: true, path: `/i${index}.png` }));
  const text = images.map((image) => tokenMarker({ kind: "attachment", id: image.id })).join("");
  updateQuestionDraft(panel.daemon.store, "q1", (held) => ({ ...held, values: { color: "__other__", color_answer: text }, attachments: { color_answer: images } }));
  await settle();
  await click(buttonNamed("Submit"));
  expect(panel.submits()).toHaveLength(0);
  expect(document.getElementById("questions-submit")!.getAttribute("aria-disabled")).toBe("true");
  // Another choice carries the images with the editor, so they still count.
  await click(option("Red"));
  await click(buttonNamed("Submit"));
  expect(panel.submits()).toHaveLength(0);
  updateQuestionDraft(panel.daemon.store, "q1", (held) => ({ ...held, values: { ...held.values!, color_note: "" }, attachments: { color_note: images.slice(0, 10) } }));
  await settle();
  await click(buttonNamed("Submit"));
  expect(panel.submits()).toHaveLength(1);
});

const editors = () => document.querySelectorAll("[data-question-page] .cm-content");

it("serves the note and the written answer with one editor, switching its label and required state with the selection and carrying what was written", async () => {
  const panel = mount([COLOR]);
  await settle();
  expect(editors()).toHaveLength(0);
  await click(option("Red"));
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

it("counts the images of every shown written field together against the ten a set takes", async () => {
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
  // Eleven over two questions, none over ten in either.
  await click(buttonNamed("Next"));
  await click(buttonNamed("Submit"));
  expect(panel.submits()).toHaveLength(0);
  expect(document.getElementById("questions-submit")!.getAttribute("aria-disabled")).toBe("true");
  updateQuestionDraft(panel.daemon.store, "q1", (held) => ({
    ...held,
    values: { ...held.values!, size_answer: markers(second.slice(0, 4)) },
    attachments: { ...held.attachments, size_answer: second.slice(0, 4) },
  }));
  await settle();
  await click(buttonNamed("Submit"));
  expect(panel.submits()).toHaveLength(1);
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
