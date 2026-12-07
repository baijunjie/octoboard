// @vitest-environment jsdom
import { act } from "react";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

import { MIN_SPIN_MS } from "../../components/controls/useMinimumSpin";
import { snapshotState } from "../../fixtures/builders";
import { createFixtureDaemon } from "../../fixtures/fixtureDaemon";
import type { ExtensionsFixture } from "../../fixtures/fixtureExtensions";
import type { ExtensionPackage } from "../../protocol";
import { ThemeProvider } from "../../preferences/theme";
import { fakeTimers } from "../../test/clock";
import { click } from "../../test/dom";
import { mountHost } from "../../test/mountHost";
import { ExtensionsSection } from "./ExtensionsSection";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// A refresh or an update icon spins for at least `MIN_SPIN_MS` after each press, whatever the daemon's answer, so a
// refresh that settles at once still reads as having happened.
const docs: ExtensionPackage = {
  id: "ext-docs",
  kind: "plugin",
  origin: "marketplace",
  name: "docs-writer",
  skills: [{ name: "doc-check", dir: "skills/doc-check" }],
  auto_update: false,
  enabled: true,
  created_at: 1,
  version: "2.1.0",
  marketplace: "mkt-acme",
  marketplace_name: "acme-plugins",
  current_version: "v1",
  versions: [{ id: "v1", path: "/lib/ext-docs/v1", installed_at: 1 }],
};
const library: ExtensionsFixture = {
  packages: [docs],
  marketplaces: [{ id: "mkt-acme", name: "acme-plugins", format: "claude", source: "acme/agent-plugins", refreshed_at: 1, created_at: 1 }],
  plugins: { "mkt-acme": [] },
};

vi.mock("../../viewer/code/CodeSurface", () => ({ CodeSurface: () => null }));
beforeAll(() => void vi.stubGlobal("matchMedia", (media: string) => ({ media, matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })));
afterAll(() => void vi.unstubAllGlobals());

let daemon!: ReturnType<typeof createFixtureDaemon>;

async function mount() {
  fakeTimers();
  daemon = createFixtureDaemon({ state: snapshotState({}), extensions: library });
  const container = mountHost(<ThemeProvider><ExtensionsSection /></ThemeProvider>, { daemon });
  await act(async () => void (await vi.advanceTimersByTimeAsync(0)));
  // The section opens on Connectors, which has no Update all: the user turns to Skills.
  await click(tab("Skills"));
  await advance(0);
  return container;
}

const advance = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const byLabel = (label: string) => document.body.querySelector<HTMLElement>(`[aria-label="${label}"]`);
const spinning = (control: HTMLElement | null) => control!.querySelector("svg")!.getAttribute("class")!.includes("animate-spin-slow");
const tab = (name: string) => [...document.body.querySelectorAll<HTMLElement>('[role="tab"]')].find((element) => element.textContent === name);

it("spins the Update all icon for at least the minimum time, though everything is up to date at once", async () => {
  await mount();
  const control = byLabel("Update all");
  expect(spinning(control)).toBe(false);
  await click(control);
  expect(spinning(control)).toBe(true);
  await advance(MIN_SPIN_MS - 1);
  expect(spinning(control)).toBe(true);
  await advance(1);
  expect(spinning(control)).toBe(false);
});

it("spins the Refresh all marketplaces icon and every row's Refresh for at least the minimum time", async () => {
  await mount();
  await click(tab("Marketplace"));
  await advance(0);
  const all = byLabel("Refresh all marketplaces");
  const row = document.body.querySelector<HTMLElement>('[role="listitem"] [aria-label^="Refresh"]');
  expect(row).not.toBeNull();
  await click(all);
  expect([spinning(all), spinning(row)]).toEqual([true, true]);
  await advance(MIN_SPIN_MS - 1);
  expect([spinning(all), spinning(row)]).toEqual([true, true]);
  await advance(1);
  expect([spinning(all), spinning(row)]).toEqual([false, false]);
});

it("spins a single marketplace's Refresh for at least the minimum time, alone", async () => {
  await mount();
  await click(tab("Marketplace"));
  await advance(0);
  const all = byLabel("Refresh all marketplaces");
  const row = document.body.querySelector<HTMLElement>('[role="listitem"] [aria-label^="Refresh"]');
  await click(row);
  expect([spinning(row), spinning(all)]).toEqual([true, false]);
  await advance(MIN_SPIN_MS);
  expect(spinning(row)).toBe(false);
});

it("ignores a press of Update all while it runs, so each press does not check and install everything again", async () => {
  await mount();
  const request = vi.spyOn(daemon, "request");
  // The section reads `request` when it renders: a tab change renders it again, with the spy.
  await click(tab("Marketplace"));
  await click(tab("Skills"));
  await advance(0);
  const checks = () => request.mock.calls.filter(([body]) => body.type === "check_extension_updates").length;
  await click(byLabel("Update all"));
  await click(byLabel("Update all"));
  await advance(MIN_SPIN_MS);
  expect(checks()).toBe(1);
  await click(byLabel("Update all"));
  expect(checks()).toBe(2);
});
