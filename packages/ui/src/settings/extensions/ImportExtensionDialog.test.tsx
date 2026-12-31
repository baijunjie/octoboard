// @vitest-environment jsdom
import { act } from "react";
import { expect, it, vi } from "vitest";

import { messageText } from "../../i18n/catalog";
import { FIRST_WRITE_DELAY_MS } from "../../components/announce/StatusAnnouncer";
import { errorAlerts } from "../../components/alerts/errorAlerts";
import type { ClientRequestBody, ExtensionPackage, InspectedSkill } from "../../protocol";
import type { PlatformAdapter } from "../../platform";
import { fakeTimers } from "../../test/clock";
import { daemonError } from "../../test/daemonError";
import { click, type } from "../../test/dom";
import { BROWSER_HOST } from "../../test/hosts";
import { mountHost } from "../../test/mountHost";
import { testDaemon } from "../../test/testDaemon";
import { ImportExtensionDialog } from "./ImportExtensionDialog";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SKILLS: InspectedSkill[] = [
  { path: "skills/review", name: "review", description: "Reviews a change" },
  { path: "skills/deploy", name: "deploy" },
  { path: "skills/lint", name: "lint", description: "Runs the linter" },
];

const pkg = (name: string, kind: "skill" | "plugin" = "skill"): ExtensionPackage => ({ id: `ext-${name}`, kind, origin: "import", name, skills: [], auto_update: false, enabled: true, created_at: 1, current_version: "v", versions: [] });

type Inspected = { package?: { kind: "skill" | "plugin"; name: string }; skills: InspectedSkill[]; marketplace: boolean; truncated?: boolean };

function mount({ inspected, platform, isLocal = true, refuseSkills = false }: { inspected?: Inspected; platform?: PlatformAdapter; isLocal?: boolean; refuseSkills?: boolean } = {}) {
  const sent: ClientRequestBody[] = [];
  const onImported = vi.fn();
  const onAddMarketplace = vi.fn();
  const daemon = testDaemon({
    isLocal,
    request: async (body) => {
      sent.push(body);
      if (body.type === "inspect_extension_source") return { type: "extension_source_inspected", id: null, ...(inspected ?? { skills: [], marketplace: false }) };
      if (body.type === "import_extension") return { type: "extension_imported", id: null, extension: pkg("review") };
      if (body.type === "import_extension_skills") {
        if (refuseSkills) throw daemonError("extension_name_taken", { name: "review", kind: "skill" });
        return { type: "extension_skills_imported", id: null, extensions: body.skills.map((path) => pkg(path)) };
      }
      throw new Error(`unexpected request ${body.type}`);
    },
  });
  mountHost(<ImportExtensionDialog onImported={onImported} onAddMarketplace={onAddMarketplace} onClose={() => {}} />, { daemon, platform });
  const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
  return { dialog, field: dialog.querySelector<HTMLInputElement>("input")!, sent, onImported, onAddMarketplace };
}

function desktop() {
  const pickArchive = vi.fn(async () => "/Users/me/Downloads/code-review.zip" as string | undefined);
  const pickDirectory = vi.fn(async () => "/Users/me/code/review-skill" as string | undefined);
  const platform: PlatformAdapter = { kind: "tauri", host: BROWSER_HOST, directoryPicker: { pick: pickDirectory }, archivePicker: { pick: pickArchive } };
  return { platform, pickArchive, pickDirectory };
}

const button = (root: ParentNode, text: string) =>
  [...root.querySelectorAll<HTMLButtonElement>("button")].find((element) => (element.querySelector(".app-button__content") ?? element).textContent === text);
const settle = async () => {
  for (let turn = 0; turn < 5; turn++) await act(async () => {});
};
const submit = async (dialog: HTMLElement) => {
  await act(async () => dialog.querySelector("form")!.requestSubmit());
  await settle();
};
const rows = (dialog: HTMLElement) => [...dialog.querySelectorAll<HTMLElement>('[role="listitem"]')];
const checkbox = (row: HTMLElement) => row.querySelector<HTMLInputElement>('input[type="checkbox"]')!;

it("inspects the source, then imports a source that is one package as it was typed, and gives the package", async () => {
  const { dialog, field, sent, onImported } = mount({ inspected: { package: { kind: "skill", name: "review" }, skills: [], marketplace: false } });
  type(field, "acme/review-skill");
  await submit(dialog);
  expect(sent).toEqual([
    { type: "inspect_extension_source", source: "acme/review-skill" },
    { type: "import_extension", path: "acme/review-skill" },
  ]);
  expect(onImported).toHaveBeenCalledExactlyOnceWith([pkg("review")]);
});

it("asks for a source before sending anything", async () => {
  const { dialog, sent } = mount();
  await submit(dialog);
  expect(dialog.textContent).toContain(messageText("en", "settings.extensions.import.pathRequired"));
  expect(sent).toEqual([]);
});

it("lists the skills a source holds, none chosen, and imports the chosen ones from the source", async () => {
  const { dialog, field, sent, onImported } = mount({ inspected: { skills: SKILLS, marketplace: false } });
  type(field, "acme/agent-skills");
  await submit(dialog);
  expect(onImported).not.toHaveBeenCalled();
  expect(dialog.textContent).toContain("This source holds 3 skills.");
  expect(dialog.textContent).toContain("Reviews a change");
  expect(dialog.textContent).toContain("skills/deploy");
  expect(rows(dialog).map((row) => checkbox(row).checked)).toEqual([false, false, false]);
  expect(button(dialog, "Import 0 skills")?.disabled).toBe(true);

  await click(checkbox(rows(dialog)[0]));
  await click(checkbox(rows(dialog)[2]));
  expect(dialog.textContent).toContain("2 of 3 selected");
  await submit(dialog);
  expect(sent.at(-1)).toEqual({ type: "import_extension_skills", source: "acme/agent-skills", skills: ["skills/review", "skills/lint"] });
  expect(onImported).toHaveBeenCalledExactlyOnceWith([pkg("skills/review"), pkg("skills/lint")]);
});

it("chooses all and none from one action, and Back returns to the source as it was typed", async () => {
  const { dialog, field } = mount({ inspected: { skills: SKILLS, marketplace: false } });
  type(field, "acme/agent-skills");
  await submit(dialog);
  await click(button(dialog, "Select all"));
  expect(rows(dialog).map((row) => checkbox(row).checked)).toEqual([true, true, true]);
  expect(button(dialog, "Import 3 skills")?.disabled).toBe(false);
  await click(button(dialog, "Deselect all"));
  expect(rows(dialog).map((row) => checkbox(row).checked)).toEqual([false, false, false]);
  await click(button(dialog, "Back"));
  expect(dialog.querySelector<HTMLInputElement>("input")!.value).toBe("acme/agent-skills");
});

it("says a source that is only a plugin marketplace is one, hides the actions that fill the field, and makes Add marketplace the primary button", async () => {
  const { dialog, field, sent, onImported, onAddMarketplace } = mount({ inspected: { skills: [], marketplace: true } });
  type(field, "acme/agent-plugins");
  await submit(dialog);
  expect(dialog.textContent).toContain("This source is a plugin marketplace");
  expect(button(dialog, "Choose a folder")).toBeUndefined();
  expect(button(dialog, "Import")).toBeUndefined();
  expect(sent.map((body) => body.type)).toEqual(["inspect_extension_source"]);
  await click(button(dialog, "Add marketplace"));
  expect(onAddMarketplace).toHaveBeenCalledExactlyOnceWith("acme/agent-plugins");
  expect(onImported).not.toHaveBeenCalled();
  expect(sent.map((body) => body.type)).toEqual(["inspect_extension_source"]);
});

it("takes the marketplace note away, and the primary button back to Import, when the source is edited", async () => {
  const { dialog, field } = mount({ inspected: { skills: [], marketplace: true } });
  type(field, "acme/agent-plugins");
  await submit(dialog);
  type(dialog.querySelector<HTMLInputElement>("input")!, "acme/other");
  expect(dialog.textContent).not.toContain("This source is a plugin marketplace");
  expect(button(dialog, "Import")).toBeDefined();
  expect(button(dialog, "Choose a folder")).toBeDefined();
});

it("notes beside the skills that the repository is also a plugin marketplace", async () => {
  const { dialog, field, onAddMarketplace } = mount({ inspected: { skills: SKILLS, marketplace: true } });
  type(field, "acme/both");
  await submit(dialog);
  expect(dialog.textContent).toContain(messageText("en", "settings.extensions.import.marketplaceAlso"));
  await click(button(dialog, "Add marketplace"));
  expect(onAddMarketplace).toHaveBeenCalledExactlyOnceWith("acme/both");
});

it("stays on the source and says nothing was recognised when the source holds nothing", async () => {
  const { dialog, field, sent, onImported } = mount({ inspected: { skills: [], marketplace: false } });
  type(field, "acme/empty");
  await submit(dialog);
  expect(sent.map((body) => body.type)).toEqual(["inspect_extension_source"]);
  expect(onImported).not.toHaveBeenCalled();
  expect(errorAlerts.getSnapshot().map((alert) => alert.error)).toMatchObject([{ code: "extension_not_recognised", params: { path: "acme/empty" } }]);
});

it("writes how many skills were found into a status region as the list shows", async () => {
  fakeTimers();
  const { dialog, field } = mount({ inspected: { skills: SKILLS, marketplace: false } });
  type(field, "acme/agent-skills");
  await submit(dialog);
  await act(async () => {
    vi.advanceTimersByTime(FIRST_WRITE_DELAY_MS);
  });
  expect(dialog.querySelector('[role="status"]')?.textContent).toBe("This source holds 3 skills. Choose which to import.");
});

it("moves focus to Select all as the list shows, without scrolling the body to it", async () => {
  const { dialog, field } = mount({ inspected: { skills: SKILLS, marketplace: false } });
  type(field, "acme/agent-skills");
  const focus = vi.spyOn(HTMLElement.prototype, "focus");
  await submit(dialog);
  expect(document.activeElement).toBe(button(dialog, "Select all"));
  const toggle = button(dialog, "Select all");
  expect(focus.mock.calls.some((call, index) => focus.mock.contexts[index] === toggle && call[0]?.preventScroll === true)).toBe(true);
  focus.mockRestore();
});

it("leaves focus where it is when a skills import is refused, rather than returning it to Select all", async () => {
  const { dialog, field } = mount({ inspected: { skills: SKILLS, marketplace: false }, refuseSkills: true });
  type(field, "acme/agent-skills");
  await submit(dialog);
  await click(checkbox(rows(dialog)[0]));
  const primary = button(dialog, "Import 1 skill")!;
  primary.focus();
  await submit(dialog);
  expect(errorAlerts.getSnapshot()).toHaveLength(1);
  expect(document.activeElement).not.toBe(button(dialog, "Select all"));
});

const TRUNCATED_LIST = "so only some of its skills are listed";
const TRUNCATED_NONE = "no skill was found in the part searched";

it("notes above the skills found that the search ran out of budget, and announces it after the count", async () => {
  fakeTimers();
  const { dialog, field } = mount({ inspected: { skills: SKILLS, marketplace: false, truncated: true } });
  type(field, "acme/huge");
  await submit(dialog);
  expect(dialog.textContent).toContain(TRUNCATED_LIST);
  expect(rows(dialog)).toHaveLength(3);
  await act(async () => {
    vi.advanceTimersByTime(FIRST_WRITE_DELAY_MS);
  });
  const said = dialog.querySelector('[role="status"]')?.textContent ?? "";
  expect(said.indexOf("This source holds 3 skills.")).toBe(0);
  expect(said).toContain(TRUNCATED_LIST);
});

it("stays on the source with the no-skill note under the buttons when the search found none before it ran out of budget, until the source is edited", async () => {
  fakeTimers();
  const { dialog, field, onImported } = mount({ inspected: { skills: [], marketplace: false, truncated: true } });
  type(field, "acme/huge");
  await submit(dialog);
  expect(dialog.textContent).toContain(TRUNCATED_NONE);
  expect(dialog.textContent).not.toContain(TRUNCATED_LIST);
  expect(dialog.textContent!.indexOf("Choose a folder")).toBeLessThan(dialog.textContent!.indexOf(TRUNCATED_NONE));
  expect(button(dialog, "Import")).toBeDefined();
  expect(errorAlerts.getSnapshot()).toEqual([]);
  expect(onImported).not.toHaveBeenCalled();
  await act(async () => {
    vi.advanceTimersByTime(FIRST_WRITE_DELAY_MS);
  });
  expect(dialog.querySelector('[role="status"]')?.textContent).toContain(TRUNCATED_NONE);
  type(dialog.querySelector<HTMLInputElement>("input")!, "acme/huge/skills");
  expect(dialog.textContent).not.toContain(TRUNCATED_NONE);
});

it("shows both notes for a truncated marketplace, with Add marketplace as the primary, the folder buttons kept and no claim that nothing can be imported", async () => {
  fakeTimers();
  const { dialog, field, onAddMarketplace } = mount({ inspected: { skills: [], marketplace: true, truncated: true } });
  type(field, "acme/huge-plugins");
  await submit(dialog);
  expect(dialog.textContent).toContain(messageText("en", "settings.extensions.import.marketplaceOnlyTruncated"));
  expect(dialog.textContent).not.toContain(messageText("en", "settings.extensions.import.marketplaceOnly"));
  expect(dialog.textContent).toContain(TRUNCATED_NONE);
  expect(button(dialog, "Choose a folder")).toBeDefined();
  await act(async () => {
    vi.advanceTimersByTime(FIRST_WRITE_DELAY_MS);
  });
  const said = dialog.querySelector('[role="status"]')?.textContent ?? "";
  expect(said).toContain("plugin marketplace");
  expect(said).toContain(TRUNCATED_NONE);
  await click(button(dialog, "Add marketplace"));
  expect(onAddMarketplace).toHaveBeenCalledExactlyOnceWith("acme/huge-plugins");
});

it("offers a folder and a zip archive in the local daemon's desktop window, and fills the field with what is chosen", async () => {
  const { platform, pickArchive, pickDirectory } = desktop();
  const { dialog, field } = mount({ platform });
  expect(dialog.querySelectorAll('[aria-haspopup="menu"]')).toHaveLength(0);
  await click(button(dialog, "Choose a zip archive"));
  await settle();
  expect(pickArchive).toHaveBeenCalledExactlyOnceWith({ title: "Choose a zip archive", filterName: "Zip archives", initialPath: "~" });
  expect(field.value).toBe("/Users/me/Downloads/code-review.zip");
  await click(button(dialog, "Choose a folder"));
  await settle();
  expect(pickDirectory).toHaveBeenCalledOnce();
  expect(field.value).toBe("/Users/me/code/review-skill");
});

it.each([
  ["a browser", {}],
  ["a remote daemon's window", { platform: desktop().platform, isLocal: false }],
])("offers only a folder, an archive's path being typed, in %s", (_where, setting) => {
  const { dialog } = mount(setting);
  expect(button(dialog, "Choose a folder")).toBeDefined();
  expect(button(dialog, "Choose a zip archive")).toBeUndefined();
});

it("keeps the source as typed, and raises the daemon's refusal, when the inspection of it fails", async () => {
  const onImported = vi.fn();
  const daemon = testDaemon({
    request: async () => {
      throw daemonError("extension_marketplace_fetch_failed", { source: "acme/missing", detail: "not found" });
    },
  });
  mountHost(<ImportExtensionDialog onImported={onImported} onAddMarketplace={() => {}} onClose={() => {}} />, { daemon });
  const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
  type(dialog.querySelector<HTMLInputElement>("input")!, "acme/missing");
  await submit(dialog);
  expect(onImported).not.toHaveBeenCalled();
  expect(dialog.querySelector<HTMLInputElement>("input")!.value).toBe("acme/missing");
  expect(errorAlerts.getSnapshot().map((alert) => alert.error)).toMatchObject([{ code: "extension_marketplace_fetch_failed", params: { source: "acme/missing" } }]);
});
