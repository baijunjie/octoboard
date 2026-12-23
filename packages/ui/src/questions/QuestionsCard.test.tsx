// @vitest-environment jsdom
import { act, createRef } from "react";
import { expect, it, vi } from "vitest";

import { PanelHeader } from "../components/panel/PanelHeader";
import { sessionOf } from "../fixtures/builders";
import { fakeTimers } from "../test/clock";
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
  const area = createRef<HTMLDivElement>();
  const ui = (next: Partial<React.ComponentProps<typeof QuestionsCard>>) => (
    <div ref={area}>
      <div data-region="terminal">
        <textarea />
        <div>
          <QuestionsCard area={area} session={session} setId="q1" onCollapse={() => {}} focusTerminal={() => {}} {...next} />
        </div>
      </div>
      <div data-region="composer"><textarea /></div>
    </div>
  );
  const host = mountHost(ui(props));
  const card = () => host.querySelector<HTMLElement>("#questions-card")!;
  return { area: area.current!, card, flash: () => card().querySelector<HTMLElement>(".panel-flash"), render: (next: Partial<React.ComponentProps<typeof QuestionsCard>>) => host.render(ui(next)), unmount: () => host.render(null) };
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

function sizedCard(bars = 0, { narrow = false } = {}) {
  const { area, card, render } = mount();
  const element = card();
  const slot = element.parentElement!;
  const inset = narrow ? 4 : 8;
  element.style.minHeight = "168px";
  element.style.setProperty("--questions-bottom-gap", narrow ? "4px" : "10px");
  const height = () => parseFloat(element.style.height) || 300;
  element.getBoundingClientRect = () => new DOMRect(0, 40 + inset, 500, height());
  slot.getBoundingClientRect = () => new DOMRect(0, 40 + inset, 500, height() + bars);
  area.getBoundingClientRect = () => new DOMRect(0, 40, 500, 720);
  const grip = element.querySelector<HTMLElement>('[role="separator"]')!;
  render({ flash: 1 });
  const key = (key: string) => act(() => void grip.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })));
  return { element, grip, key, area, render };
}

it("sizes from the displayed page, stops 10 px above the conversation bottom and resets to automatic height", () => {
  const { area, element, grip, key } = sizedCard();
  expect(grip.getAttribute("aria-orientation")).toBe("horizontal");
  expect(grip.getAttribute("aria-valuenow")).toBe("300");
  expect(element.style.height).toBe("");
  key("ArrowDown");
  expect(element.style.height).toBe("316px");
  key("End");
  expect(area.getBoundingClientRect().bottom - element.getBoundingClientRect().bottom).toBe(10);
  expect(grip.getAttribute("aria-valuenow")).toBe(grip.getAttribute("aria-valuemax"));
  key("ArrowDown");
  expect(element.style.height).toBe("702px");
  key("Home");
  expect(element.style.height).toBe("168px");
  key("ArrowUp");
  expect(element.style.height).toBe("168px");
  act(() => void grip.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })));
  expect(element.style.height).toBe("");
  expect(grip.getAttribute("aria-valuenow")).toBe("300");
});

it.each([
  { bars: 0, narrow: false, max: 702 },
  { bars: 64, narrow: false, max: 638 },
  { bars: 0, narrow: true, max: 712 },
])("caps the automatic height at the manual maximum of $max px with $bars px of notices (narrow: $narrow)", ({ bars, narrow, max }) => {
  const { element, key } = sizedCard(bars, { narrow });
  expect(element.style.height).toBe("");
  expect(element.style.maxHeight).toBe(`${max}px`);
  key("End");
  expect(element.style.height).toBe(`${max}px`);
});

it("lowers the automatic maximum when the conversation area gets shorter", () => {
  const { element, area, render } = sizedCard();
  area.getBoundingClientRect = () => new DOMRect(0, 40, 500, 510);
  render({});
  expect(element.style.height).toBe("");
  expect(element.style.maxHeight).toBe("492px");
});

it.each([
  { bars: 0, aboveComposer: 542, full: 702 },
  { bars: 64, aboveComposer: 478, full: 638 },
])("stops the automatic height above the focused composer with $bars px of notices, until another region takes focus", ({ bars, aboveComposer, full }) => {
  const { element, area } = sizedCard(bars);
  const composer = area.querySelector<HTMLElement>('[data-region="composer"]')!;
  composer.getBoundingClientRect = () => new DOMRect(0, 600, 500, 160);
  act(() => composer.querySelector("textarea")!.focus());
  expect(element.style.height).toBe("");
  expect(element.style.maxHeight).toBe(`${aboveComposer}px`);
  act(() => area.querySelector<HTMLElement>('[data-region="terminal"] textarea')!.focus());
  expect(element.style.maxHeight).toBe(`${full}px`);
});

it("returns to the full automatic maximum when the focused composer goes away", () => {
  const { element, area, render } = sizedCard();
  const composer = area.querySelector<HTMLElement>('[data-region="composer"]')!;
  composer.getBoundingClientRect = () => new DOMRect(0, 600, 500, 160);
  act(() => composer.querySelector("textarea")!.focus());
  expect(element.style.maxHeight).toBe("542px");
  composer.remove();
  render({});
  expect(element.style.maxHeight).toBe("702px");
});

function gripPointer(grip: HTMLElement) {
  grip.setPointerCapture = vi.fn();
  return (type: string, clientY: number) => grip.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, clientY }));
}

function dragGrip(grip: HTMLElement, from: number, to: number) {
  const pointer = gripPointer(grip);
  act(() => {
    pointer("pointerdown", from);
    pointer("pointermove", to);
    pointer("lostpointercapture", to);
  });
}

it("snaps to the bottom on the last pointer pixel in a narrow window, but lets the user drag back up", () => {
  fakeTimers();
  const { element, grip } = sizedCard(0, { narrow: true });
  const pointer = gripPointer(grip);
  act(() => void pointer("pointerdown", 349));
  for (const y of [758, 759]) {
    act(() => void pointer("pointermove", y));
    act(() => vi.advanceTimersToNextFrame());
    expect(element.style.height).toBe("712px");
  }
  act(() => void pointer("lostpointercapture", 759));
  dragGrip(grip, 759, 757);
  expect(element.style.height).toBe("710px");
});

it.each([
  { bars: 0, bottomGap: 10 },
  { bars: 64, bottomGap: 74 },
])("follows a vertical drag and stops $bottomGap px from the bottom with $bars px of notices", ({ bars, bottomGap }) => {
  const { area, element, grip } = sizedCard(bars);
  dragGrip(grip, 353, 453);
  expect(element.style.height).toBe("400px");
  dragGrip(grip, 453, 900);
  expect(area.getBoundingClientRect().bottom - element.getBoundingClientRect().bottom).toBe(bottomGap);
});

it("keeps the grip reachable when the conversation area gets shorter", () => {
  const { element, grip, key, area, render } = sizedCard();
  key("End");
  expect(element.style.height).toBe("702px");
  area.getBoundingClientRect = () => new DOMRect(0, 40, 500, 510);
  render({});
  expect(element.style.height).toBe("492px");
  expect(grip.getAttribute("aria-valuenow")).toBe("492");
  key("ArrowUp");
  expect(element.style.height).toBe("476px");
});

it("keeps a manual height while showing the same set and starts a replacement at automatic height", () => {
  const { element, key, render } = sizedCard();
  key("ArrowDown");
  render({ setId: "q1" });
  expect(element.style.height).toBe("316px");
  render({ setId: "q2" });
  expect(element.style.height).toBe("");
});

it.each(["terminal", "composer"])("keeps the chosen height when focusing and typing in the covered %s", (name) => {
  const { element, grip, key, area } = sizedCard();
  const region = area.querySelector<HTMLElement>(`[data-region="${name}"]`)!;
  region.getBoundingClientRect = () => name === "terminal" ? new DOMRect(0, 40, 500, 560) : new DOMRect(0, 600, 500, 160);
  const editor = region.querySelector("textarea")!;
  act(() => grip.focus());
  key("End");
  act(() => editor.focus());
  expect(document.activeElement).toBe(editor);
  expect(element.style.height).toBe("702px");
  expect(element.style.maxHeight).toBe("702px");
  // Nor does the focused composer limit how far the height can be set.
  key("Home");
  key("End");
  expect(element.style.height).toBe("702px");
  act(() => void editor.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true })));
  expect(element.style.height).toBe("702px");
});
