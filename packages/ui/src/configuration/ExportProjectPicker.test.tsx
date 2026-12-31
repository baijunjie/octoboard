// @vitest-environment jsdom
import { format } from "../i18n/catalog";
import { act, useState } from "react";
import { expect, it } from "vitest";

import { partSelector } from "../primitives";
import { projectOf } from "../fixtures/builders";
import type { Project } from "../protocol";
import { NO_FILTER, type ProjectFilter } from "../sidebar/ProjectFilter";
import { fakeTimers, runOutTimers } from "../test/clock";
import { mountHost } from "../test/mountHost";
import { ExportProjectPicker } from "./ExportProjectPicker";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Held in the order the picker is given them.
const PROJECTS: Project[] = [
  projectOf("p-alpha", "c", "Alpha site", { tags: ["web"] }),
  projectOf("p-beta", "c", "Beta API", { tags: ["api", "web"] }),
  projectOf("p-gamma", "c", "Gamma tools", { tags: ["api"] }),
];

/** What the picker last reported, for a test that reads the dialog's side of the state. */
interface Held {
  excluded: Set<string>;
  filter: ProjectFilter;
}

function mount(projects: Project[] = PROJECTS, initial: { excluded?: string[]; filter?: ProjectFilter } = {}) {
  const held: Held = { excluded: new Set(initial.excluded), filter: initial.filter ?? NO_FILTER };
  function Dialog() {
    const [excluded, setExcluded] = useState(held.excluded);
    const [filter, setFilter] = useState(held.filter);
    held.excluded = excluded;
    held.filter = filter;
    return (
      <ExportProjectPicker
        projects={projects}
        excluded={excluded}
        onExcludedChange={setExcluded}
        filter={filter}
        onFilterChange={(update) => setFilter(update)}
      />
    );
  }
  mountHost(<Dialog />);
  return held;
}

/** The heading that holds the count and names the card: the bare fraction on screen and the sentence beside it for a
 * screen reader. */
const countLabel = () => Array.from(document.body.querySelectorAll<HTMLElement>("h3")).find((el) => /^\d+ of \d+ selected$/.test(el.querySelector(".sr-only")?.textContent ?? ""));
/** The card the count names. */
const card = () => document.body.querySelector<HTMLElement>(`section[aria-labelledby="${countLabel()?.id}"]`);
const button = (name: string) =>
  Array.from(document.body.querySelectorAll<HTMLButtonElement>("button")).find((b) => b.textContent === name || b.getAttribute("aria-label") === name);
/** The list the project rows stand in, null while there are none. */
const list = () => card()?.querySelector("input[type=checkbox]")?.closest("[data-list-motion]")?.parentElement ?? null;
const boxes = () => Array.from(card()?.querySelectorAll<HTMLInputElement>("input[type=checkbox]") ?? []);
const shown = () => boxes().map((box) => box.labels?.[0]?.textContent);
const checked = () => boxes().filter((box) => box.checked).map((box) => box.labels?.[0]?.textContent);
const box = (name: string) => boxes().find((b) => b.labels?.[0]?.textContent === name)!;
/** The count as a screen reader has it. */
const label = () => countLabel()?.querySelector(".sr-only")?.textContent;
/** The count as it shows. */
const fraction = () => countLabel()?.querySelector("[aria-hidden=true]")?.textContent;

/** Types `value` into the keyword field of the filter's popover, which is open already. */
async function setKeyword(value: string) {
  const input = document.querySelector<HTMLInputElement>('input[aria-label="Project name contains"]')!;
  expect(input).not.toBeNull();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  runOutTimers();
}

async function typeKeyword(value: string) {
  await act(async () => button("Filter projects")!.click());
  await setKeyword(value);
}

/** Closes the filter's popover with Escape, which keeps the filter, so its button becomes the one that clears it. */
async function closeFilter() {
  const input = document.querySelector<HTMLInputElement>('input[aria-label="Project name contains"]')!;
  await act(async () => void input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  runOutTimers();
}

async function pickTag(tag: string) {
  const row = Array.from(document.querySelectorAll<HTMLElement>('[aria-label="Tags"] [role=row], [aria-label="Tags"] [role=gridcell]')).find((el) => el.textContent === tag);
  expect(row, `tag ${tag}`).toBeDefined();
  await act(async () => row!.click());
  runOutTimers();
}

it("shows the projects at once, a checkbox for each in the order given and all checked, under a count of them", () => {
  mount();
  expect(label()).toBe("3 of 3 selected");
  expect(shown()).toEqual(["Alpha site", "Beta API", "Gamma tools"]);
  expect(checked()).toEqual(["Alpha site", "Beta API", "Gamma tools"]);
  // The count is the heading of the card the list is in, and there is nothing to unfold.
  expect(card()).not.toBeNull();
  expect(fraction()).toBe("3/3");
  expect(card()!.contains(list())).toBe(true);
  expect(document.body.querySelector(partSelector.disclosure)).toBeNull();
});

it("lays its header out as Select all, the count, the filter in force and the filter button, over the list", () => {
  mount(PROJECTS, { filter: { keyword: "Beta", tags: [] } });
  const before = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
  const count = countLabel()!;
  const summary = document.body.querySelector('[aria-label="Filter keyword"]')!;
  const bulk = button("Deselect all")!;
  const filterButton = button("Clear filter")!;
  expect(summary.textContent).toBe("Beta");
  expect([before(bulk, count), before(count, summary), before(summary, filterButton), before(filterButton, list()!)]).toEqual([true, true, true, true]);
  // The header is not inside the list it heads.
  expect(list()!.contains(count)).toBe(false);
});

it("leaves a project out when its box is unchecked and takes it back when checked again, the label following", async () => {
  const held = mount();
  await act(async () => box("Beta API").click());
  expect([...held.excluded]).toEqual(["p-beta"]);
  expect(checked()).toEqual(["Alpha site", "Gamma tools"]);
  expect(label()).toBe("2 of 3 selected");
  expect(fraction()).toBe("2/3");
  await act(async () => box("Beta API").click());
  expect(held.excluded.size).toBe(0);
  expect(label()).toBe("3 of 3 selected");
});

it("shows a project already left out unchecked", () => {
  mount(PROJECTS, { excluded: ["p-alpha"] });
  expect(label()).toBe("2 of 3 selected");
  expect(checked()).toEqual(["Beta API", "Gamma tools"]);
});

it("switches between Deselect all and Select all as the projects shown are all chosen or not", async () => {
  const held = mount();
  expect(button("Deselect all")).toBeDefined();
  expect(button("Select all")).toBeUndefined();
  await act(async () => button("Deselect all")!.click());
  expect(checked()).toEqual([]);
  expect(held.excluded.size).toBe(3);
  expect(label()).toBe("0 of 3 selected");
  expect(button("Deselect all")).toBeUndefined();
  await act(async () => button("Select all")!.click());
  expect(checked()).toEqual(["Alpha site", "Beta API", "Gamma tools"]);
  expect(held.excluded.size).toBe(0);
});

it("offers Select all while only some of the projects are chosen", async () => {
  mount(PROJECTS, { excluded: ["p-gamma"] });
  expect(button("Select all")).toBeDefined();
  expect(button("Deselect all")).toBeUndefined();
  await act(async () => button("Select all")!.click());
  expect(checked()).toEqual(["Alpha site", "Beta API", "Gamma tools"]);
});

it("narrows the list by a keyword in the name, in any letter case, and keeps the label's count over every project", async () => {
  fakeTimers();
  mount();
  await typeKeyword("BETA");
  expect(shown()).toEqual(["Beta API"]);
  expect(label()).toBe("3 of 3 selected");
});

it("narrows the list to the projects carrying every tag picked", async () => {
  fakeTimers();
  mount();
  await act(async () => button("Filter projects")!.click());
  runOutTimers();
  await pickTag("web");
  expect(shown()).toEqual(["Alpha site", "Beta API"]);
  await pickTag("api");
  expect(shown()).toEqual(["Beta API"]);
});

it("keeps the state of a project the filter hides, and Select all and Deselect all reach only the projects shown", async () => {
  fakeTimers();
  const held = mount(PROJECTS, { excluded: ["p-alpha"] });
  await typeKeyword("Beta");
  expect(shown()).toEqual(["Beta API"]);
  // The one shown is chosen: the hidden ones' state does not count against it.
  expect(button("Deselect all")).toBeDefined();
  await act(async () => button("Deselect all")!.click());
  expect(new Set(held.excluded)).toEqual(new Set(["p-alpha", "p-beta"]));
  expect(label()).toBe("1 of 3 selected");
  await act(async () => button("Select all")!.click());
  // Alpha stays left out and Gamma stays chosen, neither shown.
  expect([...held.excluded]).toEqual(["p-alpha"]);
  expect(label()).toBe("2 of 3 selected");
});

it("keeps a chosen project hidden by the filter chosen once the filter is cleared", async () => {
  fakeTimers();
  mount();
  await typeKeyword("Gamma");
  expect(shown()).toEqual(["Gamma tools"]);
  await closeFilter();
  await act(async () => button("Clear filter")!.click());
  runOutTimers();
  expect(shown()).toEqual(["Alpha site", "Beta API", "Gamma tools"]);
  expect(checked()).toEqual(["Alpha site", "Beta API", "Gamma tools"]);
});

it("says no project matches, with no list and no Select all, while the filter matches nothing", async () => {
  fakeTimers();
  mount();
  await typeKeyword("zzz");
  expect(document.body.textContent).toContain(format("en", "sidebar.filter.noMatch"));
  expect(list()).toBeNull();
  expect(button("Select all")).toBeUndefined();
  expect(button("Deselect all")).toBeUndefined();
  expect(label()).toBe("3 of 3 selected");
});

it("announces that no project matches through a live region, once, and clears it when projects match again", async () => {
  fakeTimers();
  mount();
  const status = () => document.body.querySelector('[role="status"]')!;
  expect(status().textContent).toBe("");
  await typeKeyword("zzz");
  expect(status().textContent).toBe(format("en", "sidebar.filter.noMatch"));
  // Said by the live region alone: the panel on show is hidden from assistive technology, so it is not read twice.
  const panel = Array.from(document.body.querySelectorAll("span")).find((el) => el.textContent === "No matching projects" && !el.closest('[role="status"]'));
  expect(panel).toBeDefined();
  expect(panel!.closest('[aria-hidden="true"]')).not.toBeNull();
  expect(status().closest('[aria-hidden="true"]')).toBeNull();
  await setKeyword("Beta");
  expect(status().textContent).toBe("");
});

it("keeps each project's name on one line, clipped rather than wrapped, and reading in its own direction", () => {
  const long = projectOf("p-long", "c", "A project name far too long to fit the width of the card it is listed in, whatever that is");
  mount([long, ...PROJECTS]);
  for (const input of boxes()) {
    const name = input.labels?.[0]?.querySelector<HTMLElement>(".overflow-hidden.whitespace-nowrap");
    expect(name, input.labels?.[0]?.textContent ?? "").not.toBeNull();
    expect(name!.getAttribute("dir")).toBe("auto");
  }
  expect(shown()[0]).toBe(long.name);
});

it("marks each row with its project, for the list's motion", async () => {
  mount();
  const rows = Array.from(list()!.querySelectorAll<HTMLElement>("[data-list-motion]"));
  expect(rows.map((row) => row.dataset.listMotion)).toEqual(["p-alpha", "p-beta", "p-gamma"]);
  expect(rows.map((row) => row.querySelector("input")?.labels?.[0]?.textContent)).toEqual(["Alpha site", "Beta API", "Gamma tools"]);
});
