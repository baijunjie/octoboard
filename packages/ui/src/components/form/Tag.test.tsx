// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";

import { TagGroup, TagList, partSelector } from "../../primitives";
import { mountHost } from "../../test/mountHost";
import { Tag } from "./Tag";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("lets a read-only tooltip tag wrap an unbroken label without adding collection semantics", () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const text = "分類".repeat(100);
  try {
    act(() => root.render(<Tag isReadOnly wrap tag={text} />));
    const tag = host.querySelector<HTMLElement>(partSelector.tag)!;
    expect(tag.textContent).toBe(text);
    expect(tag.classList.contains("whitespace-normal")).toBe(true);
    expect(tag.classList.contains("[overflow-wrap:anywhere]")).toBe(true);
    expect(tag.classList.contains("max-w-full")).toBe(true);
    expect(tag.classList.contains("whitespace-nowrap")).toBe(false);
    expect(tag.getAttribute("role")).toBeNull();
    expect(tag.tabIndex).toBe(-1);
    expect(tag.querySelector("button")).toBeNull();
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it("keeps the removable tag's own round accent fill on its remove button, and not the default one", () => {
  const container = mountHost(
    <TagGroup label="Tags">
      <TagList>
        <Tag tag="alpha" />
      </TagList>
    </TagGroup>,
  );
  const button = container.querySelector("button")!;
  expect(button.getAttribute("aria-label")).toBe("Remove tag");
  expect(button.className).toContain("rounded-full");
  expect(button.className).toContain("hover:bg-(--tint-accent-fg)/20");
  expect(button.className).toContain("active:bg-(--tint-accent-fg)/30");
  expect(button.className).not.toContain("hover:bg-foreground/20");
  expect(button.className).not.toContain("active:bg-foreground/30");
});
