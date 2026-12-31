import { afterEach, expect, it } from "vitest";

import { CATALOGS, format, messageText, placeholderNames, splitPlaceholders, type Message, type MessageKey } from "./catalog";
import { appConfig } from "../appConfig";
import { browserHost } from "../platform/host";
import { MAC_HOST, WINDOWS_HOST } from "../test/hosts";
import { LANGUAGES, type Language } from "./languages";
import { en } from "./messages/en";
import { MACOS_MENU_KEYS } from "../statusItem/macosMenuKeys";
import { announceHost, PLATFORM_TERMS, platformParam, platformParamBase, type PlatformHost, VOCABULARY_PARAM_NAMES } from "./platformTerms";

it("fills placeholders and selects the plural form", () => {
  const previous = CATALOGS.en;
  try {
    CATALOGS.en = { ...previous, "rail.waiting": { one: "single:{count}", other: "multiple:{count}" }, "menu.about": "{appName}" };
    expect(format("en", "rail.waiting", { count: 1 })).toBe("single:1");
    expect(format("en", "rail.waiting", { count: 1200 })).toBe("multiple:1,200");
    expect(format("en", "menu.about")).toBe(appConfig.name);
  } finally {
    CATALOGS.en = previous;
  }
});

it("isolates global brand names in plain RTL messages without putting controls in the catalog", () => {
  expect(messageText("ar", "menu.quit")).not.toMatch(/[\u2068\u2069]/);
  expect(format("ar", "menu.quit")).toContain(`\u2068${appConfig.name}\u2069`);
});

it("lists the placeholders of a message, over every plural form of it", () => {
  expect(placeholderNames("menu.about")).toEqual(["appName"]);
  expect(placeholderNames("daemon.push_in_progress")).toEqual([]);
  expect([...new Set(placeholderNames("daemon.account_has_running_sessions"))].sort()).toEqual(["count", "name", "trash"]);
  expect([...new Set(placeholderNames("daemon.account_in_use.both"))].sort()).toEqual(["count", "name"]);
});

it("uses English plural rules when a catalog or message is unavailable", () => {
  const french = CATALOGS.fr;
  const englishZero = format("en", "rail.waiting", { count: 0 });
  expect(englishZero).not.toBe(format("en", "rail.waiting", { count: 1 }));
  const registered = Object.hasOwn(CATALOGS, "fr");
  try {
    // French treats zero as singular; the English fallback must use its own plural rules.
    CATALOGS.fr = undefined;
    expect(format("fr", "rail.waiting", { count: 0 })).toBe(englishZero);
    CATALOGS.fr = { ...french, "rail.waiting": undefined };
    expect(format("fr", "rail.waiting", { count: 0 })).toBe(englishZero);
  } finally {
    if (registered) CATALOGS.fr = french;
    else delete CATALOGS.fr;
  }
});

it.each([0, 1, 2, 73866303])("places the formatted context size into the selected message for a total of %i", (count) => {
  for (const language of ["en", "zh-CN"] as const) {
    const tokens = count.toLocaleString(language);
    const params = { count, tokens };
    const message = CATALOGS[language]?.["session.context.heading"];
    if (!message || typeof message === "string") throw new Error("Missing plural context-size message");
    const category = new Intl.PluralRules(language).select(count);
    expect(format(language, "session.context.heading", params)).toBe((message[category] ?? message.other).replace("{tokens}", tokens));
  }
});

it("registers a complete catalog for every offered language", () => {
  expect(Object.keys(CATALOGS).sort()).toEqual([...LANGUAGES].sort());
  const keys = Object.keys(en).sort();
  for (const [language, catalog] of Object.entries(CATALOGS)) {
    expect(Object.keys(catalog).sort(), language).toEqual(keys);
    for (const [key, message] of Object.entries(catalog)) {
      for (const form of formsOf(message)) {
        // The separator is intentionally empty in languages with no space after a sentence.
        if (key === "common.sentenceSeparator") continue;
        expect(form.trim().length, `${language} ${key}`).toBeGreaterThan(0);
      }
    }
  }
});

it("never writes the product name into a catalog's key or message, which only `{appName}` brings in", () => {
  expect(appConfig.name.length).toBeGreaterThan(0);
  const offending: string[] = [];
  for (const [language, catalog] of Object.entries(CATALOGS) as [Language, Record<string, Message>][]) {
    for (const [key, message] of Object.entries(catalog)) {
      if (key.includes(appConfig.name)) offending.push(`${language} ${key} (key)`);
      for (const form of formsOf(message)) {
        if (form.includes(appConfig.name)) offending.push(`${language} ${key}: ${form}`);
      }
    }
  }
  expect(offending).toEqual([]);
});

it("words Restart App without the product name in every language, while the native menu's Hide and Quit still carry it", () => {
  for (const [language, catalog] of Object.entries(CATALOGS) as [Language, Record<string, Message>][]) {
    for (const key of ["menu.restart", "statusItem.restart", "statusItem.macos.open", "statusItem.macos.quit", "statusItem.macos.updatesCheck", "statusItem.macos.updatesCheckVersion", "statusItem.macos.openInBrowser", "statusItem.macos.disconnect", "statusItem.macos.updateAvailable", "statusItem.macos.status.waitingUser", "statusItem.macos.status.paused", "statusItem.macos.status.done", "statusItem.macos.status.idle", "statusItem.macos.quota", "statusItem.macos.downloading"] as const) for (const form of formsOf(catalog[key]!)) expect(form, `${language} ${key}`).not.toContain("{appName}");
    for (const key of ["menu.about", "menu.hide", "menu.quit"]) {
      expect(formsOf(catalog[key]!).some((form) => form.includes("{appName}")), `${language} ${key}`).toBe(true);
    }
  }
});

const translated = Object.entries(CATALOGS).filter(([language]) => language !== "en") as [
  Language,
  Record<string, Message>,
][];

function formsOf(message: Message): string[] {
  return typeof message === "string" ? [message] : Object.values(message);
}

/** The placeholders of a message's text; a platform word asked for in a form or capitalised counts as the plain one,
 * which is how the English message names it. */
function placeholdersOf(text: string): Set<string> {
  return new Set(splitPlaceholders(text).filter((_, index) => index % 2 === 1).map((name) => platformParamBase(name) ?? name));
}

it("gives each plural message exactly the categories its language needs", () => {
  for (const [language, catalog] of translated) {
    const categories = new Intl.PluralRules(language).resolvedOptions().pluralCategories.sort();
    for (const [key, message] of Object.entries(catalog)) {
      if (typeof message === "string") continue;
      expect(Object.keys(message).sort(), `${language} ${key}`).toEqual(categories);
    }
  }
});

it("gives each macOS menu variant the placeholders and plural categories of the sentence-case line it replaces, in every language", () => {
  for (const [language, catalog] of Object.entries(CATALOGS) as [Language, Record<string, Message>][]) {
    for (const [source, variant] of Object.entries(MACOS_MENU_KEYS)) {
      const sourceForms = formsOf(catalog[source]!);
      const variantForms = formsOf(catalog[variant]!);
      expect(typeof catalog[variant], `${language} ${variant}`).toBe(typeof catalog[source]);
      if (typeof catalog[source] !== "string") expect(Object.keys(catalog[variant] as object).sort(), `${language} ${variant}`).toEqual(Object.keys(catalog[source] as object).sort());
      expect(variantForms.map((form) => [...placeholdersOf(form)].sort()), `${language} ${variant}`).toEqual(sourceForms.map((form) => [...placeholdersOf(form)].sort()));
    }
  }
});

it("keeps every translated message's placeholders those of the English one", () => {
  for (const [language, catalog] of translated) {
    for (const [key, message] of Object.entries(catalog)) {
      const english = en[key as MessageKey] as Message;
      const expected = new Set(formsOf(english).flatMap((form) => [...placeholdersOf(form)]));
      for (const form of formsOf(message)) {
        const actual = placeholdersOf(form);
        // A plural form may leave out `{count}` (a word for "one" needs no number), but never add one.
        const required = typeof message === "string" ? expected : new Set([...expected].filter((name) => name !== "count"));
        const missing = [...required].filter((name) => !actual.has(name));
        // A vocabulary word needs no caller, and a language asks for one where English words the thing alike on every system.
        const extra = [...actual].filter((name) => !expected.has(name) && !(VOCABULARY_PARAM_NAMES as readonly string[]).includes(name));
        expect({ missing, extra }, `${language} ${key}`).toEqual({
          missing: [],
          extra: [],
        });
      }
    }
  }
});

// The gallery names a change row by `git.row`'s text and lets whatever follows it be (`Ui.changeRow`),
// so a language that reorders a placeholder in another form would leave its rows unfindable there.
// The forms are the other `git.row` messages that carry the status.
it("begins every form of a change row's name with the plain one", () => {
  const forms = (Object.keys(en) as MessageKey[]).filter((key) => /^git\.row\./.test(key) && String(en[key]).includes("{status}"));
  expect(forms.length).toBeGreaterThan(0);
  for (const language of Object.keys(CATALOGS) as Language[]) {
    const plain = messageText(language, "git.row");
    for (const key of forms) {
      expect(messageText(language, key).slice(0, plain.length), `${language} ${key}`).toBe(plain);
    }
  }
});

// The gallery names a session row by what precedes its agent and status (`Ui.session`), which is the
// title's own prefix only while `{title}` comes first.
it("puts a session row's title before its agent and status", () => {
  for (const language of Object.keys(CATALOGS) as Language[]) {
    for (const key of ["sidebar.session.ariaLabel", "sidebar.session.ariaLabelPinned"] as const) {
      const text = messageText(language, key);
      const title = text.indexOf("{title}");
      expect(title, `${language} ${key}`).toBeGreaterThanOrEqual(0);
      expect(title, `${language} ${key}`).toBeLessThan(text.indexOf("{agent}"));
      expect(title, `${language} ${key}`).toBeLessThan(text.indexOf("{status}"));
    }
  }
});

// The hosts a message can be shown on: the platform words are filled from the host the shell announced.
const LINUX_HOST: PlatformHost = browserHost("Linux x86_64");
const HOSTS: [string, PlatformHost][] = [["macOS", MAC_HOST], ["Windows", WINDOWS_HOST], ["Linux", LINUX_HOST]];

afterEach(() => announceHost(MAC_HOST));

it("fills every platform word a message uses, in every language, for every host", () => {
  for (const [hostName, host] of HOSTS) {
    announceHost(host);
    for (const [language, catalog] of Object.entries(CATALOGS) as [Language, Record<string, Message>][]) {
      for (const [key, message] of Object.entries(catalog)) {
        for (const form of formsOf(message)) {
          for (const name of splitPlaceholders(form).filter((_, index) => index % 2 === 1)) {
            if (platformParamBase(name) === undefined) continue;
            const text = platformParam(name, language, host);
            expect(text?.trim().length, `${hostName} ${language} ${key} {${name}}`).toBeGreaterThan(0);
            expect(text, `${hostName} ${language} ${key} {${name}}`).not.toMatch(/[{}]/);
          }
        }
        // Nothing is left unfilled: the placeholders still in the text are the caller's, which this test does not pass.
        const left = splitPlaceholders(format(language, key as MessageKey, { count: 2 })).filter((_, index) => index % 2 === 1);
        for (const name of left) expect(platformParamBase(name) ?? (name === "osName" ? name : undefined), `${hostName} ${language} ${key} {${name}}`).toBeUndefined();
      }
    }
  }
});

it("has the terms every host asks for in every language", () => {
  for (const language of LANGUAGES) {
    for (const [hostName, host] of HOSTS) {
      for (const key of [host.terms.trash, host.terms.settings, host.terms.menuBarIcon, "windowsSettings", "developerMode"] as const) {
        expect(PLATFORM_TERMS[language][key], `${hostName} ${language} ${key}`).toBeTruthy();
      }
    }
  }
});
