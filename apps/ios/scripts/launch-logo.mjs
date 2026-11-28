// Builds what the launch screen shows (`Generated/Resources/Brand.xcassets`): the official mascot above the official
// wordmark, both cut unchanged and at their common scale from the brand lockup (`assets/branding/logo-brand-h.png`), and
// below them the website's slogan in each language of `Launch/taglines.json`, whose outlines `launch-taglines.mjs`
// draws. It decodes, cuts and scales the PNG itself, as the workspace has no image library.
import { crc32, deflateSync, inflateSync } from "node:zlib";

/** The lockup's parts, as the bounds of what is visible of each. They are checked, so that a redrawn lockup fails
 * instead of being cut through. */
export const LOCKUP = {
  width: 3650,
  height: 1382,
  mascot: { x: 98, y: 217, width: 1187, height: 996 },
  wordmark: { x: 1472, y: 505, width: 2042, height: 343 },
};

/** The launch screen's group in points, at its largest (`Launch/LaunchScreen.storyboard`): the mascot and wordmark, and
 * right below them the tagline's band. */
export const LAUNCH = { width: 380, logoHeight: 270, taglineHeight: 60, scales: [2, 3] };

/** The group's width in the lockup's pixels, the unit it is laid out in: the wordmark fills it but for 5 pixels a side. */
export const GROUP_WIDTH = 2052;
/** The height of the tagline's band in that unit. */
export const BAND_HEIGHT = (GROUP_WIDTH * LAUNCH.taglineHeight) / LAUNCH.width;

/** The tagline's colour: on black the lockup's own tagline grey, which white would swallow; on white the grey of the
 * wordmark's shadows. */
export const INK = { light: "#484E54", dark: "#BCC1C9" };

const SIGNATURE = Buffer.from("\x89PNG\r\n\x1a\n", "latin1");
// Fainter pixels are leftovers of the artwork's cut-out, which no eye sees.
const VISIBLE = 16;

/** The pixels of an 8-bit RGBA PNG without interlacing, the only kind the brand artwork uses. */
export function decodePng(file) {
  if (!file.subarray(0, 8).equals(SIGNATURE)) throw new Error("Not a PNG file");
  let header;
  const data = [];
  for (let offset = 8; offset < file.length;) {
    const length = file.readUInt32BE(offset);
    const type = file.toString("latin1", offset + 4, offset + 8);
    const body = file.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") header = body;
    if (type === "IDAT") data.push(body);
    offset += length + 12;
  }
  if (!header || header[8] !== 8 || header[9] !== 6 || header[12] !== 0) throw new Error("Expected an 8-bit RGBA PNG without interlacing");
  const width = header.readUInt32BE(0);
  const height = header.readUInt32BE(4);
  const stride = width * 4;
  const raw = inflateSync(Buffer.concat(data));
  const pixels = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    if (filter > 4) throw new Error(`Unknown PNG filter ${filter}`);
    const from = y * (stride + 1) + 1;
    const row = y * stride;
    for (let i = 0; i < stride; i++) {
      const left = i >= 4 ? pixels[row + i - 4] : 0;
      const up = y > 0 ? pixels[row + i - stride] : 0;
      const corner = i >= 4 && y > 0 ? pixels[row + i - stride - 4] : 0;
      let predicted = 0;
      if (filter === 1) predicted = left;
      else if (filter === 2) predicted = up;
      else if (filter === 3) predicted = (left + up) >> 1;
      else if (filter === 4) {
        const byLeft = Math.abs(up - corner);
        const byUp = Math.abs(left - corner);
        const byCorner = Math.abs(left + up - 2 * corner);
        predicted = byLeft <= byUp && byLeft <= byCorner ? left : byUp <= byCorner ? up : corner;
      }
      pixels[row + i] = raw[from + i] + predicted;
    }
  }
  return { width, height, pixels };
}

/** `image` as an sRGB PNG file. */
export function encodePng({ width, height, pixels }) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const framed = Buffer.alloc(body.length + 8);
    framed.writeUInt32BE(data.length, 0);
    body.copy(framed, 4);
    framed.writeUInt32BE(crc32(body), body.length + 4);
    return framed;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 6, 0, 0, 0], 8);
  const rows = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) pixels.copy(rows, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  return Buffer.concat([SIGNATURE, chunk("IHDR", header), chunk("sRGB", Buffer.from([0])), chunk("IDAT", deflateSync(rows, { level: 9 })), chunk("IEND", Buffer.alloc(0))]);
}

/** The bounds of what is visible of `image` within the rectangle, or null where nothing is. */
export function visibleBounds(image, { x, y, width, height }) {
  let [left, top, right, bottom] = [Infinity, Infinity, -1, -1];
  for (let row = Math.max(0, y); row < Math.min(image.height, y + height); row++) {
    for (let column = Math.max(0, x); column < Math.min(image.width, x + width); column++) {
      if (image.pixels[(row * image.width + column) * 4 + 3] <= VISIBLE) continue;
      left = Math.min(left, column);
      right = Math.max(right, column);
      top = Math.min(top, row);
      bottom = Math.max(bottom, row);
    }
  }
  return right < 0 ? null : { x: left, y: top, width: right - left + 1, height: bottom - top + 1 };
}

/** `image` scaled down to `width` by `height`: each pixel the mean of the area it covers, its colours weighted by their
 * opacity so that transparent surroundings do not darken an edge. */
export function scaleDown(image, width, height) {
  const pixels = Buffer.alloc(width * height * 4);
  const spans = (count, size) => Array.from({ length: count }, (_, index) => {
    const from = (index * size) / count;
    const to = ((index + 1) * size) / count;
    const span = [];
    for (let at = Math.floor(from); at < to; at++) span.push([at, Math.min(at + 1, to) - Math.max(at, from)]);
    return span;
  });
  const columns = spans(width, image.width);
  const rows = spans(height, image.height);
  const area = (image.width / width) * (image.height / height);
  rows.forEach((rowSpan, y) => columns.forEach((columnSpan, x) => {
    let [red, green, blue, alpha] = [0, 0, 0, 0];
    for (const [sourceY, rowWeight] of rowSpan) {
      for (const [sourceX, columnWeight] of columnSpan) {
        const at = (sourceY * image.width + sourceX) * 4;
        const weight = image.pixels[at + 3] * rowWeight * columnWeight;
        red += image.pixels[at] * weight;
        green += image.pixels[at + 1] * weight;
        blue += image.pixels[at + 2] * weight;
        alpha += weight;
      }
    }
    if (alpha > 0) pixels.set([red / alpha, green / alpha, blue / alpha, alpha / area].map(Math.round), (y * width + x) * 4);
  }));
  return { width, height, pixels };
}

/** The mascot at the top and the wordmark at the bottom of an image `height` high, each centred across `GROUP_WIDTH`. */
export function stack(image, lockup = LOCKUP, width = GROUP_WIDTH, height = (GROUP_WIDTH * LAUNCH.logoHeight) / LAUNCH.width) {
  if (image.width !== lockup.width || image.height !== lockup.height) {
    throw new Error(`The brand lockup is ${image.width}×${image.height}, not ${lockup.width}×${lockup.height}: measure it again for LOCKUP in launch-logo.mjs`);
  }
  const pixels = Buffer.alloc(width * height * 4);
  for (const [part, y] of [[lockup.mascot, 0], [lockup.wordmark, height - lockup.wordmark.height]]) {
    // A pixel more on every side shows whether the part goes on beyond its bounds.
    const around = { x: part.x - 1, y: part.y - 1, width: part.width + 2, height: part.height + 2 };
    if (JSON.stringify(visibleBounds(image, around)) !== JSON.stringify(part)) {
      throw new Error("The brand lockup's artwork has moved: measure it again for LOCKUP in launch-logo.mjs");
    }
    const x = Math.floor((width - part.width) / 2);
    for (let row = 0; row < part.height; row++) {
      const from = ((part.y + row) * image.width + part.x) * 4;
      image.pixels.copy(pixels, ((y + row) * width + x) * 4, from, from + part.width * 4);
    }
  }
  return { width, height, pixels };
}

const info = { author: "xcode", version: 1 };

/** The files of the image set of the mascot and wordmark, by name, from the lockup's PNG file. */
export function launchLogoFiles(file) {
  const image = stack(decodePng(file));
  const name = (scale) => `LaunchLogo@${scale}x.png`;
  return {
    ...Object.fromEntries(LAUNCH.scales.map((scale) => [name(scale), encodePng(scaleDown(image, LAUNCH.width * scale, LAUNCH.logoHeight * scale))])),
    "Contents.json": { images: LAUNCH.scales.map((scale) => ({ filename: name(scale), idiom: "universal", scale: `${scale}x` })), info },
  };
}

/** The files of a tagline's image set, by name: its outline `d`, in the band's own coordinates, in either colour. */
export function taglineFiles({ d }) {
  const svg = (fill) => `<svg xmlns="http://www.w3.org/2000/svg" width="${LAUNCH.width}" height="${LAUNCH.taglineHeight}" viewBox="0 0 ${GROUP_WIDTH} ${BAND_HEIGHT}"><path fill="${fill}" d="${d}"/></svg>\n`;
  return {
    "light.svg": svg(INK.light),
    "dark.svg": svg(INK.dark),
    "Contents.json": {
      images: [
        { filename: "light.svg", idiom: "universal" },
        { appearances: [{ appearance: "luminosity", value: "dark" }], filename: "dark.svg", idiom: "universal" },
      ],
      info,
      properties: { "preserves-vector-representation": true },
    },
  };
}

/** The name of `language`'s launch storyboard, which `UILaunchStoryboardName` in `App/InfoPlist.xcstrings` selects. */
export const launchStoryboardName = (language) => (language === "en" ? "LaunchScreen" : `LaunchScreen-${language}`);

/** The launch storyboard of `language`: the English one with that language's tagline. */
export function launchStoryboard(storyboard, language) {
  const english = "LaunchTagline/en";
  if (storyboard.split(`"${english}"`).length !== 3) throw new Error(`The launch storyboard does not show ${english} as expected`);
  return storyboard.replaceAll(`"${english}"`, `"LaunchTagline/${language}"`);
}
