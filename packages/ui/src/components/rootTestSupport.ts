import { act } from "react";
import { createRoot } from "react-dom/client";
import { onTestFinished } from "vitest";

/** A bare root for tests that supply their own providers and control when the first render happens. */
export function componentRoot() {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  onTestFinished(() => {
    act(() => root.unmount());
    container.remove();
  });
  return { root, container };
}
