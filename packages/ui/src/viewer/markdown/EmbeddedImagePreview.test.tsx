// @vitest-environment jsdom
import { messageText } from "../../i18n/catalog";
import { act } from "react";
import { expect, it } from "vitest";

import { BROWSER_HOST } from "../../test/hosts";
import { mountHost } from "../../test/mountHost";
import { load, stubScrollerLayout } from "../image/zoomTestSupport";
import { EmbeddedImagePreview } from "./EmbeddedImagePreview";
import { dialogTitle, imageDialog, pressKey, setBreakpoints } from "./imageSequenceTestSupport";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function openPreview(url: string, next?: string): void {
  setBreakpoints();
  const images = next ? [{ url, alt: "First" }, { url: next, alt: "Second" }] : undefined;
  const host = mountHost(<EmbeddedImagePreview url={url} images={images}><img src={url} alt="" /></EmbeddedImagePreview>);
  act(() => host.querySelector("button")!.click());
}

const details = () => imageDialog()!.querySelector("[data-viewer-description]")!.textContent;
const picture = () => imageDialog()!.querySelector("img")!;

it("shows the original dimensions even when fitted smaller and clears them on the next image until it loads", () => {
  stubScrollerLayout();
  openPreview("data:image/png;base64,AAE=", "data:image/jpeg;base64,AAEC");
  expect(dialogTitle()).toBe("First");
  expect(details()).toContain("PNG");
  expect(details()).toContain("2 bytes");
  load(picture(), 3200, 1800);
  expect(details()).toContain("3200 × 1800");
  pressKey("ArrowRight");
  expect(dialogTitle()).toBe("Second");
  expect(details()).toContain("JPEG");
  expect(details()).toContain("3 bytes");
  expect(details()).not.toContain("3200 × 1800");
  load(picture(), 32, 64);
  expect(details()).toContain("32 × 64");
});

it.each([
  ["data:image/gif;base64,AA%3D%3D", "GIF", "1 byte"],
  ["data:image/webp;base64,AA%0AE", "WEBP", "2 bytes"],
  ["data:image/svg+xml;charset=utf-8,%3Csvg%3E花%3C/svg%3E#icon", "SVG", "14 bytes"],
])("counts decoded bytes for %s", (url, format, size) => {
  openPreview(url);
  expect(details()).toContain(format);
  expect(details()).toContain(size);
});

it("keeps the format and the decode failure visible without inventing a size for malformed base64", () => {
  openPreview("data:image/png;base64,!?");
  act(() => void picture().dispatchEvent(new Event("error")));
  expect(imageDialog()!.textContent).toContain(messageText("en", "viewer.image.failed"));
  expect(details()).toContain("PNG");
  expect(details()).not.toContain("byte");
  expect(details()).not.toContain("×");
});


it("clears the previous image's copy feedback when stepping to another attachment", async () => {
  setBreakpoints();
  const images = ["one", "two"].map((name) => ({
    url: "data:image/png;base64,AAE=",
    alt: name,
    source: { path: `/shots/${name}.png`, launchable: false },
  }));
  const host = mountHost(
    <EmbeddedImagePreview url={images[0].url} images={images}><img src={images[0].url} alt="" /></EmbeddedImagePreview>,
    { platform: { kind: "browser", host: BROWSER_HOST, clipboard: { writeText: async () => {} } } },
  );
  act(() => host.querySelector("button")!.click());
  const copy = () => imageDialog()!.querySelector<HTMLButtonElement>('button[aria-label="Copy path"]');
  await act(async () => copy()!.click());
  expect(imageDialog()!.querySelector('button[aria-label="Path copied"]')).not.toBeNull();
  pressKey("ArrowRight");
  expect(details()).toContain("/shots/two.png");
  expect(copy()).not.toBeNull();
});
