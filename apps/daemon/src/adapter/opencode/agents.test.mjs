// Tests of the agents a launch gives OpenCode (`agents.js`), as both plugins give them: against the
// catalogues OpenCode 1.19.6 and 2.4.1 answered with (`testdata/opencode-captures.md`), and against
// stand-ins of the plugin interfaces with the shapes measured (`docs/agent-cli-reference.md`,
// "OpenCode"). Run with `node --test apps/daemon/src/adapter/opencode/agents.test.mjs`.

import assert from "node:assert/strict";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { chosen, forbids, newest, unmatched, v1Models, v1Permission, v2Models, v2Rules } from "./agents.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const TESTDATA = join(HERE, "../../../testdata");

// `opencode models --verbose` prints each model as `provider.list` answers it.
const printed = [...fs.readFileSync(join(TESTDATA, "opencode_models_verbose_1.19.6.txt"), "utf8").matchAll(/^\{$[\s\S]*?^\}$/gm)]
  .map(([object]) => JSON.parse(object));
const providers = [...new Set(printed.map((model) => model.providerID))];
const LISTED_V1 = {
  all: providers.map((id) => ({
    id,
    models: Object.fromEntries(printed.filter((model) => model.providerID === id).map((model) => [model.id, model])),
  })),
  connected: providers,
};
const LISTED_V2 = JSON.parse(fs.readFileSync(join(TESTDATA, "opencode_api_model_2.4.1.json"), "utf8")).data;
const V1 = v1Models(LISTED_V1);
const V2 = v2Models(LISTED_V2);

const agent = (name, more = {}) => ({
  name, description: `D ${name}`, prompt: `P ${name}`, model: null, effort: null, allow: null, deny: [], ...more,
});

const directories = [];
after(() => {
  for (const dir of directories) fs.rmSync(dir, { recursive: true, force: true });
});

// The plugins as a launch writes them beside `agents`, and what the launch would read back.
function launch(agents) {
  const dir = fs.mkdtempSync(join(tmpdir(), "octoboard-opencode-agents-"));
  directories.push(dir);
  const report = join(dir, "report.json");
  fs.writeFileSync(join(dir, "package.json"), JSON.stringify({ type: "module" }));
  fs.mkdirSync(join(dir, "launch"));
  for (const [source, name] of [["plugin.js", "octoboard.js"], ["agents.js", "octoboard-agents.js"], ["plugin-v2.js", "launch/index.js"]]) {
    fs.copyFileSync(join(HERE, source), join(dir, name));
  }
  fs.writeFileSync(join(dir, "octoboard.json"), JSON.stringify({ hook: "/nonexistent/hook", tools_rule: "octoboard_**" }));
  fs.writeFileSync(join(dir, "octoboard-agents.json"), JSON.stringify({ agents, report }));
  return {
    load: (name) => import(pathToFileURL(join(dir, name)).href),
    reported: () => (fs.existsSync(report) ? JSON.parse(fs.readFileSync(report, "utf8")) : null),
  };
}

const settled = () => new Promise((resolve) => setTimeout(resolve, 20));

test("the newest of a family is its plain model of the highest version, whichever the generation", () => {
  for (const models of [V1, V2]) {
    assert.equal(newest(models, "anthropic", "claude-opus").id, "claude-opus-5-6");
    assert.equal(newest(models, "anthropic", "claude-fable").id, "claude-fable-5-2");
    assert.equal(newest(models, "anthropic", "claude-haiku").id, "claude-haiku-5-5");
    assert.equal(newest(models, "openai", "gpt-sol").id, "gpt-6.2-sol");
    assert.equal(newest(models, "openai", "gpt-luna").id, "gpt-6-luna");
    assert.equal(newest(models, "openrouter", "claude-haiku").id, "anthropic/claude-haiku-5.5");
    assert.equal(newest(models, "openai", "claude-haiku"), undefined);
  }
});

test("dates and revisions in an id are no version of it", () => {
  const newestOf = (family, ...ids) =>
    newest(ids.map((id) => ({ provider: "p", id, family, released: 0, variants: [] })), "p", family).id;
  assert.equal(newestOf("claude-haiku", "claude-3-haiku", "claude-haiku-4-5-20251001"), "claude-haiku-4-5-20251001");
  assert.equal(newestOf("gemini-flash", "gemini-2.5-flash-preview-09-2025", "gemini-2.5-flash"), "gemini-2.5-flash");
  assert.equal(newestOf("gpt", "gpt-4o-2024-11-20", "gpt-5"), "gpt-5");
  // The second number of a version is no part of a date after it.
  assert.equal(newestOf("gpt", "gpt-5.9-2026-05-01", "gpt-5.10-2026-08-01"), "gpt-5.10-2026-08-01");
  assert.equal(newestOf("grok", "grok-4.1", "grok-4.20-0309"), "grok-4.20-0309");
  assert.equal(newestOf("command-r", "command-r-08-2024", "command-r-7-2024"), "command-r-7-2024");
  assert.equal(newestOf("nova-lite", "amazon.nova-lite-v1:0", "amazon.nova-2-lite-v1:0"), "amazon.nova-2-lite-v1:0");
  assert.equal(newestOf("claude-opus", "us.anthropic.claude-opus-4-6-v1", "us.anthropic.claude-opus-5-v1:0"), "us.anthropic.claude-opus-5-v1:0");
});

// The families and ids are those of the catalogue file OpenCode 1.19.6 reads.
test("the version in an id is found however a provider writes it", () => {
  for (const [family, older, newer] of [
    ["kimi", "kimi-k2.5", "kimi-k3"],
    ["kimi", "kimi-latest", "kimi-k2"],
    ["kimi", "moonshotai/kimi-k2-0905", "moonshotai/kimi-k3"],
    ["minimax-m", "MiniMax-M2.5", "MiniMax-M3"],
    ["minimax-m", "minimax-m2.7", "minimax-m-3-0"],
    ["minimax-m-flash", "minimax-m3-flash", "minimax-m3p1-flash"],
    ["qwen-plus", "qwen3.5-plus", "qwen4-plus"],
    ["qwen-max", "qwen-max", "qwen3.8-max"],
    ["qwen", "qwen38-27b", "qwen4-35b-a3b"],
    ["qwen-flash", "qwen3.7-flash", "qwen-3-8-flash"],
    ["deepseek-r", "deepseek-r1-distill-qwen-32b", "deepseek-r1-0528"],
    ["glm", "glm-4.7", "glm5.3"],
    ["glmv", "glm-4.5v", "glm-4.6v"],
    ["hy", "hy3", "hy4"],
    ["o-mini", "o3-mini", "o4-mini"],
    ["gpt-luna", "openai-gpt-56-luna", "openai-gpt-6-luna"],
    ["gpt", "gpt-4o", "gpt-4.1"],
    ["grok", "grok-4-20", "grok-4-7"],
    ["claude-haiku", "anthropic--claude-3-haiku", "anthropic--claude-4.5-haiku"],
    ["llama", "llama-3.2-3b-instruct", "llama-3.3-70b-instruct"],
  ]) {
    for (const ids of [[older, newer], [newer, older]]) {
      const models = ids.map((id) => ({ provider: "p", id, family, released: 0, variants: [] }));
      assert.equal(newest(models, "p", family).id, newer);
    }
  }
});

test("a special edition is taken only where there is no plain model, whatever its version", () => {
  for (const [family, plain, special] of [
    ["gemini-pro", "gemini-2.5-pro", "gemini-3.1-pro-preview"],
    ["gemini-flash", "gemini-2.5-flash", "gemini-3.1-flash-image"],
    ["kimi", "kimi-k2.6", "kimi-k3-fast"],
    ["claude-opus", "us.anthropic.claude-opus-5-5-v1:0", "us.anthropic.claude-opus-5-6-thinking"],
    ["gpt-sol", "gpt-6-sol", "gpt-6.2-sol-pro"],
  ]) {
    const models = [special, plain].map((id) => ({ provider: "p", id, family, released: 0, variants: [] }));
    assert.equal(newest(models, "p", family).id, plain);
    assert.equal(newest(models.slice(0, 1), "p", family).id, special);
  }
});

test("a model that is deprecated, switched off, not connected or without tools is none an agent runs on", () => {
  const [model] = LISTED_V2;
  for (const off of [{ status: "deprecated" }, { enabled: false }, { capabilities: { tools: false } }]) {
    assert.deepEqual(v2Models([{ ...model, ...off }]), []);
  }
  assert.deepEqual(v1Models({ ...LISTED_V1, connected: [] }), []);
  const without = { id: "p", models: { m: { id: "m", capabilities: { toolcall: false } }, n: { id: "n", status: "deprecated" } } };
  assert.deepEqual(v1Models({ all: [without], connected: ["p"] }), []);
});

test("an agent runs on the family chosen, at its own effort, else its starter's, where the model takes it", () => {
  const starter = { provider: "anthropic", id: "claude-opus-5-6", variant: "low" };
  const mapped = agent("a", { model: { family: "openai/gpt-sol" }, effort: "high" });
  assert.deepEqual(chosen(mapped, starter, V1), { provider: "openai", id: "gpt-6.2-sol", variant: "high" });
  assert.deepEqual(chosen({ ...mapped, effort: "unheard-of" }, starter, V1), { provider: "openai", id: "gpt-6.2-sol", variant: "low" });
  // One that takes neither is given none, which a model refuses in OpenCode 2.
  const plain = [{ provider: "own", id: "m-1", family: "m", released: 0, variants: [] }];
  assert.deepEqual(chosen({ ...mapped, model: { family: "own/m" } }, starter, plain), { provider: "own", id: "m-1", variant: undefined });
});

test("the same Claude family is taken at the starter's provider, else the agent runs as its starter does", () => {
  const same = agent("a", { model: { same: "claude-haiku" } });
  const at = (provider, id) => chosen(same, { provider, id }, V2);
  assert.equal(at("openrouter", "anthropic/claude-opus-5.6").id, "anthropic/claude-haiku-5.5");
  assert.equal(at("anthropic", "claude-opus-5-6").id, "claude-haiku-5-5");
  assert.equal(at("openai", "gpt-6-sol"), null);
  assert.deepEqual(chosen({ ...same, effort: "high" }, { provider: "openai", id: "gpt-6-sol" }, V2), {
    provider: "openai", id: "gpt-6-sol", variant: "high",
  });
});

test("only a family of the user's own choice that is not offered is told of", () => {
  const given = [
    agent("gone", { model: { family: "openai/gpt-nova" } }),
    agent("there", { model: { family: "openai/gpt-sol" } }),
    agent("default", { model: { same: "claude-nova" } }),
    agent("starter"),
  ];
  assert.deepEqual(unmatched(given, V1), ["gone"]);
});

test("an agent of OpenCode 1 limited to tools keeps the user's and OpenCode's rules within them", () => {
  const limited = agent("a", { allow: [["read", "*"], ["bash", "*"]] });
  const user = { bash: { "*": "ask", "git *": "allow" }, read: { "*.txt": "deny" }, webfetch: "allow" };
  const rules = v1Permission(limited, user);
  assert.deepEqual(rules, {
    "*": "deny",
    external_directory: { "*": "ask" },
    doom_loop: { "*": "ask" },
    read: { "*": "allow", "*.env": "ask", "*.env.*": "ask", "*.env.example": "allow", "*.txt": "deny" },
    bash: { "*": "ask", "git *": "allow" },
  });
  assert.equal(Object.keys(rules)[0], "*");
  // Under the `ask` mode, or a default of the user's that refuses, an allowed tool is no freer.
  assert.deepEqual(v1Permission(limited, { "*": "ask", edit: "allow" }).bash, { "*": "ask" });
  assert.deepEqual(v1Permission(limited, "deny").read, { "*": "deny" });
});

// OpenCode 1's own reading of the rules: the last that matches holds.
function evaluated(rules, action, resource = "*") {
  const matches = (text, pattern) => {
    const expression = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".");
    return new RegExp(`^${expression.replace(/ \.\*$/, "( .*)?")}$`, "s").test(text);
  };
  return Object.entries(rules)
    .flatMap(([pattern, rule]) => (typeof rule === "string" ? [[pattern, "*", rule]] : Object.entries(rule).map((pair) => [pattern, ...pair])))
    .findLast(([pattern, asked]) => matches(action, pattern) && matches(resource, asked))?.[2];
}

test("an agent of OpenCode 1 allowed an MCP server's tools gets past none of the user's rules for them", () => {
  const server = agent("a", { allow: [["kit_*", "*"]] });
  for (const [user, action, effect] of [
    [{ "*_delete": "ask" }, "kit_delete", "ask"],
    [{ "*_delete": { "*": "deny" } }, "kit_delete", "deny"],
    [{ "kit?drop": "deny" }, "kit_drop", "deny"],
    [{ "kit?drop": "ask" }, "kit_drop", "ask"],
    [{ kit_find: "allow", "kit_*": "deny" }, "kit_find", "deny"],
    [{ kit_find: "allow", "*": "ask" }, "kit_find", "ask"],
  ]) {
    assert.equal(evaluated(v1Permission(server, user), action), effect, JSON.stringify(user));
  }
});

test("within what an agent of OpenCode 1 may use, every rule of the user's holds as it does without the agent", () => {
  const patterns = ["*", "**", "k*", "kit_*", "*_delete", "kit?drop", "kit_drop", "kit_?rop", "*t_d*", "*_d*p", "kit_find", "other_*", "?it_*e", "bash", "b*", "?ash", "ed*",
    "bash *", "kit_* *", "kit_drop *", "*_delete *", "k* *", "kit *", "* *", "kit_ *"];
  const effects = ["allow", "ask", "deny", { "*": "ask" }, { "*": "deny", x: "allow" }, { x: "deny" }, { x: "ask", "*": "allow" },
    { 12: "deny" }, { 12: "ask" }, { 12: "allow", 13: "deny" }, { 5: "deny" }, { 5: "ask" }, { 5: "allow", 51: "deny" }, { "5?": "deny" }, { "1*": "deny", x: "ask" }, { "1?": "allow" },
    { "x *": "deny" }, { "x *": "ask", x: "allow" }, { x: "allow", "* *": "deny" }];
  const strictness = ["allow", "ask", "deny"];
  const limited = agent("a", { allow: [["bash", "*"], ["kit_drop", "*"], ["kit_*", "*"]] });
  const actions = ["bash", "kit_", "kit_drop", "kit_crop", "kit_delete", "kit_a_delete", "kit_find", "kit_dump", "kit_drop x", "kit_ x"];
  let seed = 1;
  const pick = (list) => list[(seed = (seed * 48271) % 2147483647) % list.length];
  for (let round = 0; round < 3000; round += 1) {
    const user = {};
    for (let count = round % 6; count >= 0; count -= 1) {
      const pattern = pick(patterns);
      delete user[pattern];
      user[pattern] = pick(effects);
    }
    const rules = v1Permission(limited, user);
    for (const action of actions) {
      for (const resource of ["*", "x", "x y"]) {
        assert.equal(evaluated(rules, action, resource), evaluated(user, action, resource) ?? "allow",
          `${action} on ${resource} with ${JSON.stringify(user)}: ${JSON.stringify(rules)}`);
      }
      // A rule for digits alone may be followed more strictly than it is written.
      for (const resource of ["12", "13", "1x", "5", "51", "5x"]) {
        const [given, own] = [evaluated(rules, action, resource), evaluated(user, action, resource) ?? "allow"];
        assert.ok(strictness.indexOf(given) >= strictness.indexOf(own),
          `${action} on ${resource} with ${JSON.stringify(user)}: ${JSON.stringify(rules)}`);
      }
    }
    for (const action of ["edit", "other_drop", "kitx"]) assert.equal(evaluated(rules, action), "deny");
  }
});

test("a rule whose pattern ends in an optional ` *` holds for the name before it, in both generations", () => {
  const bash = agent("a", { allow: [["bash", "*"]] });
  assert.equal(evaluated(v1Permission(bash, { "bash *": "deny" }), "bash"), "deny");
  const pdf = agent("a", { allow: [["skill", "pdf"]] });
  assert.equal(evaluated(v1Permission(pdf, { skill: { "pdf *": "deny" } }), "skill", "pdf"), "deny");
  const server = agent("a", { allow: [["kit_*", "*"]] });
  for (const pattern of ["kit_* *", "kit_drop *", "*_drop *"]) {
    assert.equal(evaluated(v1Permission(server, { [pattern]: "deny" }), "kit_drop"), "deny", pattern);
    assert.equal(evaluated(v1Permission(server, { [pattern]: "deny", kit_drop: "allow" }), "kit_drop"), "allow", pattern);
  }

  const last = (rules, action, resource) => rules.findLast((rule) =>
    evaluated({ [rule.action]: { [rule.resource]: rule.effect } }, action, resource))?.effect;
  const base = [
    { action: "*", resource: "*", effect: "allow" },
    { action: "kit_drop *", resource: "*", effect: "ask" },
    { action: "skill", resource: "pdf *", effect: "ask" },
  ];
  assert.equal(last(v2Rules(server, base), "kit_drop", "*"), "ask");
  assert.equal(last(v2Rules(server, base), "kit_find", "*"), "allow");
  assert.equal(last(v2Rules(pdf, base), "skill", "pdf"), "ask");
});

test("the user's rules hold in OpenCode 1 where two of them come to the same tools of a server", () => {
  const server = agent("a", { allow: [["kit_*", "*"]] });
  const both = { "k?t_a?": { "*": "allow" }, kit_ab: "deny", "ki?_a?": { x: "allow" } };
  assert.equal(evaluated(v1Permission(server, both), "kit_ab"), "deny");
  assert.equal(evaluated(v1Permission(server, both), "kit_ab", "x"), "deny");
});

test("a rule of the user's for a name of digits holds in OpenCode 1", () => {
  const limited = agent("a", { allow: [["read", "*"], ["skill", "*"], ["1_*", "*"]] });
  const rules = v1Permission(limited, { read: { 123: "deny" }, skill: { 2024: "deny" }, "1_2": "deny" });
  assert.equal(evaluated(rules, "read", "123"), "deny");
  assert.equal(evaluated(rules, "read", "a.txt"), "allow");
  assert.equal(evaluated(rules, "skill", "2024"), "deny");
  assert.equal(evaluated(rules, "1_2"), "deny");
  const read = (user, resource) => evaluated(v1Permission(limited, { "rea?": { "*": "ask" }, read: user }), "read", resource);
  assert.equal(read({ 123: "ask", "12*": "allow" }, "123"), "allow");
  assert.equal(read({ 123: "allow" }, "123"), "ask");
  // An `ask` for one of several refused before leaves the others refused.
  const layers = { "r*": { "12?": "deny" }, read: { 123: "ask" } };
  assert.equal(evaluated(v1Permission(limited, layers), "read", "124"), "deny");
  // A single digit says nothing of a call that names no resource, `*`, and reaches what begins with it.
  assert.equal(read({ 5: "deny" }, "5"), "deny");
  assert.equal(read({ 5: "deny" }, "*"), "ask");
  assert.equal(evaluated(v1Permission(limited, { read: { 5: "deny" }, "1_*": { 5: "deny" } }), "1_2", "*"), "allow");
  for (const refused of ["51", "5?", "*1", "?1"]) {
    const both = v1Permission(limited, { "r*": { [refused]: "deny" }, read: { 5: "ask" } });
    assert.deepEqual([evaluated(both, "read", "51"), evaluated(both, "read", "*")], ["deny", "allow"], refused);
  }
  assert.equal(evaluated(v1Permission(limited, { "r*": { "6*": "deny" }, read: { 5: "ask" } }), "read", "5"), "ask");
  const one = agent("a", { allow: [["skill", "2024"]] });
  assert.equal(evaluated(v1Permission(one, {}), "skill", "2024"), "allow");
  assert.equal(evaluated(v1Permission(one, {}), "skill", "2025"), "deny");
  assert.equal(evaluated(v1Permission(one, { skill: { 2024: "ask" } }), "skill", "2024"), "ask");
});

test("an agent told to read skills may use those and no other", () => {
  const limited = agent("a", { allow: [["read", "*"], ["skill", "lint"], ["skill", "kept"]] });
  assert.deepEqual(v1Permission(limited, { skill: { kept: "deny" } }).skill, { lint: "allow", kept: "deny" });
  const base = [{ action: "*", resource: "*", effect: "allow" }];
  assert.deepEqual(v2Rules(limited, base).filter((rule) => rule.action === "skill"), [
    { action: "skill", resource: "lint", effect: "allow" },
    { action: "skill", resource: "kept", effect: "allow" },
  ]);
  // Whatever a rule of the user's opens again.
  assert.deepEqual([["lint"], ["kept"], ["lint", "kept"], ["other"], ["lint", "other"]].map((asked) => forbids(limited, "skill", asked)),
    [false, false, false, true, true]);
  assert.equal(forbids(agent("a", { allow: [["skill", "*"]] }), "skill", ["other"]), false);
});

test("what an agent may not use is refused last, and one with no limits has no rules", () => {
  assert.deepEqual(v1Permission(agent("a", { deny: ["edit", "kit_*"] }), { edit: "allow" }), { edit: "deny", "kit_*": "deny" });
  assert.deepEqual(v1Permission(agent("a"), { edit: "deny" }), {});
  assert.deepEqual(v2Rules(agent("a"), []), []);
  // What another plugin says of some of a server's tools comes before the user's configuration.
  assert.deepEqual(v2Rules(agent("a", { allow: [["kit_*", "*"]] }), [
    { action: "*", resource: "*", effect: "allow" }, { action: "*_drop", resource: "*", effect: "deny" },
  ]).filter((rule) => rule.action.startsWith("kit_")), [
    { action: "kit_*", resource: "*", effect: "allow" },
    { action: "kit_*_drop", resource: "*", effect: "deny" },
    { action: "kit_drop", resource: "*", effect: "deny" },
  ]);
  const both = agent("a", { allow: [["read", "*"], ["edit", "*"]], deny: ["edit"] });
  assert.equal(v1Permission(both, {}).edit, "deny");
  assert.equal(v2Rules(both, []).at(-1).effect, "deny");
  assert.deepEqual(["read", "edit", "shell", "execute", "kit_alpha", "external_directory"].map((action) => forbids(both, action)),
    [false, true, true, true, true, false]);
  assert.deepEqual(["read", "edit"].map((action) => forbids(agent("a", { allow: [] }), action)), [true, true]);
});

test("OpenCode 1 is given the agents whose names are free, and the launch is told of the others", async () => {
  const made = launch([agent("free"), agent("theirs"), agent("old"), agent("explore")]);
  const { OctoboardPlugin } = await made.load("octoboard.js");
  const hooks = await OctoboardPlugin({ directory: "/p" });
  const theirs = { prompt: "THEIRS" };
  const config = { agent: { theirs }, mode: { old: {} }, permission: { edit: "deny" } };
  await hooks.config(config);
  assert.equal(config.agent.theirs, theirs);
  assert.deepEqual(Object.keys(config.agent), ["theirs", "free"]);
  assert.deepEqual(config.agent.free, { description: "D free", mode: "subagent", prompt: "P free", permission: {} });
  assert.deepEqual(made.reported(), { taken: ["theirs", "old", "explore"], unmatched: [], done: true });
});

test("OpenCode 1 starts an agent on its model, and any other as it would have", async () => {
  const made = launch([
    agent("mapped", { model: { family: "openai/gpt-sol" }, effort: "max" }),
    agent("gone", { model: { family: "openai/gpt-nova" } }),
  ]);
  const { OctoboardPlugin } = await made.load("octoboard.js");
  const hooks = await OctoboardPlugin({ directory: "/p", client: { provider: { list: async () => ({ data: LISTED_V1 }) } } });
  await hooks.config({});
  await settled();
  assert.deepEqual(made.reported(), { taken: [], unmatched: ["gone"], done: true });
  const started = async (name) => {
    const output = { message: { model: { providerID: "anthropic", modelID: "claude-opus-5-6" } } };
    await hooks["chat.message"]({ agent: name }, output);
    return output.message.model;
  };
  assert.deepEqual(await started("mapped"), { providerID: "openai", modelID: "gpt-6.2-sol", variant: "max" });
  for (const name of ["gone", "general", undefined]) {
    assert.deepEqual(await started(name), { providerID: "anthropic", modelID: "claude-opus-5-6" });
  }
});

test("OpenCode 1 whose catalogue fails starts an agent on its starter's model", async () => {
  const made = launch([agent("mapped", { model: { family: "openai/gpt-sol" } })]);
  const { OctoboardPlugin } = await made.load("octoboard.js");
  const hooks = await OctoboardPlugin({ directory: "/p", client: { provider: { list: async () => { throw new Error("no"); } } } });
  await hooks.config({});
  await settled();
  // Nothing is said of the family, and nothing more is waited for.
  assert.deepEqual(made.reported(), { taken: [], done: true });
  const output = { message: { model: { providerID: "a", modelID: "b" } } };
  await hooks["chat.message"]({ agent: "mapped" }, output);
  assert.deepEqual(output.message.model, { providerID: "a", modelID: "b" });
});

// OpenCode 2's plugin interface, as far as the plugin uses it, with the agents of `own`.
function v2Host(own) {
  const events = [];
  let wake = () => {};
  const hooks = {};
  const transforms = [];
  const host = {
    agents: new Map(),
    // What the user's configuration says of agents, which OpenCode puts over what plugins do.
    configured: {},
    catalogue: async () => ({ data: LISTED_V2 }),
    hooks,
    send(type) {
      events.push({ type, data: {} });
      wake();
    },
  };
  const rebuild = async () => {
    host.agents = new Map(own.map((id) => [id, { id, permissions: [{ action: "*", resource: "*", effect: "allow" }] }]));
    for (const transform of transforms) {
      await transform({
        list: () => [...host.agents.values()],
        update: (id, change) => {
          if (!host.agents.has(id)) host.agents.set(id, { id, permissions: [{ action: "*", resource: "*", effect: "allow" }] });
          change(host.agents.get(id));
        },
      });
    }
    for (const [id, theirs] of Object.entries(host.configured)) {
      host.agents.set(id, { id, permissions: [], ...host.agents.get(id), ...theirs });
    }
  };
  const hook = async (name, run) => { hooks[name] = run; };
  host.ctx = {
    location: { directory: "/p" },
    tool: { hook }, shell: { hook }, permission: { hook },
    agent: {
      transform: async (transform) => { transforms.push(transform); await rebuild(); },
      reload: rebuild,
      list: async () => ({ data: [...host.agents.values()] }),
      get: async () => { throw new Error("not asked"); },
    },
    model: { list: () => host.catalogue(), default: async () => ({ data: { providerID: "openai", id: "gpt-6-sol" } }) },
    session: { get: async ({ sessionID }) => ({ data: sessionID === "chosen" ? { model: { providerID: "anthropic", id: "claude-opus-5-6", variant: "low" } } : {} }) },
    event: {
      subscribe: async function* () {
        for (;;) {
          while (events.length) yield events.shift();
          await new Promise((resolve) => { wake = resolve; });
        }
      },
    },
  };
  return host;
}

test("OpenCode 2 is given the agents once its own are known, with their limits and models", async () => {
  const made = launch([
    agent("limited", { allow: [["read", "*"]], model: { same: "claude-haiku" }, effort: "high" }),
    agent("gone", { model: { family: "openai/gpt-nova" } }),
    agent("theirs"),
  ]);
  const host = v2Host(["build", "theirs"]);
  await (await made.load("launch/index.js")).default.setup(host.ctx);
  assert.deepEqual([...host.agents.keys()], ["build", "theirs"]);
  assert.equal(made.reported(), null);
  host.send("agent.updated");
  host.send("plugin.updated");
  await new Promise((resolve) => setTimeout(resolve, 600));
  assert.deepEqual([...host.agents.keys()], ["build", "theirs", "limited", "gone"]);
  assert.equal(host.agents.get("theirs").system, undefined);
  const limited = host.agents.get("limited");
  assert.deepEqual([limited.mode, limited.description, limited.system], ["subagent", "D limited", "P limited"]);
  assert.deepEqual(limited.permissions.slice(1).map((rule) => `${rule.action} ${rule.effect}`),
    ["* deny", "external_directory allow", "doom_loop allow", "read allow"]);
  assert.deepEqual(made.reported(), { taken: ["theirs"], unmatched: ["gone"], done: true });

  // A rule of the user's that would open a tool again does not.
  const evaluated = async (name, action, effect) => {
    const request = { agent: name, action, resources: ["x"], effect };
    await host.hooks.evaluate(request);
    return request.effect;
  };
  assert.equal(await evaluated("limited", "shell", "allow"), "deny");
  assert.equal(await evaluated("limited", "read", "ask"), "ask");
  assert.equal(await evaluated("limited", "read", "deny"), "deny");
  assert.equal(await evaluated("theirs", "shell", "allow"), "allow");

  const started = async (sessionID, input) => {
    const call = { tool: "subagent", sessionID, input };
    await host.hooks["execute.before"](call);
    return call.input.model;
  };
  assert.equal(await started("chosen", { agent: "limited" }), "anthropic/claude-haiku-5-5#high");
  assert.equal(await started("other", { agent: "limited" }), "openai/gpt-6-sol#high");
  assert.equal(await started("chosen", { agent: "limited", model: "a/b" }), "a/b");
  assert.equal(await started("chosen", { agent: "gone" }), undefined);
  assert.equal(await started("chosen", { agent: "theirs" }), undefined);
});

test("OpenCode 2 whose catalogue fails is said to lack no family", async () => {
  const made = launch([agent("mapped", { model: { family: "openai/gpt-sol" } })]);
  const host = v2Host(["build"]);
  host.catalogue = async () => { throw new Error("no"); };
  await (await made.load("launch/index.js")).default.setup(host.ctx);
  host.send("plugin.updated");
  host.send("agent.updated");
  await settled();
  assert.deepEqual(made.reported(), { taken: [], done: true });
  const call = { tool: "subagent", sessionID: "chosen", input: { agent: "mapped" } };
  await host.hooks["execute.before"](call);
  assert.equal(call.input.model, undefined);
});

test("an agent the user adds to OpenCode 2 later takes the place of ours of its name", async () => {
  const made = launch([agent("one", { allow: [["read", "*"]] }), agent("two", { allow: [["read", "*"]] })]);
  const host = v2Host(["build"]);
  await (await made.load("launch/index.js")).default.setup(host.ctx);
  host.send("agent.updated");
  await settled();
  host.configured = { one: { description: "THEIRS", mode: "subagent", system: "THEIR PROMPT" } };
  await host.ctx.agent.reload();
  host.send("agent.updated");
  await settled();
  assert.deepEqual(host.agents.get("one"), { id: "one", permissions: [], ...host.configured.one });
  assert.equal(host.agents.get("two").system, "P two");
  const evaluated = async (name) => {
    const request = { agent: name, action: "shell", resources: ["x"], effect: "allow" };
    await host.hooks.evaluate(request);
    return request.effect;
  };
  assert.deepEqual([await evaluated("one"), await evaluated("two")], ["allow", "deny"]);
});

test("under the ask mode an agent of OpenCode 2 asks for what it may use", async () => {
  process.env.OCTOBOARD_OPENCODE_APPROVAL = "ask";
  try {
    const made = launch([agent("limited", { allow: [["read", "*"]] }), agent("free")]);
    const host = v2Host(["build"]);
    await (await made.load("launch/index.js")).default.setup(host.ctx);
    host.send("agent.updated");
    await settled();
    assert.equal(host.agents.get("limited").permissions.at(-1).effect, "ask");
    assert.equal(host.agents.get("limited").permissions.find((rule) => rule.effect === "deny").action, "*");
    assert.deepEqual(host.agents.get("free").permissions, [{ action: "*", resource: "*", effect: "ask" }]);
  } finally {
    delete process.env.OCTOBOARD_OPENCODE_APPROVAL;
  }
});
