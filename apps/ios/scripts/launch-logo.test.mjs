import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { crc32, deflateSync } from "node:zlib";
import { LANGUAGES } from "../../../packages/ui/src/i18n/languages.ts";
import { decodePng, encodePng, GROUP_WIDTH, INK, LAUNCH, launchLogoFiles, launchStoryboard, LOCKUP, scaleDown, stack, taglineFiles, visibleBounds } from "./launch-logo.mjs";
import { checkTagline, fitTagline, layOut, MARGIN, outlineBounds, parseGlyphs, slogan, STYLES, TAGLINES } from "./launch-taglines.mjs";

const read = (file) => readFileSync(new URL(file, import.meta.url));
const lockupFile = read("../../../assets/branding/logo-brand-h.png");
const storyboard = read("../Launch/LaunchScreen.storyboard").toString("utf8");
const taglines = JSON.parse(read(`../../../${TAGLINES}`));

/** An image of `width` by `height` coloured by `pixel(x, y)`, transparent where that gives nothing. */
function image(width, height, pixel) {
  const pixels = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) pixels.set(pixel(x, y) ?? [0, 0, 0, 0], (y * width + x) * 4);
  return { width, height, pixels };
}

/** `source` as a PNG whose row `y` is written with filter `y % 5`, by the PNG specification's definitions. */
function filteredPng({ width, height, pixels }) {
  const at = (x, y, channel) => (x < 0 || y < 0 ? 0 : pixels[(y * width + x) * 4 + channel]);
  const rows = [];
  for (let y = 0; y < height; y++) {
    rows.push(y % 5);
    for (let x = 0; x < width; x++) {
      for (let channel = 0; channel < 4; channel++) {
        const [a, b, c] = [at(x - 1, y, channel), at(x, y - 1, channel), at(x - 1, y - 1, channel)];
        const nearest = [a, b, c].reduce((best, value) => (Math.abs(a + b - c - value) < Math.abs(a + b - c - best) ? value : best), a);
        rows.push((at(x, y, channel) - [0, a, b, Math.floor((a + b) / 2), nearest][y % 5] + 256) % 256);
      }
    }
  }
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const [length, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
    length.writeUInt32BE(data.length);
    sum.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, sum]);
  };
  const header = Buffer.from([0, 0, 0, width, 0, 0, 0, height, 8, 6, 0, 0, 0]);
  const data = deflateSync(Buffer.from(rows));
  // The image data may be split over several chunks.
  return Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), chunk("IHDR", header), chunk("IDAT", data.subarray(0, 7)), chunk("IDAT", data.subarray(7)), chunk("IEND", Buffer.alloc(0))]);
}

test("a PNG is read whatever filters its rows use, and written back the same", () => {
  const source = image(6, 10, (x, y) => [(x * 53 + y * 7) % 256, (x * y * 31) % 256, (200 + x * 17 - y * 11) % 256, (x * 40 + y * 25) % 256]);
  assert.deepEqual(decodePng(filteredPng(source)), source);
  assert.deepEqual(decodePng(encodePng(source)), source);
});

test("a file that is not an 8-bit RGBA PNG is refused", () => {
  assert.throws(() => decodePng(Buffer.from("not a png at all")), /Not a PNG/);
  const opaque = encodePng(image(1, 1, () => [1, 2, 3, 255]));
  opaque[25] = 2;
  assert.throws(() => decodePng(opaque), /8-bit RGBA/);
});

test("scaling down averages the area and keeps an edge's colour beside transparency", () => {
  const edge = image(4, 2, (x) => (x === 0 ? [200, 100, 50, 255] : null));
  assert.deepEqual([...scaleDown(edge, 2, 1).pixels], [200, 100, 50, 128, 0, 0, 0, 0]);
  const thirds = image(3, 1, (x) => [[0, 90, 180][x], 0, 0, 255]);
  // Each half covers one pixel and a half.
  assert.deepEqual([...scaleDown(thirds, 2, 1).pixels], [30, 0, 0, 255, 150, 0, 0, 255]);
});

test("the mascot is stacked above the wordmark, both centred and otherwise untouched", () => {
  const lockup = { width: 12, height: 6, mascot: { x: 1, y: 1, width: 2, height: 3 }, wordmark: { x: 6, y: 2, width: 4, height: 2 } };
  const inside = ({ x, y, width, height }, column, row) => column >= x && column < x + width && row >= y && row < y + height;
  const drawn = (extra) => image(12, 6, (x, y) => {
    if (inside(lockup.mascot, x, y)) return [10 * x, 10 * y, 1, 255];
    return inside(lockup.wordmark, x, y) || (x === extra?.[0] && y === extra[1]) ? [10 * x, 10 * y, 2, 255] : null;
  });
  const stacked = stack(drawn(), lockup, 6, 6);
  assert.deepEqual(visibleBounds(stacked, { x: 0, y: 0, width: 6, height: 3 }), { x: 2, y: 0, width: 2, height: 3 });
  assert.deepEqual(visibleBounds(stacked, { x: 0, y: 3, width: 6, height: 3 }), { x: 1, y: 4, width: 4, height: 2 });
  assert.deepEqual([...stacked.pixels.subarray(2 * 4, 3 * 4)], [10, 10, 1, 255]);
  assert.deepEqual([...stacked.pixels.subarray((4 * 6 + 1) * 4, (4 * 6 + 2) * 4)], [60, 20, 2, 255]);
  assert.throws(() => stack(drawn(), { ...lockup, width: 13 }, 6, 6), /12×6, not 13×6/);
  // A part that goes on beyond its bounds, and one that does not fill them.
  for (const extra of [[3, 2], [1, 4], [5, 3], [7, 1]]) assert.throws(() => stack(drawn(extra), lockup, 6, 6), /artwork has moved/, `${extra}`);
  assert.throws(() => stack(drawn(), { ...lockup, wordmark: { x: 6, y: 2, width: 5, height: 2 } }, 6, 6), /artwork has moved/);
});

test("the launch logo is cut from the official lockup at both scales, in one proportion", () => {
  assert.equal(GROUP_WIDTH / ((GROUP_WIDTH * LAUNCH.logoHeight) / LAUNCH.width), LAUNCH.width / LAUNCH.logoHeight);
  assert.ok(LOCKUP.wordmark.width <= GROUP_WIDTH && GROUP_WIDTH - LOCKUP.wordmark.width < 20);
  const files = launchLogoFiles(lockupFile);
  assert.deepEqual(files["Contents.json"].images.map(({ filename, scale }) => [filename, scale]), [["LaunchLogo@2x.png", "2x"], ["LaunchLogo@3x.png", "3x"]]);
  for (const scale of LAUNCH.scales) {
    const { width, height, pixels } = decodePng(files[`LaunchLogo@${scale}x.png`]);
    assert.deepEqual([width, height], [LAUNCH.width * scale, LAUNCH.logoHeight * scale]);
    const all = visibleBounds({ width, height, pixels }, { x: 0, y: 0, width, height });
    assert.ok(all.x <= 3 * scale && Math.abs(all.x - (width - all.x - all.width)) <= 2 && all.y === 0 && all.height === height, JSON.stringify(all));
  }
});

test("each tagline is the website's slogan, inside its band and centred", () => {
  assert.deepEqual(Object.keys(taglines), Object.keys(STYLES));
  assert.deepEqual(Object.keys(taglines).sort(), [...LANGUAGES].sort());
  for (const [language, { text, d }] of Object.entries(taglines)) {
    assert.equal(text, slogan(language), `${language}: run \`pnpm --filter @octoboard/ios generate:taglines\``);
    assert.match(d, /^M [MLCZ\d. ]+ Z$/, language);
    checkTagline(language, text, d, STYLES[language]);
    const { left, right, top } = outlineBounds(d);
    assert.ok(Math.abs(left + right - GROUP_WIDTH) < 1, language);
    assert.ok(Math.abs(top - STYLES[language].top) < 0.1, language);
  }
});

test("a tagline that leaves its band or whose joined letters are spaced out is refused", () => {
  const box = (left, top, right, bottom) => `M ${left} ${top} L ${right} ${bottom} Z`;
  const plain = { tracking: 0 };
  checkTagline("de", "Ab", box(35, 8, 2017, 316), plain);
  for (const edges of [[34, 8, 2000, 300], [40, 8, 2018, 300], [40, 7, 2000, 300], [40, 8, 2000, 317], [-5, 8, 2000, 300]]) {
    assert.throws(() => checkTagline("de", "Ab", box(...edges), plain), /does not fit its band/, `${edges}`);
  }
  for (const text of ["ترميناتور", "คนเหล็ก", "Terminator"]) assert.throws(() => checkTagline("x", text, box(40, 40, 2000, 300), { tracking: 80 }), /only Chinese/, text);
  checkTagline("zh-CN", "编程终结者", box(40, 40, 2000, 300), { tracking: 80 });
});

test("a line of text is laid out from HarfBuzz's glyphs, spaced out and centred", () => {
  const svg = `<g id="glyph-0-0">\n<path d="M 0 0 L 10 0 L 10 -20 Z M 0 0 "/>\n</g>\n<g id="glyph-0-1">\n<path d=""/>\n</g>
<use xlink:href="#glyph-0-0" x="0" y="30"/><use xlink:href="#glyph-0-1" x="12" y="30"/><use xlink:href="#glyph-0-0" x="20" y="30"/>`;
  const glyphs = parseGlyphs(svg);
  assert.deepEqual(glyphs.map(({ d, x }) => [d.length > 0, x]), [[true, 0], [false, 12], [true, 20]]);
  // Half the size: 5 wide each, the second 10 along and two spaces of 3 further; 21 in all, centred in 41, from 45 down.
  assert.equal(layOut(glyphs, { scale: 0.5, tracking: 3, top: 45, width: 41 }), "M 10 55 L 15 55 L 15 45 Z M 26 55 L 31 55 L 31 45 Z");
  assert.throws(() => parseGlyphs("<svg/>"), /no glyph/);
});

test("a line too long for the band is set smaller, down to a size still read", () => {
  // A bar as wide as `ems` type sizes and one high.
  const bar = (ems) => [{ d: `M 0 0 L ${ems * 1000} 0 L ${ems * 1000} -1000 Z`, x: 0, y: 0 }];
  const style = { size: 144, tracking: 0, top: 120 };
  const width = (ems) => {
    const { left, right, top } = outlineBounds(fitTagline(bar(ems), style));
    assert.ok(Math.abs(top - 120) < 0.1 && left >= MARGIN.x - 0.1 && right <= GROUP_WIDTH - MARGIN.x + 0.1);
    return right - left;
  };
  assert.equal(width(10), 1440);
  assert.equal(width(16), 16 * Math.floor((GROUP_WIDTH - 2 * MARGIN.x) / 16));
  assert.throws(() => fitTagline(bar(19), style), /too long to read/);
});

test("a tagline is drawn in either appearance's colour, each clear against its background", () => {
  const files = taglineFiles({ d: "M 0 0 Z" });
  assert.match(files["light.svg"], new RegExp(`viewBox="0 0 2052 324"><path fill="${INK.light}" d="M 0 0 Z"`));
  assert.match(files["dark.svg"], new RegExp(`fill="${INK.dark}"`));
  assert.deepEqual(files["Contents.json"].images.map(({ filename, appearances }) => [filename, appearances?.[0].value]), [["light.svg", undefined], ["dark.svg", "dark"]]);
  const luminance = (hex) => [0.2126, 0.7152, 0.0722].reduce((sum, weight, at) => {
    const value = parseInt(hex.slice(1 + at * 2, 3 + at * 2), 16) / 255;
    return sum + weight * (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
  }, 0);
  assert.ok(1.05 / (luminance(INK.light) + 0.05) >= 7 && (luminance(INK.dark) + 0.05) / 0.05 >= 7);
});

test("each language's launch screen differs in its tagline alone", () => {
  const chinese = launchStoryboard(storyboard, "zh-CN");
  assert.equal(chinese.replaceAll("LaunchTagline/zh-CN", "LaunchTagline/en"), storyboard);
  assert.doesNotMatch(chinese, /LaunchTagline\/en/);
  assert.throws(() => launchStoryboard("<document/>", "zh-CN"), /does not show/);
});

test("the launch screen holds the two images on the system background, in the generated proportions", () => {
  assert.match(storyboard, /launchScreen="YES"/);
  assert.deepEqual([...storyboard.matchAll(/<imageView [^>]*contentMode="scaleAspectFit" image="([^"]+)"/g)].map(([, name]) => name), ["LaunchLogo", "LaunchTagline/en"]);
  assert.doesNotMatch(storyboard, /<(label|button|textView)\b/);
  assert.match(storyboard, /key="backgroundColor" systemColor="systemBackgroundColor"/);
  for (const height of [LAUNCH.logoHeight, LAUNCH.taglineHeight]) assert.ok(storyboard.includes(`multiplier="${LAUNCH.width}:${height}"`), `${height}`);
  assert.ok(storyboard.includes(`<constraint firstAttribute="width" priority="900" constant="${LAUNCH.width}"`));
});
