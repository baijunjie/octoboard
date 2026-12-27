#!/usr/bin/env node
// `pnpm --filter @octoboard/ios generate`: writes everything the Xcode project is built from that is not committed,
// then the project itself. The build and test scripts run it first; run it alone before opening the project in Xcode.
//
// - `Generated/identity.yml`: the application name from `config/app.json`, included by `project.yml`.
// - `project.local.yml`: the developer's own settings, copied from `project.local.example.yml` when missing.
// - `Generated/Resources/Shared.xcstrings`: the strings the app shares with the desktop window, converted from the UI's
//   catalogs (`shared-strings.mjs`) for the keys `Localization/shared-keys.json` names or matches (its `patterns`, `*`
//   for one segment) and each built-in provider's
//   label (`provider.<id>.label`), shown with its mark.
// - `Generated/Resources/SharedArguments.json`: the names of the arguments each of those strings takes, in order, for
//   a caller that holds its values by name.
// - `Generated/Resources/PluralMessages.json`: those of the strings whose form follows a count.
// - `Generated/Resources/HostWords.json`: the words of the daemon's host (its operating system's name, its Trash and
//   settings app, in each form a language asks for) for every value the daemon can announce, per language, with the
//   host fact each word is read from.
// - `Generated/Resources/DaemonCodes.json`: what wording a daemon code needs beyond its message (the rule choosing its
//   variant, the params naming an account, whether it nests a failure and shows that failure's remedy, whether it has
//   a remedy line of its own or is worded by its summary beside the system's text, the remedy its alert gives, whether
//   it states only its cause or is a notice to acknowledge), from the UI's `errors/codes.ts`.
// - `Generated/Resources/Brand.xcassets`: the UI theme's accent colour, each built-in provider's mark and colour, the agent
//   picker's mark of Automatic among them (`AutomaticMenuMark`), the account picker's (`AutomaticAccountMenuMark`) and
//   the blank one (`BlankMenuMark`), the session status glyphs' images and colours (`StatusGlyph/`,
//   `status-glyphs.mjs`), and the launch screen's mascot and wordmark (`LaunchLogo`) and taglines (`LaunchTagline/`,
//   both `launch-logo.mjs`).
// - `Generated/Resources/LaunchScreen.storyboard` (English) and `LaunchScreen-<language>.storyboard`:
//   `Launch/LaunchScreen.storyboard` with that language's tagline, for each language of `Launch/taglines.json`.
// - `Generated/Resources/StatusGlyphs.json`: how each status's glyph is drawn from those images and colours, and the
//   motions it runs, read from the desktop window's `StatusIcon` and stylesheets (`status-glyphs.mjs`).
// - The Lucide action icons listed in Icons/*.json in that catalog, their license in Generated/Resources and their
//   matching LucideIcon.generated.swift in OctoboardFeatures.
// - `Generated/Sources/Brand.generated.swift`: the ids of the providers with a mark and of those with a colour.
// - `Generated/Sources/AppConfig.generated.swift`: the links, license and copyright About shows, from `config/app.json`.
// - `Packages/OctoboardKit/Native/OctoboardDirect.xcframework` and `Generated/Resources/DirectLicenses.txt`
//   for device and simulator builds (left out with `--no-project`).
// - `Octoboard.xcodeproj`, by XcodeGen from `project.yml` (left out with `--no-project`).
import { cpSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { appleLocalization } from "../../desktop/scripts/native-localizations.mjs";
import { colorSet, cssVariable, hexToSrgb, markImageSet, markSvg, menuGlyphFiles, oklchToSrgb } from "./brand-assets.mjs";
import { appearanceColorSet, buildStatusGlyphs, glyphImageSet } from "./status-glyphs.mjs";
import { launchLogoFiles, launchStoryboard, launchStoryboardName, taglineFiles } from "./launch-logo.mjs";
import { generateIconSource, iconDrawings, iconNames, license } from "./lucide.mjs";
import { argumentNames, keysMatching, pluralMessages, stringCatalog } from "./shared-strings.mjs";
import { helperSource, variantRule } from "./variant-rules.mjs";
import { requireTools, run } from "./toolchain.mjs";

const iosDir = fileURLToPath(new URL("..", import.meta.url));
const generatedDir = path.join(iosDir, "Generated");
const APP_CONFIG = new URL("../../../config/app.json", import.meta.url);
const UI_PACKAGE = new URL("../../../packages/ui/package.json", import.meta.url);
const UI_CATALOG = new URL("../../../packages/ui/src/i18n/catalog.ts", import.meta.url);
const UI_PLATFORM_TERMS = new URL("../../../packages/ui/src/i18n/platformTerms.ts", import.meta.url);
const UI_PROVIDER_REGISTRY = new URL("../../../packages/ui/src/providers/registry.ts", import.meta.url);
const UI_AGENT_MARKS = new URL("../../../packages/ui/src/providers/agentMarks.ts", import.meta.url);
const UI_CODES = new URL("../../../packages/ui/src/errors/codes.ts", import.meta.url);
const UI_CAUSES = new URL("../../../packages/ui/src/errors/causes.ts", import.meta.url);
const BRAND_LOCKUP = new URL("../../../assets/branding/logo-brand-h.png", import.meta.url);
// The UI's stylesheet imports this theme of HeroUI (`@heroui/styles/themes/default`), which declares the accent.
const ACCENT_THEME = "dist/themes/default/variables.css";

const json = (file) => JSON.parse(readFileSync(file, "utf8"));
const write = (file, content) => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, typeof content === "string" || Buffer.isBuffer(content) ? content : `${JSON.stringify(content, null, 2)}\n`);
};

/** Loads the UI's TypeScript modules as its own bundler does, `import.meta.env` and JSON imports included. */
async function loadUiModules() {
  const { runnerImport } = await import("vite");
  const uiDir = fileURLToPath(new URL(".", UI_PACKAGE));
  const load = async (url) => (await runnerImport(fileURLToPath(url), { configFile: false, root: uiDir, mode: "production", logLevel: "error" })).module;
  const [catalog, platformTerms, agentMarks, registry, codes] = await Promise.all([load(UI_CATALOG), load(UI_PLATFORM_TERMS), load(UI_AGENT_MARKS), load(UI_PROVIDER_REGISTRY), load(UI_CODES)]);
  return { catalog, platformTerms, agentMarks, registry, codes };
}

/** The global placeholders whose value is the same everywhere (the application's and the products' names), filled at
 * generation. `{osName}` and the platform words name things of a host: those of the daemon's host the app fills when
 * it shows the message (`daemonHostWord`), the others it is given as arguments. */
function constantPlaceholders({ catalog, platformTerms }) {
  const hostWords = new Set(["osName", ...platformTerms.PLATFORM_PARAM_NAMES]);
  const names = [...catalog.PROVIDER_PARAM_NAMES, ...catalog.CORE_PARAM_NAMES].filter((name) => !hostWords.has(name));
  return Object.fromEntries(names.map((name) => [name, catalog.globalParam(name, "en")]));
}

/** The words of the daemon's host the app fills itself when it shows a message, from the host the daemon announces
 * (`HostInfo`), as the desktop's `platformTerms` fills them from `snapshot.host`: the operating system's name, and the
 * Trash a removal there moves things to and the settings app a setting there is changed in, in any form or capital a
 * language asks for. `platformParamBase` is `platformTerms.ts`'s. */
export function daemonHostWord(platformParamBase) {
  return (name) => name === "osName" || ["trash", "hostSettings"].includes(platformParamBase(name));
}

/** The host facts each daemon host word is read from, with every value the daemon can announce for it, by the name
 * the desktop's `PlatformHost` gives that value (the protocol's `recycle_bin` is `recycleBin`). */
const DAEMON_HOST_FACTS = { trash: ["trash", "recycleBin"], hostSettings: ["systemSettings", "settings"] };

/** The text of each daemon host word the messages in `keys` ask for (`daemonHostWord`), in every language, for each
 * value of the host fact it is read from, as the text of a JSON object `{ facts, words }`: `facts` names, per word, the
 * fact of `HostInfo` it is read from (`os`, `trash` or `settings`), and `words` is `{ language: { name: { value: text }
 * } }` keyed by Apple's localization identifier, `osName` keyed by operating system. The app fills a message's host
 * words from it with what the connected daemon announced. */
export function hostWords(keys, catalogs, { platformTerms, localization, isHostWord }) {
  const names = new Set();
  for (const key of keys) {
    for (const messages of Object.values(catalogs)) {
      const message = messages[key];
      if (message === undefined) continue;
      for (const text of typeof message === "string" ? [message] : Object.values(message)) {
        for (const [, name] of text.matchAll(/\{(\w+)\}/g)) if (isHostWord(name)) names.add(name);
      }
    }
  }
  const sorted = [...names].sort();
  const facts = Object.fromEntries(sorted.map((name) => [name, name === "osName" ? "os" : platformTerms.platformParamBase(name) === "hostSettings" ? "settings" : "trash"]));
  const words = {};
  for (const language of Object.keys(catalogs)) {
    const entry = {};
    for (const name of sorted) {
      if (name === "osName") {
        entry[name] = Object.fromEntries(["macos", "linux", "windows"].map((os) => [os, platformTerms.osName({ os, terms: {} })]));
        continue;
      }
      const base = platformTerms.platformParamBase(name);
      const fact = base === "hostSettings" ? "settings" : base;
      entry[name] = Object.fromEntries(DAEMON_HOST_FACTS[base].map((value) => {
        const host = { os: "macos", terms: { trash: "trash", settings: "systemSettings", menuBarIcon: "menuBar" } };
        return [value, platformTerms.platformParam(name, language, host, { os: "macos", terms: { [fact]: value } })];
      }));
    }
    words[localization(language)] = entry;
  }
  return `${JSON.stringify({ facts, words }, null, 2)}\n`;
}

/** The host the platform's vocabulary words are taken for: macOS, the system closest to Apple's other platforms, whose
 * words the UI's catalogs were written in. */
const VOCABULARY_HOST = { os: "macos", terms: { trash: "trash", settings: "systemSettings", menuBarIcon: "menuBar" } };

/** A vocabulary word a translation asks for where the English message does not (`{appWindow}`, `{appWindowAcc}`,
 * ...), in `language`, as on macOS; `undefined` for any other placeholder, which stays refused. */
export function vocabularyWord(platformTerms) {
  // Windows' Developer Mode is the same word on every host, so it is filled here too.
  const names = new Set([...platformTerms.VOCABULARY_PARAM_NAMES, "developerMode"]);
  return (name, language) =>
    names.has(platformTerms.platformParamBase(name))
      ? platformTerms.platformParam(name, language, VOCABULARY_HOST, VOCABULARY_HOST)
      : undefined;
}

/** The daemon code a message key words (`daemon.<code>`, or a variant `daemon.<code>.<variant>…`, or a provider's own
 * code, which is its key), as the longest code of `codes` the key starts with; `undefined` for any other key. */
export function codeOfKey(key, codes) {
  const segments = key.startsWith("daemon.") ? key.slice("daemon.".length).split(".") : key.split(".");
  for (let length = segments.length; length > 0; length -= 1) {
    const code = segments.slice(0, length).join(".");
    if (Object.hasOwn(codes, code)) return code;
  }
  return undefined;
}

/** The placeholders filled at generation for `key`: the global ones; for a provider's own message
 * (`provider.<id>.<name>`) the provider's name as `{agent}` and the literal references its module gives that message
 * (a file name, a command), as the desktop window's `ProviderMessage` fills them; and for a daemon code's message the
 * fixed words the desktop's `codes.ts` gives the code (`uiParams`: `PATH`, `~/`, `Enter`, an example), so they have
 * one source. Setting descriptions use the module's setting references (such as the instructions file). A provider's
 * own remedy (`provider.<id>.<code>.remedy`) also takes the literals its module gives every
 * remedy (`recoveryReferences`), as the desktop's `ProviderRemedyGuidance` fills them. `codes` is `codes.ts`'s
 * `CODES`. */
export function keyConstants(base, english, providerReferences, codes = {}, recoveryReferences = () => ({}), settingReferences = () => ({})) {
  return (key) => {
    const code = codeOfKey(key, codes);
    const fixed = (code !== undefined && codes[code].uiParams) || {};
    const match = /^provider\.([^.]+)\.(.+)$/.exec(key);
    if (!match) return { ...base, ...fixed };
    const [, id, name] = match;
    const label = english[`provider.${id}.label`];
    const setting = /^setting\.([^.]+)\.description$/.exec(name);
    const literals = setting ? settingReferences(id, setting[1]) : {};
    const remedy = name.endsWith(".remedy") ? recoveryReferences(id) : {};
    return { ...base, ...fixed, ...(typeof label === "string" ? { agent: label } : {}), ...providerReferences(id, name), ...literals, ...remedy };
  };
}

/** What the app needs of each daemon code to word it as the desktop's `daemonMessage` does, from `codes.ts`'s `CODES`,
 * as the text of a JSON object keyed by code, listing only the codes that need any: `variant`, the rule choosing the
 * message variant (`daemon.<code>.<variant>`) from the params and the host's operating system, derived from the code's
 * `variantOf` (`variant-rules.mjs`; `causesSource` is the text of the UI's `errors/causes.ts`, whose helpers it may
 * call); `defaultAccountParams`, the params that name an account and show the default one by its localized name;
 * `nested`, whether the code's `reason_code` names a failure whose own words are its `reason`, and `failureAndRemedy`,
 * whether that failure's remedy line stands for the code's own (`nested: "failureAndRemedy"`); `recoveryLine`, whether
 * the code has a remedy line of its own (`<message key>.recovery`); `detailsApart`, whether it is always worded by its
 * summary, the rest of what its message says being its `<message key>.details`; `summaryForDetail`, whether a failure
 * carrying the system's text (`detail`), shown apart, is worded by its summary (`detailBlock`, unless
 * `summaryForDetail` is false);
 * `detailBlock`, whether that `detail` is the system's text a failure's details show;
 * `detailFromEnd`, whether that output opens at its last lines;
 * `recordIds`, the params that hold a record's id, which the desktop shows by the record's name; `failureNotice`, whether
 * a session notice of the code is a failure, shown as an error alert; `alertTitle`, whether the code has an alert title
 * of its own (`daemon.<code>.alertTitle`); `detailLabel`, whether its `detail` is text the user wrote, handed back under
 * the label `daemon.<code>.detailLabel`; and what the desktop's `classifyError` reads of a code: `recovery`, the remedy
 * its alert gives (`error.recovery.<recovery>`, or a provider's `provider.<id>.<code>.remedy`), `causeOnly`, whether it
 * states only its cause, with no remedy, `acknowledgedNotice`, whether it is a notice to acknowledge, no failure
 * (`acknowledgedVariants` names the variants that are where the code itself is a failure), and
 * `hostPathGone`, whether it says a file or folder is gone (`hostPathRecovery`). */
export function daemonCodes(codes, causesSource = "") {
  const records = {};
  for (const [code, record] of Object.entries(codes).sort(([a], [b]) => a.localeCompare(b))) {
    const entry = {};
    let rule;
    try {
      rule = variantRule(record.variantOf, record.variantOf ? helperSource(record.variantOf, causesSource) : "", Object.keys(record.variants ?? {}));
    } catch (error) {
      throw new Error(`${code}: ${error.message}`, { cause: error });
    }
    if (rule) entry.variant = rule;
    if (record.defaultAccountParams?.length) entry.defaultAccountParams = [...record.defaultAccountParams];
    if (record.nested !== undefined) entry.nested = true;
    if (record.nested === "failureAndRemedy") entry.failureAndRemedy = true;
    if (record.recoveryLine) entry.recoveryLine = true;
    if (record.detailsApart) entry.detailsApart = true;
    if (record.detailBlock) entry.detailBlock = true;
    if (record.detailBlock && record.detailFromEnd) entry.detailFromEnd = true;
    if (record.detailBlock && record.summaryForDetail !== false) entry.summaryForDetail = true;
    if (record.recordIds?.length) entry.recordIds = [...record.recordIds];
    if (record.failureNotice) entry.failureNotice = true;
    if (record.alertTitle) entry.alertTitle = true;
    if (record.detailLabel) entry.detailLabel = true;
    if (record.recovery) entry.recovery = record.recovery;
    if (record.causeOnly) entry.causeOnly = true;
    if (record.acknowledgedNotice) entry.acknowledgedNotice = true;
    const acknowledged = Object.entries(record.variants ?? {}).filter(([, facets]) => facets.acknowledgedNotice).map(([variant]) => variant);
    if (acknowledged.length > 0) entry.acknowledgedVariants = acknowledged.sort();
    if (record.hostPathGone) entry.hostPathGone = true;
    if (Object.keys(entry).length > 0) records[code] = entry;
  }
  return `${JSON.stringify(records, null, 2)}\n`;
}

function writeBrand(agentMarks, registry, statusGlyphs, lucide) {
  const assets = path.join(generatedDir, "Resources/Brand.xcassets");
  rmSync(assets, { recursive: true, force: true });
  write(path.join(assets, "Contents.json"), { info: { author: "xcode", version: 1 } });
  const uiRequire = createRequire(fileURLToPath(UI_PACKAGE));
  const heroui = path.dirname(uiRequire.resolve("@heroui/styles/package.json"));
  const accent = cssVariable(readFileSync(path.join(heroui, ACCENT_THEME), "utf8"), "--accent");
  write(path.join(assets, "AccentColor.colorset/Contents.json"), colorSet(oklchToSrgb(accent)));
  const ids = Object.keys(agentMarks.AGENT_MARKS).sort();
  for (const namespace of ["AgentMark", "AgentMenuMark"]) {
    const menu = namespace === "AgentMenuMark";
    write(path.join(assets, namespace, "Contents.json"), { info: { author: "xcode", version: 1 }, properties: { "provides-namespace": true } });
    for (const id of ids) {
      const mark = agentMarks.AGENT_MARKS[id];
      const folder = path.join(assets, namespace, `${id}.imageset`);
      write(path.join(folder, `${id}.svg`), markSvg(mark, { menu }));
      if (menu && mark.fill === "currentColor") write(path.join(folder, "dark.svg"), markSvg(mark, { menu, dark: true }));
      write(path.join(folder, "Contents.json"), markImageSet(mark, `${id}.svg`, { menu }));
    }
  }
  write(path.join(assets, "AgentColour/Contents.json"), { info: { author: "xcode", version: 1 }, properties: { "provides-namespace": true } });
  const coloured = ids.filter((id) => registry.providerColour(id));
  for (const id of coloured) {
    const { light, dark } = registry.providerColour(id);
    write(path.join(assets, `AgentColour/${id}.colorset/Contents.json`), appearanceColorSet({ light: hexToSrgb(light), dark: hexToSrgb(dark) }));
  }
  write(path.join(generatedDir, "Sources/Brand.generated.swift"), [
    "// Generated by `pnpm --filter @octoboard/ios generate` from the UI's provider modules. Do not edit.",
    "",
    "/// The ids of the built-in providers whose marks the asset catalog holds, as `AgentMark/<id>`.",
    "enum GeneratedBrand {",
    `  static let agentMarkIDs = [${ids.map((id) => JSON.stringify(id)).join(", ")}]`,
    "  /// The ids of those with a colour of their own, as `AgentColour/<id>`; the others draw in the text colour.",
    `  static let agentColourIDs = [${coloured.map((id) => JSON.stringify(id)).join(", ")}]`,
    "}",
    "",
  ].join("\n"));
  write(path.join(assets, "Lucide/Contents.json"), { info: { author: "xcode", version: 1 }, properties: { "provides-namespace": true } });
  for (const [name, svg] of Object.entries(lucide)) {
    write(path.join(assets, `Lucide/${name}.imageset/${name}.svg`), svg);
    write(path.join(assets, `Lucide/${name}.imageset/Contents.json`), glyphImageSet(`${name}.svg`));
  }
  // The agent picker's Automatic stands among the agents' menu marks, so it is drawn at their size, and so is the account
  // picker's. Accounts whose agent's plan quota is not read have no usage bar and take a blank mark of that size, which
  // keeps the names in line; beside usage bars the app draws the mark on a canvas as wide as theirs (`AccountMenuMark`).
  const blank = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path fill="none" d="M0 0h24v24H0z"/></svg>\n';
  const menuMarks = [
    ["AutomaticMenuMark", lucide.bot, "bot.svg"],
    ["AutomaticAccountMenuMark", lucide["key-round"], "key-round.svg"],
    ["BlankMenuMark", blank, "blank.svg"],
  ];
  for (const [name, svg, filename] of menuMarks) {
    for (const [file, content] of Object.entries(menuGlyphFiles(svg, filename))) {
      write(path.join(assets, `${name}.imageset`, file), content);
    }
  }
  copyFileSync(license, path.join(generatedDir, "Resources/lucide-icons.txt"));

  write(path.join(assets, "StatusGlyph/Contents.json"), { info: { author: "xcode", version: 1 }, properties: { "provides-namespace": true } });
  for (const [name, svg] of Object.entries(statusGlyphs.images)) {
    write(path.join(assets, `StatusGlyph/${name}.imageset/${name}.svg`), svg);
    write(path.join(assets, `StatusGlyph/${name}.imageset/Contents.json`), glyphImageSet(`${name}.svg`));
  }
  for (const [token, colours] of Object.entries(statusGlyphs.colours)) {
    write(path.join(assets, `StatusGlyph/${token}.colorset/Contents.json`), appearanceColorSet(colours));
  }
  write(path.join(generatedDir, "Resources/StatusGlyphs.json"), statusGlyphs.description);
}

/** The launch screen: its images, and a storyboard for each language with a tagline, named apart: the system does not
 * look for a launch storyboard in the language's `.lproj`. */
function writeLaunchScreen() {
  const resources = path.join(generatedDir, "Resources");
  const assets = path.join(resources, "Brand.xcassets");
  const writeSet = (name, files) => {
    for (const [file, content] of Object.entries(files)) write(path.join(assets, `${name}.imageset`, file), content);
  };
  writeSet("LaunchLogo", launchLogoFiles(readFileSync(fileURLToPath(BRAND_LOCKUP))));
  write(path.join(assets, "LaunchTagline/Contents.json"), { info: { author: "xcode", version: 1 }, properties: { "provides-namespace": true } });
  // A language that has lost its tagline must not keep a storyboard that names it.
  for (const file of readdirSync(resources).filter((name) => name.endsWith(".storyboard"))) rmSync(path.join(resources, file));
  const storyboard = readFileSync(path.join(iosDir, "Launch/LaunchScreen.storyboard"), "utf8");
  for (const [language, tagline] of Object.entries(json(path.join(iosDir, "Launch/taglines.json")))) {
    writeSet(`LaunchTagline/${language}`, taglineFiles(tagline));
    write(path.join(resources, `${launchStoryboardName(language)}.storyboard`), launchStoryboard(storyboard, language));
  }
}

/** The Swift source of what About shows from the application configuration `config`. */
export function appConfigSource(config) {
  const string = (value) => JSON.stringify(String(value));
  return [
    "// Generated by `pnpm --filter @octoboard/ios generate` from config/app.json. Do not edit.",
    "",
    "/// What About shows of the application, from the repository's application configuration.",
    "enum GeneratedAppConfig {",
    `  static let websiteURL = ${string(config.websiteUrl)}`,
    `  static let repositoryURL = ${string(config.repositoryUrl)}`,
    `  static let issueURL = ${string(config.issueUrl)}`,
    `  static let license = ${string(config.license)}`,
    `  static let copyrightYear = ${string(config.copyrightYear)}`,
    `  static let author = ${string(config.author.name)}`,
    "}",
    "",
  ].join("\n");
}

/** Keep the iOS name of the session view in every shared message that names it. */
export function iosWording(catalog, language) {
  const terms = {
    "zh-CN": ["对话视窗", "会话视窗"],
    "zh-TW": ["對話視窗", "工作階段視窗"],
  }[language];
  if (!terms) return catalog;
  const wording = (text) => text.replaceAll(...terms);
  return Object.fromEntries(Object.entries(catalog).map(([key, message]) => [
    key,
    typeof message === "string"
      ? wording(message)
      : Object.fromEntries(Object.entries(message).map(([form, text]) => [form, wording(text)])),
  ]));
}

// SwiftPM validates every binary target even on hosts that only use the C headers.
function stageDirect() {
  run(process.execPath, [path.resolve(iosDir, "../../packages/direct/scripts/build.mjs")], { cwd: iosDir });
  const bundle = "OctoboardDirect.xcframework";
  const destination = path.join(iosDir, "Packages/OctoboardKit/Native", bundle);
  rmSync(destination, { recursive: true, force: true });
  cpSync(path.resolve(iosDir, "../../target/direct-ios", bundle), destination, { recursive: true });
}

export async function generate({ project = true } = {}) {
  const config = json(APP_CONFIG);
  const { name } = config;
  write(path.join(generatedDir, "Sources/AppConfig.generated.swift"), appConfigSource(config));
  write(path.join(generatedDir, "identity.yml"), `# Generated from config/app.json. Do not edit.\nsettings:\n  base:\n    OCTOBOARD_APP_NAME: ${JSON.stringify(name)}\n`);
  const local = path.join(iosDir, "project.local.yml");
  if (!existsSync(local)) copyFileSync(path.join(iosDir, "project.local.example.yml"), local);

  const modules = await loadUiModules();
  const { keys: listed, patterns = [] } = json(path.join(iosDir, "Localization/shared-keys.json"));
  const catalogs = Object.fromEntries(Object.entries(modules.catalog.CATALOGS)
    .filter(([, catalog]) => catalog)
    .map(([language, catalog]) => [language, iosWording(catalog, language)]));
  const providerLabels = Object.keys(modules.agentMarks.AGENT_MARKS).map((id) => `provider.${id}.label`);
  const keys = [...new Set([...listed, ...keysMatching(patterns, catalogs.en), ...providerLabels])];
  const constants = keyConstants(constantPlaceholders(modules), catalogs.en, modules.registry.providerReferences, modules.codes.CODES, (id) => modules.registry.providerPresentation(id)?.recoveryReferences ?? {}, modules.registry.settingReferences);
  const runtime = daemonHostWord(modules.platformTerms.platformParamBase);
  write(path.join(generatedDir, "Resources/Shared.xcstrings"), stringCatalog(keys, catalogs, { constants, localization: appleLocalization, vocabulary: vocabularyWord(modules.platformTerms), runtime }));
  write(path.join(generatedDir, "Resources/SharedArguments.json"), argumentNames(keys, catalogs, { constants, runtime }));
  write(path.join(generatedDir, "Resources/PluralMessages.json"), pluralMessages(keys, catalogs));
  write(path.join(generatedDir, "Resources/HostWords.json"), hostWords(keys, catalogs, { platformTerms: modules.platformTerms, localization: appleLocalization, isHostWord: runtime }));
  write(path.join(generatedDir, "Resources/DaemonCodes.json"), daemonCodes(modules.codes.CODES, readFileSync(fileURLToPath(UI_CAUSES), "utf8")));
  const names = iconNames();
  writeBrand(modules.agentMarks, modules.registry, await buildStatusGlyphs(), await iconDrawings(names));
  writeLaunchScreen();
  generateIconSource(names);

  if (project) {
    requireTools(["xcodegen"]);
    stageDirect();
    const direct = path.resolve(iosDir, "../../target/direct-ios");
    const { packages, texts } = json(path.join(direct, "licenses.json"));
    if (!packages.length || packages.some((entry) => !entry.texts.length || entry.texts.some((id) => !texts[id]))) {
      throw new Error("Missing Direct dependency notices");
    }
    const entries = packages.map((entry) => [entry.name, entry.version, entry.license, entry.texts.map((id) => id + 1).join(", ")].join("\t"));
    const notices = texts.map((text, id) => "[" + (id + 1) + "]\n" + text);
    write(path.join(generatedDir, "Resources/DirectLicenses.txt"), [entries.join("\n"), ...notices].join("\n\n"));
    run("xcodegen", ["generate", "--quiet", "--spec", path.join(iosDir, "project.yml")], { cwd: iosDir });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  if (process.argv.includes("--direct-only")) stageDirect();
  else generate({ project: !process.argv.includes("--no-project") }).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
