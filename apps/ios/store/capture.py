"""Launch only freshly created simulator devices, one at a time."""

import argparse
import json
import os
import shutil
import subprocess
import time
from datetime import datetime

from PIL import Image, ImageChops, ImageStat

from check import HERE, manifests

BUILD = HERE.parent / "build"
APP = BUILD / "DerivedData/Build/Products/Debug-iphonesimulator/Octoboard.app"
DEVICES = {"iphone": "iPhone-17-Pro-Max", "ipad": "iPad-Pro-13-inch-M5-12GB"}
DETAIL = "-demoSession s-sidebar -demoDetail YES"
SCENES = {
    1: "-demoSession s-coord",
    2: DETAIL,
    3: DETAIL + " -demoPanel files -demoFilesMode git -demoSidebarBranch feat/offline",
    4: DETAIL + " -demoQuestions YES",
    5: "-demoSession s-coord -demoDetail YES -demoPanel report",
    6: "-demoSavedLaptop YES -demoStoreDevices YES -demoSession s-coord",
}


def sim(*args, env=None):
    return subprocess.check_output(["xcrun", "simctl", *args], text=True, env=env).strip()


def fixtures(data, index=3, family="iphone"):
    title, success, text, passed, duration, coverage = data["report"]
    stats = [
        {
            "type": "stat",
            "label": passed,
            "value": 128,
            "change": "+12",
            "trend": "up",
            "sentiment": "positive",
        },
        {
            "type": "stat",
            "label": duration,
            "value": "320 ms",
            "change": "-42%",
            "trend": "down",
            "sentiment": "positive",
        },
    ]
    chart = {
        "title": {"text": coverage},
        "xAxis": {"type": "category", "data": [f"#{n}" for n in range(1, 7)]},
        "yAxis": {"type": "value"},
        "series": [
            {"type": "bar", "name": data["legend"][0], "data": [610, 560, 600, 520, 480, 530]},
            {"type": "bar", "name": data["legend"][1], "data": [390, 350, 320, 300, 290, 270]},
        ],
    }
    columns, *rows = data["table"]
    report = {
        "title": title,
        "body": [
            {"type": "columns", "children": stats},
            {
                "type": "chart",
                "summary": coverage,
                "height": 260 if family == "iphone" else 340,
                "option": chart,
            },
            {"type": "table", "columns": [{"label": x} for x in columns], "rows": rows},
            {"type": "callout", "tone": "success", "title": success, "text": text},
        ],
    }
    if family == "ipad":
        label, body = data["summary"]
        report["body"].append({"type": "callout", "tone": "info", "title": label, "text": body})
    conversation = data["overview" if index == 1 else "conversation"].copy()
    if family == "ipad" and index == 2:
        conversation[21:21] = data["tablet"]
    heading, question, staged, why, all_users, risk, note = data["question"]
    scope, crash, sync = data["question2"]
    fields = [
        {
            "type": "radio",
            "name": "rollout",
            "label": question,
            "required": True,
            "options": [
                {"value": "staged", "label": staged, "description": why, "recommended": True},
                {"value": "all", "label": all_users, "description": risk},
            ],
        },
        {
            "type": "checkboxes",
            "name": "pause",
            "label": scope,
            "options": [
                {"value": "crashes", "label": crash, "recommended": True},
                {"value": "sync", "label": sync, "recommended": True},
            ],
        },
        {"type": "textarea", "name": "notes", "label": note},
    ]
    questions = {"body": [{"type": "section", "heading": heading, "children": fields}, {"type": "submit"}]}
    return dict(
        os.environ,
        SIMCTL_CHILD_DEMO_STORE=json.dumps(
            {
                "titles": data["titles"],
                "report": report,
                "conversation": conversation,
                "computers": data["computers"],
                "tasks": data["tasks"][:1] if family == "iphone" else data["tasks"],
            }
        ),
        SIMCTL_CHILD_DEMO_QUESTION_CONTENT=json.dumps(questions),
    )


job_limit = 4


def check_resources():
    global job_limit
    while True:
        pressure = subprocess.check_output(["sysctl", "-n", "kern.memorystatus_vm_pressure_level"]).strip()
        if pressure == b"4":
            job_limit = 2
        elif shutil.disk_usage(BUILD).free >= 10 * 1024**3:
            return
        print("Waiting for disk or memory pressure to clear", flush=True)
        time.sleep(15)


def settle(device, path, index, family, lang):
    # Launch and navigation timing varies significantly under load. Check the content pane
    # separately on iPad, where the sidebar can already be visible beside a spinner.
    previous = None
    deadline = time.monotonic() + 150
    time.sleep(1.5)
    pending = path.with_suffix(".pending.png")
    while time.monotonic() < deadline:
        sim("io", device, "screenshot", pending)
        with Image.open(pending) as source:
            frame = source.convert("RGB").resize((270, 450))
        pane = frame
        tablet = family == "ipad"
        if tablet and index != 6:
            pane = frame.crop((0, 0, 165, 450) if lang == "ar" else (105, 0, 270, 450))
        top = pane.crop((0, 35, pane.width, 118)).convert("L")
        middle = pane.crop((0, 140, pane.width, 295)).convert("L")
        filled = ImageStat.Stat(top).stddev[0] > 6
        if index == 6:
            # The disconnected list may already look stable. Require both green device icons.
            icons = frame.crop((0, 25, frame.width, 125))
            green = ImageChops.subtract(icons.getchannel("G"), icons.getchannel("B"))
            filled = filled and sum(green.histogram()[6:]) >= (90 if tablet else 65)
        elif index == 5:
            blue = ImageChops.subtract(pane.getchannel("B"), pane.getchannel("R"))
            filled = filled and sum(blue.histogram()[91:]) > (900 if tablet else 1800)
        elif index in (2, 3):
            filled = filled and ImageStat.Stat(middle).stddev[0] > 10 and ImageStat.Stat(middle).mean[0] < 90
        if index in (2, 3):
            filled = filled and ImageStat.Stat(top).mean[0] < 90
        else:
            filled = filled and ImageStat.Stat(top).mean[0] > 160
        if filled and previous is not None:
            delta = ImageStat.Stat(ImageChops.difference(previous, frame))
            if max(delta.mean) < 0.75:
                pending.replace(path)
                return
        previous = frame
        time.sleep(0.6)
    raise TimeoutError(f"Scene did not settle: {path}")


def capture(family, lang, data, selected, jobs):
    check_resources()
    device = sim(
        "create", "Octoboard Store " + family, "com.apple.CoreSimulator.SimDeviceType." + DEVICES[family]
    )
    print(device, flush=True)
    try:
        sim("bootstatus", device, "-b")
        if family == "ipad":
            check_resources()
            subprocess.run(
                [
                    "pnpm",
                    "--filter",
                    "@octoboard/ios",
                    "test:ui",
                    "-jobs",
                    str(min(jobs, job_limit)),
                    "-parallel-testing-enabled",
                    "NO",
                    "-skipPackageUpdates",
                    "ONLY_ACTIVE_ARCH=YES",
                    "ARCHS=arm64",
                    "-only-testing:OctoboardUITests/StoreScreenshotsUITests/testFullScreen",
                ],
                env=dict(os.environ, OCTOBOARD_IOS_SIMULATOR=device, TEST_RUNNER_OCTOBOARD_STORE_IPAD="1"),
                cwd=HERE.parents[2],
                check=True,
            )
        tag = {"zh-CN": "zh-Hans", "zh-TW": "zh-Hant", "pt": "pt-BR"}.get(lang, lang)
        sim("spawn", device, "defaults", "write", "NSGlobalDomain", "AppleLanguages", "-array", tag, "en")
        sim(
            "spawn",
            device,
            "defaults",
            "write",
            "NSGlobalDomain",
            "AppleLocale",
            {"zh-CN": "zh_CN", "zh-TW": "zh_TW", "ar": "ar_SA", "hi": "hi_IN", "pt": "pt_BR"}.get(lang, lang),
        )
        sim("shutdown", device)
        sim("bootstatus", device, "-b")
        sim("install", device, APP)
        if family == "iphone":
            sim("ui", device, "content_size", "medium")
        elif lang == "ru":
            sim("ui", device, "content_size", "extra-small")
        sim(
            "status_bar",
            device,
            "override",
            "--time",
            datetime.now()
            .astimezone()
            .replace(hour=9, minute=41, second=0, microsecond=0)
            .isoformat(timespec="milliseconds"),
            "--operatorName",
            "",
            "--batteryLevel",
            "100",
            "--batteryState",
            "discharging",
            "--wifiBars",
            "3",
            "--cellularMode",
            "notSupported",
            "--dataNetwork",
            "wifi",
        )
        # Let first-boot system banners expire before the first app launch.
        time.sleep(12)
        raw = BUILD / "store" / lang / family
        raw.mkdir(parents=True, exist_ok=True)
        for index, scene in SCENES.items():
            if selected and index not in selected:
                continue
            check_resources()
            if index == 3 and family == "iphone":
                scene += " -demoCompactChanges YES"
            print(lang, family, index, flush=True)
            sim("ui", device, "appearance", "dark" if index in (2, 3) else "light")
            sim(
                "launch",
                "--terminate-running-process",
                device,
                "dev.octoboard.ios",
                "-AppleLanguages",
                f"({tag})",
                "-AppleLocale",
                tag,
                "-demoLanguage",
                lang,
                "-demo",
                "YES",
                "-demoStill",
                "YES",
                "-steadyCursor",
                "YES",
                "-demoDevice",
                "0",
                "-demoSessionProjectName",
                "AtlasKit",
                *scene.split(),
                env=fixtures(data["demo"], index, family),
            )
            settle(device, raw / f"{index}.png", index, family, lang)
    finally:
        try:
            sim("shutdown", device)
        finally:
            sim("delete", device)


if __name__ == "__main__":
    entries = manifests()
    parser = argparse.ArgumentParser()
    parser.add_argument("--family", choices=DEVICES)
    parser.add_argument("--languages", nargs="+", choices=entries, default=list(entries))
    parser.add_argument("--scenes", type=int, nargs="+", choices=range(1, 7))
    parser.add_argument("--jobs", type=int, choices=[2, 4], default=4)
    args = parser.parse_args()
    for family in [args.family] if args.family else DEVICES:
        for lang in args.languages:
            capture(family, lang, entries[lang], args.scenes, args.jobs)
