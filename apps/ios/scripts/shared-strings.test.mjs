import assert from "node:assert/strict";
import { test } from "node:test";
import { argumentNames, catalogEntry, keysMatching, messageArguments, stringCatalog } from "./shared-strings.mjs";

const constants = { appName: "Octoboard" };
const localization = (language) => ({ "zh-CN": "zh-Hans" })[language] ?? language;
const options = { constants, localization };

test("a plain message keeps its text, fills the constants and numbers its arguments by first English appearance", () => {
  const catalogs = {
    en: { greet: "{name} opened {path} in {appName}. {name} again: 100%" },
    ja: { greet: "{appName} で {name} が {path} を開きました" },
  };
  const entry = catalogEntry("greet", catalogs, options);
  assert.equal(entry.localizations.en.stringUnit.value, "%1$@ opened %2$@ in Octoboard. %1$@ again: 100%%");
  assert.equal(entry.localizations.ja.stringUnit.value, "Octoboard で %1$@ が %2$@ を開きました");
  assert.equal(entry.extractionState, "manual");
  assert.match(entry.comment, /Arguments: 1 name, 2 path\./);
  assert.deepEqual(messageArguments(catalogs.en.greet, constants), ["name", "path"]);
});

test("a plural message becomes a substitution on its count, with every category of each language", () => {
  const catalogs = {
    en: { running: { one: "{count} session under {name}", other: "{count} sessions under {name}" } },
    ru: { running: { one: "{count} сеанс в {name}", few: "{count} сеанса в {name}", many: "{count} сеансов в {name}", other: "{count} сеанса в {name}" } },
  };
  const ru = catalogEntry("running", catalogs, options).localizations.ru;
  assert.equal(ru.stringUnit.value, "%#@count@");
  assert.equal(ru.substitutions.count.argNum, 1);
  assert.equal(ru.substitutions.count.formatSpecifier, "lld");
  assert.deepEqual(Object.keys(ru.substitutions.count.variations.plural), ["one", "few", "many", "other"]);
  assert.equal(ru.substitutions.count.variations.plural.few.stringUnit.value, "%arg сеанса в %2$@");
});

test("the count keeps its position among the arguments", () => {
  const catalogs = { en: { moved: { one: "{name} has {count} file", other: "{name} has {count} files" } } };
  const en = catalogEntry("moved", catalogs, options).localizations.en;
  assert.equal(en.substitutions.count.argNum, 2);
  assert.equal(en.substitutions.count.variations.plural.other.stringUnit.value, "%1$@ has %arg files");
});

test("a language without the message is left out, so it falls back to English", () => {
  const entry = catalogEntry("a", { en: { a: "A" }, "zh-CN": { a: "甲" }, de: {} }, options);
  assert.deepEqual(Object.keys(entry.localizations), ["en", "zh-Hans"]);
});

test("mismatches with the English message are refused", () => {
  assert.throws(() => catalogEntry("missing", { en: {} }, options), /no message missing/);
  assert.throws(() => catalogEntry("a", { en: { a: "{name}" }, de: { a: "{other}" } }, options), /\{other\}/);
  assert.throws(() => catalogEntry("a", { en: { a: "A" }, de: { a: { other: "A" } } }, options), /is a plural message, unlike/);
});

test("the catalog lists its keys sorted, with English as the source language", () => {
  const catalog = JSON.parse(stringCatalog(["b", "a"], { en: { a: "A", b: "B" } }, options));
  assert.equal(catalog.sourceLanguage, "en");
  assert.deepEqual(Object.keys(catalog.strings), ["a", "b"]);
});

test("the argument names list, per key that takes any, each argument not filled at generation in order", () => {
  const catalogs = { en: { b: "{file} in {appName} at {dir}, {file}", a: "No arguments", c: { one: "One", other: "{count} in {dir}" } } };
  assert.deepEqual(JSON.parse(argumentNames(["c", "b", "a"], catalogs, options)), { b: ["file", "dir"], c: ["count", "dir"] });
  assert.throws(() => argumentNames(["missing"], catalogs, options), /no message missing/);
});

test("a key pattern takes each matching key of the English catalog, one segment per *", () => {
  const catalog = { "provider.a.setting.x.heading": "", "provider.b.setting.y.heading": "", "provider.a.setting.x.hint": "", "provider.a.b.setting.x.heading": "" };
  assert.deepEqual(keysMatching(["provider.*.setting.*.heading"], catalog), ["provider.a.setting.x.heading", "provider.b.setting.y.heading"]);
  assert.deepEqual(keysMatching([], catalog), []);
  assert.throws(() => keysMatching(["provider.a*.label"], catalog), /not a key pattern/);
});

test("a plural message that does not show its count takes the count as its last argument", () => {
  const catalogs = { en: { k: { one: "The branch {branches} goes.", other: "The branches {branches} go." } } };
  assert.deepEqual(messageArguments(catalogs.en.k, {}), ["branches", "count"]);
  const entry = catalogEntry("k", catalogs, { constants: {}, localization: (tag) => tag });
  assert.equal(entry.localizations.en.substitutions.count.argNum, 2);
  assert.equal(entry.localizations.en.substitutions.count.variations.plural.one.stringUnit.value, "The branch %1$@ goes.");
});

test("constants given as a function are taken for each key", () => {
  const catalogs = { en: { "provider.x.note": "{agent} reads {file}.", plain: "{agent} left" } };
  const constantsFor = (key) => (key.startsWith("provider.") ? { agent: "X", file: "x.json" } : {});
  const entry = catalogEntry("provider.x.note", catalogs, { constants: constantsFor, localization });
  assert.equal(entry.localizations.en.stringUnit.value, "X reads x.json.");
  assert.equal(catalogEntry("plain", catalogs, { constants: constantsFor, localization }).localizations.en.stringUnit.value, "%1$@ left");
});

test("a vocabulary word a translation adds is filled at generation, any other placeholder it adds is refused", () => {
  const vocabulary = (name, language) => (name === "appWindowAcc" && language === "ko" ? "윈도우를" : undefined);
  const catalogs = { en: { a: "Close the window of {appName}." }, ko: { a: "{appName}의 {appWindowAcc} 닫습니다." } };
  const entry = catalogEntry("a", catalogs, { ...options, vocabulary });
  assert.equal(entry.localizations.ko.stringUnit.value, "Octoboard의 윈도우를 닫습니다.");
  assert.throws(() => catalogEntry("a", { en: catalogs.en, ko: { a: "{trash}" } }, { ...options, vocabulary }), /\{trash\}/);
});

test("a host word a translation adds is an argument after the English message's own, when the app fills it", () => {
  const catalogs = { en: { gone: "Moved {name} to the {trash}." }, ru: { gone: "{name} перемещён в {trashTo}." } };
  const runtime = (name) => name.startsWith("trash");
  const entry = catalogEntry("gone", catalogs, { ...options, runtime });
  assert.equal(entry.localizations.ru.stringUnit.value, "%1$@ перемещён в %3$@.");
  assert.deepEqual(JSON.parse(argumentNames(["gone"], catalogs, { constants, runtime })), { gone: ["name", "trash", "trashTo"] });
  // Without the app to fill it, a placeholder only a translation has is refused.
  assert.throws(() => catalogEntry("gone", catalogs, options), /\{trashTo\}/);
});
