import assert from "node:assert/strict";
import { test } from "node:test";
import { colorSet, cssVariable, hexToSrgb, markImageSet, markSvg, menuGlyphFiles, normalizePathData, oklchToSrgb } from "./brand-assets.mjs";

test("oklch converts to sRGB", () => {
  const near = (actual, expected) => actual.forEach((value, index) => assert.ok(Math.abs(value - expected[index]) < 0.002, `${actual} vs ${expected}`));
  near(oklchToSrgb("oklch(1 0 0)"), [1, 1, 1]);
  near(oklchToSrgb("oklch(0% 0 0)"), [0, 0, 0]);
  // CSS Color 4's own example: oklch(62.8% 0.2577 29.23) is sRGB red.
  near(oklchToSrgb("oklch(62.8% 0.2577 29.23)"), [1, 0, 0]);
  assert.throws(() => oklchToSrgb("#ff0000"), /Not an oklch/);
});

test("a #rrggbb colour converts to sRGB, and nothing else is taken", () => {
  assert.deepEqual(hexToSrgb("#ff0080"), [1, 0, 128 / 255]);
  assert.deepEqual(hexToSrgb("#C2562F"), [194 / 255, 86 / 255, 47 / 255]);
  for (const value of ["", "ff0080", "#fff", "#ff008", "#ff00801", "#ff0080ff", "#gg0000", "oklch(1 0 0)"]) {
    assert.throws(() => hexToSrgb(value), /Not a #rrggbb colour/, value);
  }
});

test("a custom property is read from a stylesheet", () => {
  assert.equal(cssVariable(":root { --accent-foreground: white; --accent: oklch(0.6 0.2 250); }", "--accent"), "oklch(0.6 0.2 250)");
  assert.throws(() => cssVariable(":root {}", "--accent"), /does not declare/);
});

test("a colour set holds the colour in every appearance", () => {
  assert.deepEqual(colorSet([1, 0.5, 0]).colors[0].color.components, { alpha: "1.000", red: "1.000", green: "0.500", blue: "0.000" });
});

test("minified path data is spaced out, an arc's run-together flags included", () => {
  assert.equal(normalizePathData("M4.7 15.9l4.72-2.6.08-.23a2.97 2.97 0 01-.104-.729z"), "M 4.7 15.9 l 4.72 -2.6 .08 -.23 a 2.97 2.97 0 0 1 -.104 -.729 z");
  assert.equal(normalizePathData("M1e-2,2A1 1 0 1 1 3 4"), "M 1e-2 2 A 1 1 0 1 1 3 4");
  assert.throws(() => normalizePathData("4 4"), /does not start with a command/);
});

test("menu marks keep their brand colours and intrinsic size in both appearances", () => {
  assert.equal(markImageSet({ fill: "currentColor" }, "a.svg").properties["template-rendering-intent"], "template");
  const mono = markImageSet({ fill: "currentColor" }, "a.svg", { menu: true });
  assert.equal(mono.properties["template-rendering-intent"], "original");
  assert.equal(mono.images[1].appearances[0].value, "dark");
  assert.equal(markImageSet({ fill: "#D97757" }, "a.svg", { menu: true }).images.length, 1);
  assert.match(markSvg({ fill: "currentColor", d: "M0 0z" }, { menu: true, dark: true }), /width="16" height="16".*fill="#FFFFFF"/);
  assert.equal(markImageSet({ fill: "#D97757" }, "a.svg", { menu: true }).properties["template-rendering-intent"], "original");
  assert.match(markSvg({ fill: "#D97757", d: "M0 0h24v24z" }), /fill="#D97757" d="M 0 0 h 24 v 24 z"/);
  assert.match(markSvg({ fill: "currentColor", d: "M0 0z" }), /fill="#000000"/);
});

test("a menu glyph is drawn at a menu mark's size in both appearances", () => {
  const files = menuGlyphFiles('<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" stroke="#000000"><rect width="16" height="12"/></svg>\n', "bot.svg");
  assert.match(files["bot.svg"], /width="16" height="16" viewBox="0 0 24 24" stroke="#000000"><rect width="16" height="12"/);
  assert.match(files["dark.svg"], /width="16" height="16".*stroke="#FFFFFF"/);
  assert.equal(files["Contents.json"].images[1].appearances[0].value, "dark");
});
