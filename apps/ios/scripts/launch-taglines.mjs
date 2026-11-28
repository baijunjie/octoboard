#!/usr/bin/env node
// `pnpm --filter @octoboard/ios generate:taglines`: draws the launch screen's tagline, the website's brand slogan
// (`brandSlogan` in `apps/web/i18n/locales/`), as outlines into `Launch/taglines.json`, which is committed, so that a
// build needs neither the fonts nor HarfBuzz. Run it after a slogan or a value of `STYLES` changed. A new language
// of the app is added to `STYLES`.
//
// The faces are those the website's share images use, taken from their font cache
// (`apps/web/scripts/generate-og-images.py`, which downloads a missing one). Needs `brew install harfbuzz`.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { runResult } from "../../../scripts/lib/git.mjs";
import { BAND_HEIGHT, GROUP_WIDTH } from "./launch-logo.mjs";
import { requireTools } from "./toolchain.mjs";

const LATIN = { font: "Geist", size: 144, tracking: 0, top: 122.6 };
/** How each language's slogan is set, in the lockup's pixels: the face, the type size (reduced where the line is too long
 * for the band), the space added between characters and the height its ink begins at in the band. The scripts that reach
 * above their letters with marks begin higher, so that the letters stand as far below the wordmark as the others'. */
export const STYLES = {
  ar: { font: "NotoSansArabic", size: 200, tracking: 0, top: 100 },
  de: LATIN,
  en: LATIN,
  es: LATIN,
  fr: LATIN,
  hi: { font: "NotoSansDevanagari", size: 190, tracking: 0, top: 90 },
  id: LATIN,
  it: LATIN,
  // The website's share images set Japanese in a face of macOS, whose outlines must not be committed. This one draws
  // every character of the slogan as Noto Sans JP does.
  ja: { font: "NotoSansSC", size: 144, tracking: 0, top: 116 },
  ko: { font: "NotoSansKR", size: 184, tracking: 0, top: 108.3 },
  pt: LATIN,
  ru: LATIN,
  th: { font: "NotoSansThai", size: 160, tracking: 0, top: 90 },
  tr: LATIN,
  vi: LATIN,
  "zh-CN": { font: "NotoSansSC", size: 216, tracking: 80, top: 108.3 },
  "zh-TW": { font: "NotoSansTC", size: 170, tracking: 40, top: 112 },
};
/** The least room left between a tagline and the edges of its band, across and up and down. */
export const MARGIN = { x: 35, y: 8 };
/** The smallest type size a line is reduced to: 11 points on the narrowest iPhone. */
const LEAST_SIZE = 110;
const WEIGHT = 600;
const UNITS = 1000;

const root = fileURLToPath(new URL("../../..", import.meta.url));
const read = (file) => readFileSync(path.join(root, file), "utf8");
export const TAGLINES = "apps/ios/Launch/taglines.json";
/** The website's slogan in `language`. */
export const slogan = (language) => JSON.parse(read(`apps/web/i18n/locales/${language}.json`)).brandSlogan;

/** The glyphs of HarfBuzz's SVG of a line of text: each one's path and where it is placed. */
export function parseGlyphs(svg) {
  const paths = new Map([...svg.matchAll(/<g id="([^"]+)">\s*(?:<path d="([^"]*)"\/>)?/g)].map(([, id, d]) => [id, d ?? ""]));
  const uses = [...svg.matchAll(/<use xlink:href="#([^"]+)" x="([^"]+)" y="([^"]+)"\/>/g)];
  if (uses.length === 0) throw new Error("HarfBuzz drew no glyph");
  return uses.map(([, id, x, y]) => ({ d: paths.get(id), x: Number(x), y: Number(y) }));
}

/** One path of `glyphs`, scaled by `scale` with `tracking` added between them, centred across `width` with its ink
 * beginning at the height `top`. */
export function layOut(glyphs, { scale, tracking, top, width }) {
  const commands = glyphs.flatMap(({ d, x, y }, index) => [...d.matchAll(/([MLCZ])([^MLCZ]*)/g)].map(([, command, numbers]) => [
    command,
    (numbers.match(/-?[\d.]+/g) ?? []).map((value, at) => (at % 2 === 0 ? (Number(value) + x) * scale + index * tracking : (Number(value) + y) * scale)),
  ]));
  const extent = (axis) => {
    const values = commands.flatMap(([, numbers]) => numbers.filter((_, at) => at % 2 === axis));
    return [Math.min(...values), Math.max(...values)];
  };
  const [[left, right], [highest]] = [extent(0), extent(1)];
  const [dx, dy] = [(width - left - right) / 2, top - highest];
  // HarfBuzz ends each glyph with a move to its start, which draws nothing.
  return commands.filter(([command], at) => command !== "M" || (commands[at + 1] && commands[at + 1][0] !== "M"))
    .map(([command, numbers]) => [command, ...numbers.map((value, at) => Number((value + (at % 2 === 0 ? dx : dy)).toFixed(1)))].join(" ")).join(" ");
}

/** The bounds of an outline's points, which for these faces are those of its ink. */
export function outlineBounds(d) {
  const numbers = d.match(/-?[\d.]+/g).map(Number);
  const [xs, ys] = [0, 1].map((axis) => numbers.filter((_, at) => at % 2 === axis));
  return { left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) };
}

/** `glyphs` laid out in `style`, at a smaller size where the line would come nearer to the band's sides than `MARGIN`. */
export function fitTagline(glyphs, { size, tracking, top }) {
  const at = (points) => layOut(glyphs, { scale: points / UNITS, tracking, top, width: GROUP_WIDTH });
  const { left, right } = outlineBounds(at(size));
  const fitted = Math.min(size, Math.floor((size * (GROUP_WIDTH - 2 * MARGIN.x)) / (right - left)));
  if (fitted < LEAST_SIZE) throw new Error(`The tagline is too long to read: it fits at a type size of ${fitted}, under ${LEAST_SIZE}`);
  return at(fitted);
}

/** Throws where `text` cannot be set in its style: letters that join or carry marks come apart when spaced out, and an
 * outline has to stay clear of its band's edges. */
export function checkTagline(language, text, d, { tracking }) {
  if (tracking !== 0 && !/^\p{Script=Han}+$/u.test(text)) throw new Error(`${language}: only Chinese characters are spaced out, set \`tracking\` to 0`);
  const { left, right, top, bottom } = outlineBounds(d);
  if (left < MARGIN.x || right > GROUP_WIDTH - MARGIN.x || top < MARGIN.y || bottom > BAND_HEIGHT - MARGIN.y) {
    throw new Error(`${language}: the tagline does not fit its band (x ${left} to ${right} of ${GROUP_WIDTH}, y ${top} to ${bottom} of ${BAND_HEIGHT}): change its \`size\` or \`top\``);
  }
}

function outline(language) {
  const { font } = STYLES[language];
  const commit = /^FONT_COMMIT = "(\w+)"$/m.exec(read("apps/web/scripts/generate-og-images.py"))[1];
  const file = path.join(homedir(), ".cache/octoboard-og-fonts", commit, `${font}.ttf`);
  if (!existsSync(file)) throw new Error(`${file} is missing: run \`python3 apps/web/scripts/generate-og-images.py\`, which downloads it`);
  const text = slogan(language);
  const drawn = runResult("hb-view", [`--variations=wght=${WEIGHT}`, `--font-size=${UNITS}`, "--output-format=svg", `--language=${language}`, file, text]);
  if (drawn.status !== 0) throw new Error(`hb-view failed: ${drawn.stderr}`);
  const d = fitTagline(parseGlyphs(drawn.stdout), STYLES[language]);
  checkTagline(language, text, d, STYLES[language]);
  return { text, d };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  requireTools(["hb-view"]);
  writeFileSync(path.join(root, TAGLINES), `${JSON.stringify(Object.fromEntries(Object.keys(STYLES).map((language) => [language, outline(language)])), null, 2)}\n`);
}
