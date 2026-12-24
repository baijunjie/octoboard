// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";

import { mountHost } from "../../test/mountHost";
import { BadgeRow } from "./BadgeRow";
import { StatusBadge } from "./StatusBadge";

/** Lays each `[data-line]` out as 20px high, 24px under the line before it; anything else has no box. */
function layOut() {
  vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (this: HTMLElement) { return Number(this.dataset.line ?? 0) * 24; });
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) { return this.dataset.line === undefined ? 0 : 20; });
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const row = (line: number) => (
  <BadgeRow>
    <span data-line={0}>Name</span>
    <span data-line={0}><StatusBadge>Local</StatusBadge></span>
    <span data-line={line}><StatusBadge>Off</StatusBadge></span>
  </BadgeRow>
);

it("is marked wrapped while a badge stands under the name, as the render left it", () => {
  layOut();
  const host = mountHost(row(0));
  const element = host.firstElementChild!;
  expect(element.hasAttribute("data-wrapped")).toBe(false);
  host.render(row(1));
  expect(element.hasAttribute("data-wrapped")).toBe(true);
  // Only the badge under the name is marked so, not the one that kept its place beside it.
  expect([...element.children].map((child) => child.hasAttribute("data-under-name"))).toEqual([false, false, true]);
  host.render(row(0));
  expect(element.hasAttribute("data-wrapped")).toBe(false);
});

it("follows a wrap that comes with a change of size alone", () => {
  layOut();
  let resized = () => {};
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: () => void) { resized = callback; }
    observe() {}
    disconnect() {}
  });
  const element = mountHost(row(0)).firstElementChild!;
  element.querySelectorAll<HTMLElement>(":scope > [data-line]")[2]!.dataset.line = "1";
  resized();
  expect(element.hasAttribute("data-wrapped")).toBe(true);
});

it("is not marked while it is not laid out", () => {
  expect(mountHost(row(1)).firstElementChild!.hasAttribute("data-wrapped")).toBe(false);
});
