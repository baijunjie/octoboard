import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from PIL import Image, ImageFont

import render


class HeadlineTests(unittest.TestCase):
    def test_missing_glyph_is_reported_before_drawing(self):
        with (
            patch.object(render, "face", return_value=(Path("fixture.ttf"), set("Test"))),
            self.assertRaisesRegex(ValueError, "missing glyphs"),
        ):
            render.layout("en", "Test\n字", False)

    def test_overflow_rejects_title_at_fixed_size(self):
        font = SimpleNamespace(getbbox=lambda line, **_: (0, -80, 40 * len(line), 0))
        with (
            patch.object(render, "face", return_value=(Path("fixture.ttf"), {"A"})),
            patch.object(render, "font", return_value=font),
            self.assertRaisesRegex(ValueError, "headline too long"),
        ):
            render.layout("en", "A" * 60 + "\nA", False)

    def test_arabic_headline_uses_right_to_left_shaping(self):
        headline = "ملفات\nالتغييرات"
        directions = []

        def measure(_line, *, direction, **_):
            directions.append(direction)
            return (0, -80, 480, 0)

        with (
            patch.object(render, "face", return_value=(Path("fixture.ttf"), set(headline))),
            patch.object(render, "font", return_value=SimpleNamespace(getbbox=measure)),
        ):
            render.layout("ar", headline, False)
        self.assertEqual(directions, ["rtl", "rtl"])


class FrameTests(unittest.TestCase):
    def make_source(self, root, index, size, colour):
        source = root / "store" / "zh-CN" / "iphone" / f"{index}.png"
        source.parent.mkdir(parents=True, exist_ok=True)
        Image.new("RGB", size, colour).save(source)

    def test_rejects_capture_with_wrong_resolution(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            self.make_source(root, 1, (1320, 2867), "blue")
            dest = root / "output.png"
            with patch.object(render, "BUILD", root), self.assertRaisesRegex(ValueError, "screen size"):
                render.render("zh-CN", "iphone", 1, "Line\nTwo", dest)
            self.assertFalse(dest.exists())

    def test_composed_frames_match_and_a_shifted_frame_fails(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            size = (1320, 2868)
            title = "Line\nTwo"
            font = ImageFont.load_default(size=86)
            layout = (font, {}, [font.getbbox(line, anchor="ls") for line in title.splitlines()])
            self.make_source(root, 1, size, "white")
            self.make_source(root, 2, size, "black")
            paths = [root / f"{index}.png" for index in (1, 2)]
            with (
                patch.object(render, "BUILD", root),
                patch.object(render, "canvas", return_value=Image.new("RGB", size, "navy")),
                patch.object(render, "layout", return_value=layout),
            ):
                bounds = [
                    render.render("zh-CN", "iphone", index, title, path)
                    for index, path in enumerate(paths, 1)
                ]
            self.assertEqual(bounds[0], bounds[1])
            render.check_frames(paths, bounds[0])

            with Image.open(paths[1]) as image:
                self.assertEqual(image.size, size)
                self.assertEqual(image.mode, "RGB")
                shifted = Image.new("RGB", size, "navy")
                shifted.paste(image, (1, 0))
            shifted.save(paths[1])
            with self.assertRaisesRegex(ValueError, "Device bounds changed"):
                render.check_frames(paths, bounds[0])
