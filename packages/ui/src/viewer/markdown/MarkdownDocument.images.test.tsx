// @vitest-environment jsdom
import { act } from "react";
import { expect, it } from "vitest";

import type { ImageOrigin } from "../../protocol";
import { mountHost } from "../../test/mountHost";
import { expectStepsThrough, imageDialog, pager, pressKey, setBreakpoints } from "./imageSequenceTestSupport";
import { MarkdownDocument } from "./MarkdownDocument";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** A page's text, drawn as a report does: untrusted, inside the host the image dialog needs. */
async function renderPage(text: string, imageSources?: Record<string, ImageOrigin>): Promise<HTMLElement> {
  setBreakpoints();
  const host = mountHost(<MarkdownDocument text={text} imageSources={imageSources} path="" theme="light" renderCode={() => null} embedded untrusted />);
  await act(async () => {});
  return host;
}

const PIXEL = (id: string) => `data:image/png;base64,${id}`;

it("steps a page's image dialog through its embedded images in document order, with the buttons and the arrow keys", async () => {
  const container = await renderPage(
    `![One](${PIXEL("AAAA")})\n\n- ![](${PIXEL("BBBB")})\n\n![Three](${PIXEL("CCCC")})\n\n![Remote](https://example.com/x.png)`,
  );
  const thumbnails = [...container.querySelectorAll<HTMLButtonElement>("button[aria-label]")];
  expect(thumbnails).toHaveLength(3);
  act(() => thumbnails[0].click());
  expectStepsThrough([PIXEL("AAAA"), PIXEL("BBBB"), PIXEL("CCCC")], ["One", "Image", "Three"]);
});

it("opens the dialog at the image pressed, and gives a page's single image no pager", async () => {
  const many = await renderPage(`![A](${PIXEL("AAAA")})\n\n![B](${PIXEL("BBBB")})`);
  act(() => many.querySelectorAll<HTMLButtonElement>("button[aria-label]")[1].click());
  expect(imageDialog()!.querySelector("h2")?.textContent).toBe("B");
  expect(pager("Next image")!.disabled).toBe(true);
  expect(pager("Previous image")!.disabled).toBe(false);
  act(() => imageDialog()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  const single = await renderPage(`![A](${PIXEL("AAAA")})`);
  act(() => single.querySelector<HTMLButtonElement>("button[aria-label]")!.click());
  expect(imageDialog()).not.toBeNull();
  expect(pager("Next image")).toBeNull();
});

it("steps through the images of a page that are links too, whose preview button sits beside the link", async () => {
  const container = await renderPage(`[![One](${PIXEL("AAAA")})](https://example.com/one)\n\n![Two](${PIXEL("BBBB")})`);
  const previews = [...container.querySelectorAll<HTMLButtonElement>("button")].filter((button) => button.getAttribute("aria-label") !== null);
  expect(previews).toHaveLength(2);
  act(() => previews[0].click());
  expectStepsThrough([PIXEL("AAAA"), PIXEL("BBBB")], ["One", "Two"]);
});

it("binds equal report snapshots by reference label and gives an inline copy no original file", async () => {
  const url = PIXEL("AAAA");
  const container = await renderPage(
    `[one]: ${url}\n[two]: ${url}\n\n![A][TWO] ![B][one] ![C](${url})`,
    { one: { path: "/shots/one.png", launchable: false }, two: { path: "/shots/two.png", launchable: false } },
  );
  act(() => container.querySelector<HTMLButtonElement>('button[aria-label="A"]')!.click());
  const details = () => imageDialog()!.querySelector<HTMLElement>("[data-viewer-description]")!;
  expect(details().textContent).toContain("/shots/two.png");
  expect(details().querySelector('button[aria-label="Copy path"]')).not.toBeNull();
  expect(details().querySelector('button[aria-label="Open in file manager"]')).toBeNull();
  expect(details().querySelector('button[aria-label="Open in default application"]')).toBeNull();
  pressKey("ArrowRight");
  expect(details().textContent).toContain("/shots/one.png");
  pressKey("ArrowRight");
  expect(details().textContent).toContain("PNG");
  expect(details().textContent).not.toContain("/shots/");
  expect(details().querySelector("button")).toBeNull();
});
