"""Validate both the storefront copy and the scripted scene inputs before capture."""

import json
import re
from pathlib import Path

HERE = Path(__file__).resolve().parent
LOCALES = json.loads((HERE / "locales.json").read_text())
LIMITS = {"name": 30, "subtitle": 30, "promotionalText": 170, "description": 4000, "whatsNew": 4000}


def validate(lang, data):
    count = 6
    copy = data["metadata"]
    for name, limit in LIMITS.items():
        value = copy[name]
        if not value.strip() or len(value) > limit or name == "name" and len(value) < 2:
            raise ValueError(f"{lang} {name}: {len(value)} characters (limit {limit})")
    keywords = copy["keywords"]
    if len(keywords.encode()) > 100 or any(len(k.strip()) < 3 for k in keywords.split(",")):
        raise ValueError(f"{lang}: check keyword lengths and UTF-8 byte count")
    if re.search(
        r"octoboard|claude|codex|openai|copilot|github|grok|qwen|opencode|antigravity|apple|iphone|ipad",
        keywords,
        re.IGNORECASE,
    ):
        raise ValueError(f"{lang}: remove brands from keywords")
    if len(data["headlines"]) != count or any(
        len(h.splitlines()) != 2 or not all(line.strip() for line in h.splitlines())
        for h in data["headlines"]
    ):
        raise ValueError(f"{lang}: expected {count} two-line headlines")
    demo = data["demo"]
    expected = {"s-coord", "s-sidebar", "s-sync", "s-lead", "s-release", "s-site", "s-docs"}
    if set(demo.get("titles", {})) != expected or not all(t.strip() for t in demo["titles"].values()):
        raise ValueError(f"{lang}: invalid session titles")
    for key, size in {
        "question": 7,
        "question2": 3,
        "report": 6,
        "legend": 2,
        "tasks": 2,
        "computers": 2,
        "summary": 2,
    }.items():
        values = demo.get(key, [])
        if len(values) != size or not all(isinstance(x, str) and x.strip() for x in values):
            raise ValueError(f"{lang}: incomplete {key}")
    for key in ("overview", "conversation", "tablet"):
        lines = demo.get(key)
        if (
            not isinstance(lines, list)
            or not all(isinstance(line, str) for line in lines)
            or not any(line.strip() for line in lines)
        ):
            raise ValueError(f"{lang}: invalid terminal text in {key}")
    table = demo.get("table", [])
    if len(table) < 2 or not all(
        isinstance(row, list) and len(row) == 3 and all(isinstance(v, str) and v.strip() for v in row)
        for row in table
    ):
        raise ValueError(f"{lang}: incomplete report table")


def manifests():
    files = {p.stem: p for p in (HERE / "locales").glob("*.json")}
    if set(files) != set(LOCALES):
        raise ValueError(f"Missing or extra manifest: {set(files) ^ set(LOCALES)}")
    result = {}
    for lang in LOCALES:
        data = json.loads(files[lang].read_text(encoding="utf-8"))
        validate(lang, data)
        result[lang] = data
    return result


if __name__ == "__main__":
    for lang, data in manifests().items():
        print(lang, *LOCALES[lang], len(data["metadata"]["keywords"].encode()), "keyword bytes")
