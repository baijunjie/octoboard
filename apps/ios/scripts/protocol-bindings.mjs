#!/usr/bin/env node
// `pnpm --filter @octoboard/ios generate:protocol`: writes the app's wire types, `OctoboardProtocol/*.generated.swift`,
// from the protocol's JSON Schema in `contracts/protocol/`, the language-neutral description the daemon renders from its
// own types. The files are committed and never edited by hand; `protocol-bindings.test.mjs` fails when they no longer
// match the schema.
//
// Each schema file (one channel and direction) becomes one namespace (`ControlInput`, `ControlOutput`, `TerminalInput`,
// `TerminalOutput`), since a type both sides send can differ between the files. Within it:
//
// - an object is a struct with explicit `Codable` code; a property left out of `required` that allows `null` is a
//   `Tristate` (absent, null or a value), one that does not is an optional, a required nullable one an optional that
//   encodes `null`;
// - a set of strings is an enum with an `unrecognized(String)` case, so a value a newer daemon adds decodes instead of
//   failing, and is carried for the app to show neutrally and never act on;
// - a union of objects told apart by a constant property (`type`, `kind`) is an enum with an `unrecognized` case, so an
//   unknown event or variant is decoded and can be ignored;
// - a union of plain values is an enum with one case per JSON type;
// - unknown fields are ignored, as `Codable` does;
// - in what the daemon sends (the `output` files), a property that is required now but that the baseline does not
//   require at the same place is an optional read with `decodeIfPresent`, nil from a released daemon that does not send
//   it: a generation only grows, and a client must keep reading every daemon of its generation. The app reads such a
//   field with the meaning released daemons had when it is absent. The baseline (`apps/ios/protocol-baseline/`) is the
//   snapshot of the *first* release of the current generation, its output schemas and a `release.json` naming its
//   version and generation, and under `later/<version>/` the same snapshot of each later release of the generation. A
//   field is held to every snapshot: one a release lacks at a place it has is optional. The first release alone is not
//   enough, since a type a later release brought (one the first release does not have) is new to it, so a field added
//   to that type afterwards would be read strictly from the release that brought it; `contracts/protocol/released/`,
//   the latest release, would drop the earlier ones as each new one is released. The release script
//   (`apps/desktop/scripts/release-desktop.mjs`) keeps it: the first release of a new generation refreshes the baseline
//   and empties `later/`, each later one adds its own snapshot there. A later snapshot of another generation stops the
//   generation. While the schema's generation is above the latest
//   release's (`contracts/protocol/released/release.json`), no daemon of it is released yet, so nothing is compared and
//   nothing becomes optional, as the daemon's guard compares nothing across a raised generation; once a release of it
//   is out, the baseline must be of it, and the generation stops until it is, saying to copy that first release's
//   snapshot into it. A schema below the latest release's generation stops the generation too. The comparison is by
//   the released type at the place, not by type name: an object is held to the baseline's node at its path
//   (`$defs/<name>/properties/...`), and a named type also to what the release sent at each place that refers to it
//   now, so a place that moved to another type the release has is held to the type the release sent there. A move is
//   followed one level deep: a type reached only through a moved parent is compared at its own places. A union's
//   alternatives are matched by their tag, an untagged union's by position among its alternatives other than `null`.
//   A type the release does not have, at a place the release does not have, is new, so it is read as it is now. The
//   generation also stops when a type that holds an object and that the release does not have is referenced from a
//   place the release has (a renamed type, or an inline object turned into a reference, whose fields could not be
//   compared), and when an untagged union, matched by position, has another number of alternatives than it was
//   released with.
//
// The constructs handled are the ones the schema uses; anything else stops the generator with the path of the schema
// node, rather than producing a type that reads less than the protocol says.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { compareVersions } from "../../desktop/scripts/release-manifest.mjs";

export const SCHEMAS = [
  { file: "control-input", namespace: "ControlInput" },
  { file: "control-output", namespace: "ControlOutput" },
  { file: "terminal-input", namespace: "TerminalInput" },
  { file: "terminal-output", namespace: "TerminalOutput" },
];
const SCHEMA_DIR = new URL("../../../contracts/protocol/", import.meta.url);
const RELEASED_DIR = new URL("../../../contracts/protocol/released/", import.meta.url);
const BASELINE_DIR = new URL("../protocol-baseline/", import.meta.url);
/** The directory of `protocol-baseline/` that holds a snapshot of each later release of the generation, by version. */
const LATER = "later";
const REFRESH = "copy contracts/protocol/released/ of the first release of the current generation (its output schemas and release.json) into apps/ios/protocol-baseline/";
const OUTPUT_DIR = fileURLToPath(new URL("../Packages/OctoboardKit/Sources/OctoboardProtocol/", import.meta.url));

const HEADER = "// Generated by `pnpm --filter @octoboard/ios generate:protocol` from contracts/protocol/. Do not edit.\n";
const UNRECOGNIZED = "unrecognized";

const KEYWORDS = new Set([
  "associatedtype", "class", "deinit", "enum", "extension", "fileprivate", "func", "import", "init", "inout", "internal",
  "let", "open", "operator", "private", "precedencegroup", "protocol", "public", "rethrows", "static", "struct",
  "subscript", "typealias", "var", "break", "case", "catch", "continue", "default", "defer", "do", "else", "fallthrough",
  "for", "guard", "if", "in", "repeat", "return", "throw", "switch", "where", "while", "Any", "as", "await", "false", "is",
  "nil", "self", "Self", "super", "throws", "true", "try", "Type", "Protocol",
]);

const words = (name) => name.split(/[^A-Za-z0-9]+/).filter(Boolean);
/** `snake_case`, `kebab-case` or `dotted.name` as lowerCamelCase, escaped where Swift reserves it. */
export function memberName(name) {
  const parts = words(name);
  let result = parts.map((part, index) => index === 0 ? part.charAt(0).toLowerCase() + part.slice(1) : part.charAt(0).toUpperCase() + part.slice(1)).join("");
  if (result === "") result = "empty";
  if (/^[0-9]/.test(result)) result = `_${result}`;
  return KEYWORDS.has(result) ? `\`${result}\`` : result;
}
/** A name as UpperCamelCase, for a type. */
export function typeName(name) {
  const result = words(name).map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join("") || "Value";
  return /^[0-9]/.test(result) ? `_${result}` : result;
}
const bare = (member) => member.replaceAll("`", "");
const literal = (value) => JSON.stringify(value);

const docComment = (description, indent) => description
  ? description.split("\n").map((line) => `${indent}///${line ? ` ${line}` : ""}`).join("\n") + "\n"
  : "";

/** Whether a union's alternative is `null` alone. */
const isNullAlternative = (alternative) =>
  alternative?.type === "null" && Object.keys(alternative).every((key) => key === "type" || key === "description");

/** Generates the Swift source of one schema file. */
class FileGenerator {
  /** `releases` are the released snapshots' schemas of the same file (`{ schema, version }`), for one the daemon sends;
   * none for one it reads. */
  constructor(schema, namespace, file, releases = []) {
    this.schema = schema;
    this.namespace = namespace;
    this.file = file;
    this.defs = schema.$defs ?? {};
    this.declared = new Map();
    this.releases = releases.map(({ schema: releasedSchema, version }) => ({ generator: new FileGenerator(releasedSchema, namespace, `released ${file} (${version})`), version }));
    /** Per named type, the places (paths) that refer to it. */
    this.references = new Map();
    if (this.releases.length > 0) this.collectReferences(schema, "");
  }

  /** Records the place of every `$ref` under `node` (at `where`), in the generator's paths: a union's alternatives are
   * numbered among those other than `null`, as the generator numbers them. */
  collectReferences(node, where) {
    if (Array.isArray(node) || node === null || typeof node !== "object") return;
    const at = (key) => (where === "" ? key : `${where}/${key}`);
    if (typeof node.$ref === "string") {
      const name = /^#\/\$defs\/(.+)$/.exec(node.$ref)?.[1];
      if (name) this.references.set(name, [...(this.references.get(name) ?? []), where]);
    }
    for (const [key, value] of Object.entries(node)) {
      if ((key === "oneOf" || key === "anyOf") && Array.isArray(value)) {
        const rest = value.filter((alternative) => !isNullAlternative(alternative));
        // A nullable value of one type is that type at this place, as `nullability` reads it.
        if (rest.length === 1 && rest.length < value.length) this.collectReferences(rest[0], where);
        else rest.forEach((alternative, index) => this.collectReferences(alternative, `${at(key)}/${index}`));
      } else if (Array.isArray(value)) {
        value.forEach((item, index) => this.collectReferences(item, `${at(key)}/${index}`));
      } else {
        this.collectReferences(value, at(key));
      }
    }
  }

  /** Whether `node` holds an object anywhere: one whose fields a later version may add to. A string enum or a scalar
   * alias does not. */
  holdsObject(node, seen = new Set()) {
    if (node === null || typeof node !== "object") return false;
    if (node.$ref) {
      const name = /^#\/\$defs\/(.+)$/.exec(node.$ref)?.[1];
      if (name && !seen.has(name)) {
        seen.add(name);
        if (this.holdsObject(this.defs[name], seen)) return true;
      }
    }
    if (node.properties || node.allOf || node.type === "object" || (Array.isArray(node.type) && node.type.includes("object"))) return true;
    const children = [node.items, node.additionalProperties, ...(node.oneOf ?? []), ...(node.anyOf ?? [])];
    return children.some((child) => this.holdsObject(child, seen));
  }

  /** The released schema's node at the place of this schema's node at `where` (a path as the generator writes it), or
   * undefined where the release has none. Both schemas are walked together: a union's alternative is matched by the
   * value of its discriminator, since alternatives added since the release move the others, and an untagged union's by
   * position. */
  releasedNodeAt(where, release) {
    let current = this.schema;
    let released = release.schema;
    const segments = where.split("/");
    for (let index = 0; index < segments.length; index += 1) {
      const isNode = (node) => node !== undefined && node !== null && typeof node === "object";
      if (!isNode(current) || !isNode(released)) return undefined;
      const segment = segments[index];
      if (segment !== "oneOf" && segment !== "anyOf") {
        // A reference stands for its type, and a nullable value of one type for that type: a path that goes on into a
        // type goes on in what each schema has there.
        if (!(segment in current)) current = this.collapsed(current, where);
        if (!(segment in released)) released = release.collapsed(released, where);
        current = current?.[segment];
        released = released?.[segment];
        continue;
      }
      current = this.withoutNull(this.resolve(current, where));
      released = this.withoutNull(release.resolve(released, where));
      const position = Number(segments[(index += 1)]);
      const alternatives = current?.oneOf ?? current?.anyOf;
      const releasedAlternatives = released?.oneOf ?? released?.anyOf;
      if (!alternatives || !releasedAlternatives) return undefined;
      const tagged = this.discriminator(current, where);
      if (!tagged) {
        // Matched by position, which only holds while the union has the alternatives it was released with.
        if (alternatives.length !== releasedAlternatives.length) {
          this.fail(where, `an untagged union has ${alternatives.length} alternatives where the release had ${releasedAlternatives.length}, so its alternatives cannot be matched with the released ones`);
        }
        current = alternatives[position];
        released = releasedAlternatives[position];
        continue;
      }
      const value = tagged.shapes[position].properties.get(tagged.key).const;
      const releasedTagged = release.discriminator(released, where);
      const match = releasedTagged?.shapes.findIndex((shape) => shape.properties.get(releasedTagged.key)?.const === value) ?? -1;
      if (match < 0) return undefined;
      current = alternatives[position];
      released = releasedAlternatives[match];
    }
    return released;
  }

  /** `node` with its reference resolved and, where it is a nullable value of one type, that type, resolved in turn. */
  collapsed(node, where) {
    const resolved = this.resolve(node, where);
    if (!resolved || typeof resolved !== "object") return resolved;
    return this.resolve(this.nullability(resolved).node, where);
  }

  /** A union node without its `null` alternatives, so a union that became nullable keeps its alternatives' positions. */
  withoutNull(node) {
    if (!node || typeof node !== "object") return node;
    const key = node.oneOf ? "oneOf" : node.anyOf ? "anyOf" : null;
    return key ? { ...node, [key]: node[key].filter((alternative) => !isNullAlternative(alternative)) } : node;
  }

  /** Stops the generation where the type `name`, which holds an object and which the release does not have, is
   * referenced from a place the release has (a type renamed since, or an inline object turned into a reference): its
   * fields could not be held to what the release sent there, so a field added to it later would be read strictly from a
   * released daemon that does not send it. */
  checkReleasedReference(name, where) {
    if (!this.holdsObject(this.defs[name])) return;
    for (const { generator: release, version } of this.releases) {
      if (release.defs[name]) continue;
      if (this.releasedNodeAt(where, release) === undefined) continue;
      // Radio and checkbox fields used ChoiceOption before FieldOption split off. absentFrom compares each use site.
      if (name === "FieldOption" && this.releasedNodeAt(where, release)?.$ref === "#/$defs/ChoiceOption") continue;
      this.fail(where, `references ${name}, which the released schema does not have (${version}), from a place it has: keep the released type's name, or teach the generator to compare ${name} with the type the release has there`);
    }
  }

  /** The versions of the releases of this generation whose daemon may leave the required property `key` of the object at
   * `where` out: at its place, or, within a named type, at a place that refers to that type now, the release's schema
   * has the object and does not require the property. Empty where every release sends it, or has no such place. */
  releasesWithout(where, key) {
    return this.releases.filter(({ generator }) => this.absentFrom(generator, where, key)).map(({ version }) => version);
  }

  absentFrom(release, where, key) {
    const name = /^\$defs\/([^/]+)/.exec(where)?.[1];
    const rest = name === undefined ? "" : where.slice(`$defs/${name}`.length);
    const places = [where, ...(name === undefined ? [] : (this.references.get(name) ?? []).map((place) => (place === "" ? rest.slice(1) : `${place}${rest}`)))];
    return places.some((place) => {
      const found = this.releasedNodeAt(place, release);
      if (found === undefined || found === null || typeof found !== "object") return false;
      // What the release sent there, without its `null`: a place where it sent no object is not compared.
      const node = release.collapsed(found, place);
      const alternatives = node.properties === undefined ? (node.anyOf ?? node.oneOf) : undefined;
      const objects = alternatives ? alternatives.every((alternative) => release.isObject(alternative, place)) : release.isObject(node, place);
      if (!objects) return false;
      return !release.objectShape(node, place).required.has(key);
    });
  }

  fail(where, message) {
    throw new Error(`${this.file}: ${where}: ${message}`);
  }

  ref(node, where) {
    const match = /^#\/\$defs\/(.+)$/.exec(node.$ref);
    if (!match || !this.defs[match[1]]) this.fail(where, `unresolved reference ${node.$ref}`);
    return match[1];
  }

  resolve(node, where) {
    let current = node;
    const seen = new Set();
    while (current && typeof current === "object" && current.$ref && Object.keys(current).every((key) => key === "$ref" || key === "description")) {
      const name = this.ref(current, where);
      if (seen.has(name)) this.fail(where, "circular alias");
      seen.add(name);
      current = this.defs[name];
    }
    return current;
  }

  /** The node without a `null` alternative, and whether it had one. */
  nullability(node) {
    if (Array.isArray(node.enum) && node.enum.includes(null)) {
      const { node: rest } = this.nullability({ ...node, enum: node.enum.filter((value) => value !== null) });
      return { nullable: true, node: rest };
    }
    if (Array.isArray(node.type) && node.type.includes("null")) {
      const types = node.type.filter((type) => type !== "null");
      return { nullable: true, node: { ...node, type: types.length === 1 ? types[0] : types } };
    }
    for (const key of ["anyOf", "oneOf"]) {
      const alternatives = node[key];
      if (!alternatives || !alternatives.some(isNullAlternative)) continue;
      const rest = alternatives.filter((alternative) => !isNullAlternative(alternative));
      const { [key]: _removed, ...siblings } = node;
      return { nullable: true, node: rest.length === 1 ? { ...siblings, ...rest[0], description: node.description ?? rest[0].description } : { ...siblings, [key]: rest } };
    }
    return { nullable: false, node };
  }

  /** The strings of a string enum (an `enum`, a `const`, or a union of them), or null when `node` is not one. */
  stringValues(node, where) {
    const resolved = this.resolve(node, where);
    if (resolved === true || resolved == null || typeof resolved !== "object") return null;
    if (resolved.const !== undefined) return typeof resolved.const === "string" ? [resolved.const] : null;
    if (resolved.enum) return resolved.enum.every((value) => typeof value === "string") ? resolved.enum : null;
    const alternatives = resolved.oneOf ?? resolved.anyOf;
    if (!alternatives || resolved.properties) return null;
    const values = [];
    for (const alternative of alternatives) {
      const nested = this.stringValues(alternative, where);
      if (!nested) return null;
      values.push(...nested);
    }
    return values;
  }

  /** The properties and required names of an object, merging `$ref` targets and `allOf` members, and the unions an
   * `allOf` adds as the object's body. */
  objectShape(node, where) {
    const properties = new Map();
    const required = new Set();
    const bodies = [];
    const add = (current, at) => {
      if (current.$ref) {
        const name = this.ref(current, at);
        const target = this.defs[name];
        if (this.isObjectUnion(target, at)) bodies.push(name);
        else add(target, `${at}/$ref`);
      }
      // A union of objects told apart by which fields they carry rather than by a constant (`ProcessTarget`: one
      // session or one project) adds each alternative's fields as optional ones: the object carries one of them.
      const untagged = current.properties === undefined ? (current.anyOf ?? current.oneOf) : undefined;
      if (untagged && !current.$ref) {
        for (const [index, alternative] of untagged.entries()) {
          const target = this.resolve(alternative, `${at}/anyOf/${index}`);
          if (!target || typeof target !== "object" || target.type !== "object" || target.anyOf || target.oneOf || target.allOf) {
            this.fail(`${at}/anyOf/${index}`, "unsupported alternative of an untagged union of objects");
          }
          for (const [key, value] of Object.entries(target.properties ?? {})) properties.set(key, value);
        }
      }
      for (const [key, value] of Object.entries(current.properties ?? {})) properties.set(key, value);
      for (const key of current.required ?? []) required.add(key);
      for (const [index, member] of (current.allOf ?? []).entries()) add(member, `${at}/allOf/${index}`);
    };
    add(node, where);
    if (bodies.length > 1) this.fail(where, "more than one union in one object");
    return { properties, required, body: bodies[0] ?? null };
  }

  isObject(node, where) {
    const resolved = this.resolve(node, where);
    return resolved && typeof resolved === "object" && !this.isObjectUnion(resolved, where) && (resolved.type === "object" || resolved.properties !== undefined || resolved.allOf !== undefined);
  }

  /** The discriminating property of a union of objects, or null when `node` is not one. */
  discriminator(node, where) {
    const resolved = this.resolve(node, where);
    const alternatives = resolved?.oneOf ?? resolved?.anyOf;
    if (!alternatives || resolved.properties) return null;
    const shapes = [];
    for (const [index, alternative] of alternatives.entries()) {
      const target = this.resolve(alternative, `${where}/${index}`);
      if (!target || typeof target !== "object" || !(target.type === "object" || target.properties || target.allOf || alternative.$ref)) return null;
      if (target.oneOf || target.anyOf) return null;
      shapes.push(this.objectShape(alternative, `${where}/oneOf/${index}`));
    }
    const candidates = ["type", "kind", ...shapes[0].properties.keys()];
    const key = candidates.find((candidate) => shapes.every((shape) => typeof shape.properties.get(candidate)?.const === "string"));
    if (!key) return null;
    return { key, shapes };
  }

  isObjectUnion(node, where) {
    return this.discriminator(node, where) !== null;
  }

  /** The Swift type of `node`, declaring what it needs in `scope` (an array of declarations nested where it is used)
   * under a name made from `hint`. */
  swiftType(node, hint, scope, where) {
    if (node === true || (node && typeof node === "object" && Object.keys(node).every((key) => key === "description"))) return "JSONValue";
    if (!node || typeof node !== "object") this.fail(where, "unsupported schema");
    if (node.$ref) {
      const name = this.ref(node, where);
      this.checkReleasedReference(name, where);
      const siblings = Object.keys(node).filter((key) => key !== "$ref" && key !== "description");
      if (siblings.length === 0) return this.defType(name);
      if (node.enum) return this.nested(scope, hint, (nestedName) => this.stringEnum(nestedName, node.enum, node.description, `${where}`));
      if (this.isObject(this.defs[name], where)) return this.nested(scope, hint, (nestedName) => this.struct(nestedName, node, node.description, where));
      if (siblings.every((key) => ["format", "minimum", "maximum"].includes(key))) return this.defType(name);
      this.fail(where, `unsupported keywords beside $ref: ${siblings.join(", ")}`);
    }
    const values = this.stringValues(node, where);
    if (values) {
      if (node.const !== undefined) return "String";
      return this.nested(scope, hint, (nestedName) => this.stringEnum(nestedName, values, node.description, where));
    }
    if (this.isObjectUnion(node, where)) return this.nested(scope, hint, (nestedName) => this.union(nestedName, node, node.description, where));
    const alternatives = node.oneOf ?? node.anyOf;
    if (alternatives && !node.properties && this.keyedAlternatives(alternatives, where)) return this.nested(scope, hint, (nestedName) => this.keyedUnion(nestedName, alternatives, node.description, where));
    if (alternatives && !node.properties) return this.nested(scope, hint, (nestedName) => this.valueUnion(nestedName, alternatives, node.description, where));
    switch (node.type) {
      case "string": return "String";
      case "integer": return "Int";
      case "number": return "Double";
      case "boolean": return "Bool";
      case "array": return `[${this.elementType(node.items ?? true, `${hint}Item`, scope, `${where}/items`)}]`;
      case "object":
      case undefined: {
        if (node.properties || node.allOf) return this.nested(scope, hint, (nestedName) => this.struct(nestedName, node, node.description, where));
        if (node.additionalProperties && node.additionalProperties !== true) {
          return `[String: ${this.elementType(node.additionalProperties, `${hint}Value`, scope, `${where}/additionalProperties`)}]`;
        }
        if (node.type === "object") return "[String: JSONValue]";
        this.fail(where, "unsupported schema");
      }
      // falls through: unreachable
      default:
        this.fail(where, `unsupported type ${JSON.stringify(node.type)}`);
    }
  }

  /** The type of an array's item or a map's value: an optional where it may be `null` (in a map, a key whose value
   * clears something), which `Codable` reads and writes as an explicit `null`. */
  elementType(node, hint, scope, where) {
    const { nullable, node: inner } = this.nullability(node);
    const type = this.swiftType(inner, hint, scope, where);
    return nullable ? `${type}?` : type;
  }

  /** A property's Swift type and how it is read and written. */
  property(key, node, required, scope, where) {
    const { nullable, node: inner } = this.nullability(node);
    const type = this.swiftType(inner, typeName(key), scope, where);
    if (!required && nullable) return { type: `Tristate<${type}>`, wrapped: type, mode: "tristate", initial: ".absent" };
    if (!required || nullable) return { type: `${type}?`, wrapped: type, mode: required ? "nullable" : "optional", initial: "nil" };
    const constant = typeof inner.const === "string" ? literal(inner.const) : null;
    return { type, wrapped: type, mode: "required", initial: constant };
  }

  defType(name) {
    if (!this.declared.has(name)) {
      this.declared.set(name, null);
      const node = this.defs[name];
      const where = `$defs/${name}`;
      const scope = [];
      const declaration = this.declaration(typeName(name), node, scope, where);
      this.declared.set(name, declaration);
    }
    return `${this.namespace}.${typeName(name)}`;
  }

  /** The declaration of the named type `name` for `node`. */
  declaration(name, node, scope, where) {
    const { nullable, node: inner } = this.nullability(node);
    if (nullable) this.fail(where, "a named type that allows null");
    const resolvedValues = this.stringValues(inner, where);
    if (resolvedValues && inner.const === undefined) return this.stringEnum(name, resolvedValues, inner.description, where);
    if (this.isObjectUnion(inner, where)) return this.union(name, inner, inner.description, where);
    const innerAlternatives = inner.oneOf ?? inner.anyOf;
    if (innerAlternatives && !inner.properties && this.keyedAlternatives(innerAlternatives, where)) return this.keyedUnion(name, innerAlternatives, inner.description, where);
    if (inner.$ref || ((inner.oneOf || inner.anyOf) && !inner.properties) || !["object", undefined].includes(inner.type) || (!inner.properties && !inner.allOf)) {
      const type = this.swiftType(inner, `${name}Value`, scope, where);
      return `${docComment(inner.description, "  ")}  public typealias ${name} = ${type}\n${this.renderScope(scope, "  ")}`;
    }
    return this.struct(name, inner, inner.description, where);
  }

  nested(scope, hint, build) {
    const taken = new Set(scope.map((entry) => entry.name));
    let name = typeName(hint);
    for (let index = 2; taken.has(name); index += 1) name = `${typeName(hint)}${index}`;
    const entry = { name, source: null };
    scope.push(entry);
    entry.source = build(name);
    return name;
  }

  renderScope(scope, indent) {
    return scope.map((entry) => entry.source.replace(/^ {2}/gm, indent)).join("");
  }

  /** A struct for an object; `omit` is the discriminator a union writes itself. */
  struct(name, node, description, where, { omit = null, indent = "  " } = {}) {
    const shape = this.objectShape(node, where);
    const scope = [];
    const members = [];
    for (const [key, value] of shape.properties) {
      if (key === omit) continue;
      const member = { key, name: memberName(key), description: value.description, ...this.property(key, value, shape.required.has(key), scope, `${where}/properties/${key}`) };
      const without = member.mode === "required" ? this.releasesWithout(where, key) : [];
      if (without.length > 0) {
        const note = `Not sent by a daemon released in this generation (${without.join(", ")}): nil from it.`;
        Object.assign(member, { type: `${member.wrapped}?`, mode: "optional", initial: "nil", description: member.description ? `${member.description}\n\n${note}` : note });
      }
      members.push(member);
    }
    const body = shape.body ? { name: "body", type: this.defType(shape.body) } : null;
    const lines = [];
    const inner = `${indent}  `;
    lines.push(`${docComment(description, indent)}${indent}public struct ${name}: Codable, Equatable, Sendable {`);
    for (const member of members) lines.push(`${docComment(member.description, inner)}${inner}public var ${member.name}: ${member.type}`);
    if (body) lines.push(`${inner}/// The fields of the variant, written beside the ones above in the same object.`, `${inner}public var body: ${body.type}`);
    const parameters = [...(body ? [`body: ${body.type}`] : []), ...members.map((member) => `${member.name}: ${member.type}${member.initial ? ` = ${member.initial}` : ""}`)];
    lines.push("", `${inner}public init(${parameters.join(", ")}) {`);
    if (body) lines.push(`${inner}  self.body = body`);
    for (const member of members) lines.push(`${inner}  self.${member.name} = ${member.name}`);
    lines.push(`${inner}}`);
    if (members.length > 0) {
      lines.push("", `${inner}enum CodingKeys: String, CodingKey {`);
      for (const member of members) lines.push(`${inner}  case ${member.name}${bare(member.name) === member.key ? "" : ` = ${literal(member.key)}`}`);
      lines.push(`${inner}}`);
    }
    lines.push("", `${inner}public init(from decoder: any Decoder) throws {`);
    if (members.length > 0) lines.push(`${inner}  let container = try decoder.container(keyedBy: CodingKeys.self)`);
    for (const member of members) {
      const read = { required: "decode", optional: "decodeIfPresent", nullable: "decodeIfPresent", tristate: "decodeTristate" }[member.mode];
      lines.push(`${inner}  self.${member.name} = try container.${read}(${member.wrapped}.self, forKey: .${member.name})`);
    }
    if (body) lines.push(`${inner}  self.body = try ${body.type}(from: decoder)`);
    lines.push(`${inner}}`, "", `${inner}public func encode(to encoder: any Encoder) throws {`);
    if (body) lines.push(`${inner}  try body.encode(to: encoder)`);
    if (members.length > 0) lines.push(`${inner}  var container = encoder.container(keyedBy: CodingKeys.self)`);
    for (const member of members) {
      const write = { required: "encode", optional: "encodeIfPresent", nullable: "encodeNullable", tristate: "encodeTristate" }[member.mode];
      lines.push(`${inner}  try container.${write}(${member.name}, forKey: .${member.name})`);
    }
    lines.push(`${inner}}`);
    const nestedSource = this.renderScope(scope, inner);
    if (nestedSource) lines.push("", nestedSource.trimEnd());
    lines.push(`${indent}}`, "");
    return `${lines.join("\n")}\n`;
  }

  stringEnum(name, values, description, where) {
    const unique = [...new Set(values)];
    const cases = [];
    const used = new Set([UNRECOGNIZED]);
    for (const value of unique) {
      let member = memberName(value);
      if (used.has(bare(member))) this.fail(where, `the value ${literal(value)} collides with another case name`);
      used.add(bare(member));
      cases.push({ value, member });
    }
    const i = "    ";
    const lines = [
      `${docComment(description, "  ")}  public enum ${name}: RawRepresentable, Codable, Hashable, Sendable {`,
      ...cases.map((entry) => `${i}case ${entry.member}`),
      `${i}/// A value this build does not know, which a newer daemon of the same generation may send: shown neutrally and never acted on.`,
      `${i}case ${UNRECOGNIZED}(String)`,
      "",
      `${i}public init(rawValue: String) {`,
      `${i}  switch rawValue {`,
      ...cases.map((entry) => `${i}  case ${literal(entry.value)}: self = .${entry.member}`),
      `${i}  default: self = .${UNRECOGNIZED}(rawValue)`,
      `${i}  }`,
      `${i}}`,
      "",
      `${i}public var rawValue: String {`,
      `${i}  switch self {`,
      ...cases.map((entry) => `${i}  case .${entry.member}: ${literal(entry.value)}`),
      `${i}  case .${UNRECOGNIZED}(let value): value`,
      `${i}  }`,
      `${i}}`,
      "",
      `${i}public init(from decoder: any Decoder) throws {`,
      `${i}  self.init(rawValue: try decoder.singleValueContainer().decode(String.self))`,
      `${i}}`,
      "",
      `${i}public func encode(to encoder: any Encoder) throws {`,
      `${i}  var container = encoder.singleValueContainer()`,
      `${i}  try container.encode(rawValue)`,
      `${i}}`,
      "  }",
      "",
    ];
    return `${lines.join("\n")}\n`;
  }

  union(name, node, description, where) {
    const resolved = this.resolve(node, where);
    const { key } = this.discriminator(resolved, where);
    const alternatives = resolved.oneOf ?? resolved.anyOf;
    const i = "    ";
    const variants = [];
    const used = new Set([UNRECOGNIZED]);
    const payloads = [];
    for (const [index, alternative] of alternatives.entries()) {
      const at = `${where}/oneOf/${index}`;
      const shape = this.objectShape(alternative, at);
      const value = shape.properties.get(key).const;
      const member = memberName(value);
      if (used.has(bare(member))) this.fail(at, `the variant ${literal(value)} collides with another case name`);
      used.add(bare(member));
      const fields = [...shape.properties.keys()].filter((field) => field !== key);
      const target = this.resolve(alternative, at);
      const variantDescription = alternative.description ?? target.description;
      if (fields.length === 0 && !shape.body) {
        variants.push({ value, member, payload: null, description: variantDescription });
        continue;
      }
      const payload = typeName(value);
      variants.push({ value, member, payload, description: variantDescription });
      payloads.push(this.struct(payload, alternative, variantDescription, at, { omit: key, indent: i }));
    }
    const lines = [
      `${docComment(description, "  ")}  public indirect enum ${name}: Codable, Equatable, Sendable {`,
      ...variants.map((variant) => `${docComment(variant.description, i)}${i}case ${variant.member}${variant.payload ? `(${variant.payload})` : ""}`),
      `${i}/// A \`${key}\` this build does not know, which a newer daemon of the same generation may send: ignored.`,
      `${i}case ${UNRECOGNIZED}(String)`,
      "",
      `${i}private enum DiscriminatorKey: String, CodingKey {`,
      `${i}  case tag = ${literal(key)}`,
      `${i}}`,
      "",
      `${i}/// The \`${key}\` this value is written with.`,
      `${i}public var tag: String {`,
      `${i}  switch self {`,
      ...variants.map((variant) => `${i}  case .${variant.member}: ${literal(variant.value)}`),
      `${i}  case .${UNRECOGNIZED}(let tag): tag`,
      `${i}  }`,
      `${i}}`,
      "",
      `${i}public init(from decoder: any Decoder) throws {`,
      `${i}  let tag = try decoder.container(keyedBy: DiscriminatorKey.self).decode(String.self, forKey: .tag)`,
      `${i}  switch tag {`,
      ...variants.map((variant) => `${i}  case ${literal(variant.value)}: self = ${variant.payload ? `.${variant.member}(try ${variant.payload}(from: decoder))` : `.${variant.member}`}`),
      `${i}  default: self = .${UNRECOGNIZED}(tag)`,
      `${i}  }`,
      `${i}}`,
      "",
      `${i}public func encode(to encoder: any Encoder) throws {`,
      `${i}  switch self {`,
      ...variants.filter((variant) => variant.payload).map((variant) => `${i}  case .${variant.member}(let value): try value.encode(to: encoder)`),
      `${i}  default: break`,
      `${i}  }`,
      `${i}  var container = encoder.container(keyedBy: DiscriminatorKey.self)`,
      `${i}  try container.encode(tag, forKey: .tag)`,
      `${i}}`,
      ...(payloads.length ? ["", payloads.join("").trimEnd()] : []),
      "  }",
      "",
    ];
    return `${lines.join("\n")}\n`;
  }

  /** For a union of objects with no constant to tell them apart, the required key each alternative alone has, in order;
   * null when `alternatives` are not all objects or some has no key of its own. `paths` locates each alternative for an
   * error, `where` and its position by default. */
  keyedAlternatives(alternatives, where, paths = alternatives.map((_, index) => `${where}/${index}`)) {
    const shapes = [];
    for (const [index, alternative] of alternatives.entries()) {
      if (!this.isObject(alternative, paths[index])) return null;
      shapes.push(this.objectShape(alternative, paths[index]));
    }
    const keys = shapes.map((shape, index) => [...shape.required].find((key) => shapes.every((other, otherIndex) => otherIndex === index || !other.properties.has(key))));
    return keys.every(Boolean) ? keys : null;
  }

  /** A union of objects told apart by which key is present (an untagged enum in the daemon's Rust types). */
  keyedUnion(name, alternatives, description, where) {
    const keys = this.keyedAlternatives(alternatives, where);
    const i = "    ";
    const variants = alternatives.map((alternative, index) => ({
      key: keys[index],
      member: memberName(keys[index]),
      payload: typeName(keys[index]),
      source: this.struct(typeName(keys[index]), alternative, alternative.description, `${where}/anyOf/${index}`, { indent: i }),
      description: alternative.description,
    }));
    const lines = [
      `${docComment(description, "  ")}  public indirect enum ${name}: Codable, Equatable, Sendable {`,
      ...variants.map((variant) => `${docComment(variant.description, i)}${i}case ${variant.member}(${variant.payload})`),
      "",
      `${i}private enum PresenceKey: String, CodingKey {`,
      ...variants.map((variant) => `${i}  case ${variant.member}${bare(variant.member) === variant.key ? "" : ` = ${literal(variant.key)}`}`),
      `${i}}`,
      "",
      `${i}public init(from decoder: any Decoder) throws {`,
      `${i}  let container = try decoder.container(keyedBy: PresenceKey.self)`,
      ...variants.map((variant) => `${i}  if container.contains(.${variant.member}) {\n${i}    self = .${variant.member}(try ${variant.payload}(from: decoder))\n${i}    return\n${i}  }`),
      `${i}  throw DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath, debugDescription: "None of the keys of ${name} is present."))`,
      `${i}}`,
      "",
      `${i}public func encode(to encoder: any Encoder) throws {`,
      `${i}  switch self {`,
      ...variants.map((variant) => `${i}  case .${variant.member}(let value): try value.encode(to: encoder)`),
      `${i}  }`,
      `${i}}`,
      "",
      variants.map((variant) => variant.source).join("").trimEnd(),
      "  }",
      "",
    ];
    return `${lines.join("\n")}\n`;
  }

  valueUnion(name, alternatives, description, where) {
    const scope = [];
    const cases = alternatives.map((alternative, index) => {
      const resolved = this.resolve(alternative, `${where}/anyOf/${index}`);
      const kind = resolved.type === "array" ? "array" : resolved.type === "object" || resolved.properties ? "object" : resolved.type;
      if (!["string", "boolean", "integer", "number", "array", "object"].includes(kind)) this.fail(`${where}/anyOf/${index}`, "unsupported alternative in a union of values");
      return { kind, member: { boolean: "bool", integer: "integer", number: "number", string: "string", array: "array", object: "object" }[kind], alternative, index };
    });
    // Alternatives of one kind need names of their own: objects take their distinguishing key (`secretText`, `choice`),
    // while a kind alone among the alternatives keeps its plain name.
    for (const kind of new Set(cases.map((entry) => entry.kind))) {
      const same = cases.filter((entry) => entry.kind === kind);
      if (same.length < 2) continue;
      const keys = kind === "object" ? this.keyedAlternatives(same.map((entry) => entry.alternative), where, same.map((entry) => `${where}/anyOf/${entry.index}`)) : null;
      if (!keys) this.fail(where, `the union ${name} has several ${kind} alternatives with nothing to name them by`);
      same.forEach((entry, position) => {
        entry.member = memberName(keys[position]);
        entry.suffix = typeName(keys[position]);
      });
    }
    // A name derived from a key must not be another alternative's name, plain or derived.
    const taken = new Map();
    for (const entry of cases) {
      const earlier = taken.get(entry.member);
      if (earlier) this.fail(where, `the union ${name} names its ${entry.kind} alternative at ${entry.index} \`${entry.member}\`, as it does its ${earlier.kind} alternative at ${earlier.index}`);
      taken.set(entry.member, entry);
    }
    for (const entry of cases) entry.type = this.swiftType(entry.alternative, `${name}${entry.suffix ?? typeName(entry.member)}`, scope, `${where}/anyOf/${entry.index}`);
    // A JSON number with no fraction would also read as an integer, so an integer is tried first, and a boolean
    // before both; a string last of the scalars.
    const order = ["boolean", "integer", "number", "string", "array", "object"];
    const tried = [...cases].sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));
    const i = "    ";
    const lines = [
      `${docComment(description, "  ")}  public enum ${name}: Codable, Equatable, Sendable {`,
      ...cases.map((entry) => `${i}case ${entry.member}(${entry.type})`),
      "",
      `${i}public init(from decoder: any Decoder) throws {`,
      `${i}  let container = try decoder.singleValueContainer()`,
      ...tried.map((entry) => `${i}  if let value = try? container.decode(${entry.type}.self) {\n${i}    self = .${entry.member}(value)\n${i}    return\n${i}  }`),
      `${i}  throw DecodingError.dataCorruptedError(in: container, debugDescription: "None of the alternatives of ${name} matched.")`,
      `${i}}`,
      "",
      `${i}public func encode(to encoder: any Encoder) throws {`,
      `${i}  var container = encoder.singleValueContainer()`,
      `${i}  switch self {`,
      ...cases.map((entry) => `${i}  case .${entry.member}(let value): try container.encode(value)`),
      `${i}  }`,
      `${i}}`,
      ...(scope.length ? ["", this.renderScope(scope, i).trimEnd()] : []),
      "  }",
      "",
    ];
    return `${lines.join("\n")}\n`;
  }

  generate() {
    for (const name of Object.keys(this.defs).sort()) this.defType(name);
    const protocol = this.schema["x-octoboard-protocol"] ?? {};
    const body = [...this.declared.keys()].sort().map((name) => this.declared.get(name)).join("\n");
    return [
      HEADER,
      "import Foundation",
      "",
      `${docComment(this.schema.description, "")}/// Channel \`${protocol.channel}\`, direction \`${protocol.direction}\`.`,
      `public enum ${this.namespace} {}`,
      "",
      `extension ${this.namespace} {`,
      body.trimEnd(),
      "}",
      "",
    ].join("\n");
  }
}

/** The generated files, by file name, for `schemas` (the parsed schema files, by name) and `baseline`
 * (`{ release, schemas, latest, later }`: the baseline's `release.json` and schema files by name, the `release.json` of
 * the latest release, `contracts/protocol/released/`, when known, and the snapshots of later releases of the
 * generation, each `{ release, schemas }`). The baseline must be of the schema's generation once a release of it is
 * out, and so must every later snapshot; while none is (the latest release is of a lower generation), none is read. */
export function generateBindings(schemas, baseline) {
  const generations = new Set(SCHEMAS.map(({ file }) => schemas[file]?.["x-octoboard-protocol"]?.generation));
  if (generations.size !== 1 || generations.has(undefined)) throw new Error(`The schema files do not state one protocol generation: ${[...generations].join(", ")}`);
  const [generation] = generations;
  const latest = baseline?.latest?.generation;
  if (latest !== undefined && latest > generation) {
    throw new Error(`The latest release (contracts/protocol/released/release.json) is of generation ${latest}, above the schema's ${generation}`);
  }
  // A raised generation no daemon of which is released yet: nothing to keep reading, so nothing is compared.
  const unreleased = latest !== undefined && latest < generation;
  if (!unreleased) {
    if (!baseline?.release) throw new Error(`The protocol baseline (apps/ios/protocol-baseline/release.json) is missing: ${REFRESH}`);
    if (baseline.release.generation !== generation) {
      throw new Error(`The protocol baseline is of generation ${baseline.release.generation}, not the schema's ${generation}: ${REFRESH}`);
    }
    for (const { release } of baseline.later ?? []) {
      if (release?.generation !== generation) {
        throw new Error(`The protocol baseline's later release ${release?.version} is of generation ${release?.generation}, not the schema's ${generation}: remove apps/ios/protocol-baseline/${LATER}/ when the baseline moves to a new generation`);
      }
    }
  }
  const files = {
    "ProtocolGeneration.generated.swift": `${HEADER}\n/// The protocol generation these bindings were generated for: the \`generation\` a daemon's \`hello\` must state.\npublic enum ProtocolGeneration {\n  public static let current = ${generation}\n}\n`,
  };
  for (const { file, namespace } of SCHEMAS) {
    const output = !unreleased && schemas[file]["x-octoboard-protocol"]?.direction === "output";
    const baselineSchema = baseline?.schemas?.[file];
    if (output && !baselineSchema) throw new Error(`The protocol baseline has no ${file}.schema.json: ${REFRESH}`);
    const later = output ? (baseline.later ?? []).map(({ release, schemas: laterSchemas }) => {
      if (!laterSchemas?.[file]) throw new Error(`The protocol baseline's later release ${release.version} has no ${file}.schema.json`);
      return { schema: laterSchemas[file], version: release.version };
    }) : [];
    const snapshots = output ? [{ schema: baselineSchema, version: baseline.release.version }, ...later] : [];
    files[`${namespace}.generated.swift`] = new FileGenerator(schemas[file], namespace, `${file}.schema.json`, snapshots).generate();
  }
  return files;
}

/** The schema files as committed. */
export function readSchemas() {
  return Object.fromEntries(SCHEMAS.map(({ file }) => [file, JSON.parse(readFileSync(new URL(`${file}.schema.json`, SCHEMA_DIR), "utf8"))]));
}

/** The baseline as committed: its `release.json` and schema files, the latest release's `release.json` (each undefined
 * when it is missing), and the snapshots of later releases under `later/<version>/`, oldest first, each with the name
 * of its directory (`directory`). */
export function readBaseline() {
  const read = (name, dir = BASELINE_DIR) => {
    try {
      return JSON.parse(readFileSync(new URL(name, dir), "utf8"));
    } catch (error) {
      if (error.code === "ENOENT") return undefined;
      throw error;
    }
  };
  const snapshot = (dir) => ({
    release: read("release.json", dir),
    schemas: Object.fromEntries(SCHEMAS.map(({ file }) => [file, read(`${file}.schema.json`, dir)])),
  });
  const laterDir = new URL(`${LATER}/`, BASELINE_DIR);
  let versions = [];
  try {
    versions = readdirSync(laterDir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  return {
    ...snapshot(BASELINE_DIR),
    latest: read("release.json", RELEASED_DIR),
    later: versions.sort(compareVersions).map((version) => ({ ...snapshot(new URL(`${version}/`, laterDir)), directory: version })),
  };
}

export const outputDir = OUTPUT_DIR;

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    mkdirSync(OUTPUT_DIR, { recursive: true });
    for (const [name, content] of Object.entries(generateBindings(readSchemas(), readBaseline()))) writeFileSync(path.join(OUTPUT_DIR, name), content);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
