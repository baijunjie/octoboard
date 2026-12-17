// @vitest-environment jsdom
import { expect, it } from "vitest";

import { mountHost } from "../test/mountHost";
import { QuestionImages } from "./QuestionImages";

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
