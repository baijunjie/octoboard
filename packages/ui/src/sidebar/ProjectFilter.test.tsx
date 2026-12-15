// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";

import { partSelector } from "../primitives";
import { projectOf } from "../fixtures/builders";
import { applyProjectFilter, NO_FILTER, ProjectFilterButton, ProjectFilterSummary } from "./ProjectFilter";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("clears keyword and tags through the active heading button without opening a popover", () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  function Filter() {
    const [filter, setFilter] = useState({ keyword: "site", tags: ["frontend"] });
    return <ProjectFilterButton filter={filter} vocabulary={["frontend"]} onChange={setFilter} />;
  }
  try {
    act(() => root.render(<Filter />));
    const clear = host.querySelector<HTMLButtonElement>("button")!;
    expect(clear.getAttribute("aria-label")).toBe("Clear filter");
    expect(clear.getAttribute("aria-haspopup")).toBe("false");
    clear.focus();
    act(() => clear.click());
    expect(host.querySelector("button")?.getAttribute("aria-label")).toBe("Filter projects");
    expect(host.querySelector("button")).toBe(clear);
    expect(document.activeElement).toBe(clear);
    expect(document.querySelector("[role=dialog]")).toBeNull();
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});


it("shows the keyword and categories as static tags without individual clipping or controls", () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    act(() => root.render(<ProjectFilterSummary filter={{ keyword: "site", tags: ["frontend", "مراجعة"] }} />));
    const keyword = host.querySelector('[aria-label="Filter keyword"]')!;
    const categories = host.querySelector('[aria-label="Selected tags"]')!;
    const tags = [...host.querySelectorAll<HTMLElement>(partSelector.tag)];
    expect(tags.map((tag) => tag.textContent)).toEqual(["site", "frontend", "مراجعة"]);
    expect(keyword.contains(tags[0])).toBe(true);
    expect(categories.contains(tags[1])).toBe(true);
    expect(tags[0].classList.contains("bg-default")).toBe(true);
    expect(tags.slice(1).every((tag) => tag.classList.contains("bg-accent-soft"))).toBe(true);
    expect(tags.every((tag) => tag.classList.contains("tag--sm") && tag.getAttribute("dir") === "auto")).toBe(true);
    expect(tags.every((tag) => !tag.querySelector(".overflow-hidden") && tag.tabIndex === -1 && !tag.hasAttribute("aria-disabled"))).toBe(true);
    expect(host.querySelector('button, [role="grid"], [role="row"], [aria-selected], [tabindex], [data-marquee-scope]')).toBeNull();
    expect(host.querySelectorAll(".overflow-hidden")).toHaveLength(1);
    expect(document.querySelector('[role="tooltip"]')).toBeNull();
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

describe("applyProjectFilter", () => {
  // Given out of name order: the projects shown keep the order they came in.
  const web = projectOf("p-web", "c", "Website", { tags: ["web", "Rust"] });
  const api = projectOf("p-api", "c", "API", { tags: ["rust"] });
  const docs = projectOf("p-docs", "c", "Docs", { tags: [] });
  const projects = [web, api, docs];

  it("shows every project in the order given, and offers the tags in use once each, while nothing is filtered", () => {
    const { vocabulary, filter, shown } = applyProjectFilter(projects, NO_FILTER);
    expect(shown).toEqual([web, api, docs]);
    expect(filter).toEqual(NO_FILTER);
    // `Rust` and `rust` are one tag, in the spelling met first.
    expect(vocabulary).toEqual(["Rust", "web"]);
  });

  it("keeps the projects whose name holds the keyword, in any letter case, in the order given", () => {
    expect(applyProjectFilter(projects, { keyword: "I", tags: [] }).shown).toEqual([web, api]);
    expect(applyProjectFilter(projects, { keyword: "  DOC ", tags: [] }).shown).toEqual([docs]);
    expect(applyProjectFilter(projects, { keyword: "nothing", tags: [] }).shown).toEqual([]);
  });

  it("keeps the projects carrying every tag picked", () => {
    expect(applyProjectFilter(projects, { keyword: "", tags: ["rust"] }).shown).toEqual([web, api]);
    expect(applyProjectFilter(projects, { keyword: "", tags: ["rust", "web"] }).shown).toEqual([web]);
    expect(applyProjectFilter(projects, { keyword: "api", tags: ["web"] }).shown).toEqual([]);
  });

  it("drops a picked tag no project carries from the filter instead of emptying the list, and leaves the stored filter alone", () => {
    const stored = { keyword: "", tags: ["gone", "web"] };
    const { filter, shown } = applyProjectFilter(projects, stored);
    expect(filter).toEqual({ keyword: "", tags: ["web"] });
    expect(shown).toEqual([web]);
    expect(stored).toEqual({ keyword: "", tags: ["gone", "web"] });
    expect(applyProjectFilter(projects, { keyword: "", tags: ["gone"] }).shown).toEqual([web, api, docs]);
  });
});
