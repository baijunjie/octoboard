// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, onTestFinished, vi } from "vitest";

import { RenderedDiff } from "./renderer";
import { codeBlocksOf, renderedCodeRange } from "./rendererDom";

// A text diff does not need a worker. Keep the real patch parser, DOM and scroll window.
vi.mock("@pierre/diffs/worker", () => ({ getOrCreateWorkerPoolSingleton: () => undefined }));

it.each(["unified", "split"] as const)("windows a large %s diff until a whole-content operation needs its last line", async (layout) => {
  vi.stubGlobal("IntersectionObserver", class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  const frame = document.body.appendChild(document.createElement("div"));
  frame.dataset.viewerDiffScroll = "";
  const root = createRoot(frame);
  onTestFinished(() => {
    act(() => root.unmount());
    frame.remove();
    vi.unstubAllGlobals();
  });
  const patch = "diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1 +1,1000 @@\n-old\n" + "+new\n".repeat(999) + "+last line\n";
  const labels = { unmodified: String, unknown: "", above: "", below: "", between: "", hiddenAll: String, all: "", loading: "", failedHere: "" };
  await act(async () => {
    root.render(<RenderedDiff name="a.txt" patch={patch} layout={layout} wrap={false} theme="light" labels={labels} />);
  });
  await vi.waitFor(() => expect(frame.querySelector("diffs-container")?.shadowRoot?.querySelector("[data-line]")).toBeTruthy());
  const shadow = frame.querySelector("diffs-container")!.shadowRoot!;
  expect(shadow.querySelectorAll("[data-line]").length).toBeLessThan(500);
  expect(shadow.textContent).not.toContain("last line");
  act(() => {
    if (layout === "unified") expect(codeBlocksOf(shadow).at(-1)?.textContent).toContain("last line");
    else expect(renderedCodeRange(frame)?.toString()).toContain("last line");
  });

  // Switching directly to another large patch must start windowed again.
  await act(async () => {
    root.render(<RenderedDiff name="a.txt" patch={patch.replace("last line", "other end")} layout={layout} wrap={false} theme="light" labels={labels} />);
  });
  const next = frame.querySelector("diffs-container")!.shadowRoot!;
  expect(next.querySelector("[data-line]")).toBeTruthy();
  expect(next.textContent).not.toContain("other end");
});
