// @vitest-environment jsdom
import { act } from "react";
import { expect, it, vi } from "vitest";

import { stubWindow } from "../../appTestSupport";
import { ThemeProvider } from "../../preferences/theme";
import { LAZY_IMPORT_TIMEOUT_MS } from "../../test/lazyImport";
import { mountHost } from "../../test/mountHost";
import { DescriptionDocument } from "./DescriptionDocument";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The renderer's import fails: its export is read when the lazy component loads. In a file of its own, as the lazy
// component loads for good the first time it succeeds.
const reads = vi.hoisted(() => ({ count: 0 }));
vi.mock("./MarkdownDocument", () => ({
  get MarkdownDocument() {
    reads.count++;
    throw new Error("chunk");
  },
}));

it("draws the description as a short text where its renderer cannot load", async () => {
  stubWindow();
  vi.spyOn(console, "error").mockImplementation(() => {});
  const host = mountHost(<ThemeProvider><DescriptionDocument muted text={"**a**\n- b\n- c\n\n| d |\n|---|"} /></ThemeProvider>);
  await vi.waitFor(() => expect(reads.count).toBeGreaterThan(0), { timeout: LAZY_IMPORT_TIMEOUT_MS });
  await act(async () => {});
  expect(host.querySelector("[data-markdown-document]")).toBeNull();
  const text = host.querySelector("p")!;
  expect(text.classList.contains("text-app-muted")).toBe(true);
  expect(text.dir).toBe("auto");
  expect(text.querySelector("strong")?.textContent).toBe("a");
  expect(text.querySelectorAll('[role="listitem"]')).toHaveLength(2);
  expect(text.textContent).toContain("| d |");
});
