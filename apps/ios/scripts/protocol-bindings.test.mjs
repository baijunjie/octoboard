import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { compareVersions } from "../../desktop/scripts/release-manifest.mjs";
import { generateBindings, memberName, outputDir, readBaseline, readSchemas, SCHEMAS, typeName } from "./protocol-bindings.mjs";

const fixtures = fileURLToPath(new URL("../Packages/OctoboardKit/Tests/OctoboardProtocolTests/Fixtures/", import.meta.url));

test("the committed bindings are what the committed schema generates", () => {
  const generated = generateBindings(readSchemas(), readBaseline());
  const committed = readdirSync(outputDir).filter((name) => name.endsWith(".generated.swift")).sort();
  assert.deepEqual(committed, Object.keys(generated).sort(), "the generated files differ: run `pnpm --filter @octoboard/ios generate:protocol`");
  for (const [name, content] of Object.entries(generated)) {
    assert.ok(readFileSync(path.join(outputDir, name), "utf8") === content, `${name} is stale: run \`pnpm --filter @octoboard/ios generate:protocol\``);
  }
});

// A minimal validator for the constructs the schema uses, so the Swift tests' fixtures are held to the schema they are
// decoded by. Unknown properties are allowed, as the protocol allows them.
function validate(schema, node, value, where = "$") {
  const defs = schema.$defs ?? {};
  const fail = (message) => [`${where}: ${message}`];
  if (node === true || node === undefined) return [];
  if (node.$ref) {
    const errors = validate(schema, defs[node.$ref.replace("#/$defs/", "")], value, where);
    const { $ref: _ref, ...rest } = node;
    return [...errors, ...validate(schema, rest, value, where)];
  }
  const errors = [];
  if (node.type !== undefined) {
    const types = Array.isArray(node.type) ? node.type : [node.type];
    const kind = value === null ? "null" : Array.isArray(value) ? "array" : Number.isInteger(value) ? "integer" : typeof value;
    if (!types.some((type) => type === kind || (type === "number" && kind === "integer"))) return fail(`expected ${types.join(" or ")}, got ${kind}`);
  }
  if (node.const !== undefined && value !== node.const) return fail(`expected ${JSON.stringify(node.const)}`);
  if (node.enum && !node.enum.includes(value)) return fail(`${JSON.stringify(value)} is not one of the values`);
  for (const key of ["oneOf", "anyOf"]) {
    if (!node[key]) continue;
    const matches = node[key].filter((alternative) => validate(schema, alternative, value, where).length === 0).length;
    if (matches === 0 || (key === "oneOf" && matches > 1)) return fail(`${matches} alternatives of ${key} match`);
  }
  for (const member of node.allOf ?? []) errors.push(...validate(schema, member, value, where));
  if (value && typeof value === "object" && !Array.isArray(value)) {
    for (const key of node.required ?? []) if (!(key in value)) errors.push(...fail(`missing ${key}`));
    for (const [key, property] of Object.entries(node.properties ?? {})) if (key in value) errors.push(...validate(schema, property, value[key], `${where}.${key}`));
    if (node.additionalProperties && typeof node.additionalProperties === "object") {
      for (const [key, item] of Object.entries(value)) if (!(key in (node.properties ?? {}))) errors.push(...validate(schema, node.additionalProperties, item, `${where}.${key}`));
    }
  }
  if (Array.isArray(value) && node.items) value.forEach((item, index) => errors.push(...validate(schema, node.items, item, `${where}[${index}]`)));
  return errors;
}

test("every fixture of the Swift tests conforms to its schema, except the ones that stand for a newer daemon", () => {
  const schemas = readSchemas();
  const released = readBaseline().schemas;
  const seen = [];
  for (const { file } of SCHEMAS) {
    for (const name of readdirSync(path.join(fixtures, file))) {
      const value = JSON.parse(readFileSync(path.join(fixtures, file, name), "utf8"));
      // A fixture named `released-…` stands for a daemon released in this generation, so it is held to that schema.
      const schema = name.startsWith("released-") ? released[file] : schemas[file];
      const errors = validate(schema, schema, value);
      // A fixture named `unknown-…` or `…-unknown-…` carries what this schema does not know, on purpose.
      if (/(^|-)unknown-/.test(name)) assert.ok(errors.length > 0, `${file}/${name} should not conform`);
      else assert.deepEqual(errors, [], `${file}/${name}`);
      seen.push(`${file}/${name}`);
    }
  }
  assert.ok(SCHEMAS.every(({ file }) => seen.some((name) => name.startsWith(`${file}/`))), "every channel and direction has a fixture");
});

const bindings = (defs, extra = {}) => {
  const schema = (direction) => ({ "x-octoboard-protocol": { generation: 9, channel: "control", direction }, $defs: defs, ...extra });
  return generateBindings(Object.fromEntries(SCHEMAS.map(({ file }) => [file, schema(file)])), { release: { generation: 9 }, schemas: {} })["ControlOutput.generated.swift"];
};

test("an update field is tri-state, a field left out an optional, a required nullable one an optional written as null", () => {
  const swift = bindings({
    Change: {
      type: "object",
      properties: { name: { type: ["string", "null"] }, note: { type: "string" }, ended_at: { type: ["integer", "null"] }, id: { type: "string" } },
      required: ["id", "ended_at"],
    },
  });
  assert.match(swift, /public var name: Tristate<String>/);
  assert.match(swift, /self\.name = try container\.decodeTristate\(String\.self, forKey: \.name\)/);
  assert.match(swift, /try container\.encodeTristate\(name, forKey: \.name\)/);
  assert.match(swift, /public var note: String\?/);
  assert.match(swift, /try container\.encodeIfPresent\(note, forKey: \.note\)/);
  assert.match(swift, /public var endedAt: Int\?/);
  assert.match(swift, /try container\.encodeNullable\(endedAt, forKey: \.endedAt\)/);
  assert.match(swift, /case endedAt = "ended_at"/);
  assert.match(swift, /public var id: String\n/);
});

test("an object that takes in a union told apart by its fields carries each alternative's fields as optional ones", () => {
  const swift = bindings({
    Target: {
      anyOf: [
        { type: "object", properties: { session_id: { type: "string" } }, required: ["session_id"] },
        { type: "object", properties: { project_id: { type: "string" } }, required: ["project_id"] },
      ],
    },
    List: { type: "object", allOf: [{ $ref: "#/$defs/Target" }], properties: { limit: { type: "integer" } }, required: ["limit"] },
  });
  assert.match(swift, /public struct List: Codable/);
  assert.match(swift, /public var sessionId: String\?/);
  assert.match(swift, /public var projectId: String\?/);
  assert.match(swift, /public var limit: Int\n/);
});

test("a set of strings keeps a value it does not know, and a union of objects an unknown variant", () => {
  const swift = bindings({
    Status: { oneOf: [{ type: "string", enum: ["working", "waiting_user"] }, { type: "string", const: "dormant" }] },
    Event: {
      oneOf: [
        { type: "object", properties: { type: { type: "string", const: "ping" } }, required: ["type"] },
        { type: "object", properties: { status: { $ref: "#/$defs/Status" }, type: { type: "string", const: "status_changed" } }, required: ["type", "status"] },
      ],
    },
  });
  assert.match(swift, /public enum Status: RawRepresentable, Codable, Hashable, Sendable \{\n {4}case working\n {4}case waitingUser\n {4}case dormant\n/);
  assert.match(swift, /default: self = \.unrecognized\(rawValue\)/);
  assert.match(swift, /case ping\n/);
  assert.match(swift, /case statusChanged\(StatusChanged\)/);
  assert.match(swift, /case "status_changed": self = \.statusChanged\(try StatusChanged\(from: decoder\)\)/);
  assert.match(swift, /default: self = \.unrecognized\(tag\)/);
  assert.match(swift, /public var status: ControlOutput\.Status\n/);
});

test("a schema addition only adds to the generated code", () => {
  const before = bindings({ Thing: { type: "object", properties: { a: { type: "string" } }, required: ["a"] } });
  const after = bindings({ Thing: { type: "object", properties: { a: { type: "string" }, b: { type: "integer" } }, required: ["a"] }, Other: { type: "string", enum: ["x"] } });
  assert.match(after, /public var a: String\n/);
  assert.match(after, /public var b: Int\?/);
  assert.match(after, /public enum Other/);
  assert.match(before, /public var a: String\n/);
});

test("a construct the generator does not know stops it with where it is", () => {
  assert.throws(() => bindings({ Odd: { type: "object", properties: { x: { not: { type: "string" } } } } }), /\$defs\/Odd\/properties\/x/);
});

test("the generation is taken from the schema files, which must agree", () => {
  const files = generateBindings(Object.fromEntries(SCHEMAS.map(({ file }) => [file, { "x-octoboard-protocol": { generation: 7 }, $defs: {} }])), { release: { generation: 7 }, schemas: {} });
  assert.match(files["ProtocolGeneration.generated.swift"], /public static let current = 7/);
  assert.throws(() => generateBindings(Object.fromEntries(SCHEMAS.map(({ file }, index) => [file, { "x-octoboard-protocol": { generation: index }, $defs: {} }])), { release: { generation: 0 }, schemas: {} }), /one protocol generation/);
});

// What a daemon of this generation sends, against the released snapshot of the generation: a field required now that
// a released daemon does not send (or does not require) is read when present and nil when absent.
const outputBindings = (defs, releasedDefs, release = { generation: 9, version: "1.0.0" }) => {
  const schema = (file, $defs) => ({ "x-octoboard-protocol": { generation: 9, channel: file.split("-")[0], direction: file.split("-")[1] }, $defs });
  const schemas = Object.fromEntries(SCHEMAS.map(({ file }) => [file, schema(file, defs)]));
  const released = { release, schemas: Object.fromEntries(SCHEMAS.map(({ file }) => [file, schema(file, releasedDefs)])) };
  return generateBindings(schemas, released);
};

test("a field required now that a released daemon of the generation leaves out is read only when present", () => {
  const now = {
    Info: { type: "object", properties: { id: { type: "string" }, mode: { type: "string" }, tag: { type: "string" }, nested: { type: "object", properties: { a: { type: "boolean" } }, required: ["a"] } }, required: ["id", "mode", "tag", "nested"] },
    Fresh: { type: "object", properties: { x: { type: "string" } }, required: ["x"] },
  };
  const released = {
    Info: { type: "object", properties: { id: { type: "string" }, tag: { type: "string" }, nested: { type: "object", properties: {} } }, required: ["id", "nested"] },
  };
  const files = outputBindings(now, released);
  const output = files["ControlOutput.generated.swift"];
  // Kept as it was released.
  assert.match(output, /public var id: String\n/);
  assert.match(output, /self\.id = try container\.decode\(String\.self, forKey: \.id\)/);
  // Added since the release, or required only since: optional, with the release named.
  assert.match(output, /Not sent by a daemon released in this generation \(1\.0\.0\): nil from it\.\n\s+public var mode: String\?/);
  assert.match(output, /self\.mode = try container\.decodeIfPresent\(String\.self, forKey: \.mode\)/);
  assert.match(output, /self\.tag = try container\.decodeIfPresent\(String\.self, forKey: \.tag\)/);
  // Within a nested object, at the same path.
  assert.match(output, /self\.a = try container\.decodeIfPresent\(Bool\.self, forKey: \.a\)/);
  // A type the release does not have is new, and read as it is now.
  assert.match(output, /self\.x = try container\.decode\(String\.self, forKey: \.x\)/);
  // What the daemon reads is generated as it is.
  assert.match(files["ControlInput.generated.swift"], /self\.mode = try container\.decode\(String\.self, forKey: \.mode\)/);
});

test("a union's variant is held to the released variant of the same type, wherever the release put it", () => {
  const variant = (type, properties, required) => ({ type: "object", properties: { type: { const: type }, ...properties }, required: ["type", ...required] });
  const now = { Event: { oneOf: [variant("added", { a: { type: "string" } }, ["a"]), variant("hello", { v: { type: "string" }, w: { type: "string" } }, ["v", "w"])] } };
  const released = { Event: { oneOf: [variant("hello", { v: { type: "string" } }, ["v"])] } };
  const output = outputBindings(now, released)["ControlOutput.generated.swift"];
  assert.match(output, /self\.v = try container\.decode\(String\.self, forKey: \.v\)/);
  assert.match(output, /self\.w = try container\.decodeIfPresent\(String\.self, forKey: \.w\)/);
  // A variant added since the release is new, and read as it is now.
  assert.match(output, /self\.a = try container\.decode\(String\.self, forKey: \.a\)/);
});

test("the generation stops where an object type the release lacks is referenced from a place the release has", () => {
  const object = (properties) => ({ type: "object", properties, required: Object.keys(properties) });
  // Renamed since the release.
  const renamed = { Info: object({ detail: { $ref: "#/$defs/NewDetail" } }), NewDetail: object({ a: { type: "string" } }) };
  const before = { Info: object({ detail: { $ref: "#/$defs/Detail" } }), Detail: object({ a: { type: "string" } }) };
  assert.throws(() => outputBindings(renamed, before), /\$defs\/Info\/properties\/detail: references NewDetail, which the released schema does not have/);
  // An inline object turned into a reference.
  const inline = { Info: object({ detail: object({ a: { type: "string" } }) }) };
  assert.throws(() => outputBindings(renamed, inline), /references NewDetail/);
  // A new type at a new place is new, and read as it is now; a reference to a value type is no object to compare.
  const added = { Info: object({ detail: { $ref: "#/$defs/NewDetail" }, mode: { $ref: "#/$defs/Mode" } }), NewDetail: object({ a: { type: "string" } }), Mode: { enum: ["a", "b"] } };
  assert.doesNotThrow(() => outputBindings(added, { Info: object({ mode: { type: "string" } }) }));
});

test("a renamed keyed union or union of values with an object is caught, a renamed type with no object is not", () => {
  const object = (properties) => ({ type: "object", properties, required: Object.keys(properties) });
  const keyed = (name) => ({ Info: object({ target: { $ref: `#/$defs/${name}` } }), [name]: { anyOf: [object({ session: { type: "string" } }), object({ project: { type: "string" } })] } });
  assert.throws(() => outputBindings(keyed("NewTarget"), keyed("ProcessTarget")), /references NewTarget, which the released schema does not have/);
  const values = (name) => ({ Info: object({ value: { $ref: `#/$defs/${name}` } }), [name]: { anyOf: [{ type: "string" }, object({ text: { type: "string" } })] } });
  assert.throws(() => outputBindings(values("NewValue"), values("Value")), /references NewValue/);
  const scalar = (name) => ({ Info: object({ mode: { $ref: `#/$defs/${name}` } }), [name]: { enum: ["a", "b"] } });
  assert.doesNotThrow(() => outputBindings(scalar("NewMode"), scalar("Mode")));
});

test("a place that moved to another released type is held to the type the release sent there", () => {
  const object = (properties, required = Object.keys(properties)) => ({ type: "object", properties, required });
  const now = { Info: object({ detail: { $ref: "#/$defs/Wide" } }), Wide: object({ a: { type: "string" }, b: { type: "string" } }), Narrow: object({ a: { type: "string" } }) };
  const released = { Info: object({ detail: { $ref: "#/$defs/Narrow" } }), Wide: object({ a: { type: "string" }, b: { type: "string" } }), Narrow: object({ a: { type: "string" } }) };
  const output = outputBindings(now, released)["ControlOutput.generated.swift"];
  // `Wide` as released requires `b`, but the release sent `Narrow` at `detail`, which has no `b`.
  assert.match(output, /self\.a = try container\.decode\(String\.self, forKey: \.a\)/);
  assert.match(output, /self\.b = try container\.decodeIfPresent\(String\.self, forKey: \.b\)/);
});

test("a place is held to what the release sent there whether either side is nullable, and one level deep", () => {
  const object = (properties, required = Object.keys(properties)) => ({ type: "object", properties, required });
  const Wide = object({ a: { type: "string" }, b: { type: "string" } });
  const Narrow = object({ a: { type: "string" } });
  const ref = (name) => ({ $ref: `#/$defs/${name}` });
  const nullable = (node) => ({ anyOf: [node, { type: "null" }] });
  const readOfB = (defs, releasedDefs) => /self\.b = try container\.(\w+)\(String/.exec(outputBindings(defs, releasedDefs)["ControlOutput.generated.swift"])?.[1];
  // Nullable when released and not now, the same type: held to it, which requires `b`.
  assert.equal(readOfB({ Info: object({ detail: ref("Wide") }), Wide }, { Info: object({ detail: nullable(ref("Wide")) }), Wide }), "decode");
  // Moved from `Narrow`, with or without becoming nullable, or both nullable: `b` was not sent there.
  const released = (detail) => ({ Info: object({ detail }), Wide, Narrow });
  assert.equal(readOfB({ Info: object({ detail: nullable(ref("Wide")) }), Wide, Narrow }, released(ref("Narrow"))), "decodeIfPresent");
  assert.equal(readOfB({ Info: object({ detail: ref("Wide") }), Wide, Narrow }, released(nullable(ref("Narrow")))), "decodeIfPresent");
  assert.equal(readOfB({ Info: object({ detail: nullable(ref("Wide")) }), Wide, Narrow }, released(nullable(ref("Narrow")))), "decodeIfPresent");
  // A nullable inline object, released and now.
  assert.equal(readOfB({ Info: object({ detail: nullable(Wide) }) }, { Info: object({ detail: nullable(Narrow) }) }), "decodeIfPresent");
  // A path that goes on past a nullable node, on either side.
  assert.equal(readOfB({ Info: object({ detail: object({ inner: Wide }) }) }, { Info: object({ detail: nullable(object({ inner: Narrow })) }) }), "decodeIfPresent");
  assert.equal(readOfB({ Info: object({ detail: nullable(object({ inner: Wide })) }) }, { Info: object({ detail: object({ inner: Narrow }) }) }), "decodeIfPresent");
  // A place where the release sent no object is not compared.
  assert.equal(readOfB({ Info: object({ detail: ref("Wide") }), Wide }, { Info: object({ detail: { type: "string" } }), Wide }), "decode");
  // A move is followed one level deep: `Info` reached through `Outer`, which moved from `InfoA`, is compared at its own
  // places, where `detail` has always been `Wide`.
  const InfoW = object({ detail: ref("Wide") });
  const InfoA = object({ detail: ref("Narrow") });
  assert.equal(readOfB({ Outer: object({ info: ref("Info") }), Info: InfoW, InfoA, Wide, Narrow }, { Outer: object({ info: ref("InfoA") }), Info: InfoW, InfoA, Wide, Narrow }), "decode");
});

test("a union's null alternatives are left out of the positions", () => {
  const target = (properties) => ({ type: "object", properties, required: Object.keys(properties) });
  const union = (alternatives) => ({ Info: { type: "object", properties: { target: { anyOf: alternatives } }, required: ["target"] } });
  const released = union([target({ session: { type: "string" } }), target({ project: { type: "string" } })]);
  // Become nullable, and with the null first: the same two alternatives, at the same positions.
  const nullable = union([{ type: "null" }, target({ session: { type: "string" }, at: { type: "integer" } }), target({ project: { type: "string" } })]);
  const output = outputBindings(nullable, released)["ControlOutput.generated.swift"];
  assert.match(output, /self\.at = try container\.decodeIfPresent\(Int\.self, forKey: \.at\)/);
  assert.match(output, /self\.session = try container\.decode\(String\.self, forKey: \.session\)/);
});

test("a union of values with several objects names each by its own key, and one that cannot be named stops the generation", () => {
  const object = (properties) => ({ type: "object", properties, required: Object.keys(properties) });
  const union = (alternatives) => ({ Info: object({ answer: { $ref: "#/$defs/Answer" } }), Answer: { anyOf: alternatives } });
  const alone = outputBindings(union([{ type: "string" }, object({ text: { type: "string" } })]), union([{ type: "string" }, object({ text: { type: "string" } })]));
  assert.match(alone["ControlOutput.generated.swift"], /case object\(AnswerValueObject\)/);
  const defs = union([{ type: "string" }, object({ secret_text: { type: "string" } }), object({ choice: { type: "string" } })]);
  const output = outputBindings(defs, defs)["ControlOutput.generated.swift"];
  assert.match(output, /case secretText\(AnswerValueSecretText\)\n\s+case choice\(AnswerValueChoice\)/);
  assert.match(output, /case \.choice\(let value\): try container\.encode\(value\)/);
  assert.doesNotMatch(output, /case object\(/);
  const twins = union([object({ text: { type: "string" } }), object({ text: { type: "string" } })]);
  assert.throws(() => outputBindings(twins, twins), /several object alternatives with nothing to name them by/);
});

test("objects of a union of values that share a key are named by the required key only each has", () => {
  const union = (alternatives) => ({ Info: { type: "object", properties: { answer: { $ref: "#/$defs/Answer" } }, required: ["answer"] }, Answer: { anyOf: alternatives } });
  const text = { type: "string" };
  const shared = [
    { type: "object", properties: { common: text, secret_text: text }, required: ["common", "secret_text"] },
    { type: "object", properties: { common: text, choice: text }, required: ["common", "choice"] },
  ];
  const defs = union([{ type: "string" }, ...shared]);
  const output = outputBindings(defs, defs)["ControlOutput.generated.swift"];
  assert.match(output, /case string\(String\)/);
  assert.match(output, /case secretText\(AnswerValueSecretText\)\n\s+case choice\(AnswerValueChoice\)/);
  // A key the other alternative also lists, or one that is not required, tells nothing apart.
  const optionalOnly = union([
    { type: "object", properties: { common: text, secret_text: text }, required: ["common"] },
    { type: "object", properties: { common: text, choice: text }, required: ["common"] },
  ]);
  assert.throws(() => outputBindings(optionalOnly, optionalOnly), /several object alternatives with nothing to name them by/);
  const listedByTheOther = union([
    { type: "object", properties: { a: text, b: text }, required: ["a", "b"] },
    { type: "object", properties: { b: text, a: text }, required: ["b"] },
  ]);
  assert.throws(() => outputBindings(listedByTheOther, listedByTheOther), /several object alternatives with nothing to name them by/);
});

test("a name derived from a key that is another alternative's name stops the generation, naming the union", () => {
  const object = (properties) => ({ type: "object", properties, required: Object.keys(properties) });
  const union = (alternatives) => ({ Info: object({ answer: { $ref: "#/$defs/Answer" } }), Answer: { anyOf: alternatives } });
  const plain = union([object({ string: { type: "string" } }), object({ text: { type: "string" } }), { type: "string" }]);
  assert.throws(() => outputBindings(plain, plain), /\$defs\/Answer: the union \w+ names its string alternative at 2 `string`, as it does its object alternative at 0/);
  const twins = union([{ type: "string" }, object({ a: { type: "string" } }), object({ a: { type: "string" } })]);
  assert.throws(() => outputBindings(twins, twins), /\$defs\/Answer: the union \w+ has several object alternatives/);
});

test("the generation stops where an untagged union has another number of alternatives than it was released with", () => {
  const target = (properties) => ({ type: "object", properties, required: Object.keys(properties) });
  const union = (alternatives) => ({ Info: { type: "object", properties: { target: { anyOf: alternatives } }, required: ["target"] } });
  const released = union([target({ session: { type: "string" } }), target({ project: { type: "string" } })]);
  const grown = union([target({ session: { type: "string" } }), target({ project: { type: "string" } }), target({ workspace: { type: "string" } })]);
  assert.throws(() => outputBindings(grown, released), /untagged union has 3 alternatives where the release had 2/);
  // With the alternatives it was released with, each is held to the released one at its position.
  const widened = union([target({ session: { type: "string" }, at: { type: "integer" } }), target({ project: { type: "string" } })]);
  assert.match(outputBindings(widened, released)["ControlOutput.generated.swift"], /self\.at = try container\.decodeIfPresent\(Int\.self, forKey: \.at\)/);
});

test("the generation stops without a baseline of the schema's generation, saying how to refresh it", () => {
  assert.throws(() => outputBindings({}, {}, null), /protocol baseline .* is missing: copy contracts\/protocol\/released\/ of the first release/);
  assert.throws(() => outputBindings({}, {}, { generation: 8, version: "0.9.0" }), /of generation 8, not the schema's 9: copy/);
  // A release of the schema's generation is out, so the baseline must be of it.
  const schemas = Object.fromEntries(SCHEMAS.map(({ file }) => [file, { "x-octoboard-protocol": { generation: 9, direction: file.split("-")[1] }, $defs: {} }]));
  const latest = { generation: 9, version: "1.2.0" };
  assert.throws(() => generateBindings(schemas, { release: { generation: 8, version: "0.9.0" }, schemas, latest }), /baseline is of generation 8, not the schema's 9: copy/);
  assert.doesNotThrow(() => generateBindings(schemas, { release: { generation: 9, version: "1.0.0" }, schemas, latest }));
});

test("a type a later release of the generation brought is held to that release, not only to the first", () => {
  const object = (properties, required = Object.keys(properties)) => ({ type: "object", properties, required });
  const schema = (file, $defs) => ({ "x-octoboard-protocol": { generation: 9, channel: file.split("-")[0], direction: file.split("-")[1] }, $defs });
  const all = ($defs) => Object.fromEntries(SCHEMAS.map(({ file }) => [file, schema(file, $defs)]));
  const now = all({ Info: object({ id: { type: "string" } }), Task: object({ id: { type: "string" }, added: { type: "boolean" }, kept: { type: "boolean" } }) });
  const first = all({ Info: object({ id: { type: "string" } }) });
  // The task came with 1.1.0, which sent `kept` but not `added`; 1.2.0 sent both.
  const brought = all({ Info: object({ id: { type: "string" } }), Task: object({ id: { type: "string" }, kept: { type: "boolean" } }) });
  const later = [
    { release: { generation: 9, version: "1.1.0" }, schemas: brought },
    { release: { generation: 9, version: "1.2.0" }, schemas: now },
  ];
  const output = generateBindings(now, { release: { generation: 9, version: "1.0.0" }, schemas: first, latest: { generation: 9, version: "1.2.0" }, later })["ControlOutput.generated.swift"];
  assert.match(output, /self\.added = try container\.decodeIfPresent\(Bool\.self, forKey: \.added\)/);
  assert.match(output, /Not sent by a daemon released in this generation \(1\.1\.0\): nil from it\./);
  assert.match(output, /self\.kept = try container\.decode\(Bool\.self, forKey: \.kept\)/);
  // Without the later snapshot, the first release has no such type, so the field is read as it is now.
  const firstOnly = generateBindings(now, { release: { generation: 9, version: "1.0.0" }, schemas: first, latest: { generation: 9, version: "1.2.0" } })["ControlOutput.generated.swift"];
  assert.match(firstOnly, /self\.added = try container\.decode\(Bool\.self, forKey: \.added\)/);
});

test("the generation stops on a later release snapshot of another generation, or one missing an output schema", () => {
  const schemas = Object.fromEntries(SCHEMAS.map(({ file }) => [file, { "x-octoboard-protocol": { generation: 9, direction: file.split("-")[1] }, $defs: {} }]));
  const base = { release: { generation: 9, version: "1.0.0" }, schemas, latest: { generation: 9, version: "1.2.0" } };
  assert.throws(() => generateBindings(schemas, { ...base, later: [{ release: { generation: 8, version: "0.9.5" }, schemas }] }), /later release 0\.9\.5 is of generation 8, not the schema's 9: remove apps\/ios\/protocol-baseline\/later\//);
  assert.throws(() => generateBindings(schemas, { ...base, later: [{ release: { generation: 9, version: "1.1.0" }, schemas: {} }] }), /later release 1\.1\.0 has no control-output\.schema\.json/);
});

test("the generation stops where the latest release is of a generation above the schema's", () => {
  const schemas = Object.fromEntries(SCHEMAS.map(({ file }) => [file, { "x-octoboard-protocol": { generation: 9, direction: file.split("-")[1] }, $defs: {} }]));
  const baseline = { release: { generation: 9, version: "1.0.0" }, schemas, latest: { generation: 10, version: "2.0.0" } };
  assert.throws(() => generateBindings(schemas, baseline), /latest release .* is of generation 10, above the schema's 9/);
});

test("a schema ahead of every release compares nothing, whatever the baseline holds", () => {
  const object = (properties) => ({ type: "object", properties, required: Object.keys(properties) });
  const schema = (file, generation, $defs) => ({ "x-octoboard-protocol": { generation, channel: file.split("-")[0], direction: file.split("-")[1] }, $defs });
  const now = Object.fromEntries(SCHEMAS.map(({ file }) => [file, schema(file, 10, { Info: object({ id: { type: "string" }, added: { type: "string" } }) })]));
  const older = Object.fromEntries(SCHEMAS.map(({ file }) => [file, schema(file, 9, { Info: object({ id: { type: "string" } }) })]));
  // The baseline and the latest release are of generation 9; no daemon of generation 10 is released.
  const output = generateBindings(now, { release: { generation: 9, version: "1.2.0" }, schemas: older, latest: { generation: 9, version: "1.3.0" } })["ControlOutput.generated.swift"];
  assert.match(output, /self\.added = try container\.decode\(String\.self, forKey: \.added\)/);
  assert.doesNotMatch(output, /Not sent by a daemon released/);
  // With no baseline at all.
  assert.doesNotThrow(() => generateBindings(now, { latest: { generation: 9, version: "1.3.0" } }));
});

test("the committed baseline is of the latest release's generation, and of the schema's, no later than the latest, once that generation is released", () => {
  const { release, latest } = readBaseline();
  const schema = readSchemas()["control-output"]["x-octoboard-protocol"].generation;
  assert.equal(release.generation, latest.generation);
  // While the schema's generation is raised before its first release, the generator compares nothing, and the
  // baseline stays the latest generation's until that release refreshes it.
  if (latest.generation < schema) return;
  assert.equal(release.generation, schema);
  assert.ok(compareVersions(release.version, latest.version) <= 0, `the baseline ${release.version} is later than the latest release ${latest.version}`);
});

test("the committed later snapshots are each in the directory of their version, of the baseline's generation, after it and no later than the latest release", () => {
  const { release, latest, later } = readBaseline();
  for (const snapshot of later) {
    assert.equal(snapshot.directory, snapshot.release.version, `later/${snapshot.directory}/ holds the release ${snapshot.release.version}`);
    assert.equal(snapshot.release.generation, release.generation, `${snapshot.release.version}`);
    assert.ok(compareVersions(release.version, snapshot.release.version) < 0, `${snapshot.release.version} is not after the baseline ${release.version}`);
    assert.ok(compareVersions(snapshot.release.version, latest.version) <= 0, `${snapshot.release.version} is later than the latest release ${latest.version}`);
  }
  const versions = later.map((snapshot) => snapshot.release.version);
  assert.deepEqual(versions, [...versions].sort(compareVersions));
});

test("the baseline includes the latest released outputs and every snapshot states its recorded generation", () => {
  const baseline = readBaseline();
  const snapshots = [baseline, ...baseline.later];
  const newest = snapshots.at(-1);
  assert.deepEqual(newest.release, baseline.latest);
  for (const { file } of SCHEMAS.filter(({ file }) => file.endsWith("-output"))) {
    for (const { release, schemas } of snapshots) {
      assert.equal(schemas[file]?.["x-octoboard-protocol"]?.generation, release.generation, `${release.version} ${file}`);
    }
    const released = new URL(`../../../contracts/protocol/released/${file}.schema.json`, import.meta.url);
    assert.deepEqual(newest.schemas[file], JSON.parse(readFileSync(released, "utf8")));
  }
});

test("names become Swift identifiers", () => {
  assert.equal(memberName("agent_session_id"), "agentSessionId");
  assert.equal(memberName("default"), "`default`");
  assert.equal(memberName("1m"), "_1m");
  assert.equal(memberName("x-y.z"), "xYZ");
  assert.equal(typeName("session_upserted"), "SessionUpserted");
});
