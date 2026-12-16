// @vitest-environment jsdom
import { expect, it, onTestFinished, vi } from "vitest";

import { resolveCssColour } from "./cssColour";

it("resolves a token anew for each accent and appearance, preserving alpha when requested", () => {
  const root = document.documentElement;
  const pixel = vi.fn(() => ({ data: [3, 17, 204, 128] }));
  const canvas = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    clearRect() {}, fillRect() {}, getImageData: pixel,
  } as unknown as CanvasRenderingContext2D);
  const computed = window.getComputedStyle.bind(window);
  const style = vi.spyOn(window, "getComputedStyle").mockImplementation((node) => {
    if (node instanceof HTMLElement && node.style.color === "var(--tint-accent-fg)") {
      return { color: "rgb(3, 17, 204)" } as CSSStyleDeclaration;
    }
    return computed(node);
  });
  onTestFinished(() => {
    delete root.dataset.accent;
    canvas.mockRestore();
    style.mockRestore();
  });
  const token = "var(--tint-accent-fg)";
  root.dataset.accent = "blue";
  expect(resolveCssColour(token)).toBe("#0311cc");
  pixel.mockReturnValue({ data: [22, 160, 99, 128] });
  root.dataset.accent = "green";
  expect(resolveCssColour(token)).toBe("#16a063");
  expect(resolveCssColour(token, undefined, true)).toBe("#16a06380");
  pixel.mockReturnValue({ data: [97, 214, 140, 255] });
  expect(resolveCssColour(token, "dark")).toBe("#61d68c");
  root.dataset.accent = "blue";
  expect(resolveCssColour(token)).toBe("#0311cc");
  expect(resolveCssColour("invalid-colour")).toBeUndefined();
});
