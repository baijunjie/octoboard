// @vitest-environment jsdom
import { messageText } from "../i18n/catalog";
import { act } from "react";
import { beforeEach, expect, it, vi } from "vitest";

import { partSelector } from "../primitives";
import { FIRST_WRITE_DELAY_MS } from "../components/announce/StatusAnnouncer";
import { activate } from "../components/hint/tooltipTestSupport";
import { text as fileText } from "../fixtures/builders";
import { fakeTimers } from "../test/clock";
import { settleLazyImport } from "../test/lazyImport";
import { mountHost } from "../test/mountHost";
import { BodyView } from "./BodyView";
import { bodyFromFileContent, type ViewerBody } from "./content";
import { svgView } from "./image/svgView";
import { load, stubScrollerLayout } from "./image/zoomTestSupport";
import { HeaderSlots, markNames } from "./viewerTestSupport";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The rendering library does not run under jsdom; a stand-in shows the text it is handed.
vi.mock("./code/renderer", () => ({
  HighlightedFile: ({ text, onDrawn }: { text: string; onDrawn?: () => void }) => {
    onDrawn?.();
    return <pre data-renderer="">{text}</pre>;
  },
  RenderedDiff: () => <div data-renderer="" />,
  endRendererPool: () => {},
}));

beforeEach(() => {
  stubScrollerLayout();
  svgView.set("image");
  localStorage.clear();
});

const png = (id: string): ViewerBody => ({ kind: "image", mediaType: "image/png", url: `data:image/png;base64,${id}`, size: 4 });

function mount(resetKey: string, body: ViewerBody): HTMLElement & { render: (resetKey: string, body: ViewerBody) => void } {
  fakeTimers();
  const element = (key: string, content: ViewerBody) => (
    <div role="dialog">
      <BodyView resetKey={key} name="photo.png" body={content} theme="light" />
    </div>
  );
  const container = mountHost(element(resetKey, body));
  act(() => void vi.advanceTimersByTime(FIRST_WRITE_DELAY_MS));
  const renderInto = container.render;
  return Object.assign(container, { render: (key: string, content: ViewerBody) => renderInto(element(key, content)) }) as HTMLElement & { render: (resetKey: string, body: ViewerBody) => void };
}

const readout = (root: ParentNode) => root.querySelector('[role=group] span[aria-hidden="true"]')?.textContent;
const button = (root: ParentNode, name: string) => root.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!;

it("shows an image as a zoomable image: fitted once it has loaded", () => {
  const view = mount("a", png("a"));
  expect(readout(view)).toBeUndefined();
  load(view.querySelector("img")!, 2000, 1000);
  expect(readout(view)).toBe("50%");
  expect(view.querySelector("img")!.getAttribute("alt")).toBe("photo.png");
});

it("opens another image fitted, whatever the previous one was zoomed to", () => {
  const view = mount("a", png("a"));
  load(view.querySelector("img")!, 2000, 1000);
  activate(button(view, "Actual size"));
  expect(readout(view)).toBe("100%");

  view.render("b", png("b"));
  // A new image: not decoded yet, so no bar; then it opens fitted.
  expect(readout(view)).toBeUndefined();
  load(view.querySelector("img")!, 2000, 1000);
  expect(readout(view)).toBe("50%");
});

it("falls back to the empty-state failure when a raster image cannot be decoded, and does not carry it over to the next image", () => {
  const view = mount("a", png("a"));
  act(() => void view.querySelector("img")!.dispatchEvent(new Event("error")));
  expect(view.querySelector("img")).toBeNull();
  expect(view.querySelector(partSelector.emptyState)?.textContent).toContain(messageText("en", "viewer.image.failed"));
  expect(view.querySelector("[role=group]")).toBeNull();

  view.render("b", png("b"));
  expect(view.querySelector(partSelector.emptyState)).toBeNull();
  expect(view.querySelector("img")).not.toBeNull();
});

// An SVG shown as a whole file is routed to its image-or-source surface (`SvgSurface`, whose own cases are in its test);
// where no choice is offered it is a plain image.
const SVG_TEXT = '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><rect width="4" height="4"/></svg>';
const svgBody = (): ViewerBody => bodyFromFileContent("art/logo.svg", fileText(SVG_TEXT));

interface SvgProps {
  body?: ViewerBody;
  name?: string;
  resetKey?: string;
  asDocument?: boolean;
  line?: number;
}

/** Mounts `BodyView` beneath a header's slots, on the real clock the lazily loaded code view needs. */
async function mountBody(props: SvgProps = {}): Promise<HTMLElement & { show: (next: SvgProps) => Promise<void> }> {
  const element = ({ body = svgBody(), name = "logo.svg", resetKey = "a", asDocument = true, line }: SvgProps) => (
    <HeaderSlots>
      <BodyView resetKey={resetKey} name={name} body={body} theme="light" asDocument={asDocument} line={line} />
    </HeaderSlots>
  );
  const container = mountHost(element(props));
  await settleLazyImport();
  const show = async (next: SvgProps) => {
    container.render(element(next));
    await settleLazyImport();
  };
  return Object.assign(container, { show });
}

const toggle = (root: ParentNode) => root.querySelector<HTMLButtonElement>('button[aria-label="Show source"], button[aria-label="Show image"]');

it("offers a whole SVG file its image with the choice of its source, in the header's source view slot", async () => {
  const view = await mountBody();
  expect(view.querySelector("img")?.getAttribute("alt")).toBe("logo.svg");
  expect(view.querySelector("[data-source-view-slot]")!.contains(button(view, "Show source"))).toBe(true);
});

it("shows an SVG as its image alone, with no choice, where it is not a whole file shown for itself, whatever the remembered view or line", async () => {
  svgView.set("source");
  const view = await mountBody({ asDocument: false, line: 2 });
  expect(view.querySelector("img")?.getAttribute("alt")).toBe("logo.svg");
  expect(view.querySelector("[data-renderer]")).toBeNull();
  expect(toggle(view)).toBeNull();
});

it("shows an image that is not an SVG with no choice, whatever the remembered view", async () => {
  svgView.set("source");
  const view = await mountBody({ body: png("a"), name: "photo.png" });
  expect(view.querySelector("img")?.getAttribute("alt")).toBe("photo.png");
  expect(toggle(view)).toBeNull();
});

it("falls back to the text of an SVG with no choice that cannot be decoded, with the failure notice, and not over to the next image", async () => {
  const view = await mountBody({ asDocument: false });
  act(() => void view.querySelector("img")!.dispatchEvent(new Event("error")));
  await settleLazyImport();
  expect(view.querySelector("img")).toBeNull();
  expect(view.querySelector("[data-renderer]")?.textContent).toBe(SVG_TEXT);
  expect(markNames(view)).toEqual([messageText("en", "viewer.image.asText")]);
  expect(toggle(view)).toBeNull();

  await view.show({ asDocument: false, resetKey: "b" });
  expect(view.querySelector("img")).not.toBeNull();
  expect(markNames(view)).toEqual([]);
});

it("does not carry an SVG's failure over to the next file", async () => {
  const view = await mountBody();
  act(() => void view.querySelector("img")!.dispatchEvent(new Event("error")));
  await settleLazyImport();
  expect(toggle(view)).toBeNull();
  await view.show({ resetKey: "b", name: "other.svg" });
  expect(view.querySelector("img")).not.toBeNull();
  expect(button(view, "Show source")).not.toBeNull();
});

it("keeps the source of an SVG on screen when the same file is opened at another line", async () => {
  const view = await mountBody({ line: 1 });
  const drawn = view.querySelector("[data-renderer]");
  expect(drawn).not.toBeNull();
  await view.show({ line: 2 });
  expect(view.querySelector("[data-renderer]")).toBe(drawn);
});
