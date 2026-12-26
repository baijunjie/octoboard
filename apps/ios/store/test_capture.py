import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import capture
from check import HERE


class CaptureTests(unittest.TestCase):
    def setUp(self):
        self.manifest = json.loads((HERE / "locales" / "zh-CN.json").read_text(encoding="utf-8"))

    def test_writes_only_six_app_scenes_to_the_selected_locale(self):
        with (
            tempfile.TemporaryDirectory() as directory,
            patch.object(capture, "BUILD", Path(directory)),
            patch.object(capture, "check_resources"),
            patch.object(capture.time, "sleep"),
            patch.object(capture, "sim", return_value="test-device") as sim,
            patch.object(capture, "settle") as settle,
        ):
            capture.capture("iphone", "zh-CN", self.manifest, [], 4)
            expected = Path(directory) / "store" / "zh-CN" / "iphone"
            self.assertEqual(
                {call.args[1] for call in settle.call_args_list},
                {expected / f"{scene}.png" for scene in range(1, 7)},
            )
            self.assertEqual(settle.call_count, 6)
            self.assertFalse(any(call.args and call.args[0] == "push" for call in sim.call_args_list))

    def test_tablet_overview_and_terminal_use_distinct_localized_content(self):
        demo = self.manifest["demo"]
        overview = json.loads(capture.fixtures(demo, 1, "ipad")["SIMCTL_CHILD_DEMO_STORE"])
        phone = json.loads(capture.fixtures(demo, 2, "iphone")["SIMCTL_CHILD_DEMO_STORE"])
        tablet = json.loads(capture.fixtures(demo, 2, "ipad")["SIMCTL_CHILD_DEMO_STORE"])
        self.assertEqual(overview["conversation"], demo["overview"])
        self.assertEqual(phone["conversation"], demo["conversation"])
        self.assertIn(demo["tablet"][0], tablet["conversation"])
        self.assertEqual(phone["titles"], demo["titles"])
        self.assertEqual(phone["computers"], demo["computers"])
        self.assertEqual(len(set(phone["computers"])), 2)

    def test_rollout_choices_have_tradeoffs_and_an_editable_comment(self):
        demo = self.manifest["demo"]
        env = capture.fixtures(demo, 4, "iphone")
        question = json.loads(env["SIMCTL_CHILD_DEMO_QUESTION_CONTENT"])
        fields = question["body"][0]["children"]
        options = next(field for field in fields if field["type"] == "radio")["options"]
        self.assertEqual(
            [choice["description"] for choice in options], [demo["question"][3], demo["question"][5]]
        )
        self.assertEqual(sum(choice.get("recommended", False) for choice in options), 1)
        self.assertIn("textarea", {field["type"] for field in fields})

    def test_report_contains_metrics_comparison_and_a_table(self):
        demo = self.manifest["demo"]
        env = capture.fixtures(demo, 5, "iphone")
        report = json.loads(env["SIMCTL_CHILD_DEMO_STORE"])["report"]
        parts = {part["type"]: part for part in report["body"]}
        self.assertIn("stat", {metric["type"] for metric in parts["columns"]["children"]})
        self.assertEqual([series["name"] for series in parts["chart"]["option"]["series"]], demo["legend"])
        self.assertEqual(parts["table"]["rows"], demo["table"][1:])

    def test_simplified_chinese_manifest_has_no_notification_scene(self):
        self.assertEqual(len(self.manifest["headlines"]), 6)
        self.assertNotIn("requiresPushLaunch", self.manifest)
        self.assertNotIn("推送", json.dumps(self.manifest["metadata"], ensure_ascii=False))
