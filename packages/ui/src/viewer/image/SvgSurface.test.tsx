// @vitest-environment jsdom
import { messageText } from "../../i18n/catalog";
import { act, useLayoutEffect, useRef } from "react";
import { beforeEach, expect, it, vi } from "vitest";

import { PREFERENCE_KEYS } from "../../preferences/preferenceKeys";
import { settleLazyImport } from "../../test/lazyImport";
import { mountHost } from "../../test/mountHost";
import type { LineRange } from "../code/lineMarks";
import { LINE_MARK_HIGHLIGHT } from "../find/findHighlight";
import { markdownView } from "../markdown/markdownView";
import { HeaderSlots, markNames } from "../viewerTestSupport";
import { SvgSurface } from "./SvgSurface";
import { svgView } from "./svgView";
import { stubScrollerLayout } from "./zoomTestSupport";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The rendering library does not run under jsdom. The stand-in draws the markup the viewer reads, in a shadow root: a
// `[data-code]` scroller holding a `[data-content]` column of one `[data-line]` per line, and says on its host which line
// it was asked to show.
vi.mock("../code/renderer", () => ({
  HighlightedFile: ({ text, line, onDrawn }: { text: string; line?: number; onDrawn?: () => void }) => {
    const host = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => {
      const root = host.current!.shadowRoot ?? host.current!.attachShadow({ mode: "open" });
      const code = document.createElement("code");
      code.setAttribute("data-code", "");
      code.appendChild(document.createElement("div")).setAttribute("data-gutter", "");
      const column = code.appendChild(document.createElement("div"));
      column.setAttribute("data-content", "");
      text.replace(/\n$/, "").split("\n").forEach((words, index) => {
        const row = column.appendChild(document.createElement("div"));
        row.setAttribute("data-line", String(index + 1));
        row.textContent = words === "" ? "\n" : words;
      });
      root.replaceChildren(code);
      onDrawn?.();
    }, [text, onDrawn]);
    return <div ref={host} data-renderer="" data-asked-line={line} />;
  },
  RenderedDiff: () => null,
  endRendererPool: () => {},
}));

window.matchMedia ??= ((query: string) =>
  ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList);

// jsdom paints no CSS highlights: the registry is a map of the ranges each highlight holds.
class TestHighlight extends Set<Range> {
  priority = 0;
  constructor(...ranges: Range[]) {
    super(ranges);
  }
}
const highlights = new Map<string, TestHighlight>();
(globalThis as { Highlight?: unknown }).Highlight = TestHighlight;
(globalThis as { CSS?: unknown }).CSS = { ...(globalThis as { CSS?: object }).CSS, highlights };
const marked = () => Array.from(highlights.get(LINE_MARK_HIGHLIGHT) ?? [], (range) => range.toString());

beforeEach(() => {
  document.documentElement.style.setProperty("--breakpoint-tablet", "768px");
  document.documentElement.style.setProperty("--breakpoint-phone", "390px");
  stubScrollerLayout();
  highlights.clear();
  svgView.set("image");
  markdownView.set("document");
  localStorage.clear();
});

const TEXT = ['<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4">', "  <rect width=\"4\" height=\"4\"/>", "  <circle r=\"1\"/>", "</svg>", ""].join("\n");
const IMAGE_URL = "data:image/svg+xml;charset=utf-8,x";

interface Props {
  resetKey?: string;
  name?: string;
  line?: number;
  marks?: readonly LineRange[];
}

/** Mounts `SvgSurface` beneath a header's slots, on the real clock the lazily loaded code view needs. */
async function mountSurface(props: Props = {}): Promise<HTMLElement & { show: (next: Props) => Promise<void> }> {
  const element = ({ resetKey = "a", name = "logo.svg", line, marks }: Props) => (
    <HeaderSlots>
      <SvgSurface resetKey={resetKey} name={name} url={IMAGE_URL} text={TEXT} theme="light" line={line} marks={marks} />
    </HeaderSlots>
  );
  const container = mountHost(element(props));
  await settleLazyImport();
  const show = async (next: Props) => {
    container.render(element(next));
    await settleLazyImport();
  };
  return Object.assign(container, { show });
}

const button = (root: ParentNode, name: string) => root.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!;
const toggle = (root: ParentNode) => root.querySelector<HTMLButtonElement>('button[aria-label="Show source"], button[aria-label="Show image"]');
const press = async (root: ParentNode, name: string) => {
  act(() => void button(root, name).click());
  await settleLazyImport();
};
const code = (root: ParentNode) => root.querySelector<HTMLElement>("[data-renderer]");
/** The whole text the code view drew, line by line, and the line it was asked to show. */
const drawn = (root: ParentNode) => code(root)?.shadowRoot?.querySelector("[data-content]")?.textContent;
const askedLine = (root: ParentNode) => code(root)?.getAttribute("data-asked-line");

it("opens an SVG as its zoomable image, with one toggle in the header's source view slot", async () => {
  const view = await mountSurface();
  expect(view.querySelector("img")?.getAttribute("alt")).toBe("logo.svg");
  expect(code(view)).toBeNull();
  expect(view.querySelector("[data-source-view-slot]")!.contains(button(view, "Show source"))).toBe(true);
  expect(button(view, "Show source").getAttribute("aria-pressed")).toBe("false");
  expect(view.querySelectorAll('button[aria-label="Show source"], button[aria-label="Show image"]')).toHaveLength(1);
});

it("switches to the source and back, and stores a choice of the source only", async () => {
  const view = await mountSurface();
  await press(view, "Show source");
  expect(drawn(view)).toBe(TEXT.replace(/\n$/, "").replaceAll("\n", ""));
  expect(view.querySelector("img")).toBeNull();
  expect(button(view, "Show image").getAttribute("aria-pressed")).toBe("true");
  expect(localStorage.getItem(PREFERENCE_KEYS.svgView)).toBe("source");
  expect(svgView.get()).toBe("source");

  await press(view, "Show image");
  expect(view.querySelector("img")).not.toBeNull();
  expect(code(view)).toBeNull();
  expect(button(view, "Show source").getAttribute("aria-pressed")).toBe("false");
  expect(localStorage.getItem(PREFERENCE_KEYS.svgView)).toBeNull();
});

it("opens the next SVG in the view chosen last, and keeps that choice apart from Markdown's", async () => {
  const first = await mountSurface();
  await press(first, "Show source");
  expect(markdownView.get()).toBe("document");
  expect(localStorage.getItem(PREFERENCE_KEYS.markdownView)).toBeNull();

  const second = await mountSurface({ resetKey: "b", name: "other.svg" });
  expect(code(second)).not.toBeNull();
  expect(button(second, "Show image").getAttribute("aria-pressed")).toBe("true");
});

it("does not open as source because Markdown's choice is source", async () => {
  markdownView.set("source");
  const view = await mountSurface();
  expect(view.querySelector("img")).not.toBeNull();
  expect(code(view)).toBeNull();
  expect(svgView.get()).toBe("image");
});

it("opens at a line in its source, whatever the remembered view, and stores nothing", async () => {
  const view = await mountSurface({ line: 2 });
  expect(code(view)).not.toBeNull();
  expect(askedLine(view)).toBe("2");
  expect(view.querySelector("img")).toBeNull();
  expect(button(view, "Show image").getAttribute("aria-pressed")).toBe("true");
  expect(localStorage.getItem(PREFERENCE_KEYS.svgView)).toBeNull();
});

it("shows the source at the new line when the same file in source is opened at another line", async () => {
  const view = await mountSurface({ line: 2, marks: [{ start: 3, end: 7 }] });
  const first = code(view);
  expect(marked()).toEqual(["rect"]);
  await view.show({ line: 3, marks: [{ start: 3, end: 9 }] });
  expect(code(view)).toBe(first);
  expect(askedLine(view)).toBe("3");
  expect(marked()).toEqual(["circle"]);
});

it("opens the source again at another line after the image was chosen at one line, and keeps the choice at the same line", async () => {
  const view = await mountSurface({ line: 2 });
  await press(view, "Show image");
  expect(view.querySelector("img")).not.toBeNull();
  expect(code(view)).toBeNull();
  expect(svgView.get()).toBe("image");

  await view.show({ line: 2 });
  expect(view.querySelector("img")).not.toBeNull();

  await view.show({ line: 3 });
  expect(code(view)).not.toBeNull();
  expect(askedLine(view)).toBe("3");
  expect(view.querySelector("img")).toBeNull();
});

it("returns to the remembered view when the file is opened again with no line", async () => {
  const view = await mountSurface({ line: 2 });
  expect(code(view)).not.toBeNull();
  await view.show({});
  expect(view.querySelector("img")).not.toBeNull();
  expect(code(view)).toBeNull();
});

it("falls back to its source when the image cannot be decoded, with the failure notice and no toggle", async () => {
  const view = await mountSurface();
  act(() => void view.querySelector("img")!.dispatchEvent(new Event("error")));
  await settleLazyImport();
  expect(view.querySelector("img")).toBeNull();
  expect(code(view)).not.toBeNull();
  expect(markNames(view)).toEqual([messageText("en", "viewer.image.asText")]);
  expect(toggle(view)).toBeNull();
  expect(svgView.get()).toBe("image");
});

it("falls back to its source at the line it was opened at, with the marks, when the image cannot be decoded", async () => {
  const view = await mountSurface({ line: 2, marks: [{ start: 3, end: 7 }] });
  await press(view, "Show image");
  expect(marked()).toEqual([]);
  act(() => void view.querySelector("img")!.dispatchEvent(new Event("error")));
  await settleLazyImport();
  expect(toggle(view)).toBeNull();
  expect(markNames(view)).toEqual([messageText("en", "viewer.image.asText")]);
  expect(askedLine(view)).toBe("2");
  expect(marked()).toEqual(["rect"]);
});
