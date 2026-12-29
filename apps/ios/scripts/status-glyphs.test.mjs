import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  animationShorthand,
  appStatusName,
  buildStatusGlyphs,
  cubicBezier,
  shownStatuses,
  spinnerSizes,
  glyphLayers,
  keyframeRules,
  layerMotion,
  lineBounds,
  oklab,
  parseMarkup,
  readStylesheets,
  svgDocument,
  themeVariables,
  toneColours,
} from "./status-glyphs.mjs";

const SHOWN_STATUS = new URL("../Packages/OctoboardKit/Sources/OctoboardClient/SessionStatus.swift", import.meta.url);

test("every status the app shows has a glyph drawn from the desktop's, with its images, colours and motions", async () => {
  const { images, colours, description } = await buildStatusGlyphs();
  const source = readFileSync(SHOWN_STATUS, "utf8");
  const cases = [.../enum ShownStatus[^{]*\{([\s\S]*?)\n\n/.exec(source)[1].matchAll(/case (\w+)/g)].map(([, name]) => name);
  assert.ok(cases.length > 10);
  assert.deepEqual(Object.keys(description.glyphs).sort(), [...cases].sort());
  assert.deepEqual(Object.keys(description.small).sort(), [...cases].sort());
  for (const [status, glyph] of [...Object.entries(description.glyphs), ...Object.entries(description.small)]) {
    assert.ok(glyph.layers.length > 0, status);
    for (const layer of glyph.layers) {
      assert.ok(layer.tone in colours, `${status}: ${layer.tone}`);
      if (layer.image) assert.ok(layer.image in images, `${status}: ${layer.image}`);
      else assert.ok(layer.circle, status);
      if (layer.motion) assert.ok(layer.motion in description.motions, `${status}: ${layer.motion}`);
    }
  }
  // The window's colours: orange needs the person, green is at its prompt, the accent is busy, grey cannot be talked to.
  assert.equal(description.glyphs.waitingUser.layers[0].tone, "warning-soft-foreground");
  assert.equal(description.glyphs.idle.layers[0].tone, "success-soft-foreground");
  assert.equal(description.glyphs.working.layers[1].tone, "accent-soft-foreground");
  assert.equal(description.glyphs.reconnecting.layers[0].image, description.glyphs.starting.layers[0].image);
  // The spinner fills the slot at both sizes: its size variant, not the base class, sets its size.
  assert.equal(description.glyphs.starting.layers[0].box, 1);
  assert.equal(description.small.starting.layers[0].box, 1);
  for (const svg of Object.values(images)) assert.doesNotMatch(svg, /currentColor|class=|«/);
  // The compact glyph is the window's compact rendering: the same dot in a smaller slot, a ping that reaches less far.
  assert.equal(description.small.working.layers[1].box, Math.round((8 / 14) * 1e4) / 1e4);
  const smallPing = description.motions[description.small.delegated.layers[0].motion];
  assert.equal(smallPing.frames.at(-1).scale, 1.4);
  assert.equal(description.motions[description.glyphs.delegated.layers[0].motion].frames.at(-1).scale, 1.6);
});

test("the report count badge has the desktop warning colours for each appearance", async () => {
  const { colours } = await buildStatusGlyphs();
  const variables = themeVariables(readStylesheets().colours);
  assert.deepEqual(colours.warning, toneColours("warning", variables));
  assert.deepEqual(colours["warning-foreground"], toneColours("warning-foreground", variables));
});

test("the statuses are the window's shown statuses, followed through the types they unite", () => {
  const status = 'export type StatusKind = SessionStatus | "unknown";\nexport type ShownStatusKind = StatusKind | "switching";';
  const wire = 'export type SessionStatus = "starting" | "idle";';
  assert.deepEqual(shownStatuses(status, wire), ["starting", "idle", "unknown", "switching"]);
  assert.throws(() => shownStatuses("", wire));
});

test("the spinner's sizes are read from its stylesheet", () => {
  const css = ".spinner { @apply pointer-events-none size-6 shrink-0; }\n/* sizes */\n.spinner--sm { @apply size-4; }\n.spinner--md { /* default */ }";
  assert.deepEqual(spinnerSizes(css), { spinner: 24, "spinner--sm": 16 });
});

test("markup is read into a tree of tags and attributes", () => {
  const [node] = parseMarkup('<span class="a b" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M1 1h2"></path></svg></span>');
  assert.equal(node.tag, "span");
  assert.equal(node.attrs.class, "a b");
  assert.equal(node.children[0].children[0].attrs.d, "M1 1h2");
  assert.throws(() => parseMarkup("<span><svg></span>"));
});

test("an image keeps its strokes and optical shift, in black, with plain gradient ids", () => {
  const [svg] = parseMarkup('<svg viewBox="0.3 -0.2 24 24" stroke="currentColor" stroke-width="2" class="x"><defs><linearGradient id="«a»-1"></linearGradient></defs><path d="M1 1a2 2 0 01-.1-.7" fill="url(#«a»-1)" class="y"></path></svg>');
  const document = svgDocument(svg, svg.children);
  assert.match(document, /stroke="#000000" stroke-width="2"/);
  assert.match(document, /<g transform="translate\(-0\.3 0\.2\)">/);
  assert.match(document, /id="g1"/);
  assert.match(document, /fill="url\(#g1\)"/);
  assert.match(document, /d="M 1 1 a 2 2 0 0 1 -.1 -.7"/);
  assert.doesNotMatch(document, /class=/);
  assert.throws(() => svgDocument(parseMarkup('<svg viewBox="0 0 16 16"></svg>')[0], []));
});

test("a glyph's layers say what shows with motion and without, and what moves", () => {
  const hand = glyphLayers('<span class="size-4"><svg viewBox="0 0 24 24" class="size-4 origin-[70%_90%] text-warning-soft-foreground motion-safe:animate-status-wave"><path d="M1 1h2"></path></svg></span>', "waiting_user");
  assert.deepEqual(hand.layers[0], { image: 0, tone: "warning-soft-foreground", box: 1, shows: "always", animation: "status-wave", anchor: [0.7, 0.9], unit: 24 });

  const sleep = glyphLayers(
    '<span class="size-4"><svg viewBox="0 0 24 24" class="size-4 text-warning-soft-foreground overflow-hidden"><g class="motion-safe:hidden"><path d="M12 3h9l-9 9h9"></path></g><g class="motion-reduce:hidden"><path d="M12 3h9l-9 9h9" class="origin-center [transform-box:fill-box] motion-safe:animate-status-scroll"></path><path d="M12 3h9l-9 9h9" class="origin-[0%_100%] [transform-box:fill-box] motion-safe:animate-status-scroll"></path><path d="M12 3h9" class="motion-safe:animate-status-scroll"></path></g></svg></span>',
    "dormant",
  );
  assert.equal(sleep.clip, true);
  assert.deepEqual(sleep.layers.map((layer) => layer.shows), ["still", "moving", "moving", "moving"]);
  // The origin class in the letter's fill box, or CSS's initial origin, the view box's top left corner.
  assert.deepEqual(sleep.layers[1].anchor, [16.5 / 24, 7.5 / 24]);
  assert.deepEqual(sleep.layers[2].anchor, [12 / 24, 12 / 24]);
  assert.deepEqual(sleep.layers[3].anchor, [0, 0]);
  // Clipped only where the SVG hides its overflow.
  assert.equal(glyphLayers('<span class="size-4"><svg viewBox="0 0 24 24" class="size-4 text-app-muted"><path d="M1 1h2"></path></svg></span>', "x").clip, false);

  const ring = glyphLayers(
    '<span class="size-4"><span class="relative" style="width:10px;height:10px;--ping-scale:1.6"><span class="absolute border border-success-soft-foreground opacity-75 motion-safe:animate-ping-small"></span><span class="relative border border-success-soft-foreground"><span class="bg-success-soft-foreground" style="width:4px;height:4px"></span></span></span></span>',
    "delegated",
  );
  assert.deepEqual(ring.layers.map((layer) => [layer.shows, layer.box, layer.circle.line, layer.opacity]), [
    ["moving", 0.625, 0.1, 0.75],
    ["always", 0.625, 0.1, 1],
    ["always", 0.25, undefined, 1],
  ]);
  assert.deepEqual(ring.layers[0].variables, { "--ping-scale": "1.6" });
});

test("a straight-line path's box is its fill box", () => {
  assert.deepEqual(lineBounds("M3 14h7l-7 7h7"), [3, 14, 10, 21]);
  assert.throws(() => lineBounds("M0 0c1 1 2 2 3 3"));
});

test("an animation's period, delay and timing are read from its declaration", () => {
  assert.deepEqual(animationShorthand("status-scroll 2.4s linear -0.8s infinite"), { keyframes: "status-scroll", period: 2.4, delay: -0.8, timing: [0, 0, 1, 1] });
  assert.deepEqual(animationShorthand("ping 1s cubic-bezier(0, 0, 0.2, 1) infinite"), { keyframes: "ping", period: 1, delay: 0, timing: [0, 0, 0.2, 1] });
  assert.deepEqual(animationShorthand("wave 200ms ease-in-out infinite").timing, [0.42, 0, 0.58, 1]);
});

test("keyframes become whole poses, the layer's own state filling the frames CSS leaves out", () => {
  const css = "--animate-ping-small: ping-small 1s cubic-bezier(0, 0, 0.2, 1) infinite;\n@keyframes ping-small { 75%, 100% { transform: scale(var(--ping-scale, 2)); opacity: 0; } }\n@keyframes spin { to { transform: rotate(360deg); } }";
  assert.deepEqual(keyframeRules(css, "spin"), [{ at: 1, declarations: { transform: "rotate(360deg)" } }]);
  const motion = layerMotion({ animation: "ping-small", opacity: 0.75, unit: 10, variables: { "--ping-scale": "1.6" } }, css);
  assert.deepEqual(motion.frames, [
    { at: 0, rotate: 0, scale: 1, x: 0, y: 0, opacity: 0.75 },
    { at: 0.75, rotate: 0, scale: 1.6, x: 0, y: 0, opacity: 0 },
    { at: 1, rotate: 0, scale: 1.6, x: 0, y: 0, opacity: 0 },
  ]);
  // A keyframe that leaves a property out takes it eased between the keyframes that declare it, as CSS does.
  const partial = layerMotion({ animation: "fade", unit: 24 }, "--animate-fade: fade 1s cubic-bezier(0.42, 0, 0.58, 1) infinite;\n@keyframes fade { 0% { opacity: 1; transform: scale(1); } 25% { transform: scale(2); } 100% { opacity: 0; transform: scale(1); } }");
  // Its properties change at different keyframes, so it is sampled as CSS computes it and played back linearly, not
  // eased a second time between the samples.
  assert.deepEqual(partial.timing, [0, 0, 1, 1]);
  const at = (time) => partial.frames.find((frame) => frame.at === time);
  assert.ok(at(0.25) && at(0.125) && at(0.5));
  assert.equal(at(0.25).opacity, Math.round((1 - cubicBezier([0.42, 0, 0.58, 1], 0.25)) * 1e4) / 1e4);
  assert.equal(at(0.25).scale, 2);
  assert.equal(at(0.125).scale, Math.round((1 + cubicBezier([0.42, 0, 0.58, 1], 0.5)) * 1e4) / 1e4);
  // A motion whose every keyframe sets every property keeps its keyframes and its own timing.
  const whole = layerMotion({ animation: "fade", unit: 24 }, "--animate-fade: fade 1s ease-in-out infinite;\n@keyframes fade { 0% { opacity: 1; transform: scale(1); } 50% { opacity: 0.5; transform: scale(2); } 100% { opacity: 0; transform: scale(1); } }");
  assert.deepEqual(whole.frames.map((frame) => frame.at), [0, 0.5, 1]);
  assert.deepEqual(whole.timing, [0.42, 0, 0.58, 1]);
  const scroll = layerMotion({ animation: "rise", unit: 24 }, "--animate-rise: rise 2s linear infinite;\n@keyframes rise { 0% { transform: translate(-12px, 6px) scale(0.5); } 100% { transform: translate(12px, -6px) scale(1.5); } }");
  assert.deepEqual(scroll.frames[0], { at: 0, rotate: 0, scale: 0.5, x: -0.5, y: 0.25, opacity: 1 });
});

test("a colour token resolves through the theme of each appearance, mixed in Oklab as CSS does", () => {
  const variables = themeVariables([
    ":root, :host { --ink: oklch(0.2 0 0); } :root:not(.dark) { --only-light: oklch(0.3 0 0); } :root, .light { --base: oklch(0.6 0 0); --tone: color-mix(in oklab, var(--base) 80%, var(--ink) 120%); } .dark, [data-theme=\"dark\"] { --base: oklch(1 0 0); --tone: var(--base); } [data-vibrant-palette=\"true\"]:not(.dark) { --base: oklch(0 0 0); }",
  ]);
  // 80% and 120% are scaled down to 40% and 60%.
  assert.ok(Math.abs(oklab("var(--tone)", variables.light)[0] - (0.6 * 0.4 + 0.2 * 0.6)) < 1e-9);
  assert.equal(oklab("var(--tone)", variables.dark)[0], 1);
  // A negation excludes the appearance it names: `:root:not(.dark)` is the light appearance only.
  assert.ok(variables.light.has("--only-light"));
  assert.ok(!variables.dark.has("--only-light"));
  assert.throws(() => oklab("color-mix(in oklab, var(--ink) 30%, var(--ink) 30%)", variables.light));
  assert.throws(() => oklab("var(--missing)", variables.light));
});

test("shared light and dark palette declarations keep their dark overrides and ignore custom accents", () => {
  const variables = themeVariables([
    ":root, .light, .dark { --text: var(--ink); } .dark { --text: var(--snow); } html.dark[data-accent] { --text: var(--custom); }",
  ]);
  assert.equal(variables.light.get("--text"), "var(--ink)");
  assert.equal(variables.dark.get("--text"), "var(--snow)");
});

test("a status's name in the app is the wire's in camel case", () => {
  assert.equal(appStatusName("waiting_user"), "waitingUser");
  assert.equal(appStatusName("idle"), "idle");
});
