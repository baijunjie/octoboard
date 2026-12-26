// @vitest-environment jsdom
import { act } from "react";
import { setInteractionModality } from "react-aria";
import { describe, expect, it, onTestFinished, vi } from "vitest";

import { partSelector } from "../primitives";
import { AFTER_FOCUS_MOVE_DELAY_MS } from "../components/announce/StatusAnnouncer";
import { errorDetails, errorDetailsTrigger, withoutErrorDetails } from "../components/alerts/detailsTestSupport";
import { workspaceOf, MACOS_MACHINE, projectOf } from "../fixtures/builders";
import { composerSendKey, sessionComposerEnabled } from "../composer/composerSetting";
import { isolate } from "../i18n/isolate";
import { setLanguage } from "../i18n/language";
import { runInBackground } from "../lifecycle/runInBackground";
import { showMenuBarIcon } from "../lifecycle/showMenuBarIcon";
import type { SavedConfigurationFile } from "../platform";
import { accentColor } from "../preferences/accentColor";
import { themeChoice } from "../preferences/theme";
import type { ConfigurationDocument, Event, ClientRequestBody } from "../protocol";
import { shortcutOverrides } from "../shortcuts/store";
import type { State } from "../store";
import { resetTerminalFontSize, terminalFontSize } from "../terminal/terminalFontSize";
import { DEFAULT_TERMINAL_SCROLL_SPEED, terminalScrollSpeed } from "../terminal/terminalScrollSpeed";
import { markdownStyle } from "../viewer/markdown/markdownStyle";
import { ExportConfigurationDialog, exportFileName } from "./ExportConfigurationDialog";
import { documentSettings, mountDialog, press } from "./testSupport";
import { fakeTimers, runOutTimers } from "../test/clock";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const main = workspaceOf("c-main", "Main");
const DOCUMENT: ConfigurationDocument = { format: "octoboard-configuration", version: 6, exported_by: null, settings: null, workspaces: [] };
const exported = (_body: ClientRequestBody): Promise<Event> => Promise.resolve({ type: "configuration_exported", id: null, document: DOCUMENT });

type Save = (name: string, text: string) => Promise<SavedConfigurationFile | undefined>;

const mount = (save = vi.fn<Save>(async (name) => ({ kind: "saved", name })), inHand: typeof main | null = main, capabilities: Parameters<typeof mountDialog>[4] = {}) => {
  const mounted = mountDialog(
    (onClose) => <ExportConfigurationDialog workspace={inHand ?? undefined} onClose={onClose} />,
    exported,
    { save, open: vi.fn() },
    { host: OFFERS_PROJECTS },
    capabilities,
  );
  return { ...mounted, save };
};

/** A daemon that exports only the projects a request lists, as the daemon of this version says it does. */
const OFFERS_PROJECTS = MACOS_MACHINE.host;

const text = () => document.body.textContent ?? "";

it("opens with focus on the Export button, since it has no text field", () => {
  act(() => setInteractionModality("pointer"));
  mount();
  expect(document.activeElement?.textContent).toBe("Export");
});

const pathsBox = () => document.body.querySelector<HTMLInputElement>("input[type=checkbox]")!;

it("leaves full project paths out by default, with no warning about them, before any request is made", () => {
  const { sent } = mount();
  expect(pathsBox().checked).toBe(false);
  expect(pathsBox().labels?.[0]?.textContent).toBe("Include full project paths");
  expect(text()).toContain("Once checked, the file records each project's full directory path");
  expect(text()).not.toContain("The file contains project paths");
  expect(document.body.querySelector(partSelector.alert)).toBeNull();
  expect(sent()).toEqual([]);
});

const hint = () => document.getElementById(pathsBox().getAttribute("aria-describedby")!.split(" ")[0]!)!;

it("warns under the option, while it is checked, that the file carries project paths and what they may reveal", async () => {
  mount();
  await act(async () => pathsBox().click());
  const alert = document.body.querySelector<HTMLElement>(partSelector.alert)!;
  expect(alert).not.toBeNull();
  expect(alert.textContent).toContain("The file contains project paths");
  expect(alert.textContent).toContain("Project paths can reveal details such as your user name and folder names.");
  expect(alert.textContent).toContain("Share the file only with people you trust.");
  // A warning about the choice, not about state: no mark beside the option, and the checkbox is named by its label
  // alone.
  expect(document.body.querySelector("button[data-status-mark]")).toBeNull();
  expect(pathsBox().labels?.[0]?.textContent).toBe("Include full project paths");
  // Under the option: after its note.
  expect(hint().compareDocumentPosition(alert) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  await act(async () => pathsBox().click());
  expect(document.body.querySelector(partSelector.alert)).toBeNull();
});

it("reaches a screen-reader user: described by the checkbox while checked, and spoken once after the tick", async () => {
  fakeTimers();
  mount();
  const box = pathsBox();
  expect(box.getAttribute("aria-describedby")!.split(" ")).toHaveLength(1);
  await act(async () => box.click());
  expect(pathsBox()).toBe(box);
  const alert = document.body.querySelector<HTMLElement>(partSelector.alert)!.parentElement!;
  expect(box.getAttribute("aria-describedby")!.split(" ")).toEqual([hint().id, alert.id]);
  // Held back while the checkbox's own new state is spoken.
  expect(alert.querySelector("[role=alert]")).toBeNull();
  await act(async () => void vi.advanceTimersByTime(AFTER_FOCUS_MOVE_DELAY_MS));
  const spoken = alert.querySelector("[role=alert]")!;
  expect(spoken.textContent).toContain("The file contains project paths.");
  expect(spoken.textContent).toContain("Project paths can reveal details such as your user name and folder names.");
  expect(spoken.textContent).not.toContain("Share the file only with people you trust.");
  await act(async () => box.click());
  expect(box.getAttribute("aria-describedby")!.split(" ")).toEqual([hint().id]);
});

it("describes the option by its state, the note outside the checkbox's label", async () => {
  mount();
  expect(hint().textContent).toContain("Once checked, the file records each project's full directory path");
  expect(pathsBox().closest("label")!.contains(hint())).toBe(false);
  await act(async () => pathsBox().click());
  expect(hint().textContent).toBe("An import first looks for each project at its recorded full path.");
});

it("asks for the paths only when the box is checked", async () => {
  const mounted = mount();
  await act(async () => pathsBox().click());
  await press("Export");
  expect(mounted.sent()).toEqual([{ type: "export_configuration", workspace: "c-main", workspaces: "one", projects: [], settings_sections: [], include_accounts: false, include_connectors: false, include_paths: true }]);
});

it.each([
  { scope: undefined, sent: { type: "export_configuration", workspace: "c-main", workspaces: "one", projects: [], settings_sections: [], include_accounts: false, include_connectors: false, include_paths: false } },
  { scope: "All workspaces and their projects", sent: { type: "export_configuration", workspaces: "all", settings_sections: [], include_accounts: false, include_connectors: false, include_paths: false } },
  // With no workspace, something else must be chosen for there to be anything to export.
  { scope: "Do not export workspaces", sent: { type: "export_configuration", workspaces: "none", settings_sections: ["general"], include_accounts: false, include_connectors: false } },
])("asks for the document of the scope chosen: $scope", async ({ scope, sent }) => {
  const mounted = mount();
  if (scope) {
    const radio = Array.from(document.body.querySelectorAll<HTMLInputElement>("input[type=radio]")).find(
      (input) => input.labels?.[0]?.textContent === scope,
    );
    await act(async () => radio?.click());
  }
  if (sent.workspaces === "none") await act(async () => box("General").click());
  await press("Export");
  expect(mounted.sent()).toEqual([sent]);
});

it("offers no single workspace where there is none in hand", () => {
  mount(undefined, null);
  const labels = Array.from(document.body.querySelectorAll<HTMLInputElement>("input[type=radio]")).map((input) => input.labels?.[0]?.textContent);
  expect(labels).toEqual(["All workspaces and their projects", "Do not export workspaces"]);
  expect(radio("All workspaces and their projects").checked).toBe(true);
});

const radio = (label: string) =>
  Array.from(document.body.querySelectorAll<HTMLInputElement>("input[type=radio]")).find((input) => input.labels?.[0]?.textContent === label)!;
const box = (label: string) =>
  Array.from(document.body.querySelectorAll<HTMLInputElement>("input[type=checkbox]")).find((input) => input.labels?.[0]?.textContent === label)!;
const exportButton = () => Array.from(document.body.querySelectorAll("button")).find((b) => b.textContent === "Export")!;

const SECTIONS = ["General", "Appearance", "Agent behavior", "Git", "Keyboard shortcuts", "Cleanup"];
const OPTIONS = [...SECTIONS, "Include agent accounts", "Include connectors"];

it("offers a checkbox for each Settings section that carries something, named as Settings names it and in Settings order, then one for the Agent accounts and one for the connectors, all unchecked", () => {
  mount();
  expect(Array.from(document.body.querySelectorAll<HTMLInputElement>("input[type=checkbox]"), (input) => input.labels?.[0]?.textContent)).toEqual(["Include full project paths", ...OPTIONS]);
  for (const label of OPTIONS) expect(box(label).checked, label).toBe(false);
});

it("notes under each section what it includes", () => {
  mount();
  const note = (label: string) => document.getElementById(box(label).getAttribute("aria-describedby")!)!.textContent;
  expect(note("Appearance")).toBe("Includes the theme, accent colour, Markdown style, conversation view font size and scroll speed.");
  expect(note("Git")).toContain("default clone directory");
  expect(note("Agent behavior")).toBe(
    "Includes which requests are approved automatically, whether questions are asked as choices, and whether sessions are kept to their own project.",
  );
  expect(note("Keyboard shortcuts")).toBe("Includes the keyboard shortcuts you have changed.");
  expect(note("Include agent accounts")).toContain("login credentials are not included");
  expect(note("Include connectors")).toBe(
    "Includes each connector's server definition, whether it is turned on and its assignment rules. Secret values and OAuth sign-ins are not included; set the secrets and sign in again after importing.",
  );
});

it("sends the connectors on their own flag, and they alone are something to export", async () => {
  const mounted = mount();
  await act(async () => radio("Do not export workspaces").click());
  await act(async () => box("Include connectors").click());
  expect(exportButton().disabled).toBe(false);
  await press("Export");
  expect(mounted.sent()).toEqual([{ type: "export_configuration", workspaces: "none", settings_sections: [], include_accounts: false, include_connectors: true }]);
});

it("notes under General the settings every platform holds", () => {
  const note = () => document.getElementById(box("General").getAttribute("aria-describedby")!)!.textContent;
  mount();
  expect(note()).toBe("Includes language, resuming sessions on start, preventing sleep, the message composer and its send key, closing idle terminals and sorting.");
});

it("notes under General the background run and the host's name for its icon where its platform has them", () => {
  const statusItem = { setMenu: async () => {}, setVisible: async () => {}, onSessionChosen: () => () => {}, onOpened: () => () => {} };
  mount(undefined, main, { backgroundRun: { set: vi.fn(async () => {}) }, statusItem });
  expect(document.getElementById(box("General").getAttribute("aria-describedby")!)!.textContent).toBe(
    "Includes language, resuming sessions on start, running in the background, the notification area icon, preventing sleep, the message composer and its send key, closing idle terminals and sorting.",
  );
});

it("sends the sections checked, in Settings order, and the accounts on their own flag", async () => {
  const mounted = mount();
  await act(async () => box("Cleanup").click());
  await act(async () => box("Include agent accounts").click());
  await act(async () => box("General").click());
  await press("Export");
  expect(mounted.sent()).toEqual([{ type: "export_configuration", workspace: "c-main", workspaces: "one", projects: [], settings_sections: ["general", "cleanup"], include_accounts: true, include_connectors: false, include_paths: false }]);
});

it("keeps Export unavailable while no workspace is exported and no section is checked, whichever one it is", async () => {
  mount();
  await act(async () => radio("Do not export workspaces").click());
  expect(exportButton().disabled).toBe(true);
  for (const label of OPTIONS) {
    await act(async () => box(label).click());
    expect(exportButton().disabled, label).toBe(false);
    await act(async () => box(label).click());
    expect(exportButton().disabled, label).toBe(true);
  }
});

it("keeps the paths option about project paths alone, whatever the accounts choice, and shows and sends it only while workspaces are exported", async () => {
  const mounted = mount();
  const wording = () => hint().textContent;
  const before = wording();
  await act(async () => box("Include agent accounts").click());
  expect(wording()).toBe(before);
  expect(wording()).not.toContain("account");
  await act(async () => pathsBox().click());
  const alert = document.body.querySelector(partSelector.alert)!.textContent;
  expect(alert).toContain("The file contains project paths");
  await act(async () => box("Include agent accounts").click());
  expect(document.body.querySelector(partSelector.alert)!.textContent).toBe(alert);

  // Not shown while no workspace is exported, with or without accounts, and then not sent.
  await act(async () => radio("Do not export workspaces").click());
  expect(box("Include full project paths")).toBeUndefined();
  expect(document.body.querySelector(partSelector.alert)).toBeNull();
  await act(async () => box("Include agent accounts").click());
  expect(box("Include full project paths")).toBeUndefined();
  await press("Export");
  expect(mounted.sent()).toEqual([{ type: "export_configuration", workspaces: "none", settings_sections: [], include_accounts: true, include_connectors: false }]);
});

it("saves the document as the daemon sent it, under a name for the workspace, and says where it went", async () => {
  const mounted = mount();
  await press("Export");
  expect(mounted.save).toHaveBeenCalledExactlyOnceWith("octoboard-Main.json", `${JSON.stringify(DOCUMENT, null, 2)}\n`);
  expect(mounted.notices()).toEqual([`Configuration saved as ${isolate("octoboard-Main.json")}.`]);
  expect(mounted.closed()).toBe(1);
});

const FOCUS = { code: "KeyK", primary: true, shift: true };

/** Exports a document whose settings are the daemon's own (it holds the language `daemon` reports), from a client with
 * `capabilities` having checked the `sections` (every one by default), and returns the settings that were saved. */
async function savedSettings(daemonLanguage: string | undefined, capabilities: Parameters<typeof mountDialog>[4] = {}, sections: string[] = SECTIONS) {
  const full: ConfigurationDocument = { ...DOCUMENT, settings: documentSettings({ auto_pull_repositories: true, ...(daemonLanguage && { interface_language: daemonLanguage }) }) };
  const save = vi.fn<Save>(async (name) => ({ kind: "saved", name }));
  mountDialog((onClose) => <ExportConfigurationDialog onClose={onClose} />, () => Promise.resolve({ type: "configuration_exported", id: null, document: full }), { save, open: vi.fn() }, {}, capabilities);
  // By position: the labels follow the language the test has set. The first checkbox is the paths option.
  const boxes = Array.from(document.body.querySelectorAll<HTMLInputElement>("input[type=checkbox]")).slice(1);
  for (const label of sections) await act(async () => boxes[SECTIONS.indexOf(label)].click());
  // By its type: the label follows the language the test has set.
  await act(async () => document.body.querySelector<HTMLButtonElement>("button[type=submit]")!.click());
  return { saved: JSON.parse(save.mock.calls[0][1]).settings as Record<string, unknown>, full };
}

it("adds this client's changed keyboard shortcuts to a full export, and to nothing else", async () => {
  shortcutOverrides.set({ enterFocusMode: FOCUS });
  onTestFinished(() => shortcutOverrides.set({}));
  const { saved, full } = await savedSettings(undefined);
  expect(saved).toMatchObject({ ...full.settings, keyboard_shortcuts: { enterFocusMode: FOCUS } });
});

/** Gives this client a changed shortcut, the background run on and the Markdown style GitHub, restored when the test ends. */
function holdClientSettings() {
  shortcutOverrides.set({ enterFocusMode: FOCUS });
  runInBackground.set(true);
  accentColor.set("red");
  markdownStyle.set("github");
  terminalFontSize.set(18);
  terminalScrollSpeed.set(2);
  onTestFinished(() => {
    shortcutOverrides.set({});
    runInBackground.set(false);
    accentColor.set("blue");
    markdownStyle.set("tailwind");
    resetTerminalFontSize();
    terminalScrollSpeed.set(DEFAULT_TERMINAL_SCROLL_SPEED);
  });
  return { backgroundRun: { set: vi.fn(async () => {}) } };
}

it("adds the client's session order and background run with General only, not its appearance, Markdown style, terminal font size or scroll speed", async () => {
  const capabilities = holdClientSettings();
  const general = (await savedSettings("de", capabilities, ["General"])).saved;
  expect(general).toMatchObject({ interface_language: "de", run_in_background: true, session_order: { sessions: "status", active_projects: "status", inactive_projects: "name" } });
  expect(general).not.toHaveProperty("markdown_style");
  expect(general).not.toHaveProperty("terminal_font_size");
  expect(general).not.toHaveProperty("terminal_scroll_speed");
  expect(general).not.toHaveProperty("appearance");
  expect(general).not.toHaveProperty("accent_color");
  expect(general).not.toHaveProperty("keyboard_shortcuts");
});

it("adds the client's appearance, Markdown style, terminal font size and scroll speed with Appearance only, and no other section's keys", async () => {
  const capabilities = holdClientSettings();
  const appearance = (await savedSettings("de", capabilities, ["Appearance"])).saved;
  expect(appearance).toMatchObject({ appearance: expect.any(String), accent_color: "red", markdown_style: "github", terminal_font_size: 18, terminal_scroll_speed: 2 });
  expect(appearance).not.toHaveProperty("session_order");
  expect(appearance).not.toHaveProperty("run_in_background");
  expect(appearance).not.toHaveProperty("keyboard_shortcuts");
});

it("adds the general settings of its platform and the keyboard shortcuts only with their sections", async () => {
  shortcutOverrides.set({ enterFocusMode: FOCUS });
  runInBackground.set(true);
  onTestFinished(() => {
    shortcutOverrides.set({});
    runInBackground.set(false);
  });
  const behavior = (await savedSettings(undefined, { backgroundRun: { set: vi.fn(async () => {}) } }, ["General"])).saved;
  expect(behavior.run_in_background).toBe(true);
  expect(behavior).not.toHaveProperty("appearance");
  expect(behavior).not.toHaveProperty("markdown_style");
  expect(behavior).not.toHaveProperty("keyboard_shortcuts");
});

it("adds the keyboard shortcuts, an empty set where none is changed, with the Keyboard shortcuts section alone", async () => {
  const { saved } = await savedSettings(undefined, {}, ["Keyboard shortcuts"]);
  expect(saved.keyboard_shortcuts).toEqual({});
  expect(saved).not.toHaveProperty("appearance");
});

it("adds the appearance and Markdown style this client has to a full export and leaves the language as the daemon holds it", async () => {
  markdownStyle.set("github");
  setLanguage("ja");
  themeChoice.set("dark");
  onTestFinished(() => {
    markdownStyle.set("tailwind");
    setLanguage("en");
    themeChoice.set("system");
  });
  const { saved } = await savedSettings("de");
  expect(saved).toMatchObject({ appearance: "dark", markdown_style: "github", interface_language: "de" });
  // A browser has no background running to report.
  expect(saved).not.toHaveProperty("run_in_background");
});

it("adds the terminal font size this client has to a full export", async () => {
  terminalFontSize.set(20);
  onTestFinished(resetTerminalFontSize);
  expect((await savedSettings("de")).saved.terminal_font_size).toBe(20);
});

it("adds the default terminal font size to a full export when this client has not changed it", async () => {
  expect((await savedSettings("de")).saved.terminal_font_size).toBe(15);
});

it("adds whether this client runs in the background only where its platform has that", async () => {
  runInBackground.set(true);
  onTestFinished(() => runInBackground.set(false));
  const { saved } = await savedSettings(undefined, { backgroundRun: { set: vi.fn(async () => {}) } });
  expect(saved.run_in_background).toBe(true);
});

it("adds whether this client shows the message composer with General", async () => {
  sessionComposerEnabled.set(true);
  onTestFinished(() => sessionComposerEnabled.set(false));
  expect((await savedSettings(undefined, undefined, ["General"])).saved.session_composer).toBe(true);
});

it("adds no message composer choice without General", async () => {
  sessionComposerEnabled.set(true);
  onTestFinished(() => sessionComposerEnabled.set(false));
  expect((await savedSettings(undefined, undefined, ["Appearance"])).saved).not.toHaveProperty("session_composer");
});

it("adds the composer's send key with General", async () => {
  composerSendKey.set("primary_enter");
  onTestFinished(() => composerSendKey.set("enter"));
  expect((await savedSettings(undefined, undefined, ["General"])).saved.composer_send_key).toBe("primary_enter");
});

it("adds no composer send key without General", async () => {
  composerSendKey.set("primary_enter");
  onTestFinished(() => composerSendKey.set("enter"));
  expect((await savedSettings(undefined, undefined, ["Appearance"])).saved).not.toHaveProperty("composer_send_key");
});

it("adds no menu bar icon choice where its platform has no icon", async () => {
  showMenuBarIcon.set(false);
  onTestFinished(() => showMenuBarIcon.set(true));
  expect((await savedSettings(undefined)).saved).not.toHaveProperty("show_menu_bar_icon");
});

it("adds whether this client shows its menu bar icon where its platform has one", async () => {
  showMenuBarIcon.set(false);
  onTestFinished(() => showMenuBarIcon.set(true));
  const statusItem = { setMenu: async () => {}, setVisible: async () => {}, onSessionChosen: () => () => {}, onOpened: () => () => {} };
  expect((await savedSettings(undefined, { statusItem })).saved.show_menu_bar_icon).toBe(false);
});

it("leaves a single workspace's export as the daemon sent it, whatever this client has changed", async () => {
  shortcutOverrides.set({ enterFocusMode: FOCUS });
  markdownStyle.set("github");
  onTestFinished(() => {
    shortcutOverrides.set({});
    markdownStyle.set("tailwind");
  });
  const mounted = mount();
  await press("Export");
  expect(mounted.save).toHaveBeenCalledExactlyOnceWith("octoboard-Main.json", `${JSON.stringify(DOCUMENT, null, 2)}\n`);
});

it("says only that the configuration was downloaded when the platform hands the file over without saying where", async () => {
  const mounted = mount(vi.fn<Save>(async () => ({ kind: "handedOver" })));
  await press("Export");
  expect(mounted.notices()).toEqual(["Configuration downloaded."]);
  expect(mounted.closed()).toBe(1);
});

it("stays open, with no notice, when the save dialog is dismissed", async () => {
  const mounted = mount(vi.fn<Save>(async () => undefined));
  await press("Export");
  expect(mounted.notices()).toEqual([]);
  expect(mounted.closed()).toBe(0);
});

it("shows why a file could not be written in its own words, the system's text behind Error details, and stays open", async () => {
  const mounted = mount(vi.fn<Save>(async () => Promise.reject(new Error("Permission denied (os error 13)"))));
  await press("Export");
  const alert = document.querySelector('[role="alertdialog"]')!;
  // The alert is titled for what failed, not the generic "Error".
  expect(alert.querySelector("h2")?.textContent).toBe("Could not export the configuration");
  expect(errorDetailsTrigger(alert)?.getAttribute("aria-expanded")).toBe("false");
  expect(errorDetails(alert)!.querySelector("pre")?.textContent).toBe("Permission denied (os error 13)");
  const explanation = withoutErrorDetails(alert);
  expect(explanation.textContent).toContain("Could not save the file.");
  expect(explanation.textContent).not.toContain("Permission denied");
  // The remedy is still the one the system's error names.
  expect(explanation.textContent).toContain("Grant Octoboard access");
  expect(mounted.closed()).toBe(0);
});

it("names the file for the application, or for the workspace with what a file name cannot hold taken out", () => {
  expect(exportFileName()).toBe("octoboard-configuration.json");
  expect(exportFileName({ name: "Work / Home: 2\u0007" })).toBe("octoboard-Work Home 2.json");
});

describe("choosing the projects of the workspace exported", () => {
  // Named out of order, and one of another workspace, to show the list is the workspace's own and sorted by name.
  const zeta = projectOf("p-zeta", "c-main", "Zeta", { tags: ["web"] });
  const alpha = projectOf("p-alpha", "c-main", "Alpha", { tags: ["api"] });
  const mid = projectOf("p-mid", "c-main", "Mid");
  const elsewhere = projectOf("p-else", "c-other", "Elsewhere");

  const mountWithProjects = (projects = [zeta, alpha, mid, elsewhere], host: State["host"] = OFFERS_PROJECTS) =>
    mountDialog(
      (onClose) => <ExportConfigurationDialog workspace={main} onClose={onClose} />,
      exported,
      { save: vi.fn<Save>(async (name) => ({ kind: "saved", name })), open: vi.fn() },
      { projects: new Map(projects.map((p) => [p.id, p])), host },
    );

  /** The count that heads the picker, which is the heading its card is named by: the fraction on screen and the sentence
   * beside it for a screen reader. */
  const picker = () => Array.from(document.body.querySelectorAll<HTMLElement>("h3")).find((el) => /^\d+ of \d+ selected$/.test(el.querySelector(".sr-only")?.textContent ?? ""));
  const countText = () => picker()?.querySelector(".sr-only")?.textContent;
  const projectCard = () => document.body.querySelector<HTMLElement>(`section[aria-labelledby="${picker()?.id}"]`);
  const projectBoxes = () => Array.from(projectCard()?.querySelectorAll<HTMLInputElement>("input[type=checkbox]") ?? []);
  const projectBox = (name: string) => projectBoxes().find((b) => b.labels?.[0]?.textContent === name)!;
  const projectsSent = (mounted: ReturnType<typeof mountWithProjects>) => {
    const body = mounted.sent().at(-1);
    return body?.type === "export_configuration" ? body.projects : "not an export";
  };

  it("offers the workspace's projects at once, under a count of them, only while that workspace is exported", async () => {
    mountWithProjects();
    expect(countText()).toBe("3 of 3 selected");
    expect(projectCard()).not.toBeNull();
    expect(projectBoxes().map((b) => b.labels?.[0]?.textContent)).toEqual(["Alpha", "Mid", "Zeta"]);
    expect(projectBoxes().every((b) => b.checked)).toBe(true);
    for (const scope of ["All workspaces and their projects", "Do not export workspaces"]) {
      await act(async () => radio(scope).click());
      expect(picker(), scope).toBeUndefined();
    }
    await act(async () => radio("Workspace Main and its projects").click());
    expect(picker()).toBeDefined();
  });

  it("sits right under the workspace's option, inside the radio group, before the other options", () => {
    mountWithProjects();
    const group = document.body.querySelector("[role=radiogroup]")!;
    const frame = projectCard()!;
    expect(group.contains(frame)).toBe(true);
    const follows = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(follows(radio("Workspace Main and its projects"), frame)).toBe(true);
    expect(follows(frame, radio("All workspaces and their projects"))).toBe(true);
  });

  it("keeps arrow keys pressed in the picker to its own controls, leaving the workspace's option chosen", async () => {
    mountWithProjects();
    const arrow = (target: Element, key: string) =>
      act(async () => void target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })));
    for (const key of ["ArrowDown", "ArrowUp", "ArrowRight", "ArrowLeft"]) {
      await arrow(projectBox("Mid"), key);
      expect(radio("Workspace Main and its projects").checked, key).toBe(true);
    }
    // The radio group itself still moves on them, so the checks above are not vacuous.
    radio("Workspace Main and its projects").focus();
    await arrow(radio("Workspace Main and its projects"), "ArrowDown");
    expect(radio("All workspaces and their projects").checked).toBe(true);
  });

  // A daemon released before the choice exports every project whatever a request lists, and says nothing of it.
  const { export_projects: _sent, ...hostWithoutField } = OFFERS_PROJECTS;
  it.each([
    { host: "no host yet", state: null },
    { host: "a host that does not say", state: hostWithoutField as unknown as State["host"] },
    { host: "a host that says it does not", state: { ...OFFERS_PROJECTS, export_projects: false } },
  ])("offers no choice of projects and asks for none where the daemon has $host, though a workspace and projects are in hand", async ({ state }) => {
    const mounted = mountWithProjects(undefined, state);
    expect(picker()).toBeUndefined();
    expect(radio("Workspace Main and its projects").checked).toBe(true);
    await press("Export");
    const [request] = mounted.sent();
    expect(request).toEqual({ type: "export_configuration", workspace: "c-main", workspaces: "one", settings_sections: [], include_accounts: false, include_connectors: false, include_paths: false });
    expect(request).not.toHaveProperty("projects");
  });

  it("offers nothing to choose for a workspace with no projects, and asks for none", async () => {
    const mounted = mountWithProjects([elsewhere]);
    expect(picker()).toBeUndefined();
    await press("Export");
    expect(projectsSent(mounted)).toEqual([]);
  });

  it("asks for every project of the workspace by default, ids in the order of their names, and none of another workspace's", async () => {
    const mounted = mountWithProjects();
    await press("Export");
    expect(projectsSent(mounted)).toEqual(["p-alpha", "p-mid", "p-zeta"]);
  });

  it("asks for the projects left checked, and for none once all are unchecked", async () => {
    const mounted = mountWithProjects();
    await act(async () => projectBox("Mid").click());
    expect(countText()).toBe("2 of 3 selected");
    await press("Export");
    expect(projectsSent(mounted)).toEqual(["p-alpha", "p-zeta"]);
    await act(async () => projectBox("Alpha").click());
    await act(async () => projectBox("Zeta").click());
    await press("Export");
    expect(projectsSent(mounted)).toEqual([]);
  });

  it("keeps what was left out while another scope is chosen in between", async () => {
    const mounted = mountWithProjects();
    await act(async () => projectBox("Alpha").click());
    await act(async () => radio("All workspaces and their projects").click());
    await act(async () => radio("Workspace Main and its projects").click());
    expect(countText()).toBe("2 of 3 selected");
    await press("Export");
    expect(projectsSent(mounted)).toEqual(["p-mid", "p-zeta"]);
  });

  it("chooses a project added while the dialog is open, and keeps one left out left out", async () => {
    const mounted = mountWithProjects();
    await act(async () => projectBox("Mid").click());
    const added = projectOf("p-beta", "c-main", "Beta");
    await act(async () => mounted.store.setState((state) => ({ projects: new Map([...state.projects, [added.id, added]]) })));
    expect(countText()).toBe("3 of 4 selected");
    expect(projectBox("Beta").checked).toBe(true);
    await press("Export");
    expect(projectsSent(mounted)).toEqual(["p-alpha", "p-beta", "p-zeta"]);
  });

  it("still exports a checked project the filter hides, and leaves out an unchecked one it hides", async () => {
    fakeTimers();
    const mounted = mountWithProjects();
    await act(async () => projectBox("Zeta").click());
    await act(async () => void document.body.querySelector<HTMLButtonElement>('button[aria-label="Filter projects"]')!.click());
    const field = document.querySelector<HTMLInputElement>('input[aria-label="Project name contains"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, "mid");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    runOutTimers();
    expect(projectBoxes().map((b) => b.labels?.[0]?.textContent)).toEqual(["Mid"]);
    expect(countText()).toBe("2 of 3 selected");
    await press("Export");
    expect(projectsSent(mounted)).toEqual(["p-alpha", "p-mid"]);
  });
});
