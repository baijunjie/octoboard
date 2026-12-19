// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";

import { noteHandedFocus, resetHandedFocusForTest } from "../input/handedFocus";
import { LANDING_MS, landInCard, landInPanel } from "./panelLanding";
import { fakeTimers } from "../test/clock";

afterEach(() => {
  document.body.replaceChildren();
  resetHandedFocusForTest();
});

function card(): HTMLElement {
  const element = document.body.appendChild(document.createElement("section"));
  element.id = "panel-processes";
  return element;
}

it("lands in a control that fills in after the card, within the deadline", async () => {
  fakeTimers();
  landInPanel("processes");
  const element = card();
  await vi.advanceTimersByTimeAsync(LANDING_MS - 1000);
  const control = element.appendChild(document.createElement("button"));
  await vi.advanceTimersByTimeAsync(0);
  expect(document.activeElement).toBe(control);
});

it("gives up on a control that fills in only after the deadline, whether or not the card was there", async () => {
  fakeTimers();
  landInPanel("processes");
  const element = card();
  await vi.advanceTimersByTimeAsync(0);
  await vi.advanceTimersByTimeAsync(LANDING_MS + 500);
  element.appendChild(document.createElement("button"));
  await vi.advanceTimersByTimeAsync(0);
  expect(document.activeElement).toBe(document.body);
});

it("stops waiting when the returned canceller is called", async () => {
  fakeTimers();
  const cancel = landInPanel("processes");
  cancel();
  card().appendChild(document.createElement("button"));
  await vi.advanceTimersByTimeAsync(0);
  expect(document.activeElement).toBe(document.body);
});

it("still lands where a focus handoff moved focus on, but not where the user moved it", async () => {
  fakeTimers();
  const button = document.body.appendChild(document.createElement("button"));
  const other = document.body.appendChild(document.createElement("button"));
  button.focus();
  landInCard("the-card");
  // The control that had focus goes, and a handoff puts focus elsewhere: no one's move.
  button.remove();
  other.focus();
  noteHandedFocus(other);
  const element = document.body.appendChild(document.createElement("section"));
  element.id = "the-card";
  const control = element.appendChild(document.createElement("button"));
  await vi.advanceTimersByTimeAsync(0);
  expect(document.activeElement).toBe(control);

  const next = document.body.appendChild(document.createElement("button"));
  next.focus();
  landInCard("later-card");
  const user = document.body.appendChild(document.createElement("button"));
  user.focus();
  const later = document.body.appendChild(document.createElement("section"));
  later.id = "later-card";
  later.appendChild(document.createElement("button"));
  await vi.advanceTimersByTimeAsync(0);
  expect(document.activeElement).toBe(user);
});

it.each([
  ["a key", () => new KeyboardEvent("keydown", { key: "Tab", bubbles: true })],
  ["a pointer", () => new Event("pointerdown", { bubbles: true })],
])("does not excuse focus on the element a handoff noted once the user pressed %s, which moved it there", async (_, press) => {
  fakeTimers();
  const terminal = document.body.appendChild(document.createElement("textarea"));
  const start = document.body.appendChild(document.createElement("button"));
  start.focus();
  landInCard("pressed-card");
  noteHandedFocus(terminal);
  window.dispatchEvent(press());
  terminal.focus();
  const element = document.body.appendChild(document.createElement("section"));
  element.id = "pressed-card";
  element.appendChild(document.createElement("button"));
  await vi.advanceTimersByTimeAsync(0);
  expect(document.activeElement).toBe(terminal);
});

it("does not excuse focus on an element a handoff noted before the landing began", async () => {
  fakeTimers();
  const terminal = document.body.appendChild(document.createElement("textarea"));
  noteHandedFocus(terminal);
  const start = document.body.appendChild(document.createElement("button"));
  start.focus();
  landInCard("late-card");
  terminal.focus();
  const element = document.body.appendChild(document.createElement("section"));
  element.id = "late-card";
  element.appendChild(document.createElement("button"));
  await vi.advanceTimersByTimeAsync(0);
  expect(document.activeElement).toBe(terminal);
});
