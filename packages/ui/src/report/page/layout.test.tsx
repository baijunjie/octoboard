// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";

import type { PageContent } from "../../protocol";
import { click } from "../../test/dom";
import { renderPage } from "./pageTestSupport";

vi.mock("../../preferences/theme", () => ({ useOctoboardTheme: () => ({ resolved: "light" }) }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Block = PageContent["body"][number];

const field = (host: ParentNode, label: string) => [...host.querySelectorAll<HTMLInputElement>("input")].find((el) => el.labels?.[0]?.textContent === label);
const tab = (host: ParentNode, label: string) => [...host.querySelectorAll<HTMLElement>('[role="tab"]')].find((el) => el.textContent === label)!;

describe("columns", () => {
  it.each([
    [2, "@md:grid-cols-2", "@max-md:not-first:mt-4"],
    [3, "@xl:grid-cols-3", "@max-xl:not-first:mt-4"],
    [4, "@3xl:grid-cols-4", "@max-3xl:not-first:mt-4"],
  ])("gives a headed section among %i columns more space above it only while they stand one under another", async (count, sideBySide, stacked) => {
    const headed: Block = { type: "section", heading: "Headed", children: [] };
    const untitled: Block = { type: "section", children: [] };
    const { host } = await renderPage({ body: [{ type: "columns", children: [headed, untitled, headed, untitled].slice(0, count) }] });
    const grid = host.querySelector(".grid")!;
    expect(grid.classList.contains(sideBySide)).toBe(true);
    // `not-first` leaves the first shown column alone.
    expect([...grid.children].map((column) => [...column.classList].filter((name) => name.includes("mt-"))))
      .toEqual([[stacked], [], [stacked], []].slice(0, count));
  });

  it("draws what each column holds, in order", async () => {
    const { host } = await renderPage({
      body: [
        {
          type: "columns", children: [
            { type: "text", name: "first", label: "First", default: "Ada" },
            { type: "text", name: "second", label: "Second", required: true },
          ],
        },
      ],
    });
    expect([...host.querySelectorAll("input")].map((el) => el.labels?.[0]?.textContent)).toEqual(["First", "Second"]);
    expect(field(host, "First")!.value).toBe("Ada");
  });

  it("hides what is in the columns while the columns' own visible_when is unmet", async () => {
    const page: PageContent = {
      body: [
        { type: "toggle", name: "more", label: "More" },
        { type: "columns", visible_when: { field: "more", equals: true }, children: [{ type: "text", name: "extra", label: "Extra", default: "x" }, { type: "text", name: "other", label: "Other" }] },
      ],
    };
    const { host, rerender } = await renderPage(page);
    expect(field(host, "Extra")).toBeUndefined();
    await rerender({ submission: { more: true, extra: "y" } });
    expect(field(host, "Extra")!.value).toBe("y");
  });
});

describe("columns that come and go", () => {
  const CONTROLLED: PageContent = {
    body: [
      {
        type: "columns", children: [
          { type: "text", name: "a", label: "A", visible_when: { field: "show", equals: true } },
          { type: "toggle", name: "show", label: "Show A" },
          { type: "text", name: "c", label: "C" },
        ],
      },
    ],
  };

  it("keeps the control of another column when a column before it appears and goes", async () => {
    const { host, rerender } = await renderPage(CONTROLLED);
    const toggle = host.querySelector<HTMLElement>('input[role="switch"]')!;
    const last = field(host, "C")!;
    await rerender({ submission: { show: true, c: "kept" } });
    expect(field(host, "A")).toBeDefined();
    // The columns after the one that appeared are the same elements, not new ones put where they were.
    expect(host.querySelector('input[role="switch"]')).toBe(toggle);
    expect(field(host, "C")).toBe(last);
    await rerender({ submission: { show: false, c: "kept" } });
    expect(field(host, "A")).toBeUndefined();
    expect(host.querySelector('input[role="switch"]')).toBe(toggle);
    expect(field(host, "C")).toBe(last);
    expect(last.value).toBe("kept");
  });
});

describe("tabs", () => {
  const TABS: PageContent = {
    body: [{
      type: "tabs", tabs: [
        { label: "One", children: [{ type: "text", name: "a", label: "Alpha", default: "from one" }] },
        { label: "Two", children: [{ type: "text", name: "b", label: "Beta", default: "from two" }] },
      ],
    }],
  };

  it("shows the first tab at the start and the children of a tab once it is selected", async () => {
    const { host } = await renderPage(TABS);
    expect([...host.querySelectorAll('[role="tab"]')].map((el) => el.textContent)).toEqual(["One", "Two"]);
    expect(tab(host, "One").getAttribute("aria-selected")).toBe("true");
    expect(field(host, "Alpha")).toBeDefined();
    expect(field(host, "Beta")).toBeUndefined();
    await click(tab(host, "Two"));
    expect(tab(host, "Two").getAttribute("aria-selected")).toBe("true");
    expect(field(host, "Beta")!.value).toBe("from two");
    expect(field(host, "Alpha")).toBeUndefined();
  });

  it("hides the whole tab set while the tabs' own visible_when is unmet", async () => {
    const { host, rerender } = await renderPage({
      body: [
        { type: "toggle", name: "show", label: "Show" },
        { type: "tabs", visible_when: { field: "show", equals: true }, tabs: [{ label: "One", children: [{ type: "text", name: "a", label: "Alpha", default: "x" }] }] },
      ],
    });
    expect(host.querySelector('[role="tab"]')).toBeNull();
    await rerender({ submission: { show: true, a: "x" } });
    expect(host.querySelector('[role="tab"]')).not.toBeNull();
  });
});

describe("divider", () => {
  it("is a separator, with no name when it has no label", async () => {
    const { host } = await renderPage({ body: [{ type: "markdown", text: "above" }, { type: "divider" }, { type: "markdown", text: "below" }] });
    const separators = host.querySelectorAll('hr, [role="separator"]');
    expect(separators).toHaveLength(1);
    expect(separators[0]!.tagName).toBe("HR");
    expect(separators[0]!.hasAttribute("aria-label")).toBe(false);
  });

  it("shows its label on the rule and names the separator by it", async () => {
    const { host } = await renderPage({ body: [{ type: "divider", label: "Details" }] });
    const separator = host.querySelector<HTMLElement>('[role="separator"]')!;
    expect(separator.getAttribute("aria-label")).toBe("Details");
    expect(separator.textContent).toBe("Details");
  });

  it("is hidden while its visible_when is unmet", async () => {
    const { host, rerender } = await renderPage({
      body: [
        { type: "toggle", name: "more", label: "More" },
        { type: "divider", label: "Extra", visible_when: { field: "more", equals: true } },
      ],
    });
    expect(host.querySelector('[role="separator"]')).toBeNull();
    await rerender({ submission: { more: true } });
    expect(host.querySelector('[role="separator"]')).not.toBeNull();
  });
});
