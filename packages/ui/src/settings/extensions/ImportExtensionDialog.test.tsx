// @vitest-environment jsdom
import { act } from "react";
import { expect, it, vi } from "vitest";

import type { PlatformAdapter } from "../../platform";
import { click } from "../../test/dom";
import { BROWSER_HOST } from "../../test/hosts";
import { mountHost } from "../../test/mountHost";
import { testDaemon } from "../../test/testDaemon";
import { ImportExtensionDialog } from "./ImportExtensionDialog";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function mount({ platform, isLocal = true }: { platform?: PlatformAdapter; isLocal?: boolean }) {
  const daemon = testDaemon({ isLocal });
  mountHost(<ImportExtensionDialog onImported={() => {}} onClose={() => {}} />, { daemon, platform });
  const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
  return { dialog, field: dialog.querySelector<HTMLInputElement>("input")! };
}

function desktop() {
  const pickArchive = vi.fn(async () => "/Users/me/Downloads/code-review.zip" as string | undefined);
  const pickDirectory = vi.fn(async () => "/Users/me/code/review-skill" as string | undefined);
  const platform: PlatformAdapter = { kind: "tauri", host: BROWSER_HOST, directoryPicker: { pick: pickDirectory }, archivePicker: { pick: pickArchive } };
  return { platform, pickArchive, pickDirectory };
}

const browseButton = (dialog: HTMLElement) => [...dialog.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.startsWith("Browse"));
const menuItem = (label: string) => [...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) => item.textContent === label);

it("offers a folder or a zip archive from Browse in the local daemon's desktop window, and fills the field with the archive chosen", async () => {
  const { platform, pickArchive } = desktop();
  const { dialog, field } = mount({ platform });
  expect(dialog.textContent).toContain("Browse picks a folder or a zip archive.");
  await click(browseButton(dialog));
  expect([...document.body.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent)).toEqual(["Folder", "Zip archive"]);
  await click(menuItem("Zip archive"));
  await act(async () => {});
  expect(pickArchive).toHaveBeenCalledExactlyOnceWith({ title: "Choose a zip archive", filterName: "Zip archives", initialPath: "~" });
  expect(field.value).toBe("/Users/me/Downloads/code-review.zip");
});

it("opens the system's folder dialog for Folder", async () => {
  const { platform, pickDirectory, pickArchive } = desktop();
  const { dialog, field } = mount({ platform });
  await click(browseButton(dialog));
  await click(menuItem("Folder"));
  for (let turn = 0; turn < 3; turn++) await act(async () => {});
  expect(pickDirectory).toHaveBeenCalledOnce();
  expect(pickArchive).not.toHaveBeenCalled();
  expect(field.value).toBe("/Users/me/code/review-skill");
});

it.each([
  ["a browser", {}],
  ["a remote daemon's window", { platform: desktop().platform, isLocal: false }],
])("keeps Browse a folder picker, and an archive's path typed, in %s", (_where, setting) => {
  const { dialog } = mount(setting);
  expect(dialog.textContent).toContain("Browse picks a folder; type the path of an archive.");
  expect(browseButton(dialog)?.textContent).toBe("Browse");
  expect(browseButton(dialog)?.getAttribute("aria-haspopup")).toBeNull();
});
