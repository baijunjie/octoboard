// Builds the asset catalog entries of the app's brand elements from what the desktop window draws them with: the
// accent colour of the UI's theme and each built-in provider's mark and colour.

/** `oklch(L C H)` from a CSS declaration, with L as a fraction or a percentage, as sRGB components in 0...1. */
export function oklchToSrgb(css) {
  const match = /oklch\(\s*([\d.]+)(%?)\s+([\d.]+)\s+([\d.]+)\s*\)/.exec(css);
  if (!match) throw new Error(`Not an oklch() colour: ${css}`);
  const lightness = Number(match[1]) / (match[2] ? 100 : 1);
  const chroma = Number(match[3]);
  const hue = (Number(match[4]) * Math.PI) / 180;
  const a = chroma * Math.cos(hue);
  const b = chroma * Math.sin(hue);
  // Oklab to linear sRGB, by the matrices of Björn Ottosson's definition.
  const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const linear = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
  const gamma = (value) => value <= 0.0031308 ? 12.92 * value : 1.055 * value ** (1 / 2.4) - 0.055;
  return linear.map((value) => Math.min(1, Math.max(0, gamma(value))));
}

/** `#rrggbb` as sRGB components in 0...1. */
export function hexToSrgb(hex) {
  const match = /^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(hex);
  if (!match) throw new Error(`Not a #rrggbb colour: ${hex}`);
  return match.slice(1).map((value) => parseInt(value, 16) / 255);
}

/** The value of the custom property `name` in a stylesheet's text (its first declaration). */
export function cssVariable(css, name) {
  const match = new RegExp(`${name.replace(/[-]/g, "\\-")}\\s*:\\s*([^;]+);`).exec(css);
  if (!match) throw new Error(`The stylesheet does not declare ${name}`);
  return match[1].trim();
}

const component = (value) => value.toFixed(3);
const info = { author: "xcode", version: 1 };

/** The `Contents.json` of a colour set showing `rgb` (components in 0...1) in every appearance. */
export function colorSet(rgb) {
  const [red, green, blue] = rgb.map(component);
  return { colors: [{ color: { "color-space": "srgb", components: { alpha: "1.000", red, green, blue } }, idiom: "universal" }], info };
}

const NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/;
const ARGUMENTS = { m: 2, l: 2, h: 1, v: 1, c: 6, s: 4, q: 4, t: 2, a: 7, z: 0 };

/** Path data with every number set apart by a space. The marks are minified, writing an arc's two flags run together
 * with what follows (`a2.97 2.97 0 01-.104-.729`), which browsers read but Core SVG, which renders the asset
 * catalog's vector images, does not. */
export function normalizePathData(d) {
  const out = [];
  let rest = d.trim();
  let command = null;
  let index = 0;
  while (rest.length > 0) {
    rest = rest.replace(/^[\s,]+/, "");
    if (rest.length === 0) break;
    if (/^[a-zA-Z]/.test(rest)) {
      command = rest[0];
      if (!(command.toLowerCase() in ARGUMENTS)) throw new Error(`Unknown path command ${command}`);
      out.push(command);
      rest = rest.slice(1);
      index = 0;
      continue;
    }
    if (!command) throw new Error(`Path data does not start with a command: ${d}`);
    const position = index % ARGUMENTS[command.toLowerCase()];
    const flag = command.toLowerCase() === "a" && (position === 3 || position === 4);
    const match = flag ? /^[01]/.exec(rest) : NUMBER.exec(rest);
    if (!match) throw new Error(`Malformed path data at "${rest.slice(0, 12)}"`);
    out.push(match[0]);
    rest = rest.slice(match[0].length);
    index += 1;
  }
  return out.join(" ");
}

/** A provider's mark (the path of a 24-unit square and its fill) as an SVG document. */
export function markSvg(mark, { menu = false, dark = false } = {}) {
  const fill = mark.fill === "currentColor" ? (dark ? "#FFFFFF" : "#000000") : mark.fill;
  const size = menu ? 16 : 24;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24"><path fill="${fill}" d="${normalizePathData(mark.d)}"/></svg>\n`;
}

/** The files of an image set showing a Lucide drawing (`svg`, black) in a menu beside the agents' marks: at their
 * size, with a white drawing for the dark appearance. */
export function menuGlyphFiles(svg, filename) {
  const light = svg.replace(/^<svg([^>]*?) width="\d+" height="\d+"/, '<svg$1 width="16" height="16"');
  return {
    [filename]: light,
    "dark.svg": light.replaceAll("#000000", "#FFFFFF"),
    "Contents.json": markImageSet({ fill: "currentColor" }, filename, { menu: true }),
  };
}

/** Menus use the intrinsic size and tint templates with the accent. Supply original artwork for both appearances. */
export function markImageSet(mark, filename, { menu = false } = {}) {
  const images = [{ filename, idiom: "universal" }];
  if (menu && mark.fill === "currentColor") {
    images.push({ filename: "dark.svg", idiom: "universal", appearances: [{ appearance: "luminosity", value: "dark" }] });
  }
  return {
    images,
    info,
    properties: { "preserves-vector-representation": true, "template-rendering-intent": !menu && mark.fill === "currentColor" ? "template" : "original" },
  };
}
