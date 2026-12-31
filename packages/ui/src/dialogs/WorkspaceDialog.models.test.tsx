// @vitest-environment jsdom
import { format } from "../i18n/catalog";
import { act } from "react";
import { expect, it, vi } from "vitest";

import { partSelector } from "../primitives";
import { workspaceOf } from "../fixtures/builders";
import { isolate } from "../i18n/isolate";
import type { Event, ClientRequestBody } from "../protocol";
import { press } from "../components/alerts/detailsTestSupport";
import { FIRST_WRITE_DELAY_MS } from "../components/announce/StatusAnnouncer";
import { accessibleName } from "../components/dialog/dialogTestSupport";
import { work, personal, MODELS, listing, render, click, clickButton, choose, sent, asked, openAdvanced, clickTab, groupPicker, pickerNamed, clearButton, stored, optionTexts } from "./workspaceDialogTestSupport";
import { fakeTimers } from "../test/clock";

const locked = (name: string) => (pickerNamed(name) as HTMLButtonElement).disabled;

it("asks for the models only once Advanced is opened, and offers what comes back", async () => {
  const request = render();
  expect(asked(request)).toEqual([]);
  await openAdvanced();
  expect(asked(request)).toEqual([{ type: "list_agent_models", agent: "claude" }]);
  await click(pickerNamed("Model"));
  expect(optionTexts()).toEqual(["Alpha", "Beta", "Plain"]);
});

it("keeps a stored model the list lacks, last and marked", async () => {
  render(workspaceOf("c-1", "Main", { launch: { claude: { model: "retired" } } }));
  await openAdvanced();
  expect(pickerNamed("Model").textContent).toContain("retired, Not in the list");
  await click(pickerNamed("Model"));
  expect(optionTexts()).toEqual(["Alpha", "Beta", "Plain", "retired, Not in the list"]);
});

it("asks under the account that is settled, and again when the account or the agent changes", async () => {
  const request = render(workspaceOf("c-1", "Main", { accounts: { claude: "a-work" } }), [work, personal]);
  await openAdvanced();
  await clickButton("Work");
  await choose("Personal");
  await clickTab("Codex");
  expect(asked(request)).toEqual([
    { type: "list_agent_models", agent: "claude", account: "a-work" },
    { type: "list_agent_models", agent: "claude", account: "a-personal" },
    { type: "list_agent_models", agent: "codex" },
  ]);
});

it("ignores a late answer for an agent the form has moved off", async () => {
  const replies: { body: ClientRequestBody; resolve: (event: Event) => void }[] = [];
  render(undefined, [], (body) => new Promise((resolve) => replies.push({ body, resolve })));
  await openAdvanced();
  await clickTab("Codex");
  expect(replies.map((r) => r.body)).toEqual([
    { type: "list_agent_models", agent: "claude" },
    { type: "list_agent_models", agent: "codex" },
  ]);
  await act(async () => replies[1].resolve(listing(replies[1].body, [{ id: "cx", name: "Codex model", efforts: ["low"] }])));
  await act(async () => replies[0].resolve(listing(replies[0].body, MODELS)));
  await click(pickerNamed("Model"));
  expect(optionTexts()).toEqual(["Codex model"]);
});

it("locks the pickers and says so while the list is out, with the stored value in view", async () => {
  fakeTimers();
  render(stored, [], () => new Promise(() => {}));
  await openAdvanced();
  for (const group of ["Hub sessions", "Project sessions"]) {
    for (const setting of ["Model", "Reasoning effort"]) {
      const trigger = groupPicker(group, setting) as HTMLButtonElement;
      expect(trigger.disabled).toBe(true);
      expect(trigger.getAttribute("aria-busy")).toBe("true");
      expect(trigger.querySelector(partSelector.spinner)).not.toBeNull();
      expect(trigger.closest(partSelector.select)!.querySelector(partSelector.fieldDescription)).toBeNull();
    }
  }
  expect(groupPicker("Project sessions", "Model").textContent).toBe("Loading…");
  expect(groupPicker("Project sessions", "Reasoning effort").textContent).toBe("Loading…");
  expect(pickerNamed("Model").textContent).toContain("alpha");
  expect(pickerNamed("Reasoning effort").textContent).toContain("high");
});

/** The status regions assistive technology is given that say something, read once their first write delay has
 * passed, so what they say is part of what is checked; the form's other regions (the announcement of fields changed
 * elsewhere) stay mounted and empty. */
async function exposedStatusesAfterFirstWrite(): Promise<Element[]> {
  await act(() => vi.advanceTimersByTimeAsync(FIRST_WRITE_DELAY_MS));
  return Array.from(document.body.querySelectorAll('[role="status"]')).filter((node) => !node.closest("[hidden], [inert], [aria-hidden='true']") && node.textContent !== "");
}

it.each([
  ["models_binary_not_found", { binary: "claude" }, "claude was not found, so the models cannot be listed.", `${isolate("claude")} was not found, so the models cannot be listed.`],
  ["models_shell_environment_failed", { detail: "no shell" }, "The shell environment could not be read, so the models cannot be listed.", "The shell environment could not be read, so the models cannot be listed."],
  ["models_timed_out", { agent: "Claude Code" }, "Claude Code took too long to list its models.", `${isolate("Claude Code")} took too long to list its models.`],
  ["models_command_failed", { agent: "Claude Code", detail: "exit 1" }, "Claude Code could not list its models.", `${isolate("Claude Code")} could not list its models.`],
  ["models_unreadable_output", { agent: "Claude Code" }, "Claude Code printed no models that could be read.", `${isolate("Claude Code")} printed no models that could be read.`],
])("says why there is no list for %s, and leaves the form usable", async (code, params, summary, reason) => {
  fakeTimers();
  const request = render(stored, [], async (body) => listing(body, [], { code, params, message: "daemon words" }));
  await openAdvanced();
  // No Alert under the table: the failure is a warning mark after the Model setting's name, in the row header and,
  // stacked, above each picker (the layout shows one set), outside the pickers and their names.
  expect(document.body.querySelector(partSelector.alert)).toBeNull();
  const marks = Array.from(document.body.querySelectorAll<HTMLElement>("button[data-status-mark][aria-label='Could not load the models']"));
  expect(marks).toHaveLength(3);
  for (const mark of marks) {
    expect(mark.querySelector("svg")!.getAttribute("class")).toContain("text-warning-soft-foreground");
    expect(mark.closest(partSelector.select)).toBeNull();
  }
  for (const group of ["Hub sessions", "Project sessions"]) {
    expect(accessibleName(groupPicker(group, "Model"))).not.toContain("Could not load");
  }
  expect(document.body.querySelector("pre")).toBeNull();
  const statuses = await exposedStatusesAfterFirstWrite();
  // What the region says is the failure's sentence alone: neither the remedy nor the detail.
  expect(statuses.map((node) => node.textContent)).toEqual([reason]);
  expect(statuses[0].querySelector("[data-inline-reference], code, pre")).toBeNull();
  // The popover holds the sentence, then the diagnostics, and is closed again before the rest, since an
  // open popover hides what is behind it.
  press(marks[0]);
  const description = document.querySelector("[data-status-mark-popover] p")!;
  expect(description.textContent).toBe(summary);
  expect(description.textContent).not.toMatch(/[\u2066-\u2069]/);
  const reference = description.querySelector("[data-inline-reference]");
  if ("binary" in params) {
    expect(reference?.textContent).toBe(params.binary);
    expect(reference?.getAttribute("dir")).toBe("ltr");
    expect(reference?.querySelector("code")?.textContent).toBe(params.binary);
  } else if ("agent" in params) {
    // The agent, a product name, is plain text isolated as an element, with no chip.
    expect(reference).toBeNull();
    const agent = description.querySelector("bdi")!;
    expect(agent.textContent).toBe(params.agent);
    expect(agent.getAttribute("dir")).toBe("auto");
  } else expect(reference).toBeNull();
  if (reference) expect(reference.getAttribute("data-size")).toBe("xs");
  const detail = "detail" in params ? params.detail : undefined;
  expect(Array.from(document.querySelectorAll("[data-status-mark-popover] pre")).map((node) => node.textContent)).toEqual(detail ? [detail] : []);
  act(() => void document.querySelector("[data-status-mark-popover]")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  await click(pickerNamed("Model"));
  expect(optionTexts()).toEqual(["alpha"]);
  await click(pickerNamed("Model"));
  expect(locked("Reasoning effort")).toBe(false);
  await click(clearButton("Reasoning effort"));
  await clickButton("Save");
  expect(sent(request)).toEqual([
    { type: "update_workspace", workspace: "c-1", launch: { claude: { effort: null } }, base_versions: { "launch.claude.effort": 1 } },
  ]);
});

it("shows the generic sentence for a reason the catalogue does not know, with the daemon's own words behind Details", async () => {
  fakeTimers();
  render(undefined, [], async (body) => listing(body, [], { code: "models_something_new", params: {}, message: "daemon words" }));
  await openAdvanced();
  const statuses = await exposedStatusesAfterFirstWrite();
  expect(statuses.map((node) => node.textContent)).toEqual([format("en", "error.unexpected.summary")]);
  expect(document.body.textContent).not.toContain("daemon words");
  press(document.body.querySelector("button[data-status-mark][aria-label='Could not load the models']")!);
  expect(document.querySelector("[data-status-mark-popover] pre")?.textContent).toBe("daemon words");
});

it("narrows the effort picker to the chosen model's levels", async () => {
  render();
  await openAdvanced();
  await click(pickerNamed("Reasoning effort"));
  // Nothing chosen: every listed level, once, in the order listed.
  expect(optionTexts()).toEqual(["low", "high", "medium", "max"]);
  await click(pickerNamed("Reasoning effort"));
  await click(pickerNamed("Model"));
  await choose("Beta");
  await click(pickerNamed("Reasoning effort"));
  expect(optionTexts()).toEqual(["medium", "high", "max"]);
});

it("leaves the effort picker operable for a model that takes none, and says why there is nothing to pick", async () => {
  render();
  await openAdvanced();
  await click(pickerNamed("Model"));
  await choose("Plain");
  expect(locked("Reasoning effort")).toBe(false);
  expect(document.body.textContent).toContain(format("en", "dialog.agentSettings.noEffort"));
  await click(pickerNamed("Reasoning effort"));
  expect(optionTexts()).toEqual([]);
});

it("keeps a stored effort clearable once a model that takes none is chosen", async () => {
  const request = render(stored);
  await openAdvanced();
  await click(pickerNamed("Model"));
  await choose("Plain");
  expect(locked("Reasoning effort")).toBe(false);
  await click(clearButton("Reasoning effort"));
  await clickButton("Save");
  expect(sent(request)).toEqual([
    { type: "update_workspace", workspace: "c-1", launch: { claude: { model: "plain", effort: null } }, base_versions: { "launch.claude.model": 1, "launch.claude.effort": 1 } },
  ]);
});

const CLAUDE = [
  { id: "fable", name: "Fable", version: "Fable 5.1", available: false, efforts: ["low"] },
  { id: "opus", name: "Opus", version: "Opus 5.5", available: true, efforts: ["low"] },
  { id: "haiku", name: "Haiku", efforts: ["low"] },
];

it("shows each model as sent, with the version it stands for and an Unavailable badge where the account cannot use it", async () => {
  render(undefined, [], async (body) => listing(body, CLAUDE, null, "opus"));
  await openAdvanced();
  await click(pickerNamed("Model"));
  expect(optionTexts()).toEqual(["Fable, UnavailableFable 5.1Fable 5.1", "OpusOpus 5.5Opus 5.5", "Haiku"]);
});

it("names the model an unset picker resolves to, and leaves a retired best as unset", async () => {
  render(workspaceOf("c-1", "Main", { launch: { claude: { model: "best" } } }), [], async (body) => listing(body, CLAUDE, null, "opus"));
  await openAdvanced();
  expect(pickerNamed("Model").textContent).toBe("Best available, Opus 5.5");
  await click(pickerNamed("Model"));
  expect(optionTexts()).toEqual(["Fable, UnavailableFable 5.1Fable 5.1", "OpusOpus 5.5Opus 5.5", "Haiku"]);
});
