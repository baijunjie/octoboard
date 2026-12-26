import json
import unittest

from check import HERE, validate


class ManifestTests(unittest.TestCase):
    def setUp(self):
        self.manifest = json.loads((HERE / "locales" / "zh-CN.json").read_text(encoding="utf-8"))

    def test_metadata_accepts_each_character_limit(self):
        self.manifest["metadata"].update(
            name="版" * 30,
            subtitle="測" * 30,
            promotionalText="測" * 170,
            description="測" * 4000,
            whatsNew="測" * 4000,
        )
        validate("zh-CN", self.manifest)

    def test_metadata_rejects_overlong_and_empty_values(self):
        for name, value in {
            "name": "a",
            "subtitle": "a" * 31,
            "promotionalText": "a" * 171,
            "description": "a" * 4001,
            "whatsNew": " ",
        }.items():
            with self.subTest(name=name):
                original = self.manifest["metadata"][name]
                self.manifest["metadata"][name] = value
                with self.assertRaisesRegex(ValueError, f"zh-CN {name}:"):
                    validate("zh-CN", self.manifest)
                self.manifest["metadata"][name] = original

    def test_keyword_limit_counts_utf8_bytes(self):
        self.manifest["metadata"]["keywords"] = "測" * 33 + "a"
        validate("zh-CN", self.manifest)
        self.manifest["metadata"]["keywords"] += "b"
        with self.assertRaisesRegex(ValueError, "UTF-8 byte count"):
            validate("zh-CN", self.manifest)

    def test_requires_keywords_of_at_least_three_characters(self):
        self.manifest["metadata"]["keywords"] = "remote, io"
        with self.assertRaisesRegex(ValueError, "keyword lengths"):
            validate("zh-CN", self.manifest)

    def test_rejects_brands_in_keywords_regardless_of_case(self):
        self.manifest["metadata"]["keywords"] = "remote,GitHub"
        with self.assertRaisesRegex(ValueError, "brands"):
            validate("zh-CN", self.manifest)

    def test_rejects_a_seventh_scene(self):
        self.manifest["headlines"].append("Extra\nScene")
        with self.assertRaisesRegex(ValueError, "headlines"):
            validate("zh-CN", self.manifest)

    def test_rejects_a_heading_with_an_empty_line(self):
        self.manifest["headlines"][0] = "One line\n "
        with self.assertRaisesRegex(ValueError, "headlines"):
            validate("zh-CN", self.manifest)

    def test_missing_terminal_fixture_fails_before_capture(self):
        del self.manifest["demo"]["conversation"]
        with self.assertRaisesRegex(ValueError, "conversation|demo"):
            validate("zh-CN", self.manifest)
