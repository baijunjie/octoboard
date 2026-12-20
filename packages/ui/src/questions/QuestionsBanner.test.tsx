// @vitest-environment jsdom
import { act } from "react";
import { expect, it, vi } from "vitest";

import { questionSetContent, questionSetOf, sessionOf, snapshotState, type FieldsQuestionSpec, type QuestionSpec } from "../fixtures/builders";
import { applyDaemonEvent, createStateStore } from "../store";
import { mountHost } from "../test/mountHost";
import { defaultDaemonReply, testDaemon } from "../test/testDaemon";
import type { ClientRequestBody, Session } from "../protocol";
import { updateQuestionDraft } from "./questionDrafts";
import { QuestionsBanner } from "./QuestionsBanner";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const session: Session = sessionOf("s", "c", "p", "T", "waiting_user", { pending_question_set: { id: "q1", status_beneath: "idle" } });

const COLOR: QuestionSpec = { name: "color", label: "Which color?", options: [{ value: "red", label: "Red" }, { value: "blue", label: "Blue" }] };
const SIZE: QuestionSpec = { name: "size", label: "Which size?", options: [{ value: "s", label: "Small" }, { value: "l", label: "Large" }] };
/** Asked only when blue is chosen. */
const SHADE: FieldsQuestionSpec = { title: "Shade", visible_when: { field: "color", equals: "blue" }, fields: [{ type: "text", name: "shade", label: "Shade" }] };

/** The banner over a daemon that holds the set of `questions`, or none loaded yet. */
function mount(questions?: Array<QuestionSpec | FieldsQuestionSpec>, onShow = () => {}) {
  const store = createStateStore({ ...snapshotState({ sessions: [session] }), connectionState: "open" });
  if (questions) applyDaemonEvent(store, { type: "question_set", id: null, session: "s", question_set: questionSetOf("q1", "s", questionSetContent(questions)) });
  const daemon = testDaemon({ store, request: vi.fn(async (body: ClientRequestBody) => defaultDaemonReply(body)) as never });
  const host = mountHost(<QuestionsBanner session={session} setId="q1" onShow={onShow} />, { daemon });
  return { host, store };
}

it("counts the questions of the set, one or many", () => {
  expect(mount([COLOR]).host.textContent).toContain("1 unanswered question");
  expect(mount([COLOR]).host.textContent).not.toContain("1 unanswered questions");
  expect(mount([COLOR, SIZE]).host.textContent).toContain("2 unanswered questions");
});

it("counts only the questions shown by the answers entered so far", () => {
  const { host, store } = mount([COLOR, SHADE]);
  expect(host.textContent).toContain("1 unanswered question");
  act(() => updateQuestionDraft(store, "q1", (held) => ({ ...held, values: { color: "blue", color_note: "", color_answer: "" } })));
  expect(host.textContent).toContain("2 unanswered questions");
});

it("names the panel until the set is loaded, which has no count to give", () => {
  const { host } = mount();
  expect(host.textContent).toContain("Questions");
  expect(host.textContent).not.toContain("unanswered");
});

it("expands the card with its one button", () => {
  const onShow = vi.fn();
  const { host } = mount([COLOR], onShow);
  const buttons = [...host.querySelectorAll("button")];
  expect(buttons.map((button) => button.textContent)).toEqual(["Show questions"]);
  act(() => buttons[0].click());
  expect(onShow).toHaveBeenCalledOnce();
});

it("counts a question made visible by a recommendation until the user changes the answer", () => {
  const { host, store } = mount([{ ...COLOR, options: [{ value: "red" }, { value: "blue", recommended: true }] }, SHADE]);
  expect(host.textContent).toContain("2 unanswered questions");
  act(() => updateQuestionDraft(store, "q1", (held) => ({ ...held, values: { color: "red" } })));
  expect(host.textContent).toContain("1 unanswered question");
});
