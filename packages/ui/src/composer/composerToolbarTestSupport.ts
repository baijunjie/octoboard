// The geometry `ComposerToolbar` measures, which jsdom does not lay out: the row's width, and each item's width as what
// it draws at the moment would give it, so a button showing its label is wider than the same button as an icon.
import { act } from "react";
import { onTestFinished, vi } from "vitest";

import { visibleText } from "../test/dom";

const BUTTON_WIDTH = 32;
const CHARACTER_WIDTH = 8;
/** A row wider than any set of controls a test draws. */
export const WIDE = 10_000;
/** A row too narrow for any of its buttons' labels. */
export const NARROW = 100;

/** The toolbar's row: the element holding the file input of its Attach button. */
const isRow = (element: Element) => [...element.children].some((child) => child.matches('input[type="file"]'));

/** Lays toolbar rows out at `width`, from before they mount until the test ends. */
export function layOutToolbar({ width = WIDE }: { width?: number } = {}) {
  let rowWidth = width;
  let characterWidth = CHARACTER_WIDTH;
  const observers: { callback: () => void; targets: Element[]; disconnected: boolean }[] = [];
  const itemWidth = (item: Element) => {
    if (item.hasAttribute("hidden")) return 0;
    const buttons = item.querySelectorAll("button").length + (item.matches("button") ? 1 : 0);
    return buttons * BUTTON_WIDTH + visibleText(item).length * characterWidth;
  };
  vi.stubGlobal("ResizeObserver", class {
    private readonly record: (typeof observers)[number];
    constructor(callback: () => void) {
      this.record = { callback, targets: [], disconnected: false };
      observers.push(this.record);
    }
    observe(target: Element): void {
      this.record.targets.push(target);
    }
    unobserve(): void {}
    disconnect(): void {
      this.record.disconnected = true;
    }
  });
  const rect = Element.prototype.getBoundingClientRect;
  const rects = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    return isRow(this) ? new DOMRect(0, 0, rowWidth, 32) : rect.call(this);
  });
  // jsdom has no `offsetWidth` at all, so there is nothing to restore but its absence.
  Object.defineProperty(HTMLElement.prototype, "offsetWidth", {
    configurable: true,
    get(this: HTMLElement) {
      return this.parentElement && isRow(this.parentElement) ? itemWidth(this) : 0;
    },
  });
  onTestFinished(() => {
    delete (HTMLElement.prototype as { offsetWidth?: number }).offsetWidth;
    rects.mockRestore();
    vi.unstubAllGlobals();
  });
  const rowObservers = () => observers.filter((one) => one.targets.some(isRow));
  return {
    /** Gives the row a new width and tells whoever watches it, as a resize does. */
    resize(next: number): void {
      rowWidth = next;
      act(() => {
        for (const one of rowObservers()) if (!one.disconnected) one.callback();
      });
    },
    /** Changes how wide text is drawn, as a font arriving does, telling nobody. */
    setCharacterWidth(next: number): void {
      characterWidth = next;
    },
    /** The width the row's items take on one line as they are drawn now. */
    contentWidth(): number {
      const row = rowObservers().find((one) => !one.disconnected)!.targets.find(isRow) as HTMLElement;
      const widths = [...row.children].map(itemWidth).filter((one) => one > 0);
      return widths.reduce((sum, one) => sum + one, 0) + (parseFloat(row.style.columnGap) || 0) * (widths.length - 1);
    },
    rowObservers,
  };
}
