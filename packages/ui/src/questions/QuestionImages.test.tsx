// @vitest-environment jsdom
import { messageText } from "../i18n/catalog";
import { act } from "react";
import { expect, it, vi } from "vitest";

import type { RequestHandler } from "../requests";
import { fakeTimers, runOutTimers } from "../test/clock";
import { BROWSER_HOST } from "../test/hosts";
import { defaultDaemonReply, testDaemon } from "../test/testDaemon";
import { mountHost } from "../test/mountHost";
import { expectStepsThrough, imageDialog, pager, pressKey, setBreakpoints, shownImage } from "../viewer/markdown/imageSequenceTestSupport";
import { QuestionImages } from "./QuestionImages";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const EMBEDDED = { url: "data:image/png;base64,AAAA", description: "The current layout" };

it("sits an embedded image on a dark gray tile of one size, the same in both themes", () => {
  const host = mountHost(<QuestionImages images={[EMBEDDED, { ...EMBEDDED, description: "Another" }]} />);
  const tiles = [...host.querySelectorAll<HTMLElement>("button img")].map((image) => image.parentElement!);
  expect(tiles).toHaveLength(2);
  for (const tile of tiles) {
    const classes = tile.className.split(/\s+/);
    expect(classes).toContain("bg-neutral-800");
    // No other ground, and none for the dark theme, so the tile reads the same in both.
    expect(classes.filter((name) => /(^|:)bg-/.test(name))).toEqual(["bg-neutral-800"]);
    expect(classes).toContain("aspect-4/3");
  }
});

it("draws nothing for no images, and the description alone for an address that is not embedded", () => {
  const empty = mountHost(<QuestionImages images={[]} />);
  expect(empty.querySelector("ul")).toBeNull();
  const remote = mountHost(<QuestionImages images={[{ url: "https://example.com/a.png", description: "A remote picture" }]} />);
  expect(remote.textContent).toContain("A remote picture");
  expect(remote.querySelector("img")).toBeNull();
  expect(remote.querySelector("button")).toBeNull();
});

const IMAGES = [
  { url: "data:image/png;base64,AAAA", description: "First" },
  { url: "https://example.com/skipped.png", description: "Remote" },
  { url: "data:image/png;base64,BBBB", description: "Second" },
  { url: "data:image/png;base64,CCCC", description: "Third" },
];

it("steps the image dialog through the embedded images only, from the one opened, with the buttons and the arrow keys", () => {
  setBreakpoints();
  const host = mountHost(<QuestionImages images={IMAGES} />);
  act(() => host.querySelector<HTMLButtonElement>('button[aria-label="First"]')!.click());
  expectStepsThrough(
    ["data:image/png;base64,AAAA", "data:image/png;base64,BBBB", "data:image/png;base64,CCCC"],
    ["First", "Second", "Third"],
  );
});

it("opens the dialog at the image pressed, with both directions open in the middle", () => {
  setBreakpoints();
  const host = mountHost(<QuestionImages images={IMAGES} />);
  act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Second"]')!.click());
  expect(shownImage()).toBe("data:image/png;base64,BBBB");
  expect(pager("Previous image")!.disabled).toBe(false);
  expect(pager("Next image")!.disabled).toBe(false);
});

it("draws no pager in the dialog of a question with one embedded image", () => {
  setBreakpoints();
  const host = mountHost(<QuestionImages images={[IMAGES[0], IMAGES[1]]} />);
  act(() => host.querySelector<HTMLButtonElement>('button[aria-label="First"]')!.click());
  expect(imageDialog()).not.toBeNull();
  expect(pager("Previous image")).toBeNull();
  expect(pager("Next image")).toBeNull();
});

it("keeps focus in the dialog when stepping with the focused button reaches an end", () => {
  setBreakpoints();
  const host = mountHost(<QuestionImages images={[IMAGES[0], IMAGES[2]]} />);
  act(() => host.querySelector<HTMLButtonElement>('button[aria-label="First"]')!.click());
  act(() => pager("Next image")!.focus());
  act(() => pager("Next image")!.click());
  expect(pager("Next image")!.disabled).toBe(true);
  expect(imageDialog()!.contains(document.activeElement)).toBe(true);
  // Focus went to the button that still leads somewhere, so the keys and Escape keep working.
  expect(document.activeElement).toBe(pager("Previous image"));
  pressKey("ArrowLeft");
  expect(shownImage()).toBe("data:image/png;base64,AAAA");
});

it("targets the current question image's original file and drops its controls for a historical snapshot", async () => {
  setBreakpoints();
  const request = vi.fn<RequestHandler>(async (body) => defaultDaemonReply(body));
  const writeText = vi.fn(async () => {});
  const first = { path: "/home/me/first.png", project: "repo", launchable: true };
  const second = { path: "/home/me/second.png", project: "repo", launchable: false };
  const host = mountHost(
    <QuestionImages images={[
      { ...EMBEDDED, description: "First", source: first },
      { ...EMBEDDED, description: "Second", source: second },
      EMBEDDED,
    ]} />,
    {
      daemon: testDaemon({ isLocal: true, request, state: { homeDir: "/home/me" } }),
      platform: { kind: "tauri", host: BROWSER_HOST, clipboard: { writeText } },
    },
  );
  act(() => host.querySelector<HTMLButtonElement>('button[aria-label="First"]')!.click());
  const details = () => imageDialog()!.querySelector<HTMLElement>("[data-viewer-description]")!;
  const button = (name: string) => details().querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`);
  expect(details().textContent).toContain("~/first.png");
  expect(button(messageText("en", "viewer.openInFileManager"))).not.toBeNull();
  expect(button(messageText("en", "viewer.openInDefaultApplication"))).toBeNull();
  pressKey("ArrowRight");
  expect(details().textContent).toContain("~/second.png");
  await act(async () => button("Copy path")!.click());
  expect(writeText).toHaveBeenCalledWith("~/second.png");
  act(() => button("Open in file manager")!.click());
  act(() => button("Open in default application")!.click());
  expect(request.mock.calls).toEqual([
    [{ type: "reveal_path_link", project: "repo", path: second.path }],
    [{ type: "open_path_link", project: "repo", path: second.path }],
  ]);
  pressKey("ArrowRight");
  expect(details().textContent).toContain("PNG");
  expect(details().textContent).not.toContain("~/second.png");
  expect(details().querySelector("button")).toBeNull();
});

it("keeps keyboard focus in the dialog when an arrow key removes the focused Copy path button", () => {
  fakeTimers();
  setBreakpoints();
  const first = { ...EMBEDDED, description: "First", source: { path: "/shots/first.png", launchable: false } };
  const host = mountHost(<QuestionImages images={[first, EMBEDDED]} />);
  act(() => host.querySelector<HTMLButtonElement>('button[aria-label="First"]')!.click());
  const copy = imageDialog()!.querySelector<HTMLButtonElement>('button[aria-label="Copy path"]')!;
  act(() => copy.focus());
  expect(document.activeElement).toBe(copy);
  act(() => { copy.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true })); });
  expect(imageDialog()!.querySelector("h2")?.textContent).toBe(EMBEDDED.description);
  expect(imageDialog()!.contains(document.activeElement)).toBe(true);
  runOutTimers();
  expect(imageDialog()!.contains(document.activeElement)).toBe(true);
});
