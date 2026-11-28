import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { generate, HIGHLIGHTR_VERSION, imageTypes, roleColours } from "./code-theme.mjs";

const packageManifest = new URL("../Packages/OctoboardKit/Package.swift", import.meta.url);

test("the committed copies are what the desktop's sources generate", async () => {
  for (const [file, content] of Object.entries(await generate())) {
    assert.ok(readFileSync(file, "utf8") === content, `${file} is stale: run \`pnpm --filter @octoboard/ios generate:code-theme\``);
  }
});

test("the role colours are read from the Highlightr release the package pins", () => {
  const manifest = readFileSync(packageManifest, "utf8");
  assert.match(manifest, new RegExp(`raspu/Highlightr", exact: "${HIGHLIGHTR_VERSION.replaceAll(".", "\\.")}"`));
});

test("a role takes the colour of its scope, or of the scope it is nested in, and the code's own colour", () => {
  const theme = (keyword) => ({
    name: "t",
    tokenColors: [
      { scope: ["comment"], settings: { foreground: "#111111" } },
      { scope: "keyword", settings: { foreground: keyword } },
      { scope: ["constant", "entity"], settings: { foreground: "#222222" } },
      { scope: "string", settings: { foreground: "#333333" } },
      { scope: "variable", settings: { foreground: "#444444" } },
      { scope: "markup.inserted", settings: { foreground: "#555555" } },
      { scope: "markup.deleted", settings: { foreground: "#666666" } },
      { scope: "markup.heading", settings: { foreground: "#777777" } },
      { scope: "punctuation.definition.list.begin.markdown", settings: { foreground: "#888888" } },
    ],
  });
  const roles = roleColours(theme("#AA0000"), theme("#00aa00"), { light: { foreground: "#000000" }, dark: { foreground: "#ffffff" } });
  const of = (source) => roles.find((role) => role.source === source);
  assert.deepEqual(of("#c9d1d9"), { source: "#c9d1d9", light: "#000000", dark: "#ffffff" });
  assert.deepEqual(of("#ff7b72"), { source: "#ff7b72", light: "#aa0000", dark: "#00aa00" });
  // `entity.name.function` and `entity.name.tag` fall back to `entity`.
  assert.equal(of("#d2a8ff").light, "#222222");
  assert.equal(of("#7ee787").light, "#222222");
});

test("the image types are read from the desktop's table", () => {
  const source = 'const IMAGE_MEDIA_TYPES_BY_EXTENSION: Record<string, string> = {\n  png: "image/png",\n  ico: "image/x-icon",\n};';
  assert.deepEqual(imageTypes(source), [["png", "image/png"], ["ico", "image/x-icon"]]);
  assert.throws(() => imageTypes("const OTHER = {}"));
});
