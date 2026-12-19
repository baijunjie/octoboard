import { act } from "react";
import { expect, onTestFinished } from "vitest";

/** The image dialog's name, its Previous and Next buttons, and Left and Right pressed in it, for the tests of
 * the places that open it with a sequence of images. */
/** The breakpoint the dialog reads, which the stylesheet sets in the app, and the `matchMedia` jsdom lacks. */
export function setBreakpoints(): void {
  window.matchMedia ??= ((query: string) =>
    ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList);
  document.documentElement.style.setProperty("--breakpoint-tablet", "768px");
  onTestFinished(() => {
    document.documentElement.style.removeProperty("--breakpoint-tablet");
  });
}

export const imageDialog = () => document.querySelector<HTMLElement>("[role=dialog]");
export const dialogTitle = () => imageDialog()?.querySelector("h2")?.textContent;
export const pager = (name: "Previous image" | "Next image") =>
  imageDialog()?.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`) ?? null;
export const shownImage = () => imageDialog()?.querySelector("img")?.getAttribute("src");

export function pressKey(key: "ArrowLeft" | "ArrowRight"): void {
  act(() => {
    imageDialog()!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
}

/** Steps through `urls` (with `titles` as the dialog's names) with the buttons forward and with the keys back,
 * and checks the ends disable their button and key. The dialog is already open on the first. */
export function expectStepsThrough(urls: readonly string[], titles: readonly string[]): void {
  const last = urls.length - 1;
  expect(dialogTitle()).toBe(titles[0]);
  expect(shownImage()).toBe(urls[0]);
  expect(pager("Previous image")!.disabled).toBe(true);
  pressKey("ArrowLeft");
  expect(shownImage()).toBe(urls[0]);
  for (let i = 1; i <= last; i += 1) {
    act(() => pager("Next image")!.click());
    expect(dialogTitle()).toBe(titles[i]);
    expect(shownImage()).toBe(urls[i]);
  }
  expect(pager("Next image")!.disabled).toBe(true);
  pressKey("ArrowRight");
  expect(shownImage()).toBe(urls[last]);
  for (let i = last - 1; i >= 0; i -= 1) {
    pressKey("ArrowLeft");
    expect(dialogTitle()).toBe(titles[i]);
    expect(shownImage()).toBe(urls[i]);
  }
  expect(pager("Previous image")!.disabled).toBe(true);
  expect(pager("Next image")!.disabled).toBe(false);
}
