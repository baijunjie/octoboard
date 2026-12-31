// @vitest-environment jsdom
import { messageText } from "../i18n/catalog";
import { act } from "react";
import { expect, it, onTestFinished, vi } from "vitest";

import { registerDialogLauncher } from "../dialogs/dialogLauncher";
import { workspaceOf } from "../fixtures/builders";
import type { PlatformAdapter } from "../platform";
import { ThemeProvider } from "../preferences/theme";
import { mountHost } from "../test/mountHost";
import { testDaemon } from "../test/testDaemon";
import { ConfigurationSection } from "./ConfigurationSection";
import { BROWSER_HOST } from "../test/hosts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The sidebar's chosen workspace is read when its module loads, so it is set before the imports run.
vi.hoisted(() => localStorage.setItem("octoboard.sidebarWorkspace", "c-docs"));

const WITH_CONFIGURATION_FILE: PlatformAdapter = { kind: "browser", host: BROWSER_HOST, configurationFile: { save: vi.fn(), open: vi.fn() } };

function mount(workspaces: ReturnType<typeof workspaceOf>[], platform: PlatformAdapter = WITH_CONFIGURATION_FILE): HTMLElement {
  // The dialogs it opens read the appearance, so they are under the theme provider, which asks the window for the
  // system's colour scheme.
  vi.stubGlobal("matchMedia", (media: string) => ({ media, matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  return mountHost(<ThemeProvider><ConfigurationSection /></ThemeProvider>, { daemon: testDaemon({ state: { workspaces: new Map(workspaces.map((c) => [c.id, c])) } }), platform });
}

const press = (label: string) =>
  act(async () => Array.from(document.body.querySelectorAll("button")).find((b) => b.textContent === label)!.click());

const main = workspaceOf("c-main", "Main");
const docs = workspaceOf("c-docs", "Docs");

it("exports the workspace the sidebar shows when the export is opened", async () => {
  mount([main, docs]);
  await press("Export");
  expect(document.body.textContent).toContain("Workspace Docs and its projects");
});

it("falls back to the first workspace when the one the sidebar chose is gone", async () => {
  mount([main]);
  await press("Export");
  expect(document.body.textContent).toContain("Workspace Main and its projects");
});

it("asks the window to open the import from its own button, and opens none itself", async () => {
  const open = vi.fn();
  onTestFinished(registerDialogLauncher(open));
  mount([main]);
  await press("Import");
  expect(open).toHaveBeenCalledExactlyOnceWith({ kind: "import-configuration" });
  expect(document.body.textContent).not.toContain(messageText("en", "configuration.import.choose.filePrompt"));
});

it("has nothing to press where the platform cannot save or open a file", () => {
  const container = mount([main], { kind: "browser", host: BROWSER_HOST });
  expect(container.querySelectorAll("button")).toHaveLength(0);
  expect(container.textContent).toContain("not available here");
});
