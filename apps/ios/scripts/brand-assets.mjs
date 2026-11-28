// Builds the asset catalog entries of the app's brand elements from what the desktop window draws them with: the
// accent colour of the UI's theme and each built-in provider's mark.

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
export function markSvg(mark) {
  const fill = mark.fill === "currentColor" ? "#000000" : mark.fill;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path fill="${fill}" d="${normalizePathData(mark.d)}"/></svg>\n`;
}

/** The `Contents.json` of a mark's image set: a vector image, drawn as a template (in the text colour, as the UI draws
 * a `currentColor` mark) unless the mark has a colour of its own. */
export function markImageSet(mark, filename) {
  return {
    images: [{ filename, idiom: "universal" }],
    info,
    properties: { "preserves-vector-representation": true, "template-rendering-intent": mark.fill === "currentColor" ? "template" : "original" },
  };
}
