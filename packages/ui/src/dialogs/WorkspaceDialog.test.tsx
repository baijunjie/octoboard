// @vitest-environment jsdom
import { format } from "../i18n/catalog";
import { act } from "react";
import { expect, it, vi } from "vitest";

import { errorAlerts } from "../components/alerts/errorAlerts";
import { workspaceOf } from "../fixtures/builders";
import { imageToAvatar } from "./avatarImage";
import { work, personal, render, buttons, click, clickButton, choose, sent, type, openAdvanced, pickerNamed, clearButton, stored } from "./workspaceDialogTestSupport";

// Decoding an image needs a canvas, which jsdom does not have; each test says what the read gives.
vi.mock("./avatarImage", () => ({ imageToAvatar: vi.fn() }));

const PLACEHOLDER = "The agent's own setting";

it("creates without launch settings when none is set", async () => {
  const request = render();
  type("Name", "Main");
  await clickButton("Create");
  expect(sent(request)).toEqual([{ type: "create_workspace", name: "Main", default_agent: "claude" }]);
});

it("creates with the model and effort that were set", async () => {
  const request = render();
  type("Name", "Main");
  await openAdvanced();
  await click(pickerNamed("Model"));
  await choose("Alpha");
  await click(pickerNamed("Reasoning effort"));
  await choose("high");
  await clickButton("Create");
  expect(sent(request)).toEqual([
    {
      type: "create_workspace",
      name: "Main",
      default_agent: "claude",
      launch: { claude: { model: "alpha", effort: "high" } },
    },
  ]);
});

it("shows an unset picker as its placeholder", async () => {
  render();
  await openAdvanced();
  expect(pickerNamed("Model").textContent).toContain(PLACEHOLDER);
  expect(pickerNamed("Reasoning effort").textContent).toContain(PLACEHOLDER);
  // The note renders outside a HeroUI field, which its `Description` has to cope with.
  expect(document.body.textContent).toContain(format("en", "dialog.workspace.projectLaunchOverridesNote"));
});

it("sends only what changed when editing", async () => {
  const request = render(stored);
  await openAdvanced();
  await click(pickerNamed("Reasoning effort"));
  await choose("low");
  await clickButton("Save");
  expect(sent(request)).toEqual([
    { type: "update_workspace", workspace: "c-1", launch: { claude: { effort: "low" } }, base_versions: { "launch.claude.effort": 1 } },
  ]);
});

it("sends an explicit null when a picker is returned to unset", async () => {
  const request = render(stored);
  await openAdvanced();
  await click(clearButton("Model"));
  expect(pickerNamed("Model").textContent).toContain(PLACEHOLDER);
  await clickButton("Save");
  expect(sent(request)).toEqual([
    { type: "update_workspace", workspace: "c-1", launch: { claude: { model: null } }, base_versions: { "launch.claude.model": 1 } },
  ]);
});

it("never sends the fields of an agent that was not touched", async () => {
  // Codex holds a model of its own; a rename alone must leave it, and every other agent's, out.
  const request = render(stored);
  type("Name", "Renamed");
  await clickButton("Save");
  expect(sent(request)).toEqual([{ type: "update_workspace", workspace: "c-1", name: "Renamed", base_versions: { name: 1 } }]);
});

it("keeps an edit to an agent that is no longer the selected one", async () => {
  const request = render(workspaceOf("c-1", "Main"), [work, personal]);
  await clickButton("Default");
  await choose("Personal");
  await clickButton((b) => b.textContent?.includes("Claude Code") ?? false);
  await choose("Codex");
  await clickButton("Save");
  expect(sent(request)).toEqual([
    { type: "update_workspace", workspace: "c-1", default_agent: "codex", accounts: { claude: "a-personal" }, base_versions: { default_agent: 1, "accounts.claude": 1 } },
  ]);
});

it("leaves an account reference that was since removed alone unless its picker is used", async () => {
  const request = render(workspaceOf("c-1", "Main", { accounts: { codex: "a-gone" } }), [work, personal]);
  type("Name", "Renamed");
  await clickButton("Save");
  expect(sent(request)).toEqual([{ type: "update_workspace", workspace: "c-1", name: "Renamed", base_versions: { name: 1 } }]);
});

const AVATAR = "data:image/png;base64,AAAA";
const withAvatar = workspaceOf("c-1", "Main", { icon: AVATAR });
const button = (name: string) => buttons().find((b) => b.getAttribute("aria-label") === name);

/** Hands the avatar field's file input a file, as choosing one in the picker does. */
async function pickFile() {
  const input = document.body.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(input, "files", { configurable: true, value: [new File(["x"], "face.png", { type: "image/png" })] });
  await act(async () => void input.dispatchEvent(new Event("change", { bubbles: true })));
}

it("offers an upload and no delete button while there is no avatar", () => {
  render();
  expect(button("Choose image")).toBeDefined();
  expect(button("Remove image")).toBeUndefined();
});

it("shows the avatar with a delete button, and sends an explicit null once it is removed", async () => {
  const request = render(withAvatar);
  expect(document.body.querySelector("img")?.getAttribute("src")).toBe(AVATAR);
  expect(button("Replace image")).toBeDefined();
  await click(button("Remove image"));
  expect(document.body.querySelector("img")).toBeNull();
  expect(button("Choose image")).toBeDefined();
  await clickButton("Save");
  expect(sent(request)).toEqual([{ type: "update_workspace", workspace: "c-1", icon: null, base_versions: { icon: 1 } }]);
});

it("creates with the avatar that was picked", async () => {
  vi.mocked(imageToAvatar).mockResolvedValue(AVATAR);
  const request = render();
  type("Name", "Main");
  await pickFile();
  expect(document.body.querySelector("img")?.getAttribute("src")).toBe(AVATAR);
  await clickButton("Create");
  expect(sent(request)).toEqual([{ type: "create_workspace", name: "Main", default_agent: "claude", icon: AVATAR }]);
});

it("reports an unreadable avatar through the acknowledgement queue and keeps the avatar", async () => {
  vi.mocked(imageToAvatar).mockRejectedValue(new Error("not an image"));
  render(withAvatar);
  await pickFile();
  expect(errorAlerts.getSnapshot().some((error) => error.message.includes("could not be read as an image"))).toBe(true);
  expect(document.body.querySelector("img")?.getAttribute("src")).toBe(AVATAR);
});

function typeInstructions(value: string) {
  const area = document.body.querySelector<HTMLTextAreaElement>("textarea")!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(area, value);
    area.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it("creates with the hub session instructions that were written", async () => {
  const request = render();
  type("Name", "Main");
  await openAdvanced();
  typeInstructions("Be brief.\n");
  await clickButton("Create");
  expect(sent(request)).toEqual([
    { type: "create_workspace", name: "Main", default_agent: "claude", hub_session_prompt: "Be brief." },
  ]);
});

it("sends the hub session instructions only when they changed, and an explicit null once cleared", async () => {
  const withInstructions = workspaceOf("c-1", "Main", { hub_session_prompt: "Be brief." });
  const request = render(withInstructions);
  await openAdvanced();
  expect(document.body.querySelector("textarea")?.value).toBe("Be brief.");
  await clickButton("Save");
  expect(sent(request)).toEqual([{ type: "update_workspace", workspace: "c-1" }]);
  typeInstructions("  ");
  await clickButton("Save");
  expect(sent(request)[1]).toEqual({
    type: "update_workspace",
    workspace: "c-1",
    hub_session_prompt: null,
    base_versions: { hub_session_prompt: 1 },
  });
});
