// @vitest-environment jsdom
import { act } from "react";
import { expect, it, vi } from "vitest";

import { PanelHeader } from "../components/panel/PanelHeader";
import { sessionOf } from "../fixtures/builders";
import { mountHost } from "../test/mountHost";
import { QuestionsCard } from "./QuestionsCard";

vi.mock("./QuestionsPanel", () => ({
  QuestionsPanel: () => (
    <div data-testid="questions-panel">
      <PanelHeader title="Questions" />
      <div tabIndex={-1} data-region-landing="" />
      <button type="button">Next</button>
    </div>
  ),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function mount(props: Partial<React.ComponentProps<typeof QuestionsCard>> = {}) {
  const session = sessionOf("s", "c", "p", "T", "idle");
  const ui = (next: Partial<React.ComponentProps<typeof QuestionsCard>>) => (
    <QuestionsCard session={session} setId="q1" onCollapse={() => {}} focusTerminal={() => {}} {...next} />
  );
  const host = mountHost(ui(props));
  const card = () => host.querySelector<HTMLElement>("#questions-card")!;
  return { card, flash: () => card().querySelector<HTMLElement>(".panel-flash"), render: (next: Partial<React.ComponentProps<typeof QuestionsCard>>) => host.render(ui(next)), unmount: () => host.render(null) };
}

it("is the F6 region questions, named for its panel", () => {
  const { card } = mount();
  expect(card().dataset.region).toBe("questions");
  expect(card().getAttribute("aria-label")).toBe("Questions");
});

it("collapses from the header's button, and offers no close or maximize", () => {
  const onCollapse = vi.fn();
  const { card } = mount({ onCollapse });
  expect(card().querySelector('[aria-label="Close panel"], [aria-label="Maximize panel"]')).toBeNull();
  act(() => card().querySelector<HTMLButtonElement>('[aria-label="Collapse questions"]')!.click());
  expect(onCollapse).toHaveBeenCalledOnce();
});

it("does not take focus as it arrives", () => {
  const outside = document.body.appendChild(document.createElement("button"));
  outside.focus();
  const { card } = mount();
  expect(card().contains(document.activeElement)).toBe(false);
  expect(document.activeElement).toBe(outside);
  outside.remove();
});

it("hands focus to the terminal when it goes while holding it, and only then", () => {
  const focusTerminal = vi.fn();
  const first = mount({ focusTerminal });
  first.card().querySelector("button")!.focus();
  first.unmount();
  expect(focusTerminal).toHaveBeenCalledOnce();
  const second = mount({ focusTerminal });
  second.unmount();
  expect(focusTerminal).toHaveBeenCalledOnce();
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
