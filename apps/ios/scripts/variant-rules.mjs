// Carries the desktop's choice of a daemon code's message variant (`variantOf` in `packages/ui/src/errors/codes.ts`, a
// function per code of the failure's params and the daemon host's operating system) to the iOS app as data. The
// function is run over every combination of the values that can tell its branches apart, and its answers are folded
// into a decision tree the app walks (`DaemonCodeRecord.variant`), so the app holds no copy of any code's rule.

/** The host operating systems a variant may depend on, as the desktop's `PlatformHost["os"]`. */
export const HOST_OSES = ["macos", "linux", "windows"];

/** The name the host's operating system stands under among the params of a tree. */
export const OS_PARAM = "$os";

/** The value classes a param's value falls in besides the literals the code compares it with: absent, empty, a run of
 * zeros, a whole number written with leading zeros, a positive whole number, and any other text. Each has a
 * representative the function is run with. */
export const VALUE_CLASSES = { absent: undefined, empty: "", zero: "0", padded: "07", number: "7", other: "x-other" };

/** Values beyond the classes' representatives that a rule is run with once its tree is built, to catch a rule that
 * tells apart two values the classes put together (a number with leading zeros, a range, a sign, a decimal, spaces). */
const PROBES = ["00", "007", "010", "10", "1700000000", "1-3", "-1", "+1", "1.5", " 7", "7 ", "0x1", "true", "false", "X", "x"];

/** The class of `value` among `literals` (the strings the code's rule names): the literal itself, else one of
 * `VALUE_CLASSES`. The app classifies a value the same way (`DaemonVariantTree.classify`). */
export function classify(value, literals) {
  if (value === undefined) return "absent";
  if (value === "") return "empty";
  if (literals.includes(value)) return `=${value}`;
  if (/^0+$/.test(value)) return "zero";
  if (/^0\d+$/.test(value)) return "padded";
  if (/^[1-9]\d*$/.test(value)) return "number";
  return "other";
}

/** The string literals in a function's source, the values it can compare a param with. */
function literalsOf(source) {
  return [...source.matchAll(/(["'`])((?:(?!\1)[^\\\n])*)\1/g)].map(([, , text]) => text).filter((text) => text !== "");
}

/** The params `variantOf` reads, found by running it with a recording proxy over the values given so far, until no
 * new one turns up. */
function paramsRead(variantOf, literals) {
  const read = new Set();
  const run = (assigned, os) => {
    const proxy = new Proxy(assigned, {
      get: (target, key) => {
        if (typeof key === "string") read.add(key);
        return target[key];
      },
      has: (target, key) => {
        if (typeof key === "string") read.add(key);
        return key in target;
      },
    });
    variantOf(proxy, os);
  };
  let size = -1;
  while (read.size !== size) {
    size = read.size;
    for (const os of HOST_OSES) {
      run({}, os);
      for (const name of [...read]) for (const value of [...literals, ...Object.values(VALUE_CLASSES)]) if (value !== undefined) run({ [name]: value }, os);
    }
  }
  return [...read].sort();
}

/** The decision tree of `variantOf` over `params` (each with its classes) and the host's operating system: a leaf
 * `{ variant }` (null for the code's own message), or a node `{ param, branches, else }` choosing by the param's
 * class, whose `else` stands for every class not listed. Subtrees that agree are merged, so a param that does not
 * matter on a path is not asked. */
function tree(variantOf, params, classes, assigned = {}, os) {
  if (params.length === 0) {
    const variant = variantOf({ ...assigned }, os);
    return { variant: variant ?? null };
  }
  const [param, ...rest] = params;
  const subtrees = new Map();
  for (const cls of classes[param]) {
    const next = param === OS_PARAM ? tree(variantOf, rest, classes, assigned, cls.value) : tree(variantOf, rest, classes, cls.value === undefined ? assigned : { ...assigned, [param]: cls.value }, os);
    subtrees.set(cls.name, next);
  }
  const keys = [...subtrees.values()].map((node) => JSON.stringify(node));
  const counts = new Map();
  for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1);
  const common = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
  if (counts.size === 1) return JSON.parse(common);
  const branches = {};
  for (const [name, node] of subtrees) if (JSON.stringify(node) !== common) branches[name] = node;
  return { param, branches, else: JSON.parse(common) };
}

/** The variant rule of one code's `variantOf`: the literals its params are compared with, and the decision tree. `extra`
 * is text whose literals count too (the source of the cause helpers it calls), and `variants` the code's variant names,
 * which a param may be compared with through a table the source does not spell out. Undefined when the code has no
 * rule. */
export function variantRule(variantOf, extra = "", variants = []) {
  if (typeof variantOf !== "function") return undefined;
  const literals = [...new Set([...literalsOf(variantOf.toString()), ...literalsOf(extra), ...variants])].sort();
  const params = paramsRead(variantOf, literals);
  const classes = Object.fromEntries(params.map((param) => [param, [
    ...Object.entries(VALUE_CLASSES).map(([name, value]) => ({ name, value })),
    ...literals.map((literal) => ({ name: `=${literal}`, value: literal })),
  ]]));
  classes[OS_PARAM] = HOST_OSES.map((os) => ({ name: os, value: os }));
  const decision = tree(variantOf, [...params, OS_PARAM], classes);
  const rule = { literals, tree: decision };
  crossCheck(variantOf, rule, params, classes);
  return rule;
}

/** Runs `variantOf` with every probe value of each param (the classes' representatives, `PROBES`, and each literal
 * changed in case or with text added), the other params taking each of their classes' representatives, on every host,
 * and throws where the tree chooses differently: the classes do not tell apart values the function does. */
function crossCheck(variantOf, rule, params, classes) {
  const representatives = (param) => classes[param].map((cls) => cls.value);
  const probes = [...new Set([...Object.values(VALUE_CLASSES), ...PROBES, ...rule.literals.flatMap((literal) => [literal, literal.toUpperCase(), `${literal}x`, ` ${literal}`])])];
  const assignments = (names) => names.reduce((all, name) => all.flatMap((assigned) => representatives(name).map((value) => ({ ...assigned, [name]: value }))), [{}]);
  for (const param of params) {
    const others = assignments(params.filter((name) => name !== param));
    for (const value of probes) {
      for (const base of others) {
        const assigned = Object.fromEntries(Object.entries({ ...base, [param]: value }).filter(([, given]) => given !== undefined));
        for (const os of HOST_OSES) {
          const expected = variantOf({ ...assigned }, os) ?? null;
          const chosen = chooseVariant(rule, assigned, os);
          if (chosen !== expected) {
            throw new Error(`The variant tree chooses ${JSON.stringify(chosen)} for ${JSON.stringify(assigned)} on ${os}, where variantOf chooses ${JSON.stringify(expected)}: its value classes do not tell those values apart`);
          }
        }
      }
    }
  }
}

/** Walks a rule's tree for `params` on a host of `os`, as the app does: the variant, or null for the code's own message. */
export function chooseVariant(rule, params, os) {
  let node = rule.tree;
  while (node.param !== undefined) {
    const cls = node.param === OS_PARAM ? os : classify(params[node.param], rule.literals);
    node = node.branches[cls] ?? node.else;
  }
  return node.variant;
}

/** The source of the helpers of `causesSource` (the UI's `errors/causes.ts`) that `variantOf` calls, with the lists of
 * causes they read: the text whose literals a code compares its `cause` with. */
export function helperSource(variantOf, causesSource) {
  const parts = [];
  for (const [, name] of variantOf.toString().matchAll(/\b([a-z]\w*Cause)\b/g)) {
    const body = new RegExp(`export function ${name}\\b[\\s\\S]*?\\n}`).exec(causesSource)?.[0];
    if (!body) continue;
    parts.push(body);
    for (const [list] of body.matchAll(/\b[A-Z][A-Z_]+_CAUSES\b/g)) {
      const declaration = new RegExp(`const ${list} = \\[[^\\]]*\\]`).exec(causesSource)?.[0];
      if (declaration) parts.push(declaration);
    }
  }
  return parts.join("\n");
}
