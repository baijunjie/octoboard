import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { relative } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { swiftFiles } from "./swift-format.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const features = "Packages/OctoboardKit/Sources/OctoboardFeatures/";

// Stop at the matching ')' so a single-line field cannot borrow another call's axis.
function rawInputs(source) {
  const code = source.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"/g, " ");
  const result = [];
  for (const match of code.matchAll(/\b(TextEditor|TextField)\s*(?:\.init\s*)?\(/g)) {
    const start = match.index + match[0].length;
    let depth = 1;
    let end = start;
    while (depth && end < code.length) {
      if (code[end] === "(") depth++;
      if (code[end] === ")") depth--;
      end++;
    }
    if (match[1] === "TextEditor" || /\baxis\s*:\s*(?:Axis\s*)?\.\s*vertical\b/.test(code.slice(start, end))) {
      result.push(match[1]);
    }
  }
  return result;
}

test("recognizes wrapped initializers and nested prompts without crossing calls", () => {
  assert.deepEqual(rawInputs(`
    TextField("Title", text: $title)
    unrelated(axis: .vertical)
    // TextEditor(text: $example)
    SwiftUI.TextField(
      text: $draft, prompt: Text(verbatim: l.shared("title")),
      axis: .vertical
    ) { Text("Name") }
    TextEditor(
      text: $notes
    )`), ["TextField", "TextEditor"]);
});

test("only shared multiline controls create native editors", () => {
  const owners = {};
  for (const file of swiftFiles(root, ["App", "Packages/OctoboardKit/Sources"])) {
    const path = relative(root, file);
    const source = readFileSync(file, "utf8");
    const inputs = rawInputs(source);
    if (inputs.length) owners[path] = inputs.sort();
    if (path === features + "Composer/ComposerEditor.swift") {
      assert.match(source, /class ComposerUITextView:\s*FadingTextView\b/);
      assert.match(source, /#else\s+TextField\(placeholder, text: \$draft, axis: \.vertical\)/);
    }
  }
  assert.deepEqual(owners, {
    [features + "MultilineInput.swift"]: ["TextEditor", "TextField"],
    [features + "Composer/ComposerEditor.swift"]: ["TextField"],
  });
});
