// @vitest-environment jsdom
import { expect, it, onTestFinished, vi } from "vitest";

import { format, type Translate } from "../i18n/catalog";
import { composerSendKey, sessionComposerEnabled } from "../composer/composerSetting";
import { runInBackground } from "../lifecycle/runInBackground";
import { showMenuBarIcon } from "../lifecycle/showMenuBarIcon";
import { accentColor } from "../preferences/accentColor";
import type { SettingsSection } from "../protocol";
import { sessionOrderPreference } from "../store";
import { terminalFontSize } from "../terminal/terminalFontSize";
import { terminalScrollSpeed } from "../terminal/terminalScrollSpeed";
import { markdownStyle } from "../viewer/markdown/markdownStyle";
import { applyClientSettings, clientSettingsOf, clientSettingValues, documentClientSettings, heldClientSettings } from "./clientSettings";

const HOST = { modifier: "meta" } as const;
const DESKTOP = { backgroundRun: true, menuBarIcon: true };
const BROWSER = { backgroundRun: false, menuBarIcon: false };
const ALL: SettingsSection[] = ["general", "appearance", "agent_behavior", "git", "keyboard_shortcuts", "cleanup"];
const FILE = { appearance: "dark", markdown_style: "github", terminal_font_size: 18, terminal_scroll_speed: 1.5, run_in_background: true, show_menu_bar_icon: false, session_composer: true };

it("holds the session order, composer switch and send key of the General section and, only where its platform has them, the background running and menu bar icon, and the appearance, Markdown style, terminal font size and scroll speed of the Appearance section", () => {
  onTestFinished(() => {
    accentColor.set("blue");
    markdownStyle.set("tailwind");
    terminalFontSize.set(15);
    terminalScrollSpeed.set(1);
    runInBackground.set(false);
    showMenuBarIcon.set(true);
    sessionComposerEnabled.set(false);
    composerSendKey.set("enter");
    sessionOrderPreference.set({ sessions: "status", activeProjects: "status", inactiveProjects: "name" });
  });
  sessionComposerEnabled.set(true);
  composerSendKey.set("primary_enter");
  accentColor.set("green");
  markdownStyle.set("latex");
  terminalFontSize.set(20);
  terminalScrollSpeed.set(2);
  runInBackground.set(true);
  showMenuBarIcon.set(false);
  sessionOrderPreference.set({ sessions: "started", activeProjects: "used", inactiveProjects: "used" });
  const appearance = { appearance: "light", accent_color: "green", markdown_style: "latex", terminal_font_size: 20, terminal_scroll_speed: 2 };
  const order = { session_order: { sessions: "started", active_projects: "used", inactive_projects: "used" }, session_composer: true, composer_send_key: "primary_enter" };
  const window = { run_in_background: true, show_menu_bar_icon: false };
  expect(heldClientSettings({ appearance: "light" }, DESKTOP, ALL)).toEqual({ ...appearance, ...order, ...window });
  expect(heldClientSettings({ appearance: "light" }, BROWSER, ALL)).toEqual({ ...appearance, ...order });
  expect(heldClientSettings({ appearance: "light" }, DESKTOP, ["general"])).toEqual({ ...order, ...window });
  expect(heldClientSettings({ appearance: "light" }, DESKTOP, ["appearance"])).toEqual(appearance);
  expect(heldClientSettings({ appearance: "light" }, DESKTOP, ["git", "keyboard_shortcuts"])).toEqual({});
});

it("takes from a document the values this client can stand behind and nothing else", () => {
  expect(clientSettingsOf(FILE, DESKTOP)).toEqual(FILE);
  // A browser has no background running, or menu bar icon.
  expect(clientSettingsOf(FILE, BROWSER)).toEqual({ appearance: "dark", markdown_style: "github", terminal_font_size: 18, terminal_scroll_speed: 1.5, session_composer: true });
  expect(clientSettingsOf({ appearance: "sepia", markdown_style: "word", terminal_font_size: "big", terminal_scroll_speed: "fast", run_in_background: "yes", show_menu_bar_icon: "no", session_composer: "on" }, DESKTOP)).toEqual({});
  for (const settings of [undefined, null, 7, "dark", {}]) expect(clientSettingsOf(settings, DESKTOP), String(settings)).toEqual({});
  expect(documentClientSettings({ settings: FILE }, BROWSER)).toEqual({ appearance: "dark", markdown_style: "github", terminal_font_size: 18, terminal_scroll_speed: 1.5, session_composer: true });
  expect(documentClientSettings({ settings: null }, BROWSER)).toEqual({});
  expect(documentClientSettings(undefined, BROWSER)).toEqual({});
});

it("applies a known accent on its own and keeps it when the next import has none this client knows", () => {
  onTestFinished(() => accentColor.set("blue"));
  const setAppearance = vi.fn();
  applyClientSettings(clientSettingsOf({ accent_color: "black" }, BROWSER), setAppearance);
  expect(accentColor.get()).toBe("black");
  for (const settings of [{}, { accent_color: "rose" }, { accent_color: "future" }, { accent_color: null }, { accent_color: 1 }]) {
    expect(documentClientSettings({ settings }, BROWSER)).toEqual({});
    applyClientSettings(clientSettingsOf(settings, BROWSER), setAppearance);
    expect(accentColor.get()).toBe("black");
  }
  expect(setAppearance).not.toHaveBeenCalled();
});

it("takes the composer's send key from a document only when it is one this client knows", () => {
  expect(clientSettingsOf({ composer_send_key: "primary_enter" }, BROWSER)).toEqual({ composer_send_key: "primary_enter" });
  expect(clientSettingsOf({ composer_send_key: "enter" }, DESKTOP)).toEqual({ composer_send_key: "enter" });
  for (const composer_send_key of ["tab", "Enter", true, null, 1]) expect(clientSettingsOf({ composer_send_key }, BROWSER), String(composer_send_key)).toEqual({});
});

it("applies the composer's send key it is given and leaves it as it is otherwise", () => {
  onTestFinished(() => composerSendKey.set("enter"));
  applyClientSettings({}, vi.fn());
  expect(composerSendKey.get()).toBe("enter");
  applyClientSettings({ composer_send_key: "primary_enter" }, vi.fn());
  expect(composerSendKey.get()).toBe("primary_enter");
});

it("words the composer's send key as the keyboard names it, isolated: Enter, or the primary modifier with Enter", () => {
  const t = ((key: string) => ({ "settings.shortcuts.key.enter": "Enter", "settings.shortcuts.key.ctrl": "Ctrl" })[key] ?? key) as Translate;
  const line = (value: "enter" | "primary_enter", current: "enter" | "primary_enter", modifier: "meta" | "control") =>
    clientSettingValues(t, { composer_send_key: value }, { composer_send_key: current }, { modifier }, "en");
  expect(line("primary_enter", "enter", "meta")).toEqual([{ field: "composer_send_key", label: "settings.composerSendKey.label", value: "\u2068⌘ Enter\u2069", current: "\u2068Enter\u2069" }]);
  expect(line("enter", "primary_enter", "control")).toEqual([{ field: "composer_send_key", label: "settings.composerSendKey.label", value: "\u2068Enter\u2069", current: "\u2068Ctrl Enter\u2069" }]);
});

it("holds a document's terminal font size within the range this client offers", () => {
  expect(clientSettingsOf({ terminal_font_size: 4 }, BROWSER)).toEqual({ terminal_font_size: 10 });
  expect(clientSettingsOf({ terminal_font_size: 99 }, BROWSER)).toEqual({ terminal_font_size: 24 });
  expect(clientSettingsOf({ terminal_font_size: 15.6 }, BROWSER)).toEqual({ terminal_font_size: 16 });
  for (const terminal_font_size of [null, "15", NaN, {}]) expect(clientSettingsOf({ terminal_font_size }, BROWSER), String(terminal_font_size)).toEqual({});
});

it("holds a document's terminal scroll speed within the range and steps this client offers", () => {
  expect(clientSettingsOf({ terminal_scroll_speed: 0 }, BROWSER)).toEqual({ terminal_scroll_speed: 0.25 });
  expect(clientSettingsOf({ terminal_scroll_speed: 0.1 }, BROWSER)).toEqual({ terminal_scroll_speed: 0.25 });
  expect(clientSettingsOf({ terminal_scroll_speed: 99 }, BROWSER)).toEqual({ terminal_scroll_speed: 3 });
  expect(clientSettingsOf({ terminal_scroll_speed: 1.6 }, BROWSER)).toEqual({ terminal_scroll_speed: 1.5 });
  expect(clientSettingsOf({ terminal_scroll_speed: 2 }, BROWSER)).toEqual({ terminal_scroll_speed: 2 });
  for (const terminal_scroll_speed of [-1, null, "2", NaN, Infinity, {}, true]) expect(clientSettingsOf({ terminal_scroll_speed }, BROWSER), String(terminal_scroll_speed)).toEqual({});
});

it("takes the parts of a session order this client knows, and none where it knows no part", () => {
  expect(clientSettingsOf({ session_order: { sessions: "started", active_projects: "used", inactive_projects: "name" } }, BROWSER)).toEqual({
    session_order: { sessions: "started", activeProjects: "used", inactiveProjects: "name" },
  });
  expect(clientSettingsOf({ session_order: { sessions: "oldest", active_projects: "name", inactive_projects: "status" } }, BROWSER)).toEqual({ session_order: { activeProjects: "name" } });
  for (const session_order of [{ sessions: "oldest" }, {}, null, 7]) expect(clientSettingsOf({ session_order }, BROWSER), String(session_order)).toEqual({});
});

it("applies what it is given and leaves the rest as it is", () => {
  onTestFinished(() => {
    markdownStyle.set("tailwind");
    terminalFontSize.set(15);
    terminalScrollSpeed.set(1);
    runInBackground.set(false);
    showMenuBarIcon.set(true);
    sessionComposerEnabled.set(false);
  });
  const setAppearance = vi.fn();
  applyClientSettings({ markdown_style: "newsprint", terminal_font_size: 12 }, setAppearance);
  expect(markdownStyle.get()).toBe("newsprint");
  expect(terminalFontSize.get()).toBe(12);
  expect(terminalScrollSpeed.get()).toBe(1);
  expect(runInBackground.get()).toBe(false);
  expect(showMenuBarIcon.get()).toBe(true);
  expect(sessionComposerEnabled.get()).toBe(false);
  expect(setAppearance).not.toHaveBeenCalled();
  applyClientSettings({ appearance: "dark", run_in_background: true, show_menu_bar_icon: false, session_composer: true }, setAppearance);
  expect(setAppearance).toHaveBeenCalledExactlyOnceWith("dark");
  expect(runInBackground.get()).toBe(true);
  expect(showMenuBarIcon.get()).toBe(false);
  expect(sessionComposerEnabled.get()).toBe(true);
  expect(markdownStyle.get()).toBe("newsprint");
  expect(terminalFontSize.get()).toBe(12);
  applyClientSettings({ terminal_scroll_speed: 2.5 }, setAppearance);
  expect(terminalScrollSpeed.get()).toBe(2.5);
  expect(terminalFontSize.get()).toBe(12);
});

it("applies the parts of a session order it is given and leaves the others as they are", () => {
  onTestFinished(() => sessionOrderPreference.set({ sessions: "status", activeProjects: "status", inactiveProjects: "name" }));
  sessionOrderPreference.set({ sessions: "status", activeProjects: "status", inactiveProjects: "name" });
  applyClientSettings({ session_order: { activeProjects: "used" } }, vi.fn());
  expect(sessionOrderPreference.get()).toEqual({ sessions: "status", activeProjects: "used", inactiveProjects: "name" });
});

it("words the terminal font size by the catalog message, with the number in the language's own digits", () => {
  const worded = (language: "en" | "ar") => clientSettingValues(((key, params) => format(language, key, params)) as Translate, { terminal_font_size: 18 }, undefined, HOST, language)[0].value;
  expect(worded("en")).toBe("18 px");
  expect(worded("ar")).toBe(`${new Intl.NumberFormat("ar").format(18)} px`);
});

it("words the terminal scroll speed as a percentage in the language's own format", () => {
  const t = ((key: string) => key) as Translate;
  const worded = (language: string, value: number) => clientSettingValues(t, { terminal_scroll_speed: value }, undefined, HOST, language)[0];
  expect(worded("en", 1.5)).toEqual({ field: "terminal_scroll_speed", label: "settings.terminalScrollSpeed.label", value: "150%" });
  expect(worded("en", 0.25).value).toBe("25%");
  expect(worded("ar", 1.5).value).toBe(new Intl.NumberFormat("ar", { style: "percent" }).format(1.5));
});

it("words each value as its settings page does, with the one this client has where given", () => {
  const t = ((key: string, params?: { size: number }) => (params ? `${key}:${params.size}` : key)) as Translate;
  expect(clientSettingValues(t, { appearance: "dark", markdown_style: "github", terminal_font_size: 18, terminal_scroll_speed: 1.5, run_in_background: false, show_menu_bar_icon: true, session_composer: true }, undefined, HOST, "en")).toEqual([
    { field: "appearance", label: "settings.theme.label", value: "settings.theme.dark" },
    { field: "markdown_style", label: "settings.markdownStyle.label", value: "GitHub", lang: "en" },
    { field: "terminal_font_size", label: "settings.terminalFontSize.label", value: "configuration.import.value.pixels:18" },
    { field: "terminal_scroll_speed", label: "settings.terminalScrollSpeed.label", value: "150%" },
    { field: "run_in_background", label: "settings.background.label", value: "configuration.import.value.off" },
    { field: "show_menu_bar_icon", label: "settings.menuBarIcon.label", value: "configuration.import.value.on" },
    { field: "session_composer", label: "settings.composer.label", value: "configuration.import.value.on" },
  ]);
  expect(clientSettingValues(t, { markdown_style: "github" }, { markdown_style: "tailwind", appearance: "light" }, HOST, "en")).toEqual([
    { field: "markdown_style", label: "settings.markdownStyle.label", value: "GitHub", lang: "en", current: "Tailwind", currentLang: "en" },
  ]);
  expect(clientSettingValues(t, {}, undefined, HOST, "en")).toEqual([]);
});

it("leaves the language to the daemon: a document's is no client setting, and nothing here applies one", () => {
  const settings = { interface_language: "ja" };
  expect(clientSettingsOf(settings, DESKTOP)).toEqual({});
  expect(heldClientSettings({ appearance: "light" }, DESKTOP, ALL)).not.toHaveProperty("interface_language");
});
