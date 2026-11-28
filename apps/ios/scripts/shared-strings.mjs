// Turns messages of the UI's catalogs into the entries of a String Catalog (`.xcstrings`), the format Xcode compiles
// into the app's localized strings. The UI writes a placeholder as `{name}` and a count-dependent message as one text
// per CLDR plural category; a String Catalog wants printf-style format specifiers and plural variations. The
// conversion here is the only place that maps the two, so generated entries are never edited by hand.

const PLACEHOLDER = /\{(\w+)\}/g;

/** The placeholders of `text` in order of first appearance. */
const placeholdersOf = (text) => [...new Set([...text.matchAll(PLACEHOLDER)].map(([, name]) => name))];

/** The texts of a message: the message itself, or one per plural category. */
const textsOf = (message) => typeof message === "string" ? [message] : Object.values(message);

/**
 * The arguments a caller passes for `english`, the English message, in order: every placeholder that is not filled
 * at generation, in order of first appearance (in the `other` form of a plural message). A plural message's `count`
 * is an integer, every other argument a string the caller has already formatted; a plural message whose English text
 * does not show the count still takes it, as its last argument, to choose its form.
 */
export function messageArguments(english, constants) {
  const source = typeof english === "string" ? english : english.other;
  const args = placeholdersOf(source).filter((name) => !Object.hasOwn(constants, name));
  return typeof english !== "string" && !args.includes("count") ? [...args, "count"] : args;
}

/** `text` with the generation-time placeholders filled and the others turned into positional format specifiers. A
 * placeholder a translation asks for that the English message does not have is filled by `vocabulary` when it is one
 * of the platform's vocabulary words (a language that words a thing per system where English does not). */
function convertText(text, args, constants, { key, language, count, vocabulary }) {
  return text.replaceAll("%", "%%").replaceAll(PLACEHOLDER, (whole, name) => {
    if (Object.hasOwn(constants, name)) return constants[name];
    const index = args.indexOf(name);
    const word = index === -1 ? vocabulary?.(name, language) : undefined;
    if (word !== undefined) return word.replaceAll("%", "%%");
    if (index === -1) throw new Error(`${key} (${language}) has the placeholder {${name}}, which the English message does not have`);
    if (name === count) return "%arg";
    return `%${index + 1}$@`;
  });
}

const unit = (value) => ({ stringUnit: { state: "translated", value } });

/** The placeholders a translation of `key` asks for that its English message does not have and that `runtime` (a
 * predicate on a placeholder's name) says the app fills when it shows the message (a word of the daemon's host:
 * `{trashTo}` in a language that words the Trash by its place in the sentence), sorted: they follow the English
 * message's own arguments. */
function runtimeExtras(key, catalogs, englishArgs, runtime) {
  if (!runtime) return [];
  const names = new Set();
  for (const catalog of Object.values(catalogs)) {
    const message = catalog[key];
    if (message === undefined) continue;
    for (const text of textsOf(message)) for (const name of placeholdersOf(text)) if (!englishArgs.includes(name) && runtime(name)) names.add(name);
  }
  return [...names].sort();
}

/**
 * The String Catalog entry for the message `key` from `catalogs` (language tag to catalog). Languages are named by
 * `localization` (an Octoboard language tag to its Apple localization identifier); a language whose catalog lacks
 * the message is left out, so it falls back to English as it does in the UI. `constants` are the placeholders filled
 * at generation (the application's and the products' names): an object, or a function giving them for a key.
 * `vocabulary` gives a platform vocabulary word in a language (`(name, language) => text`, `undefined` for a name that
 * is not one), for the placeholders a translation adds; `runtime` says which other placeholders a translation adds the
 * app fills itself, each an argument after the English message's own (`runtimeExtras`).
 */
export function catalogEntry(key, catalogs, { constants: given, localization, vocabulary, runtime }) {
  const constants = typeof given === "function" ? given(key) : given;
  const english = catalogs.en?.[key];
  if (english === undefined) throw new Error(`The UI's English catalog has no message ${key}`);
  const own = messageArguments(english, constants);
  const args = [...own, ...runtimeExtras(key, catalogs, own, runtime)];
  const plural = typeof english !== "string";
  const localizations = {};
  for (const [language, catalog] of Object.entries(catalogs)) {
    const message = catalog[key];
    if (message === undefined) continue;
    if (plural !== (typeof message !== "string")) throw new Error(`${key} (${language}) is ${plural ? "not " : ""}a plural message, unlike the English one`);
    const context = { key, language, count: plural ? "count" : undefined, vocabulary };
    for (const text of textsOf(message)) convertText(text, args, constants, context);
    const id = localization(language);
    if (!plural) {
      localizations[id] = unit(convertText(message, args, constants, context));
      continue;
    }
    // The whole sentence varies with the count, so it is the substitution's text; `%arg` is the count itself and the
    // other arguments keep their positions.
    const forms = Object.fromEntries(Object.entries(message).map(([category, text]) => [category, unit(convertText(text, args, constants, context))]));
    localizations[id] = {
      ...unit("%#@count@"),
      substitutions: { count: { argNum: args.indexOf("count") + 1, formatSpecifier: "lld", variations: { plural: forms } } },
    };
  }
  const comment = args.length === 0 ? "Generated from the UI's catalogs." : `Generated from the UI's catalogs. Arguments: ${args.map((name, index) => `${index + 1} ${name}`).join(", ")}.`;
  return { comment, extractionState: "manual", localizations };
}

/** The keys of `catalog` (the English one) that match one of `patterns`, sorted: a pattern is a key with `*` standing
 * for one whole segment between dots, as `provider.*.setting.*.heading`, so a key every provider has is taken for each
 * provider without naming them. */
export function keysMatching(patterns, catalog) {
  const expressions = patterns.map((pattern) => {
    if (!/^[\w.*-]+$/.test(pattern) || pattern.split(".").some((segment) => segment.includes("*") && segment !== "*")) {
      throw new Error(`${pattern} is not a key pattern: use * for a whole segment`);
    }
    return new RegExp(`^${pattern.split(".").map((segment) => (segment === "*" ? "[^.]+" : segment.replaceAll("-", "\\-"))).join("\\.")}$`);
  });
  return Object.keys(catalog).filter((key) => expressions.some((expression) => expression.test(key))).sort();
}

/** The names of the arguments each of `keys` takes, in order, as the text of a JSON object: only the keys that take
 * any. The String Catalog's positional `%N$@` keeps no names, so a caller holding values by name (a login question's
 * `params`, which the daemon sends by name) finds each one's position here. `constants` is as `catalogEntry`'s. */
export function argumentNames(keys, catalogs, { constants: given, runtime }) {
  const names = {};
  for (const key of [...keys].sort()) {
    const english = catalogs.en?.[key];
    if (english === undefined) throw new Error(`The UI's English catalog has no message ${key}`);
    const own = messageArguments(english, typeof given === "function" ? given(key) : given);
    const args = [...own, ...runtimeExtras(key, catalogs, own, runtime)];
    if (args.length > 0) names[key] = args;
  }
  return `${JSON.stringify(names, null, 2)}\n`;
}

/** Those of `keys` whose English message is a plural one, sorted, as the text of a JSON array: the caller passes a
 * `count` held by name as the number that picks the form only to these, and as text to any other message that shows
 * a `{count}`, whose specifier then takes a string. */
export function pluralMessages(keys, catalogs) {
  return `${JSON.stringify([...keys].filter((key) => catalogs.en?.[key] !== undefined && typeof catalogs.en[key] !== "string").sort(), null, 2)}\n`;
}

/** The String Catalog holding `keys`, its source language English, as the text of the file. */
export function stringCatalog(keys, catalogs, options) {
  const strings = Object.fromEntries([...keys].sort().map((key) => [key, catalogEntry(key, catalogs, options)]));
  return `${JSON.stringify({ sourceLanguage: "en", strings, version: "1.0" }, null, 2)}\n`;
}
