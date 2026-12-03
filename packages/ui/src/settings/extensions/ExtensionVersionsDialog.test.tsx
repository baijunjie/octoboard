// @vitest-environment jsdom
import { act } from "react";
import { expect, it, vi } from "vitest";

import { snapshotState } from "../../fixtures/builders";
import { createFixtureDaemon } from "../../fixtures/fixtureDaemon";
import type { ExtensionPackage, ExtensionUpdate } from "../../protocol";
import { click } from "../../test/dom";
import { mountHost } from "../../test/mountHost";
import { ExtensionVersionsDialog } from "./ExtensionVersionsDialog";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const docs: ExtensionPackage = {
  id: "ext-docs",
  kind: "plugin",
  origin: "marketplace",
  name: "docs-writer",
  skills: [],
  version: "2.1.0",
  auto_update: false,
  enabled: true,
  created_at: 1,
  current_version: "v2",
  versions: [
    { id: "v1", version: "2.0.0", path: "/lib/docs/v1", installed_at: 1 },
    { id: "v2", version: "2.1.0", path: "/lib/docs/v2", installed_at: 2 },
  ],
  marketplace: "mkt-acme",
  marketplace_name: "acme-plugins",
};
const offered: ExtensionUpdate = { extension: docs.id, version: "2.1.0", latest_version: "2.2.0" };

async function mount(pkg: ExtensionPackage, update?: ExtensionUpdate, updating = false) {
  const daemon = createFixtureDaemon({
    state: snapshotState({}),
    extensions: { packages: [pkg], updates: update ? [update] : [], marketplaces: [{ id: "mkt-acme", name: "acme-plugins", format: "claude", source: "acme/agent-plugins", refreshed_at: 1, created_at: 1 }] },
  });
  const onUpdate = vi.fn(async () => {
    await daemon.request({ type: "install_extension_update", extension: pkg.id });
  });
  mountHost(<ExtensionVersionsDialog pkg={pkg} updating={updating} onUpdate={onUpdate} onClose={() => {}} />, { daemon });
  await settle();
  return { daemon, onUpdate };
}

const settle = async () => {
  for (let turn = 0; turn < 5; turn++) await act(async () => {});
};
const dialog = () => document.body.querySelector<HTMLElement>('[role="dialog"]')!;
const button = (text: string) => [...dialog().querySelectorAll<HTMLButtonElement>("button")].find((element) => (element.querySelector(".app-button__content") ?? element).textContent === text);
const versionRows = () => [...dialog().querySelectorAll<HTMLElement>('[aria-label="Stored versions"] > li')].map((row) => row.textContent);

it("lists the stored versions newest first, marking the one new sessions are given and the one kept for running sessions", async () => {
  await mount(docs);
  const rows = versionRows();
  expect(rows).toHaveLength(2);
  expect(rows[0]).toContain("2.1.0");
  expect(rows[0]).toContain("Current");
  expect(rows[1]).toContain("2.0.0");
  expect(rows[1]).toContain("Kept for running sessions");
  expect(rows[1]).not.toContain("Current");
});

it("offers no choice of version and no rollback, only to update", async () => {
  await mount(docs, offered);
  const labels = [...dialog().querySelectorAll<HTMLButtonElement>("button")].map((element) => element.textContent);
  expect(labels.filter((label) => /roll|restore|use this|switch to|pin/i.test(label ?? ""))).toEqual([]);
  expect(dialog().querySelectorAll('[role="radio"], [role="radiogroup"]')).toHaveLength(0);
  expect(dialog().textContent).not.toContain("The marketplace offers version");
});

it("holds Update now while the package is being updated elsewhere", async () => {
  const { onUpdate } = await mount(docs, offered, true);
  expect(button("Update now")!.getAttribute("aria-busy")).toBe("true");
  await click(button("Update now"));
  expect(onUpdate).not.toHaveBeenCalled();
});

it("stays closable while an update begun elsewhere runs", async () => {
  await mount(docs, offered, true);
  const close = [...dialog().querySelectorAll<HTMLButtonElement>("button")].find((element) => /close/i.test(element.getAttribute("aria-label") ?? ""));
  expect(close).toBeDefined();
  expect(close!.disabled).toBe(false);
});

it("hands Update now to the owner, which checks and installs what the marketplace offers", async () => {
  const { daemon, onUpdate } = await mount(docs, offered);
  await click(button("Update now"));
  await settle();
  const [updated] = (await daemon.request({ type: "list_extensions" })).extensions;
  expect(updated!.version).toBe("2.2.0");
  expect(updated!.versions).toHaveLength(3);
  expect(onUpdate).toHaveBeenCalledOnce();
});

it("switches automatic updates on and off from the dialog", async () => {
  const { daemon } = await mount(docs);
  const switchInput = () => dialog().querySelector<HTMLInputElement>('input[role="switch"]')!;
  expect(switchInput().checked).toBe(false);
  await click(switchInput());
  await settle();
  expect((await daemon.request({ type: "list_extensions" })).extensions[0]!.auto_update).toBe(true);
});

it.each([
  ["a built-in package", { ...docs, origin: "built_in", marketplace: undefined, marketplace_name: undefined } satisfies ExtensionPackage, "It comes with the app and is updated with it."],
  ["a package whose marketplace was removed", { ...docs, marketplace: undefined } satisfies ExtensionPackage, "The marketplace it came from was removed, so it can no longer be updated."],
])("offers %s no automatic updates and no Update now, and says why", async (_what, pkg, why) => {
  await mount(pkg);
  expect(dialog().textContent).toContain(why);
  expect(dialog().querySelector('input[role="switch"]')).toBeNull();
  expect(button("Update now")).toBeUndefined();
});
