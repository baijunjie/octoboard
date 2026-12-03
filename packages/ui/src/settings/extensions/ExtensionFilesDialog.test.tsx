// @vitest-environment jsdom
import { act } from "react";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

import { snapshotState } from "../../fixtures/builders";
import { createFixtureDaemon } from "../../fixtures/fixtureDaemon";
import type { ExtensionPackage } from "../../protocol";
import { click, withoutIsolates } from "../../test/dom";
import { ThemeProvider } from "../../preferences/theme";
import { mountHost } from "../../test/mountHost";
import { ExtensionFilesDialog } from "./ExtensionFilesDialog";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The code surface's drawing has its own suite; here it shows the text it is given.
vi.mock("../../viewer/code/CodeSurface", () => ({
  CodeSurface: (props: { text: string }) => <pre data-code-surface="">{props.text}</pre>,
}));

// The theme reads, which asks the window for the system's.
beforeAll(() => void vi.stubGlobal("matchMedia", (media: string) => ({ media, matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })));
afterAll(() => void vi.unstubAllGlobals());

const pkg: ExtensionPackage = { id: "ext-pdf", kind: "skill", origin: "import", name: "pdf-tools", skills: [], auto_update: false, enabled: true, created_at: 1, current_version: "v1", versions: [{ id: "v1", path: "/lib/pdf/v1", installed_at: 1 }] };

const pluginFiles = [
  { path: ".claude-plugin/plugin.json", content: "{}" },
  { path: "README.md", content: "Readme.\n" },
  { path: "skills/doc-check/SKILL.md", content: "Check the docs.\n" },
  { path: "skills/doc-check/references/rules.md", content: "Rules.\n" },
  { path: "skills/doc-draft/SKILL.md", content: "Draft the docs.\n" },
];

async function mount(files: { path: string; content?: string; size?: number; mediaType?: string; data?: string }[]) {
  const daemon = createFixtureDaemon({ state: snapshotState({}), extensions: { packages: [pkg], files: { [pkg.id]: files } } });
  mountHost(<ThemeProvider><ExtensionFilesDialog pkg={pkg} onClose={() => {}} /></ThemeProvider>, { daemon });
  await settle();
  return daemon;
}

const settle = async () => {
  for (let turn = 0; turn < 5; turn++) await act(async () => {});
};
const dialog = () => document.body.querySelector<HTMLElement>('[role="dialog"]')!;
const fileOptions = () => [...dialog().querySelectorAll<HTMLElement>('[aria-label="Files"] [role="option"]')];

it("lists the files of the package, shows the first one's text, and shows another's once picked", async () => {
  await mount([
    { path: "SKILL.md", content: "---\nname: pdf-tools\n---\nRead the PDF.\n" },
    { path: "scripts/fill.py", content: "print('fill')\n" },
  ]);
  expect(withoutIsolates(dialog().textContent)).toContain("The files of pdf-tools, read only.");
  expect(fileOptions().map((option) => option.textContent)).toEqual(["SKILL.md", "scripts/fill.py"]);
  expect(dialog().textContent).toContain("Read the PDF.");
  await click(fileOptions()[1]);
  await settle();
  expect(dialog().textContent).toContain("print('fill')");
  expect(dialog().textContent).not.toContain("Read the PDF.");
});

it("offers nothing that changes a file: no field to type in and no save, delete or rename", async () => {
  await mount([{ path: "SKILL.md", content: "Read the PDF.\n" }]);
  expect(dialog().querySelectorAll('input:not([type="hidden"]), textarea, [contenteditable="true"]')).toHaveLength(0);
  const labels = [...dialog().querySelectorAll<HTMLButtonElement>("button")].map((element) => element.textContent?.trim());
  expect(labels.filter((label) => /save|delete|rename|edit|add file/i.test(label ?? ""))).toEqual([]);
});

it("says a file that is not text cannot be displayed, and gives its size", async () => {
  await mount([{ path: "logo.png", size: 2048 }]);
  expect(dialog().textContent).toContain("This file cannot be displayed");
  expect(dialog().textContent).toContain("2 kB");
});

it("shows an image the daemon recognised as an image", async () => {
  await mount([{ path: "assets/icon.png", size: 68, mediaType: "image/png", data: "iVBORw0KGgo=" }]);
  expect(dialog().querySelector<HTMLImageElement>("img")?.getAttribute("src")).toBe("data:image/png;base64,iVBORw0KGgo=");
  expect(dialog().textContent).not.toContain("This file cannot be displayed");
});

it("heads the file with its full path", async () => {
  await mount([{ path: "scripts/fill.py", content: "print('fill')\n" }]);
  expect(dialog().querySelector("h3")!.textContent).toContain("scripts/fill.py");
});

it("lists a plugin's files in sections: its own, then each skill's by its path within the skill, headed by the skill's name", async () => {
  const plugin: ExtensionPackage = { ...pkg, id: "ext-docs", kind: "plugin", name: "docs-writer", skills: [{ name: "Doc Check", dir: "skills/doc-check" }, { name: "Doc Draft", dir: "skills/doc-draft" }] };
  const daemon = createFixtureDaemon({ state: snapshotState({}), extensions: { packages: [plugin], files: { [plugin.id]: pluginFiles } } });
  mountHost(<ThemeProvider><ExtensionFilesDialog pkg={plugin} onClose={() => {}} /></ThemeProvider>, { daemon });
  await settle();
  const sections = [...dialog().querySelectorAll<HTMLElement>('[aria-label="Files"] [role="group"]')].map((group) => [group.querySelector("header, [role=presentation]")?.textContent ?? group.firstElementChild?.textContent, [...group.querySelectorAll('[role="option"]')].map((option) => option.textContent)]);
  expect(sections).toEqual([
    ["Plugin", [".claude-plugin/plugin.json", "README.md"]],
    ["Doc Check", ["SKILL.md", "references/rules.md"]],
    ["Doc Draft", ["SKILL.md"]],
  ]);
});

it("opens one skill of a plugin on its own: titled as a skill's, naming the skill and its plugin, listing only the files of its folder by their path within it, on its SKILL.md", async () => {
  const plugin: ExtensionPackage = { ...pkg, id: "ext-docs", kind: "plugin", name: "docs-writer", skills: [{ name: "Doc Check", dir: "skills/doc-check" }, { name: "Doc Draft", dir: "skills/doc-draft" }] };
  const daemon = createFixtureDaemon({ state: snapshotState({}), extensions: { packages: [plugin], files: { [plugin.id]: pluginFiles } } });
  mountHost(<ThemeProvider><ExtensionFilesDialog pkg={plugin} skill={{ name: "Doc Check", dir: "skills/doc-check" }} onClose={() => {}} /></ThemeProvider>, { daemon });
  await settle();
  expect(dialog().textContent).toContain("Files of the skill");
  expect(withoutIsolates(dialog().textContent)).toContain("The files of Doc Check in the plugin docs-writer, read only.");
  expect(dialog().querySelectorAll('[aria-label="Files"] [role="group"]')).toHaveLength(0);
  expect(fileOptions().map((option) => option.textContent)).toEqual(["SKILL.md", "references/rules.md"]);
  expect(dialog().textContent).toContain("Check the docs.");
  expect(dialog().textContent).not.toContain("Draft the docs.");
  expect(dialog().querySelector("h3")!.textContent).toContain("SKILL.md");
  expect(dialog().querySelector("h3")!.textContent).not.toContain("skills/");
  await click(fileOptions()[1]);
  await settle();
  expect(dialog().textContent).toContain("Rules.");
});

it("tells two skills of one name apart by their folders", async () => {
  const plugin: ExtensionPackage = { ...pkg, id: "ext-docs", kind: "plugin", name: "docs-writer", skills: [{ name: "Doc Check", dir: "skills/doc-check" }, { name: "Doc Check", dir: "skills/doc-draft" }] };
  const daemon = createFixtureDaemon({ state: snapshotState({}), extensions: { packages: [plugin], files: { [plugin.id]: pluginFiles } } });
  mountHost(<ThemeProvider><ExtensionFilesDialog pkg={plugin} skill={{ name: "Doc Check", dir: "skills/doc-draft" }} onClose={() => {}} /></ThemeProvider>, { daemon });
  await settle();
  expect(fileOptions().map((option) => option.textContent)).toEqual(["SKILL.md"]);
  expect(dialog().textContent).toContain("Draft the docs.");
});

it("says the package holds no files when it holds none", async () => {
  await mount([]);
  expect(dialog().textContent).toContain("No files");
});
