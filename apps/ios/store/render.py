"""Compose opaque store assets from original simulator captures."""

import argparse
import json
from functools import lru_cache
from hashlib import sha256
from pathlib import Path
from urllib.request import urlopen

from fontTools.ttLib import TTFont
from PIL import Image, ImageDraw, ImageFont, features

from check import HERE, LOCALES, manifests

BUILD = HERE.parent / "build"
SIZES = {"iphone": (1320, 2868), "ipad": (2064, 2752)}
REV = "23e54b51ddffbc7713c583748e3bd86f62b1fa4a"
DIGESTS = json.loads((HERE / "fonts.json").read_text())
FACES = dict.fromkeys(["de", "en", "es", "fr", "id", "it", "pt", "ru", "tr", "vi"], "Geist")
FACES.update(
    {
        k: "NotoSans" + v
        for k, v in {
            "ar": "Arabic",
            "hi": "Devanagari",
            "ja": "JP",
            "ko": "KR",
            "th": "Thai",
            "zh-CN": "SC",
            "zh-TW": "TC",
        }.items()
    }
)


@lru_cache(None)
def face(lang):
    name = FACES[lang]
    path = BUILD / "store-fonts" / (name + ".ttf")
    if not path.exists():
        axes = "wdth%2Cwght" if lang in ("ar", "hi", "th") else "wght"
        url = (
            f"https://raw.githubusercontent.com/google/fonts/{REV}/ofl/{name.lower()}/{name}%5B{axes}%5D.ttf"
        )
        path.parent.mkdir(parents=True, exist_ok=True)
        with urlopen(url, timeout=90) as stream:
            data = stream.read()
        if sha256(data).hexdigest() != DIGESTS[name]:
            raise ValueError(f"Unexpected font at {url}")
        path.write_bytes(data)
    if sha256(path.read_bytes()).hexdigest() != DIGESTS[name]:
        raise ValueError(f"Wrong font: {path}")
    with TTFont(path) as font:
        return path, set(map(chr, font.getBestCmap()))


@lru_cache(32)
def font(lang, size):
    result = ImageFont.truetype(face(lang)[0], size, layout_engine=ImageFont.Layout.RAQM)
    axes = result.get_variation_axes()
    result.set_variation_by_axes([750 if axis["name"] == b"Weight" else axis["default"] for axis in axes])
    return result


def layout(lang, headline, tablet):
    missing = set(headline) - face(lang)[1] - {"\n"}
    if missing:
        raise ValueError(f"{lang}: missing glyphs {missing}")
    opts = {"language": lang, "direction": "rtl" if lang == "ar" else "ltr"}
    # Every slide uses the same size and baselines. Shorten the copy if a line does not fit.
    f = font(lang, 102 if tablet else 86)
    boxes = [f.getbbox(line, anchor="ls", **opts) for line in headline.splitlines()]
    if (
        len(boxes) != 2
        or any(r - l > (1840 if tablet else 1190) for l, t, r, b in boxes)
        or boxes[0][3] + 6 > 131 + boxes[1][1]
        or 229 + boxes[0][1] < 108
        or 360 + boxes[1][3] > 405
    ):
        raise ValueError(f"{lang}: headline too long: {headline}")
    return f, opts, boxes


@lru_cache(None)
def canvas(family):
    w, h = SIZES[family]
    glow = Image.radial_gradient("L").resize((w * 2, h * 2)).crop((w // 2, h // 3, w + w // 2, h + h // 3))
    base = Image.composite(Image.new("RGB", (w, h), "#10131e"), Image.new("RGB", (w, h), "#204152"), glow)
    draw = ImageDraw.Draw(base)
    logo = Image.open(HERE.parents[2] / "assets/branding/logo.png").convert("RGBA")
    logo = logo.crop(logo.getbbox()).resize((80, 80), Image.Resampling.LANCZOS)
    f = font("en", 48)
    x = round((w - 98 - f.getlength("Octoboard")) / 2)
    base.paste(logo, (x, 28), logo)
    draw.text((x + 98, 67), "Octoboard", font=f, fill="white", anchor="lm")
    return base


def render(lang, family, index, headline, dest):
    source = BUILD / "store" / lang / family / f"{index}.png"
    screen = Image.open(source).convert("RGB")
    if screen.size != SIZES[family]:
        raise ValueError(f"Unexpected screen size: {source}")
    base = canvas(family).copy()
    w, h = base.size
    tablet = family == "ipad"
    draw = ImageDraw.Draw(base)
    f, opts, boxes = layout(lang, headline, tablet)
    for n, (line, (l, t, r, b)) in enumerate(zip(headline.splitlines(), boxes)):
        draw.text(
            ((w - l - r) // 2, 229 + 131 * n), line, font=f, fill=("white", "#81e6d2")[n], anchor="ls", **opts
        )
    y = 451
    height = h - y - 79
    width = round(height * w / h)
    x = (w - width) // 2
    radius = 42 if tablet else round(width * 0.132)
    bezel = 32 if tablet else 15
    border = bezel + 5
    bounds = (x - border, y - border, x + width + border - 1, y + height + border - 1)
    for pad, color in [(border, "#aab5bd"), (bezel + 2, "#4a5661"), (bezel, "#08090c")]:
        draw.rounded_rectangle(
            (x - pad, y - pad, x + width + pad - 1, y + height + pad - 1), radius + pad, fill=color
        )
    mask = Image.new("L", (width, height))
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, width - 1, height - 1), radius, fill=255)
    base.paste(screen.resize(mask.size, Image.Resampling.LANCZOS), (x, y), mask)
    dest.parent.mkdir(exist_ok=True, parents=True)
    base.save(dest, compress_level=3)
    return bounds


def check_frames(paths, bounds):
    # Inspect the finished pixels as well as the intended rectangle.
    from PIL import ImageChops

    for path in paths:
        with Image.open(path) as pic:
            mask = ImageChops.difference(pic, Image.new("RGB", pic.size, "#aab5bd"))
            r, g, b = mask.split()
            edge = ImageChops.lighter(r, ImageChops.lighter(g, b)).point(lambda x: 255 if x == 0 else 0)
            edge.paste(0, (0, 0, pic.width, 400))
            if edge.getbbox() != (*bounds[:2], bounds[2] + 1, bounds[3] + 1):
                raise ValueError(f"Device bounds changed in {path}")


def overview(output):
    """Show all 204 finished screenshots with one labeled row per language."""
    height = 360
    gap = 8
    widths = {family: round(height * w / h) for family, (w, h) in SIZES.items()}
    label_width = 160
    group = 32
    width = label_width + 6 * sum(w + gap for w in widths.values()) + group
    sheet = Image.new("RGB", (width, 96 + len(LOCALES) * (height + 24)), "#10131e")
    draw = ImageDraw.Draw(sheet)
    label = font("en", 36)
    x = label_width
    for family, name in [("iphone", "iPhone"), ("ipad", "iPad")]:
        draw.text((x, 28), name, font=label, fill="#81e6d2")
        x += 6 * (widths[family] + gap) + group
    for row, lang in enumerate(LOCALES):
        y = 96 + row * (height + 24)
        draw.text((16, y + height // 2), lang, font=label, anchor="lm", fill="white")
        x = label_width
        for family, w in widths.items():
            for index in range(1, 7):
                path = output / lang / family / f"{index}.png"
                with Image.open(path) as pic:
                    if pic.mode != "RGB" or pic.size != SIZES[family]:
                        raise ValueError(f"Invalid image: {path}")
                    sheet.paste(pic.resize((w, height), Image.Resampling.LANCZOS), (x, y))
                x += w + gap
            x += group
    sheet.save(output / "all.png")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("output", type=Path)
    parser.add_argument("--check", action="store_true")
    parser.add_argument("--overview", action="store_true", help="Only rebuild all.png from the final images")
    parser.add_argument("--family", choices=SIZES)
    parser.add_argument("--languages", nargs="+", choices=LOCALES, default=list(LOCALES))
    args = parser.parse_args()
    if not features.check("raqm"):
        raise SystemExit("libraqm is required")
    entries = manifests()
    if args.overview:
        overview(args.output)
        return
    for lang in args.languages:
        data = entries[lang]
        if len(data["headlines"]) != 6:
            raise ValueError(f"{lang}: expected six scenes")
        folder = args.output / lang
        for family in [args.family] if args.family else SIZES:
            for headline in data["headlines"]:
                layout(lang, headline, family == "ipad")
            if args.check:
                continue
            paths = [folder / family / f"{n}.png" for n in range(1, 7)]
            frames = {
                render(lang, family, n, title, path)
                for n, (path, title) in enumerate(zip(paths, data["headlines"]), 1)
            }
            if len(frames) != 1:
                raise ValueError(frames)
            bounds = frames.pop()
            check_frames(paths, bounds)
            print(lang, family, bounds, flush=True)
            (folder / "metadata.json").write_text(
                json.dumps(data["metadata"], ensure_ascii=False, indent=2) + "\n"
            )
            height = 880
            width = round(height * SIZES[family][0] / SIZES[family][1])
            board = Image.new("RGB", ((width + 10) * 6 + 10, height + 20), "#10131e")
            for i, path in enumerate(paths):
                with Image.open(path) as pic:
                    board.paste(
                        pic.resize((width, height), Image.Resampling.LANCZOS), (10 + i * (width + 10), 10)
                    )
            board.save(args.output / f"{lang}-{family}.png")
    if not args.check and not args.family and set(args.languages) == set(LOCALES):
        overview(args.output)


if __name__ == "__main__":
    main()
