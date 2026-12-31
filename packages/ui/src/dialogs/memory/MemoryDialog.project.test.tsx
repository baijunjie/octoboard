// @vitest-environment jsdom
import { format } from "../../i18n/catalog";
import { beforeEach, expect, it } from "vitest";

import { partSelector } from "../../primitives";

import { buttons, click, inputLabelled, type } from "../../test/dom";
import { fakeTimers, runPendingTimers } from "../../test/clock";
import { deletedEvent, entryOf, PROJECT, PROJECT_SCOPE, savedEvent } from "../../fixtures/memoryBuilders";
import { renderMemory, settled } from "./memoryTestSupport";

beforeEach(() => fakeTimers());

const target = { kind: "project", project: PROJECT } as const;
const text = () => document.body.textContent ?? "";
const button = (label: string) => buttons().find((candidate) => candidate.textContent === label);
const settle = async () => {
  await settled();
  runPendingTimers();
};
const mine = (id: string, extra = {}) => entryOf(id, { scope: PROJECT_SCOPE, ...extra });

it("opens the project's memory under its own title and intro, naming the project", async () => {
  const { request } = renderMemory({ target, entries: [mine("a")] });
  await settle();
  expect(request).toHaveBeenCalledWith({ type: "list_memories", project: PROJECT.id });
  expect(document.querySelector('[role="dialog"] h2')?.textContent).toBe("Project memory");
  expect(text()).toContain(format("en", "memory.project.intro", { name: PROJECT.name }));
  expect(text()).toContain("1 of 200 entries");
});

it("switches between the empty description and intro while keeping the full project name", async () => {
  const name = `مشروع ${"RemoteProjectName".repeat(12)} / app`;
  const { broadcast } = renderMemory({ target: { ...target, project: { ...PROJECT, name } } });
  await settle();

  const expectEmpty = () => {
    expect(text()).toContain("No memory yet");
    expect(text()).toContain(format("en", "memory.project.empty.description", { name }));
    expect(text()).not.toContain(format("en", "memory.project.intro", { name }));
  };
  const expectNameReference = () => {
    const references = document.querySelectorAll("[data-inline-reference]");
    expect(references).toHaveLength(1);
    expect(references[0]?.textContent).toBe(name);
    expect(references[0]?.getAttribute("dir")).toBe("auto");
    expect(references[0]?.classList.contains("inline-reference--wrap")).toBe(true);
  };

  expectEmpty();
  expectNameReference();
  broadcast(savedEvent(mine("a")));
  expect(text()).toContain("About a");
  expect(text()).toContain(format("en", "memory.project.intro", { name }));
  expect(text()).not.toContain("No memory yet");
  expect(text()).not.toContain(format("en", "memory.project.empty.description", { name }));
  expectNameReference();
  expect(document.querySelector("ul")?.getAttribute("aria-label")).toContain(`\u2068${name}\u2069`);

  broadcast(deletedEvent(["a"], PROJECT_SCOPE));
  expectEmpty();
  expectNameReference();
});

it("omits the workspace-only local flag from project entries and forms", async () => {
  renderMemory({ target, entries: [mine("a", { local: true })] });
  await settle();
  expect(text()).not.toContain("This machine only");
  await click(button("Add entry"));
  await settle();
  expect(document.querySelector("textarea")).not.toBeNull();
  expect(inputLabelled("This machine only")).toBeUndefined();
});

it("adds an entry to the project, sending no flag", async () => {
  const { sent } = renderMemory({ target });
  await settle();
  await click(button("Add entry"));
  await settle();
  expect(inputLabelled("Summary").placeholder).toBe(format("en", "memory.field.summaryPlaceholder"));
  expect(document.querySelector("textarea")?.placeholder).toBe(format("en", "memory.project.field.contentPlaceholder"));
  expect(text()).toContain(format("en", "memory.field.summaryNote"));
  type(inputLabelled("Summary"), "Review preference");
  type(document.querySelector("textarea")!, "Summarize review findings first.");
  await click(button("Add"));
  expect(sent()).toEqual([{ type: "save_memory", project: PROJECT.id, summary: "Review preference", content: "Summarize review findings first." }]);
});

it("asks what project sessions should remember when editing an existing entry", async () => {
  renderMemory({ target, entries: [mine("a")] });
  await settle();
  await click(document.querySelector<HTMLButtonElement>("li button")!);
  await settle();
  const footer = Array.from(document.querySelectorAll(partSelector.dialogFooter)).at(-1);
  const edit = Array.from(footer?.querySelectorAll<HTMLButtonElement>("button") ?? []).find((item) => item.textContent === "Edit");
  expect(edit).toBeDefined();
  await click(edit);
  await settle();
  expect(document.querySelector("textarea")?.placeholder).toBe(format("en", "memory.project.field.contentPlaceholder"));
});

it("deletes one entry or all of them through the project", async () => {
  const { sent } = renderMemory({ target, entries: [mine("a")] });
  await settle();
  await click(button("Delete all"));
  await settle();
  type(document.querySelector<HTMLInputElement>('input[type="text"], input:not([type])')!, "delete");
  await click(buttons().filter((candidate) => candidate.textContent === "Delete all").at(-1));
  expect(sent()).toEqual([{ type: "delete_memories", project: PROJECT.id }]);
});

it("follows the changes of its place, whichever project made them, and ignores another place and the workspace's memory", async () => {
  const { broadcast } = renderMemory({ target, entries: [mine("a")] });
  await settle();
  broadcast(savedEvent(mine("b", { summary: "Fresh" })));
  expect(text()).toContain("Fresh");
  broadcast(savedEvent(mine("c", { summary: "Elsewhere", scope: { kind: "place", host_id: "other", path: "/work/app" } })));
  broadcast(savedEvent(mine("d", { summary: "Another folder", scope: { kind: "place", host_id: "local", path: "/work/other" } })));
  broadcast(savedEvent(entryOf("e", { summary: "A workspace's" })));
  broadcast(savedEvent(mine("f", { summary: "Unknown kind", scope: { kind: "cluster" } as never })));
  expect(text()).not.toContain("Elsewhere");
  expect(text()).not.toContain("Another folder");
  expect(text()).not.toContain("A workspace's");
  expect(text()).not.toContain("Unknown kind");
  broadcast(deletedEvent(["a"], PROJECT_SCOPE));
  expect(text()).not.toContain("About a");
});
