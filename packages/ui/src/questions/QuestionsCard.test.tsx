// @vitest-environment jsdom
import { createRef } from "react";
import { expect, it, vi } from "vitest";

import { sessionOf } from "../fixtures/builders";
import { mountHost } from "../test/mountHost";
import { QuestionsCard } from "./QuestionsCard";

const landing = vi.hoisted(() => ({ text: false }));
vi.mock("./QuestionsPanel", () => ({
  QuestionsPanel: () => (
    <div data-testid="questions-panel">
      {landing.text ? <textarea data-region-landing="" aria-label="answer" /> : <div tabIndex={-1} data-region-landing="" />}
      <button type="button">Next</button>
    </div>
  ),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function mount(props: Partial<React.ComponentProps<typeof QuestionsCard>> = {}) {
  const area = document.body.appendChild(document.createElement("div"));
  const areaRef = createRef<HTMLElement>() as React.RefObject<HTMLElement | null>;
  areaRef.current = area;
  const session = sessionOf("s", "c", "p", "T", "idle");
  const ui = (next: Partial<React.ComponentProps<typeof QuestionsCard>>) => (
    <QuestionsCard shown session={session} setId="q1" area={areaRef} columnShown={false} onClose={() => {}} focusTerminal={() => {}} {...next} />
  );
  const host = mountHost(ui(props));
  const card = () => host.querySelector<HTMLElement>("#panel-questions")!;
  return { card, flash: () => card().querySelector<HTMLElement>(".panel-flash"), render: (next: Partial<React.ComponentProps<typeof QuestionsCard>>) => host.render(ui(next)) };
}

it("takes the session view's surface, not the sidebar's", () => {
  const { card } = mount();
  expect(card().classList.contains("bg-panel")).toBe(true);
  expect(card().classList.contains("bg-panel-sidebar")).toBe(false);
});

it("lifts the fields of its cards in dark, as the Report panel's card does", () => {
  expect(mount().card().classList.contains("content-card-fills")).toBe(true);
});

it("draws the flash over the card while it is given a token", () => {
  const { card, flash } = mount({ flash: 1 });
  const overlay = flash()!;
  expect(overlay.parentElement).toBe(card());
  expect(overlay.getAttribute("aria-hidden")).toBe("true");
  expect(overlay.classList.contains("pointer-events-none")).toBe(true);
});

it("draws no flash without a token, and plays it again for a new one", () => {
  const { flash, render } = mount();
  expect(flash()).toBeNull();
  render({ flash: 1 });
  const first = flash()!;
  expect(first).not.toBeNull();
  render({ flash: 2 });
  expect(flash()).not.toBe(first);
  expect(flash()).not.toBeNull();
  render({});
  expect(flash()).toBeNull();
});

it("takes focus once for a request, from a control outside it, and again for a new one", () => {
  const outside = document.body.appendChild(document.createElement("button"));
  outside.focus();
  const { card, render } = mount({ focusRequest: 1 });
  expect(card().contains(document.activeElement)).toBe(true);
  outside.focus();
  render({ focusRequest: 1 });
  expect(document.activeElement).toBe(outside);
  render({ focusRequest: 2 });
  expect(card().contains(document.activeElement)).toBe(true);
  outside.remove();
});

it("lands a request that follows a tap on the card's first control that takes no text, not on the answer field", () => {
  landing.text = true;
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  const outside = document.body.appendChild(document.createElement("button"));
  outside.focus();
  const { card } = mount({ focusRequest: 1 });
  expect(card().contains(document.activeElement)).toBe(true);
  expect(document.activeElement!.tagName).toBe("BUTTON");
  outside.remove();
  landing.text = false;
  vi.unstubAllGlobals();
});
