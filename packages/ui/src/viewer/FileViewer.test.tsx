// @vitest-environment jsdom
import { format, messageText } from "../i18n/catalog";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";

import { partSelector } from "../primitives";
import { AFTER_FOCUS_MOVE_DELAY_MS, READ_TIME_MS } from "../components/announce/StatusAnnouncer";
import { errorAlerts } from "../components/alerts/errorAlerts";
import { QuoteTargetContext, type QuoteTarget } from "../components/host/quoteTarget";
import { CodedError } from "../errors/codedError";
import { NO_RECORDS } from "../errors/daemonMessage";
import { isolate } from "../i18n/isolate";
import { t } from "../i18n/language";
import { PREFERENCE_KEYS } from "../preferences/preferenceKeys";
import { ThemeProvider } from "../preferences/theme";
import { ChangeBodiesError, type ViewerChangeSide, type ViewerContent, type ViewerSubject } from "./content";
import { RENDER_BUDGETS } from "./code/budgets";
import { diffLayout } from "./code/diffLayout";
import { FileViewer } from "./FileViewer";
import { svgView } from "./image/svgView";
import type { ViewerNavigation } from "./viewerNavigation";
import { framesAsTimers, settleFrames } from "../components/dialog/dialogTestSupport";
import { detailsButton } from "../components/alerts/detailsTestSupport";
import { activate, enter, leave, openTooltip, press, tap } from "../components/hint/tooltipTestSupport";
import { chooseItem, closeMenu, markNames, menuEntries, recordSelections, rightClick, ViewerHost } from "./viewerTestSupport";
import { rawFailureText } from "../errors/errorText";
import { LAZY_IMPORT_TIMEOUT_MS, settleLazyImport } from "../test/lazyImport";
import { viewerErrorText } from "./viewerError";
import { wordWrap } from "./code/wordWrap";
import { fakeTimers } from "../test/clock";
import { IS_MAC } from "../test/hosts";
import { load, stubScrollerLayout } from "./image/zoomTestSupport";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Preference reload tests reset the module registry. Lazy Markdown must share the host's real error queue and
// error class identity; Vitest retains these factories' real exports across resetModules().
vi.mock("../components/alerts/errorAlerts", async (importOriginal) => importOriginal());
vi.mock("../errors/actionableError", async (importOriginal) => importOriginal());

// The rendering library does not run under jsdom; a stand-in shows the text it is handed, which is
// what these tests look at, and reports it drawn as soon as it is mounted unless `drawing.held`.
// That the library itself escapes repository text is checked in WebKit.
const drawing = vi.hoisted(() => ({ held: false }));
vi.mock("./code/renderer", async () => {
  const { useEffect } = await import("react");
  const Stand = ({ text, wrap, onDrawn }: { text: string; wrap: boolean; onDrawn?: () => void }) => {
    useEffect(() => {
      if (!drawing.held) onDrawn?.();
    }, [text, onDrawn]);
    return (
      <pre data-renderer="" data-wrap={String(wrap)}>
        {text}
      </pre>
    );
  };
  return {
    HighlightedFile: ({ text, wrap, line, onDrawn }: { text: string; wrap: boolean; line?: number; onDrawn?: () => void }) => (
      <div data-line-asked={line}>
        <Stand text={text} wrap={wrap} onDrawn={onDrawn} />
      </div>
    ),
    // A patch marked "unrenderable" stands for one the library rejects.
    // The stand-in tells whether it was handed a way to expand, and each button reports the state the
    // real one would.
    RenderedDiff: ({
      patch,
      layout,
      wrap,
      onDrawn,
      loadBodies,
      onExpansion,
    }: {
      patch: string;
      layout: string;
      wrap: boolean;
      onDrawn?: () => void;
      loadBodies?: () => Promise<unknown>;
      onExpansion?: (status: unknown) => void;
    }) => {
      if (patch.includes("unrenderable")) throw new Error("The patch cannot be read");
      return (
        <div data-layout={layout} data-expandable={String(loadBodies !== undefined)}>
          <Stand text={patch} wrap={wrap} onDrawn={onDrawn} />
          <button type="button" data-report="changed" onClick={() => onExpansion?.({ kind: "changed" })} />
          <button type="button" data-report="failed" onClick={() => onExpansion?.({ kind: "failed", message: "No luck." })} />
          <button type="button" data-report="read-failed" onClick={() => void loadBodies?.().catch((error: Error) => onExpansion?.({ kind: "failed", message: error.message }))} />
        </div>
      );
    },
    endRendererPool: () => {},
  };
});

// The library's markup is not there to scroll in; what is asked of it is what these tests look at.
const scrolls = vi.hoisted(() => ({ toLine: vi.fn((_frame: HTMLElement, _line: number) => true) }));
vi.mock("./code/rendererDom", async (importOriginal) => ({ ...(await importOriginal<typeof import("./code/rendererDom")>()), scrollToLine: scrolls.toLine }));

// jsdom has no `matchMedia`, which the theme needs.
window.matchMedia ??= ((query: string) =>
  ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList);

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  document.documentElement.style.setProperty("--breakpoint-tablet", "768px");
  document.documentElement.style.setProperty("--breakpoint-phone", "390px");
  // The layout choice outlives a viewer, so a test that makes one must not leave it for the next.
  diffLayout.set("unified");
  svgView.set("image");
  wordWrap.set(false);
  localStorage.clear();
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function show(subject: ViewerSubject | undefined, navigation?: ViewerNavigation, host: Omit<React.ComponentProps<typeof ViewerHost>, "children"> = {}, line?: number): void {
  act(() => {
    root.render(
      <ViewerHost {...host}>
        <ThemeProvider>
          <button type="button">Open</button>
          {subject && <FileViewer subject={subject} onClose={() => {}} navigation={navigation} line={line} />}
        </ThemeProvider>
      </ViewerHost>,
    );
  });
}

it.each(["error", "conflict", "change"] as const)("does not repeat the header path in a %s failure", (state) => {
  const path = "src/gone.ts";
  const error = new CodedError("src/gone.ts does not exist any more.", "file_not_found", { path });
  const content: ViewerContent = state === "error"
    ? { state, message: error }
    : state === "conflict"
      ? { state, conflict: "Merge conflict", message: error }
      : { state, change: { old: { state: "present", path, kind: "file" }, new: { state: "absent" }, unavailable: error } };
  show({ key: state, path, content });
  const dialog = document.querySelector("[role=dialog]")!;
  expect(dialog.textContent).toContain(messageText("en", "viewer.error.fileNotFound"));
  if (state === "conflict") {
    // The failure alone: the conflict's notice speaks of markers shown below, and there are none.
    expect(markNames(dialog)).toEqual([]);
    expect(dialog.querySelector(partSelector.alert)).toBeNull();
  }
  expect(dialog.textContent?.match(/src\/gone\.ts/g)).toHaveLength(1);
  // A screen state: shown on the screen and nowhere else.
  expect(errorAlerts.getSnapshot()).toEqual([]);
});

const dialog = () => document.querySelector<HTMLElement>("[role=dialog]");
// The view controls are icon buttons named for what pressing does, so a control is found by the name
// of either of its states.
const controlNamed = (...names: string[]) => [...dialog()!.querySelectorAll("button")].filter((b) => names.includes(b.getAttribute("aria-label") ?? ""));
const layoutToggles = () => controlNamed("Show split diff", "Show unified diff");
const wrapToggles = () => controlNamed("Wrap lines", "Do not wrap lines");
const button = (label: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;

const failed: ViewerSubject = { key: "a", path: "src/a.ts", content: { state: "error", message: "src/a.ts is gone." } };
const binary: ViewerSubject = { key: "b", path: "bin/b.wasm", content: { state: "file", body: { kind: "binary", size: 3 } } };

// The same dialog shows each subject in turn, and nothing of the previous subject survives the
// change: its error is not carried over to the next file's name.
it("replaces one subject's content with the next in the same dialog", () => {
  show(failed);
  const first = dialog();
  expect(first?.textContent).toContain("src/a.ts is gone.");
  show(binary);
  expect(dialog()).toBe(first);
  expect(dialog()?.textContent).not.toContain("is gone");
  expect(dialog()?.textContent).toContain(messageText("en", "viewer.binary"));
});

it("shows only the side inside the project, naming where the other one is", () => {
  show({
    key: "c",
    path: "src/moved.ts",
    content: {
      state: "change",
      change: {
        old: { state: "out_of_scope", repositoryPath: "lib/moved.ts" },
        new: { state: "present", path: "src/moved.ts", kind: "file", body: { kind: "binary", size: 3 } },
      },
    },
  });
  expect(markNames(dialog()!)).toEqual([`The previous version is outside this project, at ${isolate("lib/moved.ts")}. Only the version in this project is shown.`]);
  expect(dialog()?.textContent).toContain(messageText("en", "viewer.binary"));
  expect(dialog()?.textContent).not.toContain(messageText("en", "viewer.change.absent"));
  tap(dialog()!.querySelector("[data-status-mark]")!, "Enter");
  const popover = document.querySelector("[data-status-mark-popover] [role=dialog]");
  expect(popover?.getAttribute("aria-label")).toBe("Warning");
  expect(popover?.querySelector("[data-inline-reference] code")?.textContent).toBe("lib/moved.ts");
});

// Next turning unavailable while it has focus — the last subject reached, or the list changing
// under the same subject — sends focus to Previous rather than out of the dialog.
it.each([
  ["reaching the last subject", binary],
  ["the list changing under the same subject", failed],
])("moves focus to Previous when Next turns unavailable by %s", (_, after) => {
  show(failed, { onPrevious: () => {}, onNext: () => {} });
  act(() => button("Next file").focus());
  show(after, { onPrevious: () => {} });
  expect(button("Next file").disabled).toBe(true);
  expect(document.activeElement).toBe(button("Previous file"));
});

it("gives focus back to what had it when the viewer closes", async () => {
  framesAsTimers("pointer");
  show(undefined);
  const opener = document.querySelector<HTMLButtonElement>("button")!;
  act(() => opener.focus());
  show(binary);
  expect(dialog()?.contains(document.activeElement)).toBe(true);
  show(undefined);
  await settleFrames();
  expect(document.activeElement).toBe(opener);
});

// Repository markup is data: an SVG is drawn only through an image element, and one that cannot be
// decoded is shown as its source text, never put in the page as markup.
it("shows an SVG through an image, and as text when it cannot be decoded, never as markup", async () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(2)</script></svg>';
  show({
    key: "s",
    path: "logo.svg",
    content: { state: "file", body: { kind: "image", mediaType: "image/svg+xml", url: `data:image/svg+xml,${encodeURIComponent(svg)}`, size: svg.length, text: svg } },
  });
  const repositoryMarkup = () => document.querySelectorAll("script, svg[onload]").length;
  expect(repositoryMarkup()).toBe(0);
  const image = document.querySelectorAll<HTMLImageElement>('img[src^="data:image/svg+xml"]');
  expect(image.length).toBe(1);

  act(() => image[0].dispatchEvent(new Event("error")));
  // Its text is shown by the lazily loaded renderer.
  await settleLazyImport();
  expect(markNames(dialog()!)).toEqual([messageText("en", "viewer.image.asText")]);
  expect(document.querySelector("img")).toBeNull();
  expect(document.querySelector("[data-renderer]")?.textContent).toBe(svg);
  expect(repositoryMarkup()).toBe(0);
});

// The zoom keys are the viewer's wherever focus is in its dialog, and an image opens fitted each time.
const zoomReadouts = () => [...dialog()!.querySelectorAll('[role=group][aria-label="Zoom"] span[aria-hidden="true"]')].map((readout) => readout.textContent);
const pressZoomKey = (init: KeyboardEventInit) => {
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init, ...(IS_MAC ? { metaKey: true } : { ctrlKey: true }) });
  act(() => void dialog()!.querySelector("button")!.dispatchEvent(event));
  return event;
};
const png = (key: string): ViewerSubject => ({ key, path: `${key}.png`, content: { state: "file", body: { kind: "image", mediaType: "image/png", url: `data:image/png;base64,${key}`, size: 4 } } });

it("zooms an opened image with the platform's modifier from anywhere in the viewer, and opens the next image fitted", () => {
  stubScrollerLayout();
  show(png("first"));
  load(document.querySelector("img")!, 2000, 1000);
  expect(zoomReadouts()).toEqual(["50%"]);
  expect(pressZoomKey({ key: "=", code: "Equal" }).defaultPrevented).toBe(true);
  expect(zoomReadouts()).toEqual(["67%"]);
  pressZoomKey({ key: "+", code: "Equal", shiftKey: true });
  expect(zoomReadouts()).toEqual(["75%"]);
  pressZoomKey({ key: "-", code: "Minus" });
  expect(zoomReadouts()).toEqual(["67%"]);

  show(png("second"));
  load(document.querySelector("img")!, 2000, 1000);
  expect(zoomReadouts()).toEqual(["50%"]);
});

it("zooms both sides of an image change as one, with one bar over the After side, and opens the next change fitted", () => {
  stubScrollerLayout();
  const side = (path: string): ViewerChangeSide => ({ state: "present", path, kind: "file", body: { kind: "image", mediaType: "image/png", url: `data:image/png;base64,${path}`, size: 4 } });
  const change = (key: string): ViewerSubject => ({ key, path: "a.png", content: { state: "change", change: { old: side(`${key}-old`), new: side(`${key}-new`), patch: "Binary files differ" } } });
  show(change("pair"));
  const images = () => [...document.querySelectorAll("img")];
  expect(images()).toHaveLength(2);
  // The Before side is half the size: it fits at 100%, the After side at 50%, and the bar tells the After side's.
  load(images()[0], 1000, 500);
  load(images()[1], 2000, 1000);
  expect(zoomReadouts()).toEqual(["50%"]);
  const sections = dialog()!.querySelectorAll("section");
  expect(sections[1].querySelector('[role=group][aria-label="Zoom"]')).not.toBeNull();
  expect(sections[0].querySelector("[role=group]")).toBeNull();
  const drawn = () => images().map((image) => parseFloat(image.style.width));
  expect(drawn()).toEqual([1000, 1000]);

  // One key, one step: 50% to 67% on the After side, and the Before side in proportion.
  pressZoomKey({ key: "=", code: "Equal" });
  expect(zoomReadouts()).toEqual(["67%"]);
  expect(drawn()[1]).toBeCloseTo(2000 * 0.67);
  expect(drawn()[0]).toBeCloseTo(1000 * 0.67 * 2);
  pressZoomKey({ key: "0", code: "Digit0" });
  expect(zoomReadouts()).toEqual(["50%"]);
  expect(drawn()).toEqual([1000, 1000]);

  pressZoomKey({ key: "=", code: "Equal" });
  expect(zoomReadouts()).toEqual(["67%"]);
  show(change("next"));
  load(images()[0], 1000, 500);
  load(images()[1], 2000, 1000);
  expect(zoomReadouts()).toEqual(["50%"]);
  expect(drawn()).toEqual([1000, 1000]);
});

it("names each side's scroll region of an image change by the file, the side's section carrying the heading", () => {
  stubScrollerLayout();
  const side = (path: string): ViewerChangeSide => ({ state: "present", path, kind: "file", body: { kind: "image", mediaType: "image/png", url: `data:image/png;base64,${path}`, size: 4 } });
  show({ key: "named", path: "a.png", content: { state: "change", change: { old: side("old"), new: side("new"), patch: "Binary files differ" } } });
  const images = [...document.querySelectorAll("img")];
  load(images[0], 2000, 1000);
  load(images[1], 2000, 1000);
  activate(dialog()!.querySelector<HTMLButtonElement>('button[aria-label="Actual size"]')!);
  const regions = images.map((image) => image.parentElement!);
  expect(regions.map((region) => region.getAttribute("role"))).toEqual(["region", "region"]);
  expect(regions.map((region) => region.getAttribute("aria-label"))).toEqual(["a.png", "a.png"]);
  expect(regions.map((region) => region.hasAttribute("aria-labelledby"))).toEqual([false, false]);
  expect(regions.map((region) => region.closest("section")?.getAttribute("aria-label"))).toEqual(["Before", "After"]);
});

it("shows an empty-state failure that announces itself when a raster image cannot be decoded", () => {
  show({ key: "broken-image", path: "broken.png", content: { state: "file", body: { kind: "image", mediaType: "image/png", url: "data:image/png;base64,broken", size: 10 } } });
  act(() => document.querySelector("img")!.dispatchEvent(new Event("error")));
  expect(errorAlerts.getSnapshot()).toEqual([]);
  // The image was the whole subject, so its place on screen is the empty-state failure, not an
  // Alert; it fails long after the dialog was drawn, so it speaks, and its heading alone says what failed.
  expect(document.querySelector("img")).toBeNull();
  const panel = document.querySelector(partSelector.emptyState);
  expect(document.querySelector(partSelector.alert)).toBeNull();
  // The line under the heading says what is wrong and the remedy follows it, with no raw text and so no Details button.
  const [summary, remedy] = panel!.querySelectorAll("p");
  expect(summary?.textContent).toBe(messageText("en", "viewer.image.failed.summary"));
  expect(remedy?.textContent).toBe(messageText("en", "viewer.image.failed.remedy"));
  expect(detailsButton(panel!)).toBeUndefined();
  expect(panel?.querySelector("[role=alert]")?.textContent).toContain(messageText("en", "viewer.image.failed"));
});

it("shows a read failure the viewer opened with in the empty-state shape, without an error alert dialog or an announcement", () => {
  show(failed);
  expect(errorAlerts.getSnapshot()).toEqual([]);
  expect(dialog()?.querySelector(partSelector.alert)).toBeNull();
  expect(dialog()?.querySelector(`${partSelector.emptyState} h2`)?.textContent).toBe(messageText("en", "viewer.error"));
  expect(dialog()?.textContent).toContain("src/a.ts is gone.");
  expect(document.querySelectorAll("[role=alert]")).toHaveLength(0);
});

it("announces a read failure that arrives as the viewer opens after the dialog's focus move, title and reason only", () => {
  fakeTimers();
  const loading: ViewerSubject = { ...failed, content: { state: "loading" } };
  show(loading);
  expect(dialog()?.querySelector(partSelector.emptyState)).toBeNull();
  show(failed);
  expect(dialog()?.querySelector(partSelector.emptyState)).not.toBeNull();
  expect(document.querySelectorAll("[role=alert]")).toHaveLength(0);
  act(() => void vi.advanceTimersByTime(AFTER_FOCUS_MOVE_DELAY_MS));
  const announcement = document.querySelectorAll("[role=alert]");
  expect(announcement).toHaveLength(1);
  expect(announcement[0].querySelector("h2")?.textContent).toBe(messageText("en", "viewer.error"));
  expect(announcement[0].textContent).toContain("src/a.ts is gone.");
  expect(announcement[0].querySelector("button")).toBeNull();
  expect(errorAlerts.getSnapshot()).toEqual([]);
});

it("announces at once a read failure that arrives after moving to another file", () => {
  fakeTimers();
  show(binary);
  show({ ...failed, content: { state: "loading" } });
  show(failed);
  const announcement = document.querySelectorAll("[role=alert]");
  expect(announcement).toHaveLength(1);
  expect(announcement[0].textContent).toContain("src/a.ts is gone.");
});

it("moves to the previous and next subject with Left and Right, as its buttons do", () => {
  const onPrevious = vi.fn();
  const onNext = vi.fn();
  show(binary, { onPrevious, onNext });
  for (const key of ["ArrowLeft", "ArrowRight"]) {
    act(() => {
      dialog()!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    });
  }
  expect([onPrevious.mock.calls.length, onNext.mock.calls.length]).toEqual([1, 1]);
});

// The library draws nothing until its worker pool has started; the frame says it is loading until
// the renderer reports the code drawn, rather than standing blank.
it("shows it is loading until the renderer has drawn the code", async () => {
  const code: ViewerSubject = {
    key: "t",
    path: "src/t.ts",
    content: { state: "file", body: { kind: "text", text: "const a = 1;\n", size: 13 } },
  };
  const loading = () => [...(dialog()?.querySelectorAll("[role=region] *") ?? [])].find((e) => e.textContent === "Loading…") ?? null;
  drawing.held = true;
  try {
    show(code);
    await settleLazyImport();
    expect(document.querySelector("[data-renderer]")).not.toBeNull();
    expect(loading()).not.toBeNull();
  } finally {
    drawing.held = false;
  }
  show({ ...code, key: "u", path: "src/u.ts" });
  await settleLazyImport();
  expect(loading()).toBeNull();
});

it.each([
  ["an added file, which has one side", "@@ -0,0 +1 @@\n+a\n", false],
  ["a modified file", "@@ -1 +1 @@\n-a\n+b\n", true],
])("offers the diff layout for %s", async (_, patch, offered) => {
  const side: ViewerChangeSide = { state: "present", path: "src/c.ts", kind: "file" };
  show({
    key: patch,
    path: "src/c.ts",
    content: { state: "change", change: { old: offered ? side : { state: "absent" }, new: side, patch } },
  });
  await settleLazyImport();
  expect(layoutToggles().length > 0).toBe(offered);
});

// git writes a type change as a removal and an addition; the viewer draws them as one diff, framed
// once and with the layout choice, like any change.
it("draws a type change as one diff with the layout choice", async () => {
  const file: ViewerChangeSide = { state: "present", path: "src/c.ts", kind: "file" };
  const link: ViewerChangeSide = { state: "present", path: "src/c.ts", kind: "symlink" };
  const patch =
    "diff --git a/src/c.ts b/src/c.ts\ndeleted file mode 100644\n@@ -1 +0,0 @@\n-a\ndiff --git a/src/c.ts b/src/c.ts\nnew file mode 120000\n@@ -0,0 +1 @@\n+b\n";
  show({ key: "tc", path: "src/c.ts", content: { state: "change", change: { old: file, new: link, patch } } });
  await settleLazyImport();
  expect(dialog()?.querySelectorAll("[data-layout]")).toHaveLength(1);
  expect(dialog()?.querySelectorAll("[role=region]")).toHaveLength(1);
  expect(layoutToggles()).toHaveLength(1);
  expect(dialog()?.querySelector("[data-renderer]")?.textContent).toContain("-a\n+b\n");
  expect(dialog()?.textContent).not.toContain("Before");
});

// A change with no lines to draw still has content worth showing, which is read as the change
// opens, so a rename that changed nothing looks like a rename across the project's boundary.
it("shows the content of a change with no lines to draw", async () => {
  const side = (path: string): ViewerChangeSide => ({ state: "present", path, kind: "file" });
  const loadBodies = async () => ({ old: "kept\n", new: "kept\n" });
  const patch = "diff --git a/f b/g\nsimilarity index 100%\nrename from f\nrename to g\n";
  show({ key: "r", path: "g", content: { state: "change", change: { old: side("f"), new: side("g"), patch, loadBodies } } });
  await vi.waitFor(() => expect(markNames(dialog()!)).toEqual([messageText("en", "viewer.change.renamedUnchanged.sentence")]));
  expect(dialog()?.textContent).toContain("kept");
});

// Two sides that compare equal through a clean filter can still differ on disk, so the content is
// shown only where the two bodies agree; otherwise the viewer says nothing it cannot stand behind.
it("shows no content for a change whose bodies differ from what its patch says", async () => {
  const side = (path: string): ViewerChangeSide => ({ state: "present", path, kind: "file" });
  const loadBodies = async () => ({ old: "cleaned\n", new: "raw\n" });
  show({ key: "c", path: "f", content: { state: "change", change: { old: side("f"), new: side("f"), patch: "", loadBodies } } });
  await vi.waitFor(() => expect(dialog()?.textContent).toContain(format("en", "viewer.change.identical")));
  expect(dialog()?.textContent).not.toContain("raw");
});

it("falls back to saying nothing changed when that content cannot be read", async () => {
  const side = (path: string): ViewerChangeSide => ({ state: "present", path, kind: "file" });
  const loadBodies = () => Promise.reject(new ChangeBodiesError("failed", "git failed"));
  show({ key: "e", path: "f", content: { state: "change", change: { old: side("f"), new: side("f"), patch: "", loadBodies } } });
  await vi.waitFor(() => expect(markNames(dialog()!)).toEqual([`Could not show this file's content. ${isolate("git failed")}`]));
  expect(dialog()?.textContent).toContain(format("en", "viewer.change.identical"));
});

it.each([
  { case: "an internal failure", failure: () => {
    const error = new CodedError("database is locked", "internal_error", { detail: "database is locked" });
    // As `useChangeReader` raises it: a failure the application has no words for carries no wording.
    return new ChangeBodiesError("failed", undefined, rawFailureText(error));
  } },
  { case: "a failure that is no read refusal", failure: () => new TypeError("database is locked") },
])("says $case of the unchanged content as the generic sentence, its own text only in the mark's popover", async ({ failure }) => {
  const side = (path: string): ViewerChangeSide => ({ state: "present", path, kind: "file" });
  const loadBodies = () => Promise.reject(failure());
  show({ key: "internal", path: "f", content: { state: "change", change: { old: side("f"), new: side("f"), patch: "", loadBodies } } });
  await vi.waitFor(() => expect(markNames(dialog()!)).toEqual([messageText("en", "viewer.change.contentNotShown")]));
  tap(dialog()!.querySelector("[data-status-mark]")!, "Enter");
  const popover = document.querySelector("[data-status-mark-popover] [role=dialog]");
  expect(popover?.getAttribute("aria-label")).toBe("Warning");
  expect(popover?.textContent).toContain(messageText("en", "viewer.change.contentNotShown"));
  expect(popover?.textContent).not.toContain("Something unexpected");
  expect(popover?.querySelector("pre")?.textContent).toBe("database is locked");
});

it.each([false, true])("does not repeat the path when unchanged content fails to load, renamed %s", async (renamed) => {
  const path = "src/gone.ts";
  const side = (path: string): ViewerChangeSide => ({ state: "present", path, kind: "file" });
  const message = viewerErrorText(t, "en", new CodedError("gone", "file_not_found", { path }), path, NO_RECORDS);
  const loadBodies = () => Promise.reject(new ChangeBodiesError("failed", message));
  show({ key: "missing-content", path, content: { state: "change", change: { old: side(renamed ? "src/old.ts" : path), new: side(path), patch: "", loadBodies } } });
  await vi.waitFor(() => expect(markNames(dialog()!)).toEqual([`Could not show this file's content. ${isolate(message)}`]));
  expect(dialog()?.textContent?.match(/src\/gone\.ts/g)).toHaveLength(1);
});

it("sets a path in the cause of a failed read of the unchanged content as a chip in the mark's popover", async () => {
  const side: ViewerChangeSide = { state: "present", path: "f", kind: "file" };
  const failure = { code: "file_not_found", params: { path: "src/other.ts" } };
  const message = viewerErrorText(t, "en", new CodedError("gone", failure.code, failure.params), "f", NO_RECORDS);
  const loadBodies = () => Promise.reject(new ChangeBodiesError("failed", message, undefined, failure));
  show({ key: "chip", path: "f", content: { state: "change", change: { old: side, new: side, patch: "", loadBodies } } });
  await vi.waitFor(() => expect(markNames(dialog()!)).toEqual([`Could not show this file's content. ${isolate(message)}`]));
  tap(dialog()!.querySelector("[data-status-mark]")!, "Enter");
  const popover = document.querySelector("[data-status-mark-popover] [role=dialog]");
  expect(popover?.querySelector("[data-inline-reference]")?.textContent).toBe("src/other.ts");
});

it("does not repeat the path in an expansion failure", async () => {
  const path = "src/gone.ts";
  const side: ViewerChangeSide = { state: "present", path, kind: "file" };
  const message = viewerErrorText(t, "en", new CodedError("gone", "file_not_found", { path }), path, NO_RECORDS);
  const loadBodies = () => Promise.reject(new ChangeBodiesError("failed", message));
  show({ key: "missing-lines", path, content: { state: "change", change: { old: side, new: side, patch: "@@ -1 +1 @@\n-a\n+b\n", loadBodies } } });
  await settleLazyImport();
  await act(async () => dialog()!.querySelector<HTMLButtonElement>("[data-report=read-failed]")!.click());
  expect(markNames(dialog()!)).toEqual([`Could not read the unmodified lines. ${isolate(message)}`]);
  expect(dialog()?.textContent?.match(/src\/gone\.ts/g)).toHaveLength(1);
});

// A joined patch holds both sides whole, so nothing in it is collapsed: offering to expand it would
// draw a separator that opens onto nothing.
it("offers no expansion to a joined removal and addition", async () => {
  const file = (path: string): ViewerChangeSide => ({ state: "present", path, kind: "file" });
  const patch =
    "diff --git a/f b/f\ndeleted file mode 100644\n@@ -1 +0,0 @@\n-a\ndiff --git a/f/g b/f/g\nnew file mode 100644\n@@ -0,0 +1 @@\n+b\n";
  const loadBodies = async () => ({ old: "a\n", new: "b\n" });
  show({ key: "nested", path: "f/g", content: { state: "change", change: { old: file("f"), new: file("f/g"), patch, loadBodies } } });
  await settleLazyImport();
  expect(dialog()?.querySelector("[data-expandable]")?.getAttribute("data-expandable")).toBe("false");
});

// A rename below its own path is one section, the diff between its two versions, like any edit.
it("offers expansion to a rename below its own path drawn from one section", async () => {
  const file = (path: string): ViewerChangeSide => ({ state: "present", path, kind: "file" });
  const patch = "diff --git a/f b/f/g\nindex 1111111..2222222 100644\n--- a/f\n+++ b/f/g\n@@ -1 +1 @@\n-a\n+b\n";
  const loadBodies = async () => ({ old: "a\n", new: "b\n" });
  show({ key: "nested-one", path: "f/g", content: { state: "change", change: { old: file("f"), new: file("f/g"), patch, loadBodies } } });
  await settleLazyImport();
  expect(dialog()?.querySelector("[data-expandable]")?.getAttribute("data-expandable")).toBe("true");
  expect(layoutToggles()).toHaveLength(1);
});

// A rename whose two versions are equal is said to be exactly that, with a patch that is empty or
// has only the rename's header.
it.each([
  ["empty", ""],
  ["a rename header alone", "diff --git a/f b/g\nsimilarity index 100%\nrename from f\nrename to g\n"],
])("says a renamed change with unchanged content is just that (%s)", (_, patch) => {
  const file = (path: string): ViewerChangeSide => ({ state: "present", path, kind: "file" });
  show({ key: `renamed-${patch.length}`, path: "g", content: { state: "change", change: { old: file("f"), new: file("g"), patch } } });
  expect(dialog()?.textContent).toContain(messageText("en", "viewer.change.renamedUnchanged"));
  expect(dialog()?.textContent).not.toContain("to its content");
  expect(dialog()?.textContent).not.toContain(messageText("en", "viewer.change.unreadable"));
  expect(dialog()?.querySelector("[data-renderer]")).toBeNull();
});

// What a rename's patch says besides its header is not "unchanged": a binary line says the content
// differs, a mode change says the mode does, and neither is lost to the rename wording.
it.each([
  ["a binary line", "diff --git a/f b/g\nBinary files a/f and b/g differ\n"],
  ["a mode change", "diff --git a/f b/g\nold mode 100644\nnew mode 100755\n"],
])("does not call a rename with %s unchanged", (_, patch) => {
  const file = (path: string): ViewerChangeSide => ({ state: "present", path, kind: "file" });
  show({ key: `renamed-other-${patch.length}`, path: "g", content: { state: "change", change: { old: file("f"), new: file("g"), patch } } });
  expect(dialog()?.textContent).not.toContain(messageText("en", "viewer.change.renamedUnchanged"));
  expect(dialog()?.textContent).toContain(messageText("en", "viewer.change.unreadable"));
});

// The layout the viewer remembers is for diffs with two sides; one without is drawn unified, with
// no empty column and no choice to make.
it("draws a one-sided diff unified even when split was chosen for another", async () => {
  const side: ViewerChangeSide = { state: "present", path: "src/c.ts", kind: "file" };
  const change = (patch: string, old: ViewerChangeSide): ViewerSubject => ({
    key: patch,
    path: "src/c.ts",
    content: { state: "change", change: { old, new: side, patch } },
  });
  const layout = () => dialog()?.querySelector("[data-layout]")?.getAttribute("data-layout");
  show(change("@@ -1 +1 @@\n-a\n+b\n", side));
  await settleLazyImport();
  act(() => {
    controlNamed("Show split diff")[0].click();
  });
  expect(controlNamed(messageText("en", "viewer.layout.split"))).toHaveLength(0);
  expect(controlNamed(messageText("en", "viewer.layout.unified"))).toHaveLength(1);
  expect(layout()).toBe("split");
  show(change("@@ -0,0 +1 @@\n+a\n", { state: "absent" }));
  expect(layout()).toBe("unified");
});

// The diff is handed a way to expand its collapsed lines only when the change has one, and what
// goes wrong with an expansion is said beside the code, without taking the patch away.
it("offers expansion only to a change that can be expanded, and says why one did not happen", async () => {
  const side: ViewerChangeSide = { state: "present", path: "src/c.ts", kind: "file" };
  const patch = "@@ -1 +1 @@\n-a\n+b\n";
  const loadBodies = async () => ({ old: "a\n", new: "b\n" });
  const change = (key: string, expandable: boolean, read = loadBodies): ViewerSubject => ({
    key,
    path: "src/c.ts",
    content: { state: "change", change: { old: side, new: side, patch, ...(expandable ? { loadBodies: read } : {}) } },
  });
  const expandable = () => dialog()?.querySelector("[data-expandable]")?.getAttribute("data-expandable");
  show(change("plain", false));
  await settleLazyImport();
  expect(expandable()).toBe("false");
  show(change("expandable", true));
  expect(expandable()).toBe("true");
  const report = (which: string) => act(() => void dialog()!.querySelector<HTMLButtonElement>(`[data-report=${which}]`)!.click());
  report("changed");
  expect(markNames(dialog()!)).toEqual([messageText("en", "viewer.expand.changed")]);
  report("failed");
  expect(markNames(dialog()!)).toEqual([`Could not read the unmodified lines. ${isolate("No luck.")}`]);
  expect(dialog()?.querySelector("[data-renderer]")?.textContent).toBe(patch);
  show(change("another", true));
  expect(markNames(dialog()!)).toEqual([]);
  // The same change read again hands a new way to expand under the same key and patch, and the
  // failure of the earlier read is not said of it.
  report("failed");
  expect(markNames(dialog()!)).toHaveLength(1);
  show(change("another", true, async () => ({ old: "a\n", new: "b\n" })));
  expect(markNames(dialog()!)).toEqual([]);
});

it("shows the raw patch when the diff cannot be rendered", async () => {
  const side: ViewerChangeSide = { state: "present", path: "src/c.ts", kind: "file" };
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    show({
      key: "g",
      path: "src/c.ts",
      content: { state: "change", change: { old: side, new: side, patch: "@@ -1,3 +1,3 @@ unrenderable\n a\n+b\n" } },
    });
    await settleLazyImport();
    expect(markNames(dialog()!)).toEqual([messageText("en", "viewer.change.patchFailed")]);
    expect(dialog()?.querySelector("pre")?.textContent).toContain("unrenderable");
  } finally {
    error.mockRestore();
  }
});

it("says a rendering failure once, as a status, with a mark that holds the same sentence and no error alert dialog", async () => {
  const side: ViewerChangeSide = { state: "present", path: "src/c.ts", kind: "file" };
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    show({
      key: "g",
      path: "src/c.ts",
      content: { state: "change", change: { old: side, new: side, patch: "@@ -1,3 +1,3 @@ unrenderable\n a\n+b\n" } },
    });
    await settleLazyImport();
    const sentence = "Shown as a plain patch because the diff could not be rendered.";
    expect(markNames(dialog()!)).toEqual([sentence]);
    expect(dialog()!.querySelector(partSelector.alert)).toBeNull();
    expect(errorAlerts.getSnapshot()).toEqual([]);
  } finally {
    error.mockRestore();
  }
});

const statuses = () => [...dialog()!.querySelectorAll("[role=status]")].map((status) => status.textContent);

it("announces a conflict's read failure once, as an alert on its pane, with the delay of any read failure", () => {
  fakeTimers();
  const conflict = (content: Partial<Extract<ViewerContent, { state: "conflict" }>>): ViewerSubject => ({
    key: "k",
    path: "src/gone.ts",
    content: { state: "conflict", conflict: "Merge conflict", ...content },
  });
  const error = new CodedError("gone", "file_not_found", { path: "src/gone.ts" });
  show(conflict({}));
  show(conflict({ message: error }));
  expect(document.querySelectorAll("[role=alert]")).toHaveLength(0);
  act(() => void vi.advanceTimersByTime(AFTER_FOCUS_MOVE_DELAY_MS));
  // The pane has the failure's placeholder and the header no mark; the pane speaks it.
  expect(dialog()!.querySelector(`${partSelector.emptyState} h2`)?.textContent).toBe(messageText("en", "viewer.error"));
  expect(markNames(dialog()!)).toEqual([]);
  expect(statuses()).not.toContain(messageText("en", "viewer.error"));
  expect(document.querySelectorAll("[role=alert]")).toHaveLength(1);
});

it("speaks a notice that appears after the first paint once, and empties its region once it has been read", async () => {
  fakeTimers();
  const svg = "<svg xmlns='http://www.w3.org/2000/svg'/>";
  const image: ViewerSubject = { key: "s", path: "logo.svg", content: { state: "file", body: { kind: "image", mediaType: "image/svg+xml", url: "data:image/svg+xml,x", size: 3, text: svg } } };
  show(image);
  act(() => void vi.advanceTimersByTime(AFTER_FOCUS_MOVE_DELAY_MS));
  act(() => void document.querySelector("img")!.dispatchEvent(new Event("error")));
  expect(markNames(dialog()!)).toEqual([messageText("en", "viewer.image.asText")]);
  const sentence = "This image cannot be displayed, so its text is shown instead.";
  act(() => void vi.advanceTimersByTime(AFTER_FOCUS_MOVE_DELAY_MS));
  expect(statuses().filter((text) => text === sentence)).toHaveLength(1);
  act(() => void vi.advanceTimersByTime(READ_TIME_MS));
  expect(statuses()).not.toContain(sentence);
});

it("empties the unchanged note's region once it has been read", async () => {
  fakeTimers();
  const side = (path: string): ViewerChangeSide => ({ state: "present", path, kind: "file" });
  const loadBodies = async () => ({ old: "kept\n", new: "kept\n" });
  const patch = "diff --git a/f b/g\nsimilarity index 100%\nrename from f\nrename to g\n";
  show({ key: "r", path: "g", content: { state: "change", change: { old: side("f"), new: side("g"), patch, loadBodies } } });
  await act(async () => void (await vi.advanceTimersByTimeAsync(AFTER_FOCUS_MOVE_DELAY_MS)));
  const sentence = "Renamed without changes to its content.";
  expect(statuses()).toContain(sentence);
  act(() => void vi.advanceTimersByTime(READ_TIME_MS));
  expect(statuses()).not.toContain(sentence);
});

it("puts each side's image notice beside that side's heading, and a single image's after the path", async () => {
  const svg = "<svg xmlns='http://www.w3.org/2000/svg'/>";
  const side = (path: string): ViewerChangeSide => ({ state: "present", path, kind: "file", body: { kind: "image", mediaType: "image/svg+xml", url: `data:image/svg+xml,${path}`, size: 3, text: svg } });
  show({ key: "i", path: "logo.svg", content: { state: "change", change: { old: side("a"), new: side("b"), patch: "Binary files differ" } } });
  act(() => void document.querySelectorAll("img")[0].dispatchEvent(new Event("error")));
  await settleLazyImport();
  const sections = dialog()!.querySelectorAll("section");
  expect(markNames(sections[0])).toEqual([messageText("en", "viewer.image.asText")]);
  expect(markNames(sections[1])).toEqual([]);
  expect(markNames(dialog()!.querySelector("[data-viewer-description]")!)).toEqual([]);
});

it("stands the marks after the path, outside the path's own fade", async () => {
  const side = (path: string): ViewerChangeSide => ({ state: "present", path, kind: "file" });
  const loadBodies = () => Promise.reject(new ChangeBodiesError("failed", "git failed"));
  show({ key: "order", path: "f", content: { state: "change", change: { old: side("f"), new: side("f"), patch: "", loadBodies } } });
  await settleLazyImport();
  const detail = dialog()!.querySelector("[data-viewer-description]")!;
  const mark = detail.querySelector("[data-status-mark]")!;
  const pathText = [...detail.querySelectorAll("[dir=ltr]")].find((element) => element.textContent === "f")!;
  expect(mark.tagName).toBe("BUTTON");
  expect(pathText.contains(mark)).toBe(false);
  expect(pathText.compareDocumentPosition(mark) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

it("orders the marks failed, then warned, then notes, whichever came first", async () => {
  const side: ViewerChangeSide = { state: "present", path: "f", kind: "file" };
  const loadBodies = async () => ({ old: "a\n", new: "b\n" });
  const patch = "@@ -1 +1 @@\n-a\n\\ No newline at end of file\n+b\n";
  show({ key: "marks", path: "f", content: { state: "change", change: { old: side, new: side, patch, loadBodies } } });
  await settleLazyImport();
  expect(markNames(dialog()!)).toEqual([messageText("en", "viewer.change.noNewlineOld")]);
  act(() => void dialog()!.querySelector<HTMLButtonElement>("[data-report=failed]")!.click());
  expect(markNames(dialog()!)).toEqual([`Could not read the unmodified lines. ${isolate("No luck.")}`, messageText("en", "viewer.change.noNewlineOld")]);
});

it("says a lost connection in neutral text, not as a failure", () => {
  fakeTimers();
  show({ key: "d", path: "src/d.ts", content: { state: "disconnected", what: "file" } });
  act(() => void vi.advanceTimersByTime(AFTER_FOCUS_MOVE_DELAY_MS));
  expect(document.querySelector("[role=alert]")).toBeNull();
  expect(dialog()?.textContent).not.toContain(messageText("en", "viewer.error"));
  // The stand-in is hidden from screen readers, so the status region says the whole state, not
  // only the heading the stand-in shows.
  expect(dialog()?.querySelector("div[role=status]:not([aria-hidden])")?.textContent).toBe(
    messageText("en", "viewer.disconnected.file.sentence"),
  );
  expect(dialog()?.textContent).toContain(messageText("en", "viewer.disconnected"));
  // A stand-in left visible would be read a second time beside the region.
  expect(dialog()?.querySelector('[aria-hidden="true"] h2')?.textContent).toBe(messageText("en", "viewer.disconnected"));
  expect(dialog()?.textContent).toContain(messageText("en", "viewer.disconnected.file.description"));
});

// A patch with no hunk (an empty file added, a mode change) gives the renderer no line to draw, so
// it would never report the code drawn and the frame would say it is loading for good.
it("says a change whose patch has no lines has no diff, rather than loading for good", () => {
  const patch = "diff --git a/e b/e\nnew file mode 100644\nindex 0000000..e69de29\n";
  show({
    key: "e",
    path: "e",
    content: { state: "change", change: { old: { state: "absent" }, new: { state: "present", path: "e", kind: "file" }, patch } },
  });
  expect(dialog()?.textContent).toContain(messageText("en", "viewer.change.unreadable"));
  expect(dialog()?.querySelector("[data-renderer]")).toBeNull();
  expect(layoutToggles()).toHaveLength(0);
  expect(dialog()?.querySelector("div[role=status]:not([aria-hidden])")?.textContent).toBe("");
});

// The same subject's content can be replaced under the viewer — read again, or the connection lost
// before anything was read — and the code region holding focus goes with it; focus stays in the
// dialog, where Escape and Tab work, instead of falling to `<body>`.
it("keeps focus in the dialog when the subject's content is replaced", () => {
  const code: ViewerSubject = { key: "k", path: "src/k.ts", content: { state: "file", body: { kind: "text", text: "a\n", size: 2 } } };
  show(code);
  act(() => dialog()!.querySelector<HTMLElement>("[role=region]")!.focus());
  show({ ...code, content: { state: "disconnected", what: "file" } });
  expect(dialog()?.contains(document.activeElement)).toBe(true);
});

// The wrap choice goes when the subject has no code left, a commit after the content changes.
it("keeps focus in the dialog when the wrap choice it was on goes", () => {
  show(modified());
  act(() => wrapToggles()[0].focus());
  show(binary);
  expect(dialog()?.contains(document.activeElement)).toBe(true);
});

// The title's accessible name: the one screen-reader-only string the drawn tags and name are hidden from.
// The subtitle is the row under the title, present only for a subject with a source.
const subtitle = () => dialog()!.querySelector<HTMLElement>("[data-viewer-subtitle]");
const titleName = () => dialog()!.querySelector("h2 > .sr-only")!.textContent;

const modified = (path = "src/c.ts"): ViewerSubject => {
  const side: ViewerChangeSide = { state: "present", path, kind: "file" };
  return { key: `m:${path}`, path, stage: "Unstaged", content: { state: "change", change: { old: side, new: side, patch: "@@ -1 +1 @@\n-a\n+b\n" } } };
};

// The stage and the kind of change are tags after the name in the title, the stage a neutral bordered
// badge and the kind coloured; the description line has the path and the layout choice at its end.
it("puts the stage and the status in the title and the layout choice on the description's row", () => {
  show(modified());
  const heading = dialog()!.querySelector("h2")!;
  expect(titleName()).toBe("c.ts: Unstaged, Modified");
  const tags = heading.querySelectorAll("[data-variant]");
  expect([...tags].map((tag) => tag.textContent)).toEqual(["Unstaged", "Modified"]);
  const drawn = heading.querySelector('[aria-hidden="true"]')!;
  expect([...tags].every((tag) => drawn.contains(tag))).toBe(true);
  // The drawn name comes first, then the tags, as the accessible name reads.
  expect(drawn.textContent).toBe("c.tsUnstagedModified");
  const row = layoutToggles()[0].closest<HTMLElement>("[data-viewer-description]")!;
  expect(row.textContent).toContain("src/c.ts");
  expect(row.textContent).not.toMatch(/Modified|staged/i);
});

// The tags are one group, closer to each other than the group is to the name, and each detail of the
// description line is an item of its own in the details' rows; the paths carry the file icon. Where a
// compared change is from is no detail but the subtitle under the title.
it("keeps the tags in one group and each detail as an item of its own, the paths with an icon", () => {
  const side = (path: string): ViewerChangeSide => ({ state: "present", path, kind: "file", body: { kind: "binary", size: 3 } });
  show({
    ...modified(),
    source: "main at 1234567 to feature at fedcba0",
    content: { state: "change", change: { old: side("src/old.ts"), new: side("src/c.ts") } },
  }, undefined, { clipboard: { writeText: async () => {} } });
  const tags = dialog()!.querySelectorAll("[data-variant]");
  expect(tags[0].parentElement).toBe(tags[1].parentElement);
  expect(tags[0].parentElement!.children.length).toBe(2);
  const row = dialog()!.querySelector<HTMLElement>("[data-viewer-description]")!;
  // The path's row, then the rename origin's row, which the controls end: the details precede the
  // controls in both reading and keyboard order.
  const lastRow = row.querySelector("[data-viewer-last-details]")!;
  const controls = lastRow.nextElementSibling!;
  expect(controls.querySelector("button")).not.toBeNull();
  const details = [row.querySelector("[data-viewer-file-summary]")!, lastRow.firstElementChild!];
  expect(details.map((item) => item.textContent)).toEqual(["src/c.ts", "Renamed from src/old.ts"]);
  expect(details.every((item) => item.compareDocumentPosition(controls) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
  // The path and the rename origin carry the file icon.
  expect(details.filter((item) => item.querySelector("svg")).length).toBe(2);
});

// Before the change is read, a staged or unstaged one has only its stage to show, and the title's
// accessible name has no tag separator, since there is no status tag to separate it from.
it("names a title that has only a stage tag without a tag separator", () => {
  show({ ...modified(), content: { state: "disconnected", what: "change" } });
  expect(titleName()).toBe("c.ts: Unstaged");
});

it("shows no stage tag for an untracked, conflicted or compared change, and the branches for the last", () => {
  const row = () => dialog()!.querySelector<HTMLElement>("[data-viewer-description]")!;
  const body = { kind: "text", text: "x\n", size: 2 } as const;
  show({ ...modified(), stage: undefined, status: "untracked" });
  expect(titleName()).toBe("c.ts: Untracked");
  show({ key: "c", path: "src/m.ts", content: { state: "conflict", conflict: "Both sides modified this file.", body } });
  expect(titleName()).toBe("m.ts: Conflicted. Both sides modified this file.");
  expect(row().textContent).not.toMatch(/staged/i);
  show({ ...modified(), stage: undefined, source: "main at 1234567 to feature at fedcba0" });
  expect(titleName()).toBe("c.ts: Modified");
  expect(row().textContent).not.toContain("main at");
  expect(subtitle()!.textContent).toBe("main at 1234567 to feature at fedcba0");
});

it("says a conflict's kind on the status badge's tooltip and after the heading's name, with no mark of its own", () => {
  fakeTimers();
  const body = { kind: "text", text: "x\n", size: 2 } as const;
  show({ key: "c", path: "src/m.ts", content: { state: "conflict", conflict: "Both sides modified this file.", body } });
  expect(markNames(dialog()!)).toEqual([]);
  expect(titleName()).toBe("m.ts: Conflicted. Both sides modified this file.");
  const badge = dialog()!.querySelector(`h2 ${partSelector.chip}`)!;
  enter(badge);
  act(() => void vi.runOnlyPendingTimers());
  expect(openTooltip()?.textContent).toBe("Both sides modified this file.");
  leave(badge);
  // A finger has no hover: a tap opens the same sentence.
  press(badge);
  expect(document.querySelectorAll("[role=dialog]")[1]?.textContent).toBe("Both sides modified this file.");
});

// An untracked file has no old side, which reads as added; the list says untracked, and so does the
// badge, with no note repeating that there is nothing to compare it with.
it("marks an untracked file Untracked, with no note that it is new content", () => {
  const body = { kind: "text", text: "x\n", size: 2 } as const;
  const content: ViewerContent = {
    state: "change",
    change: { old: { state: "absent" }, new: { state: "present", path: "src/n.ts", kind: "file", body } },
  };
  show({ key: "u", path: "src/n.ts", status: "untracked", content });
  expect(titleName()).toBe("n.ts: Untracked");
  expect(dialog()!.querySelector("h2 [data-variant]")!.getAttribute("data-color")).toBe("default");
  expect(dialog()!.textContent).not.toMatch(/new content/i);
  show({ key: "a", path: "src/n.ts", content });
  expect(titleName()).toBe("n.ts: Added");
  expect(dialog()!.querySelector("h2 [data-variant]")!.getAttribute("data-color")).toBe("success");
  // The status the list gave holds while the content is not read, and when reading it failed.
  show({ key: "l", path: "src/n.ts", status: "untracked", content: { state: "loading" } });
  expect(titleName()).toBe("n.ts: Untracked");
  const unavailable: ViewerContent = { state: "change", change: { old: { state: "absent" }, new: { state: "absent" }, unavailable: "Could not read it." } };
  show({ key: "f", path: "src/n.ts", status: "untracked", content: unavailable });
  expect(titleName()).toBe("n.ts: Untracked");
  show({ key: "d", path: "src/n.ts", status: "untracked", content: { state: "disconnected", what: "change" } });
  expect(titleName()).toBe("n.ts: Untracked");
});

// Where a compared change is from is a subtitle directly under the title and above the description
// line, isolated per branch and commit, with the plain text as the tooltip; a subject without a
// source has no such row at all.
it("shows where a compared change is from as a subtitle in the header, under the title and before the description line", () => {
  const source = (
    <>
      <bdi>main</bdi> at <bdi>1234567</bdi> to <bdi>feature</bdi> at <bdi>fedcba0</bdi>
    </>
  );
  show({ ...modified(), stage: undefined, source, sourceText: "main at 1234567 to feature at fedcba0" });
  const row = subtitle()!;
  expect(row.textContent).toBe("main at 1234567 to feature at fedcba0");
  expect(row.querySelectorAll("bdi").length).toBe(4);
  const description = dialog()!.querySelector("[data-viewer-description]")!;
  const heading = dialog()!.querySelector("h2")!;
  expect(heading.nextElementSibling).toBe(row);
  expect(row.parentElement).toBe(heading.parentElement);
  expect(row.compareDocumentPosition(description) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  show(modified());
  expect(subtitle()).toBeNull();
});

it("draws the size as a badge after the path", () => {
  show(binary);
  const items = [...dialog()!.querySelector("[data-viewer-file-summary]")!.children];
  expect(items.map((item) => item.textContent)).toEqual(["bin/b.wasm", "3 bytes"]);
  expect(items[1].querySelector("[data-variant]")!.textContent).toBe("3 bytes");
});

// The header offers Copy path, as a row does, and copies the path the path item shows.
// Its button follows Find in file at the start of the group at the row's end.
it("copies the project-relative path from the view-control group's button after Find, and says so on the button", async () => {
  const writeText = vi.fn(async () => {});
  show(modified("src/dir/c.ts"), undefined, { clipboard: { writeText } });
  const copy = button("Copy path");
  const group = dialog()!.querySelector("[data-viewer-last-details]")!.nextElementSibling!;
  const pathItem = dialog()!.querySelector("[data-viewer-file-summary]")!.firstElementChild!;
  expect([...group.querySelectorAll("button")].slice(0, 2)).toEqual([button(messageText("en", "viewer.find")), copy]);
  expect(pathItem.querySelector("button")).toBeNull();
  expect(controlNamed("Copy path").length).toBe(1);
  await act(async () => copy.click());
  expect(writeText).toHaveBeenCalledWith("src/dir/c.ts");
  expect(copy.getAttribute("aria-label")).toBe("Path copied");
});

it("says when the path could not be copied", async () => {
  const notifications = { notice: vi.fn(), error: vi.fn() };
  show(modified(), undefined, { clipboard: { writeText: async () => Promise.reject(new Error("no")) }, notifications });
  await act(async () => button("Copy path").click());
  expect(errorAlerts.getSnapshot()[0]).toMatchObject({ title: messageText("en", "common.copyFailed"), message: messageText("en", "common.copyFailedCause") });
  expect(notifications.error).toHaveBeenCalledWith(messageText("en", "common.copyFailedCause"));
  expect(notifications.notice).not.toHaveBeenCalled();
});

it("keeps the copy button where the platform has no clipboard, copying through the selection", async () => {
  const copied: string[] = [];
  const execCommand = vi.fn(() => copied.push(document.getSelection()!.toString()) > 0);
  Object.assign(document, { execCommand });
  onTestFinished(() => { Reflect.deleteProperty(document, "execCommand"); });
  show(modified());
  await act(async () => button("Copy path").click());
  expect(execCommand).toHaveBeenCalledWith("copy");
  expect(copied).toEqual(["src/c.ts"]);
  expect(button("Path copied")).not.toBeNull();
});

it("has no status chip for a file, and none for a loading change whose caller gives no status", () => {
  show(binary);
  expect(titleName()).toBe("b.wasm");
  show({ ...modified(), stage: undefined, content: { state: "loading" } });
  expect(titleName()).toBe("c.ts");
});

// The choice is the user's preference: it holds for the next diff, and is stored for the next run.
it("opens later diffs in the layout last chosen, and stores it", async () => {
  const layout = () => dialog()?.querySelector("[data-layout]")?.getAttribute("data-layout");
  show(modified("src/a.ts"));
  await settleLazyImport();
  expect(layout()).toBe("unified");
  act(() => {
    controlNamed("Show split diff")[0].click();
  });
  expect(controlNamed(messageText("en", "viewer.layout.split"))).toHaveLength(0);
  expect(controlNamed(messageText("en", "viewer.layout.unified"))).toHaveLength(1);
  expect(localStorage.getItem(PREFERENCE_KEYS.diffLayout)).toBe("split");
  show(modified("src/b.ts"));
  expect(layout()).toBe("split");
});

it("reports a user-triggered external Markdown link failure", async () => {
  await import("./markdown/MarkdownDocument");
  const error = vi.fn();
  const cause = new Error("Browser launch failed");
  const links = { open: vi.fn(async () => { throw cause; }) };
  show({ key: "document-link", path: "README.md", content: { state: "file", body: { kind: "text", text: "[Documentation](https://example.com/docs)", size: 48 } } }, undefined, { links, notifications: { error, notice: vi.fn() } });
  // The link is the document's own once its renderer is in; a cold import can take seconds.
  await vi.waitFor(async () => {
    await settleLazyImport();
    expect(document.querySelector('[role=region] a[href="https://example.com/docs"]')).not.toBeNull();
  }, { timeout: LAZY_IMPORT_TIMEOUT_MS });
  await act(async () => document.querySelector<HTMLAnchorElement>('a[href="https://example.com/docs"]')!.click());
  expect(links.open).toHaveBeenCalledExactlyOnceWith("https://example.com/docs");
  expect(error).toHaveBeenCalledExactlyOnceWith(messageText("en", "externalLink.unavailable"));
  expect(errorAlerts.getSnapshot()).toEqual(expect.arrayContaining([expect.objectContaining({ message: messageText("en", "externalLink.unavailable"), error: expect.objectContaining({ cause }), classification: { kind: "actionable", recovery: "openExternal" } })]));
});

it("reads the stored layout, and falls back to unified for anything else", async () => {
  const read = async (raw: string) => {
    vi.resetModules();
    localStorage.setItem(PREFERENCE_KEYS.diffLayout, raw);
    return (await import("./code/diffLayout")).diffLayout.get();
  };
  expect(await read("split")).toBe("split");
  expect(await read("sideways")).toBe("unified");
});

// A live region inserted already holding its text is not announced (WebKit, VoiceOver), so the
// loading and the lost connection are said from a status region that is mounted empty, says its
// first text after the dialog's own focus announcement, and stays while the content changes.
it("says loading and a lost connection from one status region that stays mounted", () => {
  fakeTimers();
  show({ key: "l", path: "src/l.ts", content: { state: "loading" } });
  const region = dialog()!.querySelector("div[role=status]:not([aria-hidden])")!;
  expect(region.textContent).toBe("");
  expect(dialog()!.querySelectorAll("div[role=status]:not([aria-hidden])")).toHaveLength(1);
  act(() => void vi.advanceTimersByTime(AFTER_FOCUS_MOVE_DELAY_MS - 1));
  expect(region.textContent).toBe("");
  act(() => void vi.advanceTimersByTime(1));
  expect(region.textContent).toBe("Loading…");

  show({ key: "d", path: "src/l.ts", content: { state: "disconnected", what: "file" } });
  expect(dialog()!.querySelector("div[role=status]:not([aria-hidden])")).toBe(region);
  expect(region.textContent).toContain(messageText("en", "viewer.expand.disconnected"));

  show({ key: "f", path: "src/l.ts", content: { state: "file", body: { kind: "text", text: "a\n", size: 2 } } });
  expect(dialog()!.querySelector("div[role=status]:not([aria-hidden])")).toBe(region);
  expect(region.textContent).toBe("");
});

it("says nothing for a loading that ends before the first text is written", () => {
  fakeTimers();
  show({ key: "q", path: "src/q.ts", content: { state: "loading" } });
  show({ key: "q", path: "src/q.ts", content: { state: "file", body: { kind: "text", text: "a\n", size: 2 } } });
  act(() => void vi.advanceTimersByTime(AFTER_FOCUS_MOVE_DELAY_MS));
  expect(dialog()!.querySelector("div[role=status]:not([aria-hidden])")!.textContent).toBe("");
});

// One wrap choice serves files and diffs: nothing is wrapped until the user asks, and what they chose
// holds for the next file of either kind and is stored for the next run.
it("wraps nothing by default, then wraps files and diffs alike once chosen, and stores it", async () => {
  const wrapped = () => dialog()?.querySelector("[data-renderer]")?.getAttribute("data-wrap");
  const toggle = () => wrapToggles()[0];
  show({ key: "w", path: "src/w.ts", content: { state: "file", body: { kind: "text", text: "a\n", size: 2 } } });
  await settleLazyImport();
  expect(wrapped()).toBe("false");
  expect(toggle().getAttribute("aria-pressed")).toBe("false");
  expect(toggle().closest("[data-viewer-description]")).not.toBeNull();
  act(() => toggle().click());
  expect(wrapped()).toBe("true");
  expect(toggle().getAttribute("aria-pressed")).toBe("true");
  expect(toggle().getAttribute("aria-label")).toBe(messageText("en", "viewer.wrap.off"));
  expect(localStorage.getItem(PREFERENCE_KEYS.wordWrap)).toBe("true");
  show(modified("src/b.ts"));
  await settleLazyImport();
  expect(wrapped()).toBe("true");
  expect(toggle().getAttribute("aria-pressed")).toBe("true");
});

// The two controls portal into places of their own, so the Tab order stays the order on screen
// whichever mounts first: stepping from a one-sided diff (the wrap choice only) to a two-sided one
// brings the layout choice in after it.
it("keeps Find, then Copy path, then the layout choice, then the wrap choice, when the layout choice mounts second", () => {
  const side: ViewerChangeSide = { state: "present", path: "src/c.ts", kind: "file" };
  const change = (key: string, patch: string, old: ViewerChangeSide): ViewerSubject => ({
    key,
    path: "src/c.ts",
    content: { state: "change", change: { old, new: side, patch } },
  });
  const controls = () => [...dialog()!.querySelector("[data-viewer-description]")!.querySelectorAll("button")].map((b) => b.getAttribute("aria-label"));
  show(change("one", "@@ -0,0 +1 @@\n+a\n", { state: "absent" }));
  expect(controls()).toEqual([messageText("en", "viewer.find"), "Copy path", "Wrap lines"]);
  show(change("two", "@@ -1 +1 @@\n-a\n+b\n", side));
  expect(controls()).toEqual([messageText("en", "viewer.find"), "Copy path", messageText("en", "viewer.layout.split"), "Wrap lines"]);
});

// An image that cannot be decoded falls back to its text on whichever side it happens to, and the
// wrap choice must be there for the text that shows, once.
it.each([
  ["the old side only", [true, false], 1],
  ["the new side only", [false, true], 1],
  ["both sides", [true, true], 1],
  ["neither side", [false, false], 0],
])("offers one wrap choice for an image change whose text shows on %s", async (_, [oldFails, newFails], expected) => {
  const svg = (text: string) => ({
    kind: "image" as const,
    mediaType: "image/svg+xml",
    url: `data:image/svg+xml,${encodeURIComponent(text)}`,
    size: text.length,
    text,
  });
  const side = (text: string): ViewerChangeSide => ({ state: "present", path: "logo.svg", kind: "file", body: svg(text) });
  show({ key: "img", path: "logo.svg", content: { state: "change", change: { old: side("<svg id='old'/>"), new: side("<svg id='new'/>") } } });
  const images = [...document.querySelectorAll<HTMLImageElement>("img")];
  act(() => {
    if (oldFails) images[0].dispatchEvent(new Event("error"));
    if (newFails) images[1].dispatchEvent(new Event("error"));
  });
  await vi.waitFor(() => expect(wrapToggles()).toHaveLength(expected));
});

it("offers no wrap choice where there is no code", () => {
  show(binary);
  expect(wrapToggles()).toHaveLength(0);
  show(failed);
  expect(wrapToggles()).toHaveLength(0);
});

it("reads the stored wrap choice, and falls back to unwrapped for anything else", async () => {
  const read = async (raw: string) => {
    vi.resetModules();
    localStorage.setItem(PREFERENCE_KEYS.wordWrap, raw);
    return (await import("./code/wordWrap")).wordWrap.get();
  };
  expect(await read("true")).toBe(true);
  expect(await read("sideways")).toBe(false);
});

const textFile = (path: string, text: string, host?: ViewerSubject["host"]): ViewerSubject => ({
  key: path,
  path,
  host,
  content: { state: "file", body: { kind: "text", text, size: text.length } },
});

it("offers File manager and Default application last in the controls, on a subject with a place on the host", async () => {
  const request = vi.fn(async () => ({ type: "ack", id: null }) as never);
  show(textFile("src/a.ts", "x", { project: "p", worktree: "w", path: "src/a.ts" }), undefined, { kind: "tauri", isLocal: true, clipboard: { writeText: async () => {} }, request });
  await settleLazyImport();
  const group = dialog()!.querySelector("[data-viewer-last-details]")!.nextElementSibling!;
  const labels = [...group.querySelectorAll("button")].map((b) => b.getAttribute("aria-label"));
  expect(labels.slice(-2)).toEqual([messageText("en", "viewer.openInFileManager"), messageText("en", "viewer.openInDefaultApplication")]);
  act(() => button("Open in file manager").click());
  act(() => button("Open in default application").click());
  expect(request.mock.calls).toEqual([
    [{ type: "reveal_project_path", project: "p", worktree: "w", path: "src/a.ts" }],
    [{ type: "open_project_path", project: "p", worktree: "w", path: "src/a.ts" }],
  ]);
});

// The source choice (a Markdown file's document or source, an SVG's image or source) sits after the wrap choice, and the
// find and wrap choices its source view brings stand on its leading side, so pressing it does not move it: its place
// counted from the trailing end of the header's controls is the same in both views.
const SOURCE_CHOICE_HOST = { project: "p", worktree: "w", path: "x" };
const SVG_TEXT = "<svg xmlns='http://www.w3.org/2000/svg'/>";
it.each([
  ["a Markdown file", "docs/README.md", { kind: "text", text: "# Title\ntext", size: 12 } as const, "Show source", "Show document"],
  ["an SVG file", "art/logo.svg", { kind: "image", mediaType: "image/svg+xml", url: `data:image/svg+xml,${encodeURIComponent(SVG_TEXT)}`, size: SVG_TEXT.length, text: SVG_TEXT } as const, "Show source", "Show image"],
])("keeps the source choice of %s in the same place from the trailing end of the controls in both views, after the wrap choice", async (_, path, body, toSource, toDefault) => {
  show({ key: path, path, host: { ...SOURCE_CHOICE_HOST, path }, content: { state: "file", body } });
  await settleLazyImport();
  const controls = () => [...dialog()!.querySelector("[data-viewer-last-details]")!.nextElementSibling!.querySelectorAll("button")].map((b) => b.getAttribute("aria-label")!);
  const order = ["Find in file", "Copy path", "Show split diff", "Show unified diff", "Wrap lines", "Do not wrap lines", toSource, toDefault, "Open in file manager", "Open in default application"];
  const fromEnd = (labels: string[], label: string) => labels.length - 1 - labels.indexOf(label);
  const inOrder = (labels: string[]) => labels.map((label) => order.indexOf(label));

  // The default view of both files is not the source: Markdown's document, the SVG's image.
  const first = controls();
  expect(first).toContain(toSource);
  expect(inOrder(first)).toEqual([...inOrder(first)].sort((a, b) => a - b));
  expect(first.indexOf("Copy path")).toBeLessThan(first.indexOf(toSource));
  const placed = fromEnd(first, toSource);

  act(() => button(toSource).click());
  await settleLazyImport();
  const second = controls();
  expect(second).toContain(toDefault);
  expect(inOrder(second)).toEqual([...inOrder(second)].sort((a, b) => a - b));
  // Source brings the find and wrap choices, on the leading side of the choice.
  expect(wrapToggles()).toHaveLength(1);
  expect(second.indexOf(messageText("en", "viewer.find"))).toBeGreaterThanOrEqual(0);
  expect(second.indexOf("Wrap lines")).toBeLessThan(second.indexOf(toDefault));
  expect(second.indexOf(messageText("en", "viewer.find"))).toBeLessThan(second.indexOf(toDefault));
  expect(fromEnd(second, toDefault)).toBe(placed);

  act(() => button(toDefault).click());
  await settleLazyImport();
  expect(fromEnd(controls(), toSource)).toBe(placed);
});

it("sends no worktree for a file of the project's own directory, and offers the buttons for nothing without a host path", async () => {
  const request = vi.fn(async () => ({ type: "ack", id: null }) as never);
  show(textFile("a.ts", "x", { project: "p", path: "a.ts" }), undefined, { kind: "tauri", isLocal: true, request });
  await settleLazyImport();
  act(() => button("Open in default application").click());
  expect(request).toHaveBeenCalledWith({ type: "open_project_path", project: "p", path: "a.ts" });
  show(textFile("b.ts", "x"), undefined, { kind: "tauri", isLocal: true, request });
  await settleLazyImport();
  expect(document.querySelector('button[aria-label="Open in file manager"]')).toBeNull();
  expect(document.querySelector('button[aria-label="Open in default application"]')).toBeNull();
});

it.each([
  ["a browser at a loopback address, which may be an SSH forward to another machine", "browser", true],
  ["a browser at another address", "browser", false],
  ["a remote window of the desktop application", "tauri", false],
  ["a window of a daemon whose locality is unknown", "tauri", undefined],
] as const)("offers no File manager or Default application in %s, though the subject has a place on the host", async (_window, kind, isLocal) => {
  const request = vi.fn(async () => ({ type: "ack", id: null }) as never);
  show(textFile("a.ts", "x", { project: "p", path: "a.ts" }), undefined, { kind, isLocal, request });
  await settleLazyImport();
  // The header's controls are drawn, so the buttons are absent from them and not from a header that never rendered.
  expect(button("Copy path")).not.toBeNull();
  expect(button(messageText("en", "viewer.openInFileManager"))).toBeNull();
  expect(button(messageText("en", "viewer.openInDefaultApplication"))).toBeNull();
  expect(request).not.toHaveBeenCalled();
});

it("hands a line to the code it shows, and opens a Markdown file's source at one", async () => {
  show(textFile("a.ts", "one\ntwo"), undefined, {}, 2);
  await settleLazyImport();
  expect(dialog()!.querySelector("[data-line-asked]")?.getAttribute("data-line-asked")).toBe("2");
  // The document has no lines, so a line asks for the source, whatever the saved choice is.
  localStorage.clear();
  show(textFile("README.md", "# Title\ntext"), undefined, {}, 2);
  await settleLazyImport();
  expect(dialog()!.querySelector("[data-line-asked]")?.getAttribute("data-line-asked")).toBe("2");
  show(textFile("NOTES.md", "# Title\ntext"));
  await settleLazyImport();
  expect(dialog()!.querySelector("[data-line-asked]")).toBeNull();
});

it("brings a line into view once for each file and line asked for, however often the code is drawn again", async () => {
  scrolls.toLine.mockClear();
  const subject = textFile("a.ts", "one\ntwo\nthree");
  show(subject, undefined, {}, 2);
  await settleLazyImport();
  show(subject, undefined, {}, 2);
  act(() => wordWrap.set(true));
  await settleLazyImport();
  expect(scrolls.toLine.mock.calls.map(([, line]) => line)).toEqual([2]);
  show(subject, undefined, {}, 3);
  await settleLazyImport();
  expect(scrolls.toLine.mock.calls.map(([, line]) => line)).toEqual([2, 3]);
});

// The right-click menu of the content area. The renderer is a stand-in here, so its Select All
// takes the stand-in's markup; that the real one reaches into its shadow root is checked in a page.
const codeTextOf = (region: HTMLElement) => (region.matches("pre") ? region : region.querySelector("pre")!);
const textOver = (lines: number) => "x\n".repeat(lines);
const changedFile = (): ViewerSubject => {
  const side: ViewerChangeSide = { state: "present", path: "src/c.ts", kind: "file" };
  return { key: "m", path: "src/c.ts", content: { state: "change", change: { old: side, new: side, patch: "@@ -1 +1 @@\n-a\n+b\n" } } };
};
const surfaces: [string, () => ViewerSubject][] = [
  ["highlighted code", () => textFile("src/a.ts", "const a = 1;\nconst b = 2;\n")],
  ["a diff", changedFile],
  ["plain text past the highlight budget", () => textFile("big.txt", textOver(RENDER_BUDGETS.highlightLines + 1))],
];

it.each(surfaces)("opens a Copy and Select All menu on the content of %s, and Copy only for a selection in it", async (_, subject) => {
  const writeText = vi.fn(async () => {});
  show(subject(), undefined, { clipboard: { writeText, readText: async () => "" } });
  await settleLazyImport();
  const region = dialog()!.querySelector<HTMLElement>("[role=region]")!;
  expect(region.hasAttribute("data-find-region") || region.querySelector("[data-find-region]") !== null).toBe(true);

  const first = await rightClick(region);
  expect(first.defaultPrevented).toBe(true);
  expect(menuEntries()).toEqual(["Select all"]);
  await closeMenu();

  document.getSelection()!.selectAllChildren(codeTextOf(region));
  const selected = document.getSelection()!.toString();
  expect(selected).not.toBe("");
  await rightClick(region);
  expect(menuEntries()).toEqual(["Copy", "Select all"]);
  await chooseItem("Copy");
  expect(writeText).toHaveBeenCalledExactlyOnceWith(selected);
});

it.each(surfaces)("selects only the code of %s with Select All, as the key does", async (_, subject) => {
  show(subject());
  await settleLazyImport();
  const region = dialog()!.querySelector<HTMLElement>("[role=region]")!;
  const target = region.hasAttribute("data-find-region") ? region : region.querySelector<HTMLElement>("[data-find-region]")!;
  const selected = recordSelections();
  await rightClick(region);
  await chooseItem("Select all");
  expect(selected).toHaveLength(1);
  expect(selected[0]).not.toBe("");

  await act(async () => { target.dispatchEvent(new KeyboardEvent("keydown", { key: "a", metaKey: IS_MAC, ctrlKey: !IS_MAC, bubbles: true, cancelable: true })); });
  expect(selected).toHaveLength(2);
  expect(selected[1]).toBe(selected[0]);
  // The title, path and size around the code are not in it.
  expect(selected[0]).not.toContain(subject().path);
});

it("closes the viewer once Quote in the content menu has quoted the selection, then focuses the input", async () => {
  const calls: string[] = [];
  const quoteTarget: QuoteTarget = {
    blocked: () => undefined,
    quote: (text) => calls.push(`quote ${text}`),
    project: () => undefined,
    contextBlocked: () => false,
    addContext: () => {},
    revealInput: (close) => { calls.push("revealInput"); close(); },
  };
  act(() => {
    root.render(
      <ViewerHost>
        <ThemeProvider>
          <QuoteTargetContext.Provider value={quoteTarget}>
            <FileViewer subject={textFile("src/a.ts", "code\n")} onClose={() => calls.push("close")} />
          </QuoteTargetContext.Provider>
        </ThemeProvider>
      </ViewerHost>,
    );
  });
  await settleLazyImport();
  const region = dialog()!.querySelector<HTMLElement>("[role=region]")!;
  document.getSelection()!.selectAllChildren(codeTextOf(region));
  const selected = document.getSelection()!.toString();
  await rightClick(region);
  expect(menuEntries()).toEqual(["Copy", "Quote", "Select all"]);
  await chooseItem("Quote");
  expect(calls).toEqual([`quote ${selected}`, "revealInput", "close"]);
});

it("shows a copy failure from the content menu as an error with a copy title", async () => {
  const errors: string[] = [];
  show(textFile("src/a.ts", "code\n"), undefined, {
    clipboard: { writeText: async () => { throw new Error("denied"); }, readText: async () => "" },
    notifications: { notice: () => {}, error: (message) => errors.push(message) },
  });
  await settleLazyImport();
  const region = dialog()!.querySelector<HTMLElement>("[role=region]")!;
  document.getSelection()!.selectAllChildren(codeTextOf(region));
  await rightClick(region);
  await chooseItem("Copy");
  expect(errorAlerts.getSnapshot()).toHaveLength(1);
  expect(errorAlerts.getSnapshot()[0]).toMatchObject({ title: "Could not copy the selection", message: messageText("en", "common.copyFailedCause") });
  errorAlerts.acknowledge();
});

it("opens the content menu from the keyboard on the focused frame", async () => {
  show(textFile("src/a.ts", "code\n"));
  await settleLazyImport();
  const region = dialog()!.querySelector<HTMLElement>("[role=region]")!;
  act(() => region.focus());
  const event = new KeyboardEvent("keydown", { key: "F10", shiftKey: true, bubbles: true, cancelable: true });
  await act(async () => { region.dispatchEvent(event); });
  expect(event.defaultPrevented).toBe(true);
  expect(menuEntries()).toEqual(["Select all"]);
});

it.each([
  ["a binary stand-in", binary],
  ["an image", { key: "i", path: "a.png", content: { state: "file", body: { kind: "image", mediaType: "image/png", url: "data:image/png;base64,AAAA", size: 4 } } } as ViewerSubject],
])("gives %s no menu of its own", async (_, subject) => {
  show(subject);
  await settleLazyImport();
  const target = dialog()!.querySelector("img") ?? dialog()!;
  const event = await rightClick(target);
  expect(event.defaultPrevented).toBe(false);
  expect(document.querySelector("[role=menu]")).toBeNull();
});

// ---- A whole file shown by its kind: an untracked file, a conflicted one, an unchanged one

const WHOLE_SVG = "<svg xmlns='http://www.w3.org/2000/svg'/>";
const wholeSvgBody = { kind: "image", mediaType: "image/svg+xml", url: `data:image/svg+xml,${encodeURIComponent(WHOLE_SVG)}`, size: WHOLE_SVG.length, text: WHOLE_SVG } as const;
const svgImages = () => document.querySelectorAll('img[src^="data:image/svg+xml"]');

it("offers an untracked SVG its image or its source, as an SVG read for itself is", async () => {
  const content: ViewerContent = {
    state: "change",
    change: { old: { state: "absent" }, new: { state: "present", path: "art/logo.svg", kind: "file", body: wholeSvgBody } },
  };
  show({ key: "u", path: "art/logo.svg", status: "untracked", content });
  await settleLazyImport();
  expect(svgImages()).toHaveLength(1);
  expect(button("Show source")).not.toBeNull();
  // Nothing of an image change: no side headings, no note about a side with no file.
  expect(dialog()!.textContent).not.toContain("Before");
  expect(dialog()!.textContent).not.toContain(messageText("en", "viewer.change.absent"));

  act(() => button("Show source").click());
  await settleLazyImport();
  expect(svgImages()).toHaveLength(0);
  expect(document.querySelector("[data-renderer]")?.textContent).toBe(WHOLE_SVG);
  expect(button("Show image")).not.toBeNull();
});

it("shows an untracked raster image as an image change with its absent side said", () => {
  const png = { kind: "image", mediaType: "image/png", url: "data:image/png;base64,AAEC", size: 3 } as const;
  const content: ViewerContent = {
    state: "change",
    change: { old: { state: "absent" }, new: { state: "present", path: "pic.png", kind: "file", body: png } },
  };
  show({ key: "p", path: "pic.png", status: "untracked", content });
  expect(dialog()!.textContent).toContain("Before");
  expect(dialog()!.textContent).toContain("After");
  expect(dialog()!.textContent).toContain(messageText("en", "viewer.change.absent"));
  expect(document.querySelectorAll("img")).toHaveLength(1);
});

it("shows an untracked text file whole, and an untracked Markdown file as a document with its source on offer", async () => {
  const side = (path: string, text: string): ViewerContent => ({
    state: "change",
    change: { old: { state: "absent" }, new: { state: "present", path, kind: "file", body: { kind: "text", text, size: text.length } } },
  });
  show({ key: "t", path: "src/n.ts", status: "untracked", content: side("src/n.ts", "const a = 1;\n") });
  await settleLazyImport();
  expect(document.querySelector("[data-renderer]")?.textContent).toBe("const a = 1;\n");
  expect(document.querySelector("[data-renderer]")?.closest("[data-expandable]")).toBeNull();
  expect(button("Show source")).toBeNull();

  show({ key: "m", path: "NOTES.md", status: "untracked", content: side("NOTES.md", "# Title\ntext") });
  await settleLazyImport();
  expect(document.querySelector("[data-renderer]")).toBeNull();
  expect(button("Show source")).not.toBeNull();
});

// A conflict body is looked at for its markers, which an image cannot show and a choice between views would hide.
it("shows a conflicted SVG as its text alone, with no image and no choice of view", async () => {
  const text = "<svg>\n<<<<<<< ours\n<g/>\n=======\n<g id='b'/>\n>>>>>>> theirs\n</svg>\n";
  const body = { ...wholeSvgBody, url: `data:image/svg+xml,${encodeURIComponent(text)}`, size: text.length, text };
  show({ key: "c", path: "art/logo.svg", content: { state: "conflict", conflict: "Both sides modified this file.", body } });
  await settleLazyImport();
  expect(document.querySelector("img")).toBeNull();
  expect(document.querySelector("[data-renderer]")?.textContent).toBe(text);
  expect(button("Show source")).toBeNull();
  expect(button("Show image")).toBeNull();
  expect(wrapToggles()).toHaveLength(1);
});

it("shows a conflicted text file and Markdown file as source", async () => {
  const body = (text: string) => ({ kind: "text", text, size: text.length }) as const;
  show({ key: "c", path: "src/m.ts", content: { state: "conflict", conflict: "Both sides modified this file.", body: body("<<<<<<< ours\n") } });
  await settleLazyImport();
  expect(document.querySelector("[data-renderer]")?.textContent).toBe("<<<<<<< ours\n");
  show({ key: "d", path: "README.md", content: { state: "conflict", conflict: "Both sides modified this file.", body: body("# a\n<<<<<<< ours\n") } });
  await settleLazyImport();
  expect(document.querySelector("[data-renderer]")?.textContent).toBe("# a\n<<<<<<< ours\n");
  expect(button("Show source")).toBeNull();
  expect(button("Show document")).toBeNull();
});

// What a change with nothing to draw reads from the daemon is text, classified by the name it is shown under.
it.each([
  ["identical", "logo.svg", "an image with its source on offer", WHOLE_SVG, "svg"],
  ["renamedUnchanged", "logo.svg", "an image with its source on offer", WHOLE_SVG, "svg"],
  ["identical", "README.md", "a document with its source on offer", "# Title\ntext", "document"],
  ["identical", "src/a.ts", "code", "const a = 1;\n", "code"],
] as const)("shows the text of an unchanged file (%s) by its name: %s as %s", async (state, path, _shown, text, expected) => {
  const side = (name: string): ViewerChangeSide => ({ state: "present", path: name, kind: "file" });
  const renamed = state === "renamedUnchanged";
  const patch = renamed ? "diff --git a/old b/new\nsimilarity index 100%\nrename from old\nrename to new\n" : "";
  const loadBodies = async () => ({ old: text, new: text });
  show({ key: "n", path, content: { state: "change", change: { old: side(renamed ? "old" : path), new: side(path), patch, loadBodies } } });
  await act(async () => {});
  await settleLazyImport();
  if (expected === "svg") {
    await vi.waitFor(() => expect(svgImages()).toHaveLength(1));
    expect(button("Show source")).not.toBeNull();
    act(() => button("Show source").click());
    await settleLazyImport();
    expect(document.querySelector("[data-renderer]")?.textContent).toBe(text);
  } else if (expected === "document") {
    expect(button("Show source")).not.toBeNull();
    expect(document.querySelector("[data-renderer]")).toBeNull();
  } else {
    await vi.waitFor(() => expect(document.querySelector("[data-renderer]")?.textContent).toBe(text));
    expect(button("Show source")).toBeNull();
    expect(svgImages()).toHaveLength(0);
  }
});

// An unchanged file is shown as the file the daemon read, the `whole` body its loader supplies, not as the decoded text
// of its sides, which for a binary file is its bytes as replacement characters.
const PNG_URL = "data:image/png;base64,iVBORw0KGgo=";
const BYTES_AS_TEXT = "\u0089PNG\r\n\u001a\n\uFFFD\uFFFD";
it.each([
  ["a PNG", "renamedUnchanged", { kind: "image", mediaType: "image/png", url: PNG_URL, size: 8 }, () => expect(document.querySelector(`img[src="${PNG_URL}"]`)).not.toBeNull()],
  ["a PNG", "identical", { kind: "image", mediaType: "image/png", url: PNG_URL, size: 8 }, () => expect(document.querySelector(`img[src="${PNG_URL}"]`)).not.toBeNull()],
  ["a binary file with no image type", "renamedUnchanged", { kind: "binary", size: 4 }, () => expect(dialog()?.textContent).toContain(messageText("en", "viewer.binary"))],
  ["a text file", "identical", { kind: "text", text: "from the whole file\n", size: 20 }, () => expect(document.querySelector("[data-renderer]")?.textContent).toBe("from the whole file\n")],
] as const)("shows %s unchanged (%s) as the whole file its loader supplies, not as the text of its sides", async (_, state, whole, shown) => {
  const side = (name: string): ViewerChangeSide => ({ state: "present", path: name, kind: "file" });
  const renamed = state === "renamedUnchanged";
  const patch = renamed ? "diff --git a/old b/new\nsimilarity index 100%\nrename from old\nrename to new\n" : "";
  const loadBodies = async () => ({ old: BYTES_AS_TEXT, new: BYTES_AS_TEXT, whole });
  show({ key: "whole", path: "new", content: { state: "change", change: { old: side(renamed ? "old" : "new"), new: side("new"), patch, loadBodies } } });
  await vi.waitFor(shown);
  expect(markNames(dialog()!)).toEqual([t(renamed ? "viewer.change.renamedUnchanged.sentence" : "viewer.change.identical.sentence")]);
  expect(dialog()!.textContent).not.toContain("PNG");
  expect(dialog()!.textContent).not.toContain("\uFFFD");
  if (whole.kind !== "text") expect(document.querySelector("[data-renderer]")).toBeNull();
});

it("shows no content for an unchanged rename whose sides differ, whatever whole file its loader supplies", async () => {
  const side = (name: string): ViewerChangeSide => ({ state: "present", path: name, kind: "file" });
  const patch = "diff --git a/old.png b/new.png\nsimilarity index 100%\nrename from old.png\nrename to new.png\n";
  const loadBodies = async () => ({ old: "a", new: "b", whole: { kind: "image", mediaType: "image/png", url: PNG_URL, size: 8 } as const });
  show({ key: "differ", path: "new.png", content: { state: "change", change: { old: side("old.png"), new: side("new.png"), patch, loadBodies } } });
  await vi.waitFor(() => expect(markNames(dialog()!)).toEqual([t("viewer.change.contentUnavailable")]));
  expect(document.querySelector("img")).toBeNull();
});
