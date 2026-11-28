import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { relative } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { swiftFiles } from "./swift-format.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const features = "Packages/OctoboardKit/Sources/OctoboardFeatures/";

function filesWith(pattern) {
  return swiftFiles(root, ["App", "Packages/OctoboardKit/Sources"])
    .filter((file) => pattern.test(readFileSync(file, "utf8")))
    .map((file) => relative(root, file))
    .sort();
}

// A switch style set on one switch replaces the app's, and with it the fill that keeps the white knob visible.
test("switches take their style from the app's appearance", () => {
  // In code: a comment may name the style.
  assert.deepEqual(filesWith(/^(?:(?!\/\/).)*(?:toggleStyle\(\s*\.switch\b|SwitchToggleStyle|UISwitch)/m), [
    features + "Settings/LocalAppearanceSettings.swift",
  ]);
});

// `source` with its comments and string literals blanked, line for line, so that brackets can be matched.
function code(source) {
  return source.replace(/"""[\s\S]*?"""|"(?:\\.|[^"\\\n])*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (skipped) =>
    skipped.replace(/[^\n]/g, " "),
  );
}

// Where the bracket opening at `from` has been closed; `from` itself where `open` is not there.
function past(text, from, open, close) {
  if (text[from] !== open) return from;
  let depth = 0;
  for (let at = from; at < text.length; at++) {
    if (text[at] === open) depth++;
    else if (text[at] === close && --depth === 0) return at + 1;
  }
  return text.length;
}

function spaces(text, from) {
  return from + /^\s*/.exec(text.slice(from))[0].length;
}

// The modifiers of the view whose call ends at `from`, past its trailing closures.
function modifiers(text, from) {
  const found = [];
  let at = from;
  for (;;) {
    at = spaces(text, at);
    const label = /^(?:\w+\s*:\s*)?(?=\{)/.exec(text.slice(at));
    if (label) {
      at = past(text, at + label[0].length, "{", "}");
      continue;
    }
    const name = /^\.\w+/.exec(text.slice(at));
    if (!name) return found;
    const start = at;
    at = past(text, spaces(text, at + name[0].length), "(", ")");
    at = past(text, spaces(text, at), "{", "}");
    found.push(text.slice(start, at));
  }
}

// The toggles written in a menu's content, a context menu's too, each with its line and whether it goes back to the
// native menu item. Only what is written between the menu's braces is read: a toggle in a helper or a view the menu
// calls is not seen.
function menuToggles(source) {
  const text = code(source);
  const toggles = new Map();
  for (const menu of text.matchAll(/\b(?:Menu|SteadyMenuItems|contextMenu)\b(?=\s*[({])/g)) {
    const call = past(text, spaces(text, menu.index + menu[0].length), "(", ")");
    const end = past(text, spaces(text, call), "{", "}");
    for (const toggle of text.slice(menu.index, end).matchAll(/\bToggle\s*(?=\()/g)) {
      const at = menu.index + toggle.index;
      const after = past(text, at + toggle[0].length, "(", ")");
      toggles.set(at, {
        line: text.slice(0, at).split("\n").length,
        automatic: modifiers(text, after).some((modifier) => /^\.toggleStyle\(\s*\.automatic\s*\)/.test(modifier)),
      });
    }
  }
  return [...toggles.values()];
}

test("the menu toggle check finds a toggle that keeps the app's switch style", () => {
  const source = `
    Menu {
      Toggle(isOn: $a) { Text(verbatim: "}") }
        // A comment between them.
        .disabled(f { true })
        .toggleStyle(.automatic)
      Toggle(isOn: $b) { Text("b").toggleStyle(.automatic) }
    } label: {
      Text("more")
    }
    Menu("title") { Toggle("c", isOn: $c) }
    SteadyMenuItems(shown: shown, actions: $pick) { latest in
      ForEach(rows) { row in Toggle(isOn: Binding(get: { true }, set: { _ in })) { row } }
    }
    Toggle(isOn: $outside) { Text("a switch") }
      .contextMenu { Toggle(isOn: $d) { Text("d") } }
  `;
  assert.deepEqual(
    menuToggles(source).map(({ line, automatic }) => [line, automatic]),
    [
      [3, true],
      [7, false],
      [11, false],
      [13, false],
      [16, false],
    ],
  );
});

// The app's switch style reaches into a menu, where it breaks one toggle into several items.
test("a toggle in a menu goes back to the native menu item", () => {
  const toggles = swiftFiles(root, ["App", "Packages/OctoboardKit/Sources"]).flatMap((file) =>
    menuToggles(readFileSync(file, "utf8")).map((toggle) => ({ ...toggle, file: relative(root, file) })),
  );
  assert.ok(toggles.length > 0);
  assert.deepEqual(
    toggles.filter((toggle) => !toggle.automatic).map(({ file, line }) => `${file}:${line}`),
    [],
  );
});

const presentations = /\.(sheet|fullScreenCover|popover)\s*(?=\()/g;

// The presentations of `text`: the kind of each, where it starts and ends, and its content.
function presented(text) {
  return [...text.matchAll(presentations)].flatMap((match) => {
    const open = match.index + match[0].length;
    const close = past(text, open, "(", ")");
    const args = text.slice(open + 1, close - 1);
    // Not a function of the app's own that happens to share the name.
    if (!/\b(?:isPresented|item)\s*:/.test(args)) return [];
    const at = spaces(text, close);
    const end = past(text, at, "{", "}");
    const argument = /\bcontent\s*:\s*([\s\S]*)$/.exec(args)?.[1] ?? "";
    const content = end > at ? text.slice(at + 1, end - 1) : argument.replace(/^\{|\}\s*$/g, "");
    return [{ kind: match[1], start: match.index, end: Math.max(end, close), content }];
  });
}

// The bodies of what `name` may stand for: a property or a function of the same file, or a view of any file.
function declared(name, file, sources) {
  const bodies = (text, pattern) =>
    [...text.matchAll(pattern)].map((match) => {
      const at = text.indexOf("{", match.index + match[0].length - 1);
      return text.slice(at + 1, past(text, at, "{", "}") - 1);
    });
  const own = sources.get(file);
  return [
    ...bodies(own, new RegExp(`\\bvar\\s+${name}\\s*:[^={\\n]*\\{`, "g")),
    ...bodies(own, new RegExp(`\\bfunc\\s+${name}\\b[^{]*\\{`, "g")),
    ...[...sources.values()]
      .flatMap((text) => bodies(text, new RegExp(`\\bstruct\\s+${name}\\b[^{]*\\{`, "g")))
      .flatMap((type) => bodies(type, /\bvar\s+body\s*:[^={\n]*\{/g)),
  ];
}

// Whether `content` has `modifier`, itself or in the one view it names. What it presents in turn does not count.
function applies(content, modifier, file, sources, seen = new Set()) {
  let own = content;
  for (const nested of presented(content).reverse()) own = own.slice(0, nested.start) + own.slice(nested.end);
  if (own.includes(modifier)) return true;
  const name = /^\s*(?:\w+\s+in\s+)?([A-Za-z_]\w*)/.exec(own)?.[1];
  if (!name || seen.has(name)) return false;
  seen.add(name);
  return declared(name, file, sources).some((body) => applies(body, modifier, file, sources, seen));
}

// Content that is a UIKit controller, which takes no SwiftUI environment.
const controllers = {
  [features + "Viewer/FileViewerScreen.swift"]: "ViewerShareSheet",
  [features + "Composer/ComposerBar.swift"]: "CameraPicker",
};

// The presentations whose content lacks the app's accent, as `file:line kind`. `sources` holds code by file. The reading
// is textual: a modifier on one branch of a condition passes for the whole content.
function unaccented(sources) {
  return [...sources].flatMap(([file, text]) =>
    // The one `toastSheet` presents through, which applies it to the content it is given.
    file === features + "SteadySheet.swift"
      ? []
      : presented(text)
        .filter(({ content }) => !(controllers[file] && new RegExp(`^\\s*(?:\\w+\\s+in\\s+)?${controllers[file]}\\(`).test(content)))
        .filter(({ kind, content }) => {
          const modifier = kind === "popover" ? ".popoverContent()" : ".appAccent()";
          return !applies(content, modifier, file, sources);
        })
        .map(({ kind, start }) => `${file}:${text.slice(0, start).split("\n").length} ${kind}`),
  );
}

test("the accent check finds a presentation whose content lacks it", () => {
  const source = `
    a.sheet(isPresented: $a) { Text("a").appAccent() }
    b.sheet(isPresented: $b) {
      Text("b").popover(isPresented: $c) { Text("c").appAccent() }
    }
    d.popover(isPresented: $d) { details }
    e.fullScreenCover(isPresented: $e, onDismiss: { done() }) { panel }
    f.sheet(item: $f) { item in Plain(item) }
    g.sheet(item: $g, content: { _ in details })
    DemoDevices.sheet(name)
    var details: some View { Text("d").popoverContent() }
    var panel: some View { Cover() }
    struct Cover: View { var body: some View { Text("e").appAccent() } }
    struct Plain: View { var body: some View { Text("f") } }
  `;
  assert.deepEqual(unaccented(new Map([["a.swift", code(source)]])), [
    "a.swift:3 sheet",
    "a.swift:4 popover",
    "a.swift:8 sheet",
    "a.swift:9 sheet",
  ]);
});

// A sheet, a cover or a popover does not reliably take `Color.accentColor` or the switches' fill from what presents it.
test("what is presented asks for the app's accent", () => {
  const sources = new Map(
    swiftFiles(root, ["App", "Packages/OctoboardKit/Sources"]).map((file) => [
      relative(root, file),
      code(readFileSync(file, "utf8")),
    ]),
  );
  assert.ok([...sources.values()].some((text) => presented(text).length > 0));
  assert.deepEqual(unaccented(sources), []);
  // What the popovers' own modifier stands for.
  assert.match(sources.get(features + "PopoverContent.swift"), /\bappAccent\(\)/);
});
