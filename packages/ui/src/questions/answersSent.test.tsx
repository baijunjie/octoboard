// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, onTestFinished } from "vitest";

import { noteAnswersSent, useAnswersSent } from "./answersSent";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function mountProbe() {
  const seen: number[] = [];
  function Probe() {
    seen.push(useAnswersSent());
    return null;
  }
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  act(() => root.render(<Probe />));
  onTestFinished(() => {
    act(() => root.unmount());
    host.remove();
  });
  return seen;
}

it("counts each acceptance of answers up from what this window had before, for every reader", () => {
  const first = mountProbe();
  const second = mountProbe();
  const before = first.at(-1)!;
  expect(second.at(-1)).toBe(before);

  act(() => noteAnswersSent());
  expect(first.at(-1)).toBe(before + 1);
  expect(second.at(-1)).toBe(before + 1);

  act(() => noteAnswersSent());
  expect(first.at(-1)).toBe(before + 2);
});
