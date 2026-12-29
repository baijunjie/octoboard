// Builds the app's session status glyphs from the desktop window's own: each status's `StatusIcon`
// (`packages/ui/src/components/status/StatusIcon.tsx`) is rendered to markup as the window renders it, and read back
// into what the app draws:
//
// - an image of every drawn SVG (the lucide glyphs with their optical shift, the "zz" and its rising letter, HeroUI's
//   spinner), a template the app tints;
// - a colour set of every colour token a glyph is drawn in, resolved from HeroUI's theme and the UI's own palette in
//   the light and the dark appearance;
// - `StatusGlyphs.json`: per status, the layers the glyph is drawn in (which image or circle, its size in the slot, its
//   colour, whether it shows only with motion or only without), and the motions the layers run, read from the
//   stylesheets' `--animate-*` declarations and keyframes.
//
// `generate.mjs` writes them into the asset catalog and the resources; nothing of it is committed.

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { normalizePathData, oklchToSrgb } from "./brand-assets.mjs";

const UI_PACKAGE = new URL("../../../packages/ui/package.json", import.meta.url);
const uiDir = fileURLToPath(new URL(".", UI_PACKAGE));

/** The UI's sources the glyphs are read from. */
export const SOURCES = {
  statusIcon: path.join(uiDir, "src/components/status/StatusIcon.tsx"),
  // The statuses the window can show: the wire's (`SessionStatus`) and those the window derives (`StatusKind`,
  // `ShownStatusKind`).
  wireStatuses: path.join(uiDir, "src/protocol.generated.ts"),
  shownStatuses: path.join(uiDir, "src/sessions/sessionStatus.ts"),
  // Where the animations the glyphs run are declared (`--animate-*`) and their keyframes, the UI's own first.
  stylesheets: [
    path.join(uiDir, "src/style.css"),
    path.join(uiDir, "src/components/status/statusGlyphs.css"),
    path.join(uiDir, "src/primitives/Spinner.css"),
  ],
  // The UI's palette files that declare colour tokens beside HeroUI's theme.
  palette: [path.join(uiDir, "src/styles/surfaces.css"), path.join(uiDir, "src/styles/palette.css")],
};

/** Stylesheets of the UI's dependencies, by package and file, resolved through the UI's manifest: HeroUI's theme (the
 * colours, the spinner's speed) and Tailwind's (the ping and the spin). */
const DEPENDENCY_STYLESHEETS = {
  theme: ["@heroui/styles", "dist/themes/default/variables.css"],
  heroAnimations: ["@heroui/styles", "dist/themes/shared/theme.css"],
  spinner: ["@heroui/styles", "dist/components/spinner.css"],
  tailwind: ["tailwindcss", "theme.css"],
};

/** The string literals of the union type `name` in a TypeScript source, and the names of the types it unites. */
function unionMembers(source, name) {
  const match = new RegExp(`export type ${name}\\s*=\\s*([^;]+);`).exec(source);
  if (!match) throw new Error(`No source declares the type ${name}`);
  const parts = match[1].split("|").map((part) => part.trim());
  return { literals: parts.filter((part) => /^"/.test(part)).map((part) => JSON.parse(part)), types: parts.filter((part) => /^\w+$/.test(part)) };
}

/** Every status the window can show, `ShownStatusKind` in `sessionStatus.ts` with the types it unites followed to the
 * wire's `SessionStatus` in `protocol.generated.ts`. */
export function shownStatuses(statusSource, wireSource) {
  const expand = (name) => {
    const source = name === "SessionStatus" ? wireSource : statusSource;
    const { literals, types } = unionMembers(source, name);
    return [...types.flatMap(expand), ...literals];
  };
  return [...new Set(expand("ShownStatusKind"))];
}

/** A status's name in the app (`ShownStatus`'s raw value): the wire's snake case in camel case. */
export const appStatusName = (status) => status.replace(/_(\w)/g, (_, letter) => letter.toUpperCase());

// ---------------------------------------------------------------------------------------------------------------------
// Markup

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", "#x27": "'" };
const unescape = (text) => text.replace(/&(amp|lt|gt|quot|#39|#x27);/g, (_, name) => ENTITIES[name]);

/** React's static markup as a tree of `{ tag, attrs, children }` (text is dropped; the glyphs have none). */
export function parseMarkup(html) {
  const root = { tag: "#root", attrs: {}, children: [] };
  const stack = [root];
  const tag = /<(\/?)([\w:-]+)((?:\s+[\w:-]+(?:="[^"]*")?)*)\s*(\/?)>/g;
  for (const match of html.matchAll(tag)) {
    const [, closing, name, rawAttrs, selfClosing] = match;
    if (closing) {
      if (stack.pop().tag !== name) throw new Error(`Unbalanced markup at </${name}>`);
      continue;
    }
    const attrs = {};
    for (const [, key, value] of rawAttrs.matchAll(/([\w:-]+)(?:="([^"]*)")?/g)) attrs[key] = value === undefined ? "" : unescape(value);
    const node = { tag: name, attrs, children: [] };
    stack.at(-1).children.push(node);
    if (!selfClosing) stack.push(node);
  }
  if (stack.length !== 1) throw new Error("Unclosed markup");
  return root.children;
}

const classes = (node) => (node.attrs.class ?? "").split(/\s+/).filter(Boolean);
const styleOf = (node) => Object.fromEntries((node.attrs.style ?? "").split(";").filter(Boolean).map((rule) => rule.split(":").map((part) => part.trim())));

/** A Tailwind length class's pixels (`size-4`: 16), or `undefined`. */
function sizeClass(node) {
  const match = classes(node).map((name) => /^size-([\d.]+)$/.exec(name)).find(Boolean);
  return match ? Number(match[1]) * 4 : undefined;
}

/** The colour token a node is drawn in, from its `text-`, `bg-` or `border-` class. */
function toneOf(node) {
  for (const name of classes(node)) {
    const match = /^(?:text|bg|border)-((?:accent|success|warning|danger|default)-soft-foreground|app-muted|muted)$/.exec(name);
    if (match) return match[1];
  }
  return undefined;
}

/** The animation a node runs where motion is allowed (`motion-safe:animate-<name>`). */
const animationClass = (node) => classes(node).map((name) => /^motion-safe:animate-([\w-]+)$/.exec(name)?.[1]).find(Boolean);

const ORIGIN_KEYWORDS = { center: [0.5, 0.5], top: [0.5, 0], bottom: [0.5, 1], left: [0, 0.5], right: [1, 0.5], "top-left": [0, 0], "top-right": [1, 0], "bottom-left": [0, 1], "bottom-right": [1, 1] };

/** A `transform-origin` class's point in the box it refers to, as fractions; `fallback` without one (CSS's initial
 * value: the centre of an HTML element or outer `<svg>`, the top left corner for an element inside an SVG). */
function originOf(node, fallback = [0.5, 0.5]) {
  for (const name of classes(node)) {
    const match = /^origin-\[([\d.]+)%_([\d.]+)%\]$/.exec(name);
    if (match) return [Number(match[1]) / 100, Number(match[2]) / 100];
    const keyword = /^origin-([\w-]+)$/.exec(name);
    if (keyword && ORIGIN_KEYWORDS[keyword[1]]) return ORIGIN_KEYWORDS[keyword[1]];
  }
  return fallback;
}

/** The point an element inside a glyph's SVG scales and turns about, as fractions of the 24-unit grid: its origin class
 * in its fill box (`[transform-box:fill-box]`, the bounds of its straight-line path) or else in the view box (CSS's
 * initial `transform-box` for SVG elements). */
function svgChildOrigin(node) {
  const [fx, fy] = originOf(node, [0, 0]);
  const [x0, y0, x1, y1] = classes(node).includes("[transform-box:fill-box]") ? lineBounds(node.attrs.d) : [0, 0, 24, 24];
  return [(x0 + fx * (x1 - x0)) / 24, (y0 + fy * (y1 - y0)) / 24];
}

// ---------------------------------------------------------------------------------------------------------------------
// SVG images

const PRESENTATION = ["fill", "stroke", "stroke-width", "stroke-linecap", "stroke-linejoin"];

function serialize(node, ids) {
  const attrs = Object.entries(node.attrs)
    .filter(([key]) => key !== "class" && key !== "key" && !key.startsWith("aria-") && !key.startsWith("data-"))
    .map(([key, value]) => {
      let text = value.replace(/currentColor/g, "#000000");
      if (key === "id") text = ids(value);
      // Core SVG, which renders the asset catalog's vector images, misreads minified path data (see `normalizePathData`).
      if (key === "d") text = normalizePathData(value);
      text = text.replace(/url\(#([^)]+)\)/g, (_, id) => `url(#${ids(id)})`);
      return ` ${key}="${text.replace(/&/g, "&amp;").replace(/"/g, "&quot;")}"`;
    })
    .join("");
  return `<${node.tag}${attrs}>${node.children.map((child) => serialize(child, ids)).join("")}</${node.tag}>`;
}

/** An SVG document of `children`, drawn with the presentation attributes of `svg` on the 24-unit grid. A `viewBox`
 * moved off the origin (the optical shift) is drawn as a translation, and `currentColor` as black, the image being a
 * template the app tints. Gradient ids are renamed to plain ones. */
export function svgDocument(svg, children, size = 24) {
  const [x, y, width, height] = (svg.attrs.viewBox ?? "0 0 24 24").split(/\s+/).map(Number);
  if (width !== 24 || height !== 24) throw new Error(`A status glyph is drawn on a ${width}×${height} grid, not 24×24`);
  const names = new Map();
  const ids = (id) => {
    if (!names.has(id)) names.set(id, `g${names.size + 1}`);
    return names.get(id);
  };
  const presentation = PRESENTATION.filter((key) => svg.attrs[key] !== undefined)
    .map((key) => ` ${key}="${svg.attrs[key].replace(/currentColor/g, "#000000")}"`)
    .join("");
  const body = children.map((child) => serialize(child, ids)).join("");
  const moved = x !== 0 || y !== 0 ? `<g transform="translate(${-x} ${-y})">${body}</g>` : body;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24"${presentation}>${moved}</svg>\n`;
}

/** The bounding box of path data made of straight lines only (`M L H V` and their relative forms), as `[x0, y0, x1,
 * y1]`: the fill box a letter's transform origin is taken from. */
export function lineBounds(d) {
  let x = 0;
  let y = 0;
  const xs = [];
  const ys = [];
  for (const [, command, rest] of d.matchAll(/([a-zA-Z])([^a-zA-Z]*)/g)) {
    const numbers = rest.trim().split(/[\s,]+|(?=-)/).filter(Boolean).map(Number);
    const relative = command === command.toLowerCase();
    const step = { m: 2, l: 2, h: 1, v: 1 }[command.toLowerCase()];
    if (!step) throw new Error(`A rising letter's path uses ${command}, which only straight lines may`);
    for (let index = 0; index < numbers.length; index += step) {
      const lower = command.toLowerCase();
      if (lower === "h") x = relative ? x + numbers[index] : numbers[index];
      else if (lower === "v") y = relative ? y + numbers[index] : numbers[index];
      else {
        x = relative ? x + numbers[index] : numbers[index];
        y = relative ? y + numbers[index + 1] : numbers[index + 1];
      }
      xs.push(x);
      ys.push(y);
    }
  }
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

// ---------------------------------------------------------------------------------------------------------------------
// Glyph layers

/**
 * The layers of one status's glyph from its rendered markup (the `StatusSlot` span and what it holds), in drawing
 * order, with the images they draw. Lengths are fractions of the slot; a layer's `anchor` and its motion's offsets are
 * fractions of the layer's own box. `shows` is `always`, `still` (only where the system asks for reduced motion) or
 * `moving` (only where it allows motion); a layer with a `motion` that always shows stands at rest without motion.
 */
export function glyphLayers(html, status, { spinnerSizes: sizes = {} } = {}) {
  const [slot] = parseMarkup(html);
  const slotPx = sizeClass(slot);
  if (!slotPx || slot.children.length !== 1) throw new Error(`${status}: not a status slot with one drawing`);
  const [drawing] = slot.children;
  const images = [];
  const image = (svg, children) => {
    images.push(svgDocument(svg, children));
    return images.length - 1;
  };
  const layers = [];

  if (drawing.tag === "svg") {
    const tone = toneOf(drawing);
    const box = (sizeClass(drawing) ?? slotPx) / slotPx;
    const still = drawing.children.find((child) => classes(child).includes("motion-safe:hidden"));
    const moving = drawing.children.find((child) => classes(child).includes("motion-reduce:hidden"));
    const clip = classes(drawing).includes("overflow-hidden");
    if (still && moving) {
      layers.push({ image: image(drawing, still.children), tone, box, shows: "still", anchor: [0.5, 0.5] });
      for (const letter of moving.children) {
        layers.push({ image: image(drawing, [letter]), tone, box, shows: "moving", animation: animationClass(letter), anchor: svgChildOrigin(letter), unit: 24 });
      }
      return { layers, images, clip };
    }
    layers.push({ image: image(drawing, drawing.children), tone, box, shows: "always", animation: animationClass(drawing), anchor: originOf(drawing), unit: 24 });
    return { layers, images, clip };
  }

  if (classes(drawing).includes("app-spinner")) {
    const svg = drawing.children.find((child) => child.tag === "svg");
    const box = (sizeClass(drawing) ?? spinnerSize(drawing, sizes)) / slotPx;
    layers.push({ image: image(svg, svg.children), tone: toneOf(drawing), box, shows: "always", animation: "app-spinner", anchor: [0.5, 0.5], unit: 24 });
    return { layers, images, clip: false };
  }

  // A dot or ring (`WorkingDot`): its box, a fading copy of its shape (the ping) and the shape, with a dot in its centre.
  const style = styleOf(drawing);
  const diameterPx = style.width ? Number.parseFloat(style.width) : sizeClass(drawing);
  if (!diameterPx) throw new Error(`${status}: a drawing this generator does not know`);
  const box = diameterPx / slotPx;
  for (const part of drawing.children) {
    const names = classes(part);
    const tone = toneOf(part);
    const lineClass = names.find((name) => /^border(-\d+)?$/.test(name));
    const line = lineClass ? (lineClass === "border" ? 1 : Number(lineClass.slice("border-".length))) / diameterPx : undefined;
    const opacity = names.map((name) => /^opacity-(\d+)$/.exec(name)?.[1]).find(Boolean);
    const circle = { circle: line === undefined ? {} : { line }, tone, box, opacity: opacity ? Number(opacity) / 100 : 1, anchor: [0.5, 0.5], unit: diameterPx };
    if (names.includes("absolute")) {
      layers.push({ ...circle, shows: "moving", animation: animationClass(part), variables: Object.fromEntries(Object.entries(style).filter(([key]) => key.startsWith("--"))) });
      continue;
    }
    layers.push({ ...circle, shows: "always" });
    for (const centre of part.children) {
      const centreStyle = styleOf(centre);
      layers.push({ circle: {}, tone: toneOf(centre), box: Number.parseFloat(centreStyle.width) / slotPx, opacity: 1, shows: "always", anchor: [0.5, 0.5], unit: Number.parseFloat(centreStyle.width) });
    }
  }
  return { layers, images, clip: false };
}

/** The sizes HeroUI's spinner stylesheet (`@heroui/styles`' `spinner.css`) gives its classes (`.spinner`, its size
 * variants), in pixels, from their `size-*` utilities. */
export function spinnerSizes(css) {
  const sizes = {};
  for (const [, name, body] of css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/\.([\w-]+)\s*\{([^}]*)\}/g)) {
    const size = /@apply[^;]*\bsize-([\d.]+)\b/.exec(body);
    if (size) sizes[name] = Number(size[1]) * 4;
  }
  return sizes;
}

/** A spinner's size: its size variant's (`spinner--sm`), else the base class's (`spinner`), whatever their order. */
function spinnerSize(node, sizes) {
  const px = classes(node).filter((name) => name.startsWith("spinner--")).map((name) => sizes[name]).find((size) => size !== undefined) ?? sizes.spinner;
  if (!px) throw new Error("The spinner stylesheet gives the spinner no size");
  return px;
}

// ---------------------------------------------------------------------------------------------------------------------
// Motion

const TIMINGS = { linear: [0, 0, 1, 1], ease: [0.25, 0.1, 0.25, 1], "ease-in": [0.42, 0, 1, 1], "ease-out": [0, 0, 0.58, 1], "ease-in-out": [0.42, 0, 0.58, 1] };

/** A CSS duration in seconds. */
const seconds = (text) => (text.endsWith("ms") ? Number.parseFloat(text) / 1000 : Number.parseFloat(text));

/** The animation `--animate-<name>` declares in `css` (the first declaration): its keyframes' name, period, timing (a
 * cubic Bézier's four numbers) and delay in seconds. */
export function animationDeclaration(css, name) {
  const match = new RegExp(`--animate-${name}\\s*:\\s*([^;]+);`).exec(css);
  if (!match) throw new Error(`No stylesheet declares --animate-${name}`);
  return animationShorthand(match[1]);
}

/** An `animation` shorthand's parts. */
export function animationShorthand(text) {
  const bezier = /cubic-bezier\(([^)]+)\)/.exec(text);
  const rest = text.replace(/cubic-bezier\([^)]+\)/, " ").trim().split(/\s+/);
  const times = rest.filter((word) => /^-?[\d.]+m?s$/.test(word));
  const keyword = rest.find((word) => word in TIMINGS);
  const keyframes = rest.find((word) => !/^-?[\d.]+m?s$/.test(word) && !(word in TIMINGS) && word !== "infinite");
  return {
    keyframes,
    period: seconds(times[0]),
    delay: times[1] ? seconds(times[1]) : 0,
    timing: bezier ? bezier[1].split(",").map(Number) : TIMINGS[keyword ?? "ease"],
  };
}

/** The keyframes `@keyframes <name>` declares in `css`, as `[{ at, declarations }]` with `at` in 0...1. */
export function keyframeRules(css, name) {
  const start = new RegExp(`@keyframes\\s+${name}\\s*\\{`).exec(css);
  if (!start) throw new Error(`No stylesheet declares @keyframes ${name}`);
  let depth = 1;
  let index = start.index + start[0].length;
  const bodyStart = index;
  while (depth > 0) {
    const char = css[index++];
    if (char === "{") depth += 1;
    else if (char === "}") depth -= 1;
    if (index > css.length) throw new Error(`@keyframes ${name} is not closed`);
  }
  const body = css.slice(bodyStart, index - 1).replace(/\/\*[\s\S]*?\*\//g, "");
  const frames = [];
  for (const [, selectors, declarations] of body.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const parsed = Object.fromEntries(declarations.split(";").map((rule) => rule.split(":").map((part) => part.trim())).filter(([key, value]) => key && value));
    for (const selector of selectors.split(",").map((part) => part.trim())) {
      const at = selector === "from" ? 0 : selector === "to" ? 1 : Number.parseFloat(selector) / 100;
      frames.push({ at, declarations: parsed });
    }
  }
  return frames.sort((a, b) => a.at - b.at);
}

/** A pose's `transform` and `opacity` declarations read into numbers; `variables` fills a `var()`. Offsets are in the
 * layer's units (`px`), which `unit` turns into fractions of its box. */
export function poseOf(declarations, base, variables, unit) {
  const pose = { ...base };
  const value = (text) => {
    const variable = /^var\((--[\w-]+)(?:,\s*([^)]+))?\)$/.exec(text.trim());
    return Number.parseFloat(variable ? variables[variable[1]] ?? variable[2] : text);
  };
  if (declarations.transform) {
    for (const [, fn, args] of declarations.transform.matchAll(/(\w+)\(((?:[^()]|\([^()]*\))*)\)/g)) {
      const parts = args.split(/,(?![^(]*\))/).map((part) => part.trim());
      if (fn === "rotate") pose.rotate = value(parts[0]);
      else if (fn === "scale") pose.scale = value(parts[0]);
      else if (fn === "translate") {
        pose.x = value(parts[0]) / unit;
        pose.y = value(parts[1] ?? "0") / unit;
      } else throw new Error(`A status glyph's keyframes use ${fn}(), which the app does not draw`);
    }
  }
  if (declarations.opacity !== undefined) pose.opacity = Number(declarations.opacity);
  return pose;
}

const round = (value) => Math.round(value * 1e4) / 1e4;

/** CSS's `cubic-bezier()` with control points `[x1, y1, x2, y2]`: the curve's y where its x is `x`. */
export function cubicBezier([x1, y1, x2, y2], x) {
  const curve = (t, a, b) => 3 * (1 - t) * (1 - t) * t * a + 3 * (1 - t) * t * t * b + t * t * t;
  let low = 0;
  let high = 1;
  let t = x;
  for (let step = 0; step < 48 && Math.abs(curve(t, x1, x2) - x) > 1e-7; step += 1) {
    if (curve(t, x1, x2) < x) low = t;
    else high = t;
    t = (low + high) / 2;
  }
  return curve(t, y1, y2);
}

/** The properties a keyframe sets, each animated over only the keyframes that declare it, as CSS does. */
const PROPERTIES = { transform: ["rotate", "scale", "x", "y"], opacity: ["opacity"] };

/** How many equal steps a motion whose properties change at different keyframes is sampled at. */
const SAMPLES = 40;

/** The motion a layer runs: its period, delay and timing, and its keyframes as whole poses, the app easing each segment
 * between two of them by the timing. A property a keyframe leaves out is animated, as CSS does, over the keyframes that
 * declare it, eased across that longer interval; where no first or last keyframe declares it, the layer's own state
 * stands in. Where that changes it across a keyframe in between, the motion cannot be eased segment by segment, so it
 * is sampled finely instead (every keyframe and
 * `SAMPLES` equal steps, each pose as CSS computes it) and given a linear timing. */
export function layerMotion(layer, css) {
  const declaration = layer.animation === "app-spinner" ? spinnerAnimation(css) : animationDeclaration(css, layer.animation);
  const base = { rotate: 0, scale: 1, x: 0, y: 0, opacity: layer.opacity ?? 1 };
  const rules = keyframeRules(css, declaration.keyframes);
  const times = [...new Set([0, ...rules.map(({ at }) => at), 1])].sort((a, b) => a - b);
  const tracks = Object.entries(PROPERTIES).map(([property, keys]) => {
    const declared = rules.filter(({ declarations }) => declarations[property] !== undefined).map(({ at, declarations }) => ({ at, pose: poseOf({ [property]: declarations[property] }, base, layer.variables ?? {}, layer.unit) }));
    if (declared[0]?.at !== 0) declared.unshift({ at: 0, pose: base });
    if (declared.at(-1).at !== 1) declared.push({ at: 1, pose: base });
    return { keys, declared };
  });
  // A property needs the longer interval only where it changes across a keyframe that leaves it out.
  const whole = tracks.every(({ keys, declared }) =>
    times.every((at) => {
      const next = declared.findIndex((keyframe) => keyframe.at >= at);
      const from = declared[Math.max(0, next - 1)];
      return declared[next].at === at || keys.every((key) => from.pose[key] === declared[next].pose[key]);
    }),
  );
  const samples = whole ? times : [...new Set([...times, ...Array.from({ length: SAMPLES + 1 }, (_, step) => step / SAMPLES)])].sort((a, b) => a - b);
  const frames = samples.map((at) => {
    const frame = { at, ...base };
    for (const { keys, declared } of tracks) {
      const next = declared.findIndex((keyframe) => keyframe.at >= at);
      const to = declared[next];
      const from = declared[Math.max(0, next - 1)];
      const share = to.at === from.at ? 1 : cubicBezier(declaration.timing, (at - from.at) / (to.at - from.at));
      for (const key of keys) frame[key] = from.pose[key] + (to.pose[key] - from.pose[key]) * share;
    }
    return frame;
  });
  return {
    period: declaration.period,
    delay: declaration.delay,
    timing: whole ? declaration.timing : TIMINGS.linear,
    frames: frames.map((frame) => Object.fromEntries(Object.entries(frame).map(([key, number]) => [key, round(number)]))),
  };
}

/** The spinner's animation: the one `Spinner.css` gives its drawing where motion is allowed. */
function spinnerAnimation(css) {
  const rule = /\.app-spinner[^{]*\{[^}]*animation:\s*var\(--animate-([\w-]+)\)/.exec(css);
  if (!rule) throw new Error("The spinner's stylesheet gives its drawing no animation");
  return animationDeclaration(css, rule[1]);
}

// ---------------------------------------------------------------------------------------------------------------------
// Colours

/** Every custom property each appearance sees, from stylesheets declaring them for `:root` (both appearances), for a
 * light selector (`.light`, `[data-theme="light"]`, `default`) or for a dark one; palette variants and accent
 * presets are left out. A later declaration wins. */
export function themeVariables(stylesheets) {
  const light = new Map();
  const dark = new Map();
  for (const css of stylesheets) {
    const text = css.replace(/\/\*[\s\S]*?\*\//g, "");
    for (const [, rawSelector, body] of text.matchAll(/([^{};]+)\{([^{}]*)\}/g)) {
      // A negation names the appearance it excludes (`:root:not(.dark)` is the light one), not the one it applies to.
      const negations = [...rawSelector.matchAll(/:not\(((?:[^()]|\([^()]*\))*)\)/g)].map(([, inner]) => inner).join(" ");
      const selector = rawSelector.replace(/:not\((?:[^()]|\([^()]*\))*\)/g, "");
      if (/vibrant|data-accent/.test(selector)) continue;
      const hasDark = /dark/.test(selector);
      const hasLight = /light|default/.test(selector);
      let scope = [];
      if (hasDark || hasLight) {
        if (hasLight) scope.push(light);
        if (hasDark) scope.push(dark);
      } else if (/:root|:host/.test(selector)) scope = [light, dark];
      if (/dark/.test(negations)) scope = scope.filter((map) => map !== dark);
      if (/light|default/.test(negations)) scope = scope.filter((map) => map !== light);
      for (const [, name, value] of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) for (const map of scope) map.set(name, value.trim());
    }
  }
  return { light, dark };
}

function oklch(text) {
  const match = /oklch\(\s*([\d.]+)(%?)\s+([\d.]+)\s+([\d.]+)\s*\)/.exec(text);
  if (!match) throw new Error(`Not an oklch() colour: ${text}`);
  const lightness = Number(match[1]) / (match[2] ? 100 : 1);
  const hue = (Number(match[4]) * Math.PI) / 180;
  return [lightness, Number(match[3]) * Math.cos(hue), Number(match[3]) * Math.sin(hue)];
}

const labToOklch = ([l, a, b]) => `oklch(${l} ${Math.hypot(a, b)} ${((Math.atan2(b, a) * 180) / Math.PI + 360) % 360})`;

/** The Oklab components of a colour value, following `var()` through `variables` and mixing `color-mix(in oklab, ...)`
 * as CSS does (percentages over 100% in all are scaled down to it). */
export function oklab(value, variables, seen = []) {
  const text = value.trim();
  const variable = /^var\((--[\w-]+)\)$/.exec(text);
  if (variable) {
    if (seen.includes(variable[1])) throw new Error(`${variable[1]} refers to itself`);
    const next = variables.get(variable[1]);
    if (next === undefined) throw new Error(`${variable[1]} is not declared`);
    return oklab(next, variables, [...seen, variable[1]]);
  }
  const mix = /^color-mix\(\s*in oklab\s*,(.*)\)$/.exec(text);
  if (mix) {
    const parts = mix[1].split(/,(?![^(]*\))/).map((part) => /^(.*?)\s+([\d.]+)%$/.exec(part.trim()) ?? [null, part.trim(), null]);
    if (parts.length !== 2) throw new Error(`Unsupported color-mix(): ${text}`);
    let [p, q] = parts.map(([, , weight]) => (weight === null ? null : Number(weight)));
    if (p === null) p = 100 - q;
    if (q === null) q = 100 - p;
    if (p + q < 100) throw new Error(`color-mix() under 100% adds transparency the glyphs do not have: ${text}`);
    const [a, b] = parts.map(([, colour]) => oklab(colour, variables, seen));
    return a.map((component, index) => (component * p + b[index] * q) / (p + q));
  }
  return oklch(text);
}

/** A colour token's sRGB components in each appearance. */
export function toneColours(token, variables) {
  const name = `--${token}`;
  return {
    light: oklchToSrgb(labToOklch(oklab(`var(${name})`, variables.light))),
    dark: oklchToSrgb(labToOklch(oklab(`var(${name})`, variables.dark))),
  };
}

/** The `Contents.json` of a colour set showing `light` and `dark` (sRGB components in 0...1) in their appearances. */
export function appearanceColorSet({ light, dark }) {
  const color = (rgb) => {
    const [red, green, blue] = rgb.map((value) => value.toFixed(3));
    return { "color-space": "srgb", components: { alpha: "1.000", red, green, blue } };
  };
  return {
    colors: [
      { color: color(light), idiom: "universal" },
      { appearances: [{ appearance: "luminosity", value: "dark" }], color: color(dark), idiom: "universal" },
    ],
    info: { author: "xcode", version: 1 },
  };
}

/** The `Contents.json` of a glyph's image set: a vector image drawn as a template. */
export function glyphImageSet(filename) {
  return {
    images: [{ filename, idiom: "universal" }],
    info: { author: "xcode", version: 1 },
    properties: { "preserves-vector-representation": true, "template-rendering-intent": "template" },
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Assembly

/**
 * The glyphs of `markups` (`{ glyphs, small }`, each `{ status: html }`: the window's normal and compact renderings):
 * the images (`{ name: svg }`, the same drawing shared by every status and size that draws it), the colour tokens drawn
 * in, and the description `StatusGlyphs.json` holds, the glyphs of each size keyed by the app's status names. `css` is
 * the text of the stylesheets declaring the animations, `spinnerCss` HeroUI's spinner stylesheet.
 */
export function statusGlyphs(markups, css, spinnerCss = "") {
  const images = {};
  const byContent = new Map();
  const tones = new Set();
  const motions = {};
  const sizes = spinnerSizes(spinnerCss);
  const description = {};
  for (const [size, set] of Object.entries(markups)) description[size] = glyphSet(set);
  description.motions = motions;
  return { images, tones: [...tones].sort(), description };

  function glyphSet(set) {
    const glyphs = {};
    for (const [status, html] of Object.entries(set)) {
      const name = appStatusName(status);
      const { layers, images: drawn, clip } = glyphLayers(html, status, { spinnerSizes: sizes });
      glyphs[name] = {
        clip,
        layers: layers.map((layer, index) => {
          if (!layer.tone) throw new Error(`${status}: a layer has no colour token`);
          tones.add(layer.tone);
          const entry = { tone: layer.tone, box: round(layer.box), shows: layer.shows, opacity: layer.opacity ?? 1, anchor: layer.anchor.map(round) };
          if (layer.image !== undefined) {
            const svg = drawn[layer.image];
            if (!byContent.has(svg)) {
              const imageName = drawn.length > 1 ? `${name}-${index}` : name;
              byContent.set(svg, imageName);
              images[imageName] = svg;
            }
            entry.image = byContent.get(svg);
          } else {
            entry.circle = layer.circle.line === undefined ? {} : { line: round(layer.circle.line) };
          }
          if (layer.animation) {
            const motion = layerMotion(layer, css);
            const key = JSON.stringify(motion);
            let motionName = Object.keys(motions).find((existing) => JSON.stringify(motions[existing]) === key);
            if (!motionName) {
              motionName = layer.animation;
              for (let copy = 2; motions[motionName]; copy += 1) motionName = `${layer.animation}-${copy}`;
              motions[motionName] = motion;
            }
            entry.motion = motionName;
          }
          return entry;
        }),
      };
    }
    return glyphs;
  }
}

/** Each status's `StatusIcon` rendered to static markup as the window renders it, decorative and without a tooltip (the
 * drawing alone). Its label and the language hook are stubbed: neither draws, and the window's i18n module reads the
 * browser's globals as it loads. */
export async function renderStatusMarkup(statuses) {
  const uiRequire = createRequire(fileURLToPath(UI_PACKAGE));
  const { runnerImport } = await import("vite");
  const stub = {
    name: "octoboard-status-glyph-stubs",
    enforce: "pre",
    resolveId(id) {
      if (/\/i18n\/react$/.test(id)) return "\0stub:i18n";
      if (/\/sessions\/sessionLabel$/.test(id)) return "\0stub:label";
      return undefined;
    },
    load(id) {
      if (id === "\0stub:i18n") return "export const useT = () => (key) => key;";
      if (id === "\0stub:label") return "export const statusLabel = (t, status) => status;";
      return undefined;
    },
  };
  const { module } = await runnerImport(SOURCES.statusIcon, { configFile: false, root: uiDir, mode: "production", logLevel: "error", plugins: [stub] });
  const { createElement } = await import(pathToFileURL(uiRequire.resolve("react")).href);
  const { renderToStaticMarkup } = await import(pathToFileURL(uiRequire.resolve("react-dom/server")).href);
  const render = (small) => Object.fromEntries(statuses.map((status) => [status, renderToStaticMarkup(createElement(module.StatusIcon, { status, decorative: true, small }))]));
  return { glyphs: render(false), small: render(true) };
}

/** The stylesheets the glyphs read: the animations' (the UI's own, then its dependencies') and the colours'. */
export function readStylesheets() {
  const uiRequire = createRequire(fileURLToPath(UI_PACKAGE));
  const dependency = ([name, file]) => readFileSync(path.join(path.dirname(uiRequire.resolve(`${name}/package.json`)), file), "utf8");
  const animations = [...SOURCES.stylesheets.map((file) => readFileSync(file, "utf8")), dependency(DEPENDENCY_STYLESHEETS.heroAnimations), dependency(DEPENDENCY_STYLESHEETS.tailwind)].join("\n");
  const colours = [dependency(DEPENDENCY_STYLESHEETS.theme), ...SOURCES.palette.map((file) => readFileSync(file, "utf8"))];
  return { animations, colours, spinner: dependency(DEPENDENCY_STYLESHEETS.spinner) };
}

/** Everything the app takes of the status glyphs: images, colour sets and the description. */
export async function buildStatusGlyphs() {
  const { animations, colours, spinner } = readStylesheets();
  const statuses = shownStatuses(readFileSync(SOURCES.shownStatuses, "utf8"), readFileSync(SOURCES.wireStatuses, "utf8"));
  const { images, tones, description } = statusGlyphs(await renderStatusMarkup(statuses), animations, spinner);
  const variables = themeVariables(colours);
  // Process and report counts use the solid HeroUI badge pair alongside the status foregrounds.
  const tokens = new Set([...tones, "app-muted", "danger", "success", "success-foreground", "warning", "warning-foreground"]);
  for (const role of ["success", "warning", "danger"]) {
    tokens.add(`${role}-soft-foreground`);
    tokens.add(`tint-${role}-fg`);
  }
  return { images, colours: Object.fromEntries([...tokens].map((token) => [token, toneColours(token, variables)])), description };
}
