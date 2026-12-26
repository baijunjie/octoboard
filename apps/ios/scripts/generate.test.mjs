import assert from "node:assert/strict";
import { test } from "node:test";
import { appConfigSource, codeOfKey, daemonCodes, daemonHostWord, hostWords, iosWording, keyConstants, vocabularyWord } from "./generate.mjs";
import { pluralMessages } from "./shared-strings.mjs";
import { chooseVariant, classify, helperSource, variantRule } from "./variant-rules.mjs";

test("shared messages use the iOS session view name without changing the desktop catalog", () => {
  const simplified = {
    "daemon.example": "请在对话视窗中回应 {agent}。",
    "history.example": { other: "打开 {count} 个对话视窗。" },
  };
  assert.deepEqual(iosWording(simplified, "zh-CN"), {
    "daemon.example": "请在会话视窗中回应 {agent}。",
    "history.example": { other: "打开 {count} 个会话视窗。" },
  });
  assert.equal(simplified["daemon.example"], "请在对话视窗中回应 {agent}。");
  assert.deepEqual(iosWording({ label: "顯示對話視窗" }, "zh-TW"), { label: "顯示工作階段視窗" });
  assert.equal(iosWording(simplified, "en"), simplified);
});

test("a provider's own message gets the provider's name and its module's references", () => {
  const references = (id, name) => (id === "claude" && name === "trustCaution" ? { file: ".claude/settings.json" } : {});
  const constants = keyConstants({ appName: "Octoboard" }, { "provider.claude.label": "Claude Code" }, references);
  assert.deepEqual(constants("provider.claude.trustCaution"), { appName: "Octoboard", agent: "Claude Code", file: ".claude/settings.json" });
  assert.deepEqual(constants("provider.claude.setting.mode.heading"), { appName: "Octoboard", agent: "Claude Code" });
  assert.deepEqual(constants("settings.title"), { appName: "Octoboard" });
});

test("setting descriptions resolve only their own provider's file references", () => {
  const references = (id, setting) => (id === "example" && setting === "compatibility" ? { file: "RULES.md" } : {});
  const constants = keyConstants({}, { "provider.example.label": "Example" }, () => ({}), {}, undefined, references);
  assert.deepEqual(constants("provider.example.setting.compatibility.description"), { agent: "Example", file: "RULES.md" });
  assert.deepEqual(constants("provider.example.setting.compatibility.heading"), { agent: "Example" });
  assert.deepEqual(constants("provider.other.setting.compatibility.description"), {});
});

test("a provider's own remedy also gets the literals its module gives every remedy", () => {
  const recovery = (id) => (id === "codex" ? { configToml: "config.toml" } : {});
  const constants = keyConstants({}, { "provider.codex.label": "Codex" }, () => ({}), {}, recovery);
  assert.deepEqual(constants("provider.codex.relocation_config_unreadable.remedy"), { agent: "Codex", configToml: "config.toml" });
  assert.deepEqual(constants("provider.codex.relocation_config_unreadable"), { agent: "Codex" });
});

test("About's facts are written as Swift string constants", () => {
  const source = appConfigSource({ websiteUrl: "https://e.dev", repositoryUrl: "r", issueUrl: "i", license: "MIT", copyrightYear: 2026, author: { name: "A \"B\"" } });
  assert.match(source, /static let websiteURL = "https:\/\/e\.dev"/);
  assert.match(source, /static let copyrightYear = "2026"/);
  assert.match(source, /static let author = "A \\"B\\""/);
});

test("vocabulary words are taken as on macOS, and only they", () => {
  const asked = [];
  const platformTerms = {
    VOCABULARY_PARAM_NAMES: ["appWindow"],
    platformParamBase: (name) => /^(appWindow|trash)(Acc)?$/.exec(name)?.[1],
    platformParam: (name, language, host) => {
      asked.push([name, language, host.os]);
      return "ウインドウ";
    },
  };
  const word = vocabularyWord(platformTerms);
  assert.equal(word("appWindowAcc", "ja"), "ウインドウ");
  assert.equal(word("trash", "ja"), undefined);
  assert.deepEqual(asked, [["appWindowAcc", "ja", "macos"]]);
});

const CODES = {
  path_link_refused: { variants: { other: {}, ambiguous: {} }, variantOf: (params) => (params.cause === "ambiguous" ? "ambiguous" : "other") },
  path_not_absolute: { uiParams: { tilde: "~/" } },
  account_disabled: { defaultAccountParams: ["account"] },
  launch_failed: { nested: "failureAndRemedy" },
  handoff_move_failed: { nested: "failure" },
  command_not_found: { recoveryLine: true },
  agent_models_unmatched: { detailsApart: true },
  queued_message_discarded: { failureNotice: true, alertTitle: true, detailLabel: true },
  permission_denied: { detailBlock: true },
  git_push_failed: { detailBlock: true, detailFromEnd: true },
  account_sharing_failed: { detailBlock: true, summaryForDetail: false },
  plain: {},
  half_failed: { failureNotice: true, variants: { retry: { acknowledgedNotice: true }, other: {} }, variantOf: (params) => (params.again === "once" ? "retry" : "other") },
  "provider.p.hooks_off": { uiParams: { command: "p --hooks" } },
  session_locked: { recovery: "unlock" },
  account_being_removed: { causeOnly: true },
  session_notice: { acknowledgedNotice: true, recovery: "none" },
  path_gone: { recovery: "path", hostPathGone: true },
};

test("a message key belongs to the longest daemon code it starts with", () => {
  assert.equal(codeOfKey("daemon.path_link_refused.ambiguous", CODES), "path_link_refused");
  assert.equal(codeOfKey("daemon.path_not_absolute.summary", CODES), "path_not_absolute");
  assert.equal(codeOfKey("provider.p.hooks_off.summary", CODES), "provider.p.hooks_off");
  assert.equal(codeOfKey("settings.title", CODES), undefined);
});

test("a daemon code's fixed words are filled at generation for its messages only", () => {
  const constants = keyConstants({ appName: "Octoboard" }, { "provider.p.label": "P" }, () => ({}), CODES);
  assert.deepEqual(constants("daemon.path_not_absolute"), { appName: "Octoboard", tilde: "~/" });
  assert.deepEqual(constants("daemon.path_not_absolute.summary"), { appName: "Octoboard", tilde: "~/" });
  assert.deepEqual(constants("daemon.plain"), { appName: "Octoboard" });
  assert.deepEqual(constants("provider.p.hooks_off"), { appName: "Octoboard", command: "p --hooks", agent: "P" });
  assert.deepEqual(constants("settings.accounts.dirNotAbsolute"), { appName: "Octoboard" });
});

test("the daemon codes list only what wording needs beyond the message", () => {
  assert.deepEqual(JSON.parse(daemonCodes(CODES)), {
    account_disabled: { defaultAccountParams: ["account"] },
    command_not_found: { recoveryLine: true },
    agent_models_unmatched: { detailsApart: true },
    queued_message_discarded: { failureNotice: true, alertTitle: true, detailLabel: true },
    handoff_move_failed: { nested: true },
    launch_failed: { nested: true, failureAndRemedy: true },
    permission_denied: { detailBlock: true, summaryForDetail: true },
    git_push_failed: { detailBlock: true, detailFromEnd: true, summaryForDetail: true },
    account_sharing_failed: { detailBlock: true },
    session_locked: { recovery: "unlock" },
    account_being_removed: { causeOnly: true },
    session_notice: { recovery: "none", acknowledgedNotice: true },
    half_failed: {
      variant: { literals: ["once", "other", "retry"], tree: { param: "again", branches: { "=once": { variant: "retry" } }, else: { variant: "other" } } },
      failureNotice: true,
      acknowledgedVariants: ["retry"],
    },
    path_gone: { recovery: "path", hostPathGone: true },
    path_link_refused: {
      variant: {
        literals: ["ambiguous", "other"],
        tree: { param: "cause", branches: { "=ambiguous": { variant: "ambiguous" } }, else: { variant: "other" } },
      },
    },
  });
});

test("a variant rule chooses what the code's own function chooses, by literal, number, presence and host", () => {
  const cases = [
    [(params) => (params.field === "name" || params.field === "description" ? params.field : undefined), [{ field: "name" }, { field: "description" }, { field: "other" }, {}]],
    [(params) => (/^\d+$/.test(params.resets_at ?? "") ? "resets" : undefined), [{ resets_at: "0" }, { resets_at: "1700000000" }, { resets_at: "soon" }, {}]],
    [(params) => (params.signing_in !== "true" ? undefined : /^[1-9]\d*$/.test(params.sessions ?? "") ? "both" : "signingIn"), [{ signing_in: "true", sessions: "2" }, { signing_in: "true", sessions: "0" }, { signing_in: "true" }, { sessions: "2" }]],
    [(params) => (params.workspace_name ? "import" : undefined), [{ workspace_name: "Work" }, { workspace_name: "" }, {}]],
  ];
  for (const [variantOf, samples] of cases) {
    const rule = variantRule(variantOf);
    for (const params of samples) for (const os of ["macos", "linux", "windows"]) assert.equal(chooseVariant(rule, params, os), variantOf(params, os) ?? null, JSON.stringify(params));
  }
  const byHost = variantRule((_params, os) => (os === "macos" ? undefined : "accountPermissions"));
  assert.equal(chooseVariant(byHost, {}, "macos"), null);
  assert.equal(chooseVariant(byHost, {}, "linux"), "accountPermissions");
});

test("a number with leading zeros is a class of its own, as a rule may read it as a number or not", () => {
  const variantOf = (params) => (/^\d+$/.test(params.resets_at ?? "") ? "resets" : /^[1-9]\d*$/.test(params.sessions ?? "") ? "both" : undefined);
  const rule = variantRule(variantOf);
  for (const params of [{ resets_at: "007" }, { sessions: "007" }, { sessions: "70" }, { resets_at: "1-3" }]) assert.equal(chooseVariant(rule, params, "macos"), variantOf(params) ?? null, JSON.stringify(params));
});

test("a rule that tells apart values its classes put together fails at generation", () => {
  assert.throws(() => variantRule((params) => (params.range?.includes("-") ? "range" : undefined)), /do not tell those values apart/);
  assert.throws(() => variantRule((params) => (params.limit === "07" ? undefined : params.limit?.startsWith("0") && params.limit !== "0" ? "padded" : undefined)), /do not tell those values apart/);
  assert.throws(() => daemonCodes({ odd: { variantOf: (params) => (params.cause?.endsWith(" ") ? "spaced" : undefined) } }), /^Error: odd: /);
});

test("the plural messages are listed, the others not", () => {
  const catalogs = { en: { a: { one: "{count} file", other: "{count} files" }, b: "{count} left", c: "Plain" } };
  assert.deepEqual(JSON.parse(pluralMessages(["c", "b", "a", "missing"], catalogs)), ["a"]);
});

test("a cause helper's list is read from the causes module, an unknown value taking its fallback", () => {
  const causes = 'const KNOWN_CAUSES = ["a", "b", "other"] as const;\nexport function knownCause(raw: string | undefined): string {\n  return KNOWN_CAUSES.find((cause) => cause === raw) ?? "other";\n}';
  const knownCause = (raw) => ["a", "b", "other"].find((cause) => cause === raw) ?? "other";
  const variantOf = (params) => knownCause(params.cause);
  const rule = variantRule(variantOf, helperSource(variantOf, causes));
  assert.deepEqual(rule.literals, ["a", "b", "other"]);
  for (const cause of ["a", "b", "c", undefined]) assert.equal(chooseVariant(rule, { cause }, "macos"), knownCause(cause));
});

test("a value is classed as one of the rule's literals, a zero, a number, other text or absent", () => {
  assert.equal(classify(undefined, ["x"]), "absent");
  assert.equal(classify("x", ["x"]), "=x");
  assert.equal(classify("00", []), "zero");
  assert.equal(classify("007", []), "padded");
  assert.equal(classify("42", []), "number");
  assert.equal(classify("", []), "empty");
  assert.equal(classify("abc", []), "other");
});

test("the daemon host's words are its OS name, Trash and settings app, in every form, per announced value", () => {
  const base = (name) => /^(trash|hostSettings|systemSettings)(To)?$/i.exec(name)?.[1]?.replace(/^./, (c) => c.toLowerCase());
  const isHostWord = daemonHostWord(base);
  assert.ok(isHostWord("osName") && isHostWord("trashTo") && isHostWord("hostSettings"));
  assert.ok(!isHostWord("systemSettings") && !isHostWord("path"));
  const platformTerms = {
    platformParamBase: base,
    osName: (host) => ({ macos: "macOS", linux: "Linux", windows: "Windows" })[host.os],
    platformParam: (name, language, _host, daemon) => `${language}:${name}:${daemon.terms.trash ?? daemon.terms.settings}`,
  };
  const catalogs = { en: { a: "To the {trash} on {osName}." }, ru: { a: "В {trashTo}." } };
  const { facts, words } = JSON.parse(hostWords(["a"], catalogs, { platformTerms, localization: (language) => language, isHostWord }));
  assert.deepEqual(facts, { osName: "os", trash: "trash", trashTo: "trash" });
  assert.deepEqual(words.ru.trashTo, { trash: "ru:trashTo:trash", recycleBin: "ru:trashTo:recycleBin" });
  assert.deepEqual(words.en.osName, { macos: "macOS", linux: "Linux", windows: "Windows" });
  assert.deepEqual(Object.keys(words.en).sort(), ["osName", "trash", "trashTo"]);
});
