// @vitest-environment jsdom
import { messageText } from "../i18n/catalog";
import "../input/focusGuard";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

import { AFTER_FOCUS_MOVE_DELAY_MS, FIRST_WRITE_DELAY_MS } from "../components/announce/StatusAnnouncer";
import { windowAttention } from "../components/announce/windowTestSupport";
import { fakeTimers } from "../test/clock";
import { noteAnswersSent } from "./answersSent";
import { QuestionsAnnouncer } from "./QuestionsAnnouncer";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Props = { session: string | undefined; set: string | undefined };

function setup(initial: Props) {
  const setAttended = windowAttention();
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  fakeTimers({ beforeDrain: () => { root.unmount(); host.remove(); } });
  const render = (props: Props) => act(() => root.render(<QuestionsAnnouncer {...props} />));
  const advance = (ms: number) => act(() => void vi.advanceTimersByTime(ms));
  render(initial);
  /** Runs the clock past the attended wait and the region's first write. */
  const settle = () => advance(AFTER_FOCUS_MOVE_DELAY_MS + FIRST_WRITE_DELAY_MS + 1);
  const said = () => [...host.querySelectorAll("[role=status]")].map((region) => region.textContent).join("");
  return { render, advance, settle, said, setAttended };
}

it("says that the agent asked questions when a set arrives for the selected session, after the focus-move wait", () => {
  const { render, advance, settle, said } = setup({ session: "s", set: undefined });
  settle();
  expect(said()).toBe("");
  render({ session: "s", set: "q1" });
  advance(AFTER_FOCUS_MOVE_DELAY_MS - 1);
  expect(said()).toBe("");
  settle();
  expect(said()).toBe(messageText("en", "questions.asked"));
});

it("says that the questions were replaced when the set's id changes to another", () => {
  const { render, settle, said } = setup({ session: "s", set: "q1" });
  render({ session: "s", set: "q2" });
  settle();
  expect(said()).toBe(messageText("en", "questions.replaced"));
});

it("says nothing for a session already holding a set when it is selected, nor for a set that goes", () => {
  const { render, settle, said } = setup({ session: "a", set: undefined });
  render({ session: "b", set: "q1" });
  settle();
  expect(said()).toBe("");
  render({ session: "c", set: "q9" });
  settle();
  expect(said()).toBe("");
  render({ session: "c", set: undefined });
  settle();
  expect(said()).toBe("");
});

it("waits for an attended window, restarting its wait on each return", () => {
  const { render, advance, settle, said, setAttended } = setup({ session: "s", set: undefined });
  setAttended(false);
  render({ session: "s", set: "q1" });
  advance(AFTER_FOCUS_MOVE_DELAY_MS * 3);
  expect(said()).toBe("");
  setAttended(true);
  advance(AFTER_FOCUS_MOVE_DELAY_MS - 1);
  expect(said()).toBe("");
  settle();
  expect(said()).toBe(messageText("en", "questions.asked"));
});

it("says that the answers were sent when a submission's outcome is noted, with the card gone", () => {
  const { settle, said } = setup({ session: "s", set: "q1" });
  act(() => noteAnswersSent());
  settle();
  expect(said()).toBe(messageText("en", "questions.answersSent"));
});
