// The agents a launch gives OpenCode, for both generations' plugins (`plugin.js`, `plugin-v2.js`):
// which of them are free to give, what each may do, and what each runs on. The launch writes them
// to `octoboard-agents.json` beside this file (`agents.rs`), and reads what came of them from the
// file named there. No agent is written to a file of the user's.
//
// An agent is `{ name, description, prompt, model, effort, allow, deny }`: `model` is `null` for the
// model of the agent that starts it, `{ family: "<provider>/<family>" }` for the newest of a family,
// or `{ same: "<family>" }` for that family at its starter's model provider; `allow` is `null` or the
// only `[action, resource]` pairs it may use, and `deny` the actions it may not, both in OpenCode's
// names, `*` standing for any text.

import { readFileSync, renameSync, writeFileSync } from "node:fs";

// How long the catalogue may take to answer as an agent starts, before it runs on its starter's
// model.
const CATALOGUE_DEADLINE_MS = 5000;
// What a tool needs beside its own permission, which OpenCode asks for by a name of its own: a path
// outside the project, and the same call over and over. They stay as they are without the agent.
const BESIDE_TOOLS = ["external_directory", "doom_loop"];
// What OpenCode 1 lets an agent do where no rule says otherwise (1.19.6), for the actions a
// permission of ours can name.
const V1_DEFAULTS = {
  "*": "allow",
  doom_loop: "ask",
  external_directory: "ask",
  read: { "*": "allow", "*.env": "ask", "*.env.*": "ask", "*.env.example": "allow" },
};

export function readAgents() {
  try {
    const { agents, report } = JSON.parse(readFileSync(new URL("./octoboard-agents.json", import.meta.url), "utf8"));
    return Array.isArray(agents) && agents.length && typeof report === "string" ? { agents, report } : null;
  } catch {
    return null;
  }
}

// Tells the launch which agents' names were `taken`, once the catalogue is known which ask for a
// family it does not offer (`unmatched`), and whether nothing more is to come (`done`). Written
// whole, so that the launch never reads half of it.
export function reportAgents(given, outcome) {
  try {
    writeFileSync(`${given.report}.new`, JSON.stringify(outcome), { mode: 0o600 });
    renameSync(`${given.report}.new`, given.report);
  } catch {}
}

// Whether `pattern` stands for `text`, as both generations read their rules: a ` *` at its end is
// optional, so `bash *` stands for `bash` too (1.19.6, 2.4.1, 2.6.6).
export function wildcard(text, pattern) {
  const expression = pattern.replaceAll("\\", "/")
    .replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")
    .replace(/ \.\*$/, "( .*)?");
  return new RegExp("^" + expression + "$", process.platform === "win32" ? "si" : "s")
    .test(text.replaceAll("\\", "/"));
}

// The patterns that together stand for what both `pattern` and `action` do. `action` is a name, or
// `<beginning>*` for the tools of an MCP server; it is itself the answer where `pattern` stands for
// all of it.
function within(pattern, action) {
  if (!action.endsWith("*")) return wildcard(action, pattern) ? [action] : [];
  const beginning = action.slice(0, -1);
  // What may be left of the pattern once it has stood for the beginning.
  // A ` *` at its end is optional: what is with and what is without it are two patterns, the first
  // with one more star, which is not optional.
  let rests = new Set(pattern.endsWith(" *") ? [`${pattern}*`, pattern.slice(0, -2)] : [pattern]);
  // A `*` may stand for nothing more.
  const spread = () => {
    for (const rest of rests) if (rest.startsWith("*")) rests.add(rest.slice(1));
  };
  spread();
  for (const letter of beginning) {
    const after = new Set();
    for (const rest of rests) {
      if (rest.startsWith("*")) after.add(rest);
      else if (rest && wildcard(letter, rest[0])) after.add(rest.slice(1));
    }
    rests = after;
    spread();
  }
  if ([...rests].some((rest) => /^\*+$/.test(rest))) return [action];
  return [...rests].filter((rest) => !rests.has(`*${rest}`)).map((rest) => beginning + rest);
}

// Whether `agent` may not use `action` on `resources`, whatever another rule says.
export function forbids(agent, action, resources = []) {
  if (agent.deny.some((denied) => wildcard(action, denied))) return true;
  if (agent.allow === null || BESIDE_TOOLS.includes(action)) return false;
  const allowed = agent.allow.filter(([allowed]) => wildcard(action, allowed));
  return !allowed.length || !resources.every((asked) => allowed.some(([, resource]) => wildcard(asked, resource)));
}

const isRules = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const pairs = (rule) => (typeof rule === "string" ? [["*", rule]] : isRules(rule) ? Object.entries(rule) : []);

const STRICTNESS = ["allow", "ask", "deny"];
const strictest = (rules) => rules.flatMap(([, ...effects]) => effects.map(([, effect]) => effect))
  .reduce((a, b) => (STRICTNESS.indexOf(b) > STRICTNESS.indexOf(a) ? b : a), "allow");

// The `[resource, effect]…` of a rule, with none named by digits alone, which an object puts before
// its other names wherever it is written: an `allow` for one is left out, and an `ask` or `deny`
// holds for whatever stands in place of the last digit, or after a single one: a lone `?` would be the
// `*` most tools ask for. `before` are the rules it comes after.
function ordered(effects, before) {
  const placed = [];
  for (const [asked, effect] of effects) {
    if (!/^(0|[1-9]\d*)$/.test(asked)) {
      placed.push([asked, effect]);
    } else if (effect !== "allow") {
      const single = asked.length === 1;
      const beginning = asked.slice(0, -1);
      const wider = single ? `${asked}*` : `${beginning}?`;
      const reaches = (other) => (single ? within(other, wider).length > 0
        : [...other, "\0"].some((last) => wildcard(beginning + last, other)));
      // An `ask` reaching further than it was written opens nothing that was refused.
      const refused = [...before.flatMap(([, ...rule]) => rule), ...placed]
        .some(([other, held]) => held === "deny" && reaches(other));
      placed.push([wider, refused ? "deny" : effect]);
    }
  }
  return placed;
}

// What `rules`, `[action, [resource, effect]…]` each, say of the whole of `action`, as one object.
function inForce(rules, action) {
  let own = {};
  for (const [pattern, ...effects] of rules) {
    if (!wildcard(action, pattern)) continue;
    for (const [asked, effect] of effects) {
      // One for everything overrules what came before it.
      if (asked === "*") own = {};
      else delete own[asked];
      own[asked] = effect;
    }
  }
  return own;
}

// The `permission` of `agent` in OpenCode 1, whose agents' rules are followed after the
// configuration's, `configured`: an `allow` of ours would overrule a `deny` of the user's. So what an
// agent limited to some tools may use holds the rules in force for those tools without it.
export function v1Permission(agent, configured) {
  const rules = {};
  // Written last, as the last of the rules that match holds.
  const write = (key, value) => {
    delete rules[key];
    rules[key] = value;
  };
  if (agent.allow !== null) {
    rules["*"] = "deny";
    const user = typeof configured === "string" ? { "*": configured } : isRules(configured) ? configured : {};
    const layers = [...Object.entries(V1_DEFAULTS), ...Object.entries(user)];
    for (const [action, resource] of [...BESIDE_TOOLS.map((beside) => [beside, "*"]), ...agent.allow]) {
      // What the rules say of this action, in their order.
      let own = [];
      for (const [pattern, rule] of layers) {
        const effects = pairs(rule);
        for (const part of within(pattern, action)) {
          // One for all of the action overrules what came before it.
          if (part === action && effects.some(([asked]) => asked === "*")) own = [];
          own.push([part, ...ordered(effects, own)]);
        }
      }
      if (resource !== "*") {
        const effect = Object.entries(inForce(own, action)).findLast(([asked]) => wildcard(resource, asked))?.[1];
        // Every other one is refused by the rule for everything, written first.
        write(action, { ...rules[action], ...(effect ? { [resource]: effect } : {}) });
        continue;
      }
      const written = new Set();
      own.forEach(([part, ...effects], at) => {
        const alone = inForce([[part, ...effects]], part);
        if (!part.includes("*")) {
          // An object holds a name once: where the last rule for it stands, with all that hold there.
          if (own.findLastIndex(([other]) => other === part) !== at) return;
          if (!part.includes("?")) write(part, inForce(own, part));
          // One for several names would overrule what stands between its places for some of them.
          else write(part, own.findIndex(([other]) => other === part) < at ? strictest(own) : alone);
          return;
        }
        // Another star changes nothing of what a pattern stands for, and makes it another name.
        while (written.has(part)) part = part.replace("*", "**");
        written.add(part);
        write(part, alone);
      });
    }
  }
  for (const action of agent.deny) write(action, "deny");
  return rules;
}

// The rules OpenCode 2 is to follow for `agent` after those it has without configuration, `base`,
// which are followed again within the tools it is limited to. The user's own rules come after these,
// so a `deny` of theirs holds, and an `allow` of theirs is kept from reopening ours by `forbids`.
export function v2Rules(agent, base) {
  const rules = [];
  if (agent.allow !== null) {
    rules.push({ action: "*", resource: "*", effect: "deny" });
    for (const [action, resource] of [...BESIDE_TOOLS.map((beside) => [beside, "*"]), ...agent.allow]) {
      for (const rule of base) {
        for (const part of within(rule.action, action)) {
          if (resource === "*") rules.push({ action: part, resource: rule.resource, effect: rule.effect });
          else if (wildcard(resource, rule.resource)) rules.push({ action: part, resource, effect: rule.effect });
        }
      }
    }
  }
  for (const action of agent.deny) rules.push({ action, resource: "*", effect: "deny" });
  return rules;
}

// The models of OpenCode 1's `provider.list` an agent can run on.
export function v1Models(listed) {
  const connected = new Set(listed.connected);
  return listed.all.filter((provider) => connected.has(provider.id)).flatMap((provider) =>
    Object.values(provider.models)
      .filter((model) => model.status !== "deprecated" && model.capabilities?.toolcall !== false)
      .map((model) => ({
        provider: provider.id,
        id: model.id,
        family: model.family,
        released: Date.parse(model.release_date) || 0,
        variants: Object.keys(model.variants ?? {}),
      })));
}

// The models of OpenCode 2's catalogue an agent can run on.
export function v2Models(listed) {
  return listed
    .filter((model) => model.status !== "deprecated" && model.enabled !== false && model.capabilities?.tools !== false)
    .map((model) => ({
      provider: model.providerID,
      id: model.id,
      family: model.family,
      released: model.time?.released ?? 0,
      variants: (model.variants ?? []).map((variant) => variant.id),
    }));
}

// Words of a model's id that make it no special edition: its size, how its numbers are stored or that
// it is made to be instructed, and a name for whichever is the newest.
const PLAIN_WORDS = /^([ae]?\d+(x\d+)?[bkt]|fp\d+|bf\d+|instruct|it|latest)$/;

// The version in a model's id, whether it is a `special` edition (a faster one, one for images, a
// preview), and how many words the id has beside the version and the family's.
function edition(model) {
  const family = model.family.toLowerCase().split(/[^a-z0-9]+/);
  const version = [];
  let special = false;
  let others = 0;
  let named = false;
  let ended = false;
  const name = model.id.slice(model.id.lastIndexOf("/") + 1).toLowerCase()
    // Where it runs, and the dates that are not one number: a whole one, or a month and its year,
    // which are no `10-2026` of `5.10-2026-08-01`.
    .replace(/@.*$/, "").replace(/\d{4}-\d{2}-\d{2}/, "0000")
    .replace(/(?<![\d.])(0[1-9]|1[0-2])-20\d{2}(?!\d)/, "0000");
  for (const word of name.split(/[^a-z0-9]+/)) {
    if (!word) continue;
    if (family.includes(word)) {
      named = true;
      continue;
    }
    // `k2` of `k2.5` and `qwen3` of `qwen3.5` are a letter or a name with the first number of the
    // version, `3p5` is `3.5`, and `4o` another kind of `4`.
    const [, letters, first, second, kind] = /^([a-z]*?)(0|[1-9]\d{0,2})(?:p(\d))?([ac-jl-su-z])?$/.exec(word) ?? [];
    const counted = first !== undefined && (letters.length < 2 || family.includes(letters));
    // A `v1` after the version is the revision of that edition.
    if (counted && !ended && !(letters === "v" && version.length)) {
      version.push(...[first, second].filter(Boolean).map(Number));
      if (kind) special = true;
      named ||= family.includes(letters);
      continue;
    }
    others += 1;
    ended = version.length > 0;
    // What comes before the family's name is whose model it is.
    if (named && !counted && !PLAIN_WORDS.test(word) && !/^\d+$/.test(word)) special = true;
  }
  // `56` is `5.6`, and `4.20` comes before `4.3`.
  const digits = version.flatMap((number) => (number > 19 && number < 100 ? [Math.floor(number / 10), number % 10] : [number]));
  return { version: digits, special, others };
}

const newer = (a, b) => {
  for (let at = 0; at < Math.max(a.length, b.length); at += 1) {
    const difference = (b[at] ?? -1) - (a[at] ?? -1);
    if (difference) return difference;
  }
  return 0;
};

// The newest model of `family` at `provider`. A special edition is taken only where there is no plain
// model, whatever its version.
export function newest(models, provider, family) {
  const found = models
    .filter((model) => model.provider === provider && model.family === family)
    .map((model) => ({ model, ...edition(model) }));
  found.sort((a, b) => a.special - b.special || newer(a.version, b.version) || a.others - b.others
    || b.model.released - a.model.released || a.model.id.length - b.model.id.length);
  return found[0]?.model;
}

const familyOf = (model) => {
  const slash = model.family.indexOf("/");
  return [model.family.slice(0, slash), model.family.slice(slash + 1)];
};

// The agents of `given` that ask for a family of their own which `models` does not offer.
export function unmatched(given, models) {
  return given.filter((agent) => agent.model?.family && !newest(models, ...familyOf(agent.model))).map((agent) => agent.name);
}

// What `agent` runs on when an agent on `starter` (`{ provider, id, variant }`) starts it: a model
// with the reasoning effort it asks for, else its starter's, where the model takes that. `null`
// where that is what its starter runs on.
export function chosen(agent, starter, models) {
  const wanted = agent.model?.family ? familyOf(agent.model) : agent.model?.same ? [starter.provider, agent.model.same] : null;
  const matched = wanted && newest(models, ...wanted);
  const model = matched ?? models.find((model) => model.provider === starter.provider && model.id === starter.id);
  if (!model) return null;
  const variant = [agent.effort, starter.variant].find((effort) => effort && model.variants.includes(effort));
  if (model.id === starter.id && model.provider === starter.provider && (variant ?? starter.variant) === starter.variant) return null;
  return { provider: model.provider, id: model.id, variant };
}

// `promise`, or `undefined` where it fails or takes too long.
export function inTime(promise) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, CATALOGUE_DEADLINE_MS);
    Promise.resolve(promise).then(resolve, () => resolve()).finally(() => clearTimeout(timer));
  });
}
