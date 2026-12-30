import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { SOURCES } from "../../apps/ios/scripts/status-glyphs.mjs";
import { uiImportClosure } from "./ui-imports.mjs";
import {
  ALL_PACKAGES, DAEMON_READS_MARKDOWN, DAEMON_READS_NATIVE, NATIVE_READS_DAEMON, DAEMON_READS_UI, DESKTOP_CONTRACT, DESKTOP_READS_NATIVE, MENU_KEYS_FILE, matchingRules, planScope, PROTOCOL_SCHEMA, DAEMON_READS_DIRECT, WORKER_READS_DIRECT, DIRECT_BUILD_INPUTS, DIRECT_READS_PROTOCOL, PUSH_READS_CONTRACT, RELAY_READS_DEVICE, RUNTIME_READS_BINDINGS, RUNTIME_READS_DEPLOYMENT, RULES, SWEEP_SHARED, DOCS_IMPORTS_FROM_UI, DOCS_RUNS_UI_GALLERY, DOCS_READS_WEB, DOCS_READS_DAEMON, DOCS_READS_NATIVE, DESKTOP_READS_UI, UI_READS_DAEMON, UI_READS_ELSEWHERE,
  UI_IMPORTS_NATIVE, UI_READS_NATIVE, VERIFY_READS_CRATES, VERIFY_READS_DOCS, VERIFY_READS_IOS, VERIFY_READS_UI, IOS_IMPORTS_DESKTOP, IOS_READS_DAEMON, IOS_READS_NATIVE, IOS_READS_BRANDING, IOS_READS_WEB, IOS_CONTEXT_USAGE, IOS_SESSION_MARK, IOS_ACCOUNT_USAGE, IOS_LIVE_MARKDOWN, IOS_ERROR_PORTS, IOS_MESSAGE_QUEUE, IOS_TEXT_MARKDOWN, IOS_TERMINAL_LINKS, IOS_READS_UI, IOS_SETTINGS_SEARCH, WEB_IMPORTS_FROM_UI, WEB_READS_DOCS, WEB_READS_PUSH, WEB_PREVIEW_INPUTS, WEB_RESOLVES_UI, WIRE_PROTOCOL,
} from "./scope.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

const mode = (files, options) => planScope(files, options).mode;
const JS = ["verify", "ui", "web", "docs", "desktop", "ios", "push", "direct-contracts", "direct", "direct-worker", "worker-runtime", "mcp-relay"];
const RUST = ["daemon", "native", "direct", "mcp-device", "mcp-authority"];

// One case per rule (a rule with several matchers has one per matcher worth distinguishing): the file
// and the packages and builds it selects.
const CASES = [
  ["scripts/verify/scope.mjs", ["verify"]],
  ["scripts/hooks/pre-push.mjs", ["verify"]],
  ["scripts/pre-push.mjs", ["verify"]],
  ["scripts/lib/env.test.mjs", ["verify"]],
  ["packages/ui/src/App.tsx", ["ui"]],
  ["apps/web/app/app.vue", ["web"]],
  ["apps/web/package.json", ["web"]],
  ["apps/web/nuxt.config.ts", ["web"]],
  ["apps/docs/astro.config.ts", ["docs"]],
  ["apps/docs/src/content/docs/index.md", ["verify", "web", "docs"]],
  ["apps/daemon/src/main.rs", ["daemon"]],
  // The scripts the daemon compiles in and the node tests beside them: the daemon's steps run those tests.
  ["apps/daemon/src/adapter/pi/extension.js", ["daemon"]],
  ["apps/daemon/src/adapter/opencode/plugin.test.mjs", ["daemon"]],
  ["apps/desktop/src-tauri/src/lib.rs", ["native"]],
  ["apps/desktop/scripts/bundle.mjs", ["desktop"]],
  ["apps/ios/App/OctoboardApp.swift", ["ios"]],
  [".env.production", ["desktop", "ios"]],
  ["apps/ios/project.yml", ["verify", "desktop", "ios", "direct"]],
  ["packages/direct/src/path.rs", ["ios", "direct"]],
  ["packages/direct/include/octoboard_direct.h", ["ios", "direct"]],
  ["packages/direct/scripts/build.mjs", ["ios", "direct"]],
  ["packages/direct/package.json", ["ios", "direct"]],
  ["packages/direct/Cargo.toml", ["verify", "daemon", "native", "ios", "direct", "mcp-device", "mcp-authority"]],
  ["packages/direct/README.md", []],
  ["packages/mcp-device/src/key.rs", ["daemon", "mcp-device", "mcp-authority"]],
  ["packages/mcp-device/testdata/relay_cases.json", ["verify", "daemon", "worker-runtime", "mcp-relay", "mcp-device", "mcp-authority"]],
  ["apps/mcp-authority/src/store.rs", ["mcp-authority"]],
  ["packages/mcp-device/Cargo.toml", ["verify", ...RUST]],
  ["apps/mcp-authority/Cargo.toml", ["verify", ...RUST]],
  ["apps/ios/scripts/push-config.mjs", ["desktop", "ios"]],
  ["apps/push-worker/wrangler.jsonc", ["push", "worker-runtime"]],
  ["apps/push-worker/deployment/vps.json", ["verify", "push", "worker-runtime"]],
  ["apps/direct-worker/deployment/vps.json", ["verify", "direct-worker", "worker-runtime"]],
  ["packages/worker-runtime/src/entry.mjs", ["push", "direct-worker", "worker-runtime", "mcp-relay"]],
  ["apps/mcp-relay/src/protocol.mjs", ["verify", "push", "direct-worker", "worker-runtime", "mcp-relay"]],
  ["apps/mcp-relay/src/index.mjs", ["worker-runtime", "mcp-relay"]],
  ["apps/mcp-relay/ingress/server.mjs", ["worker-runtime", "mcp-relay"]],
  ["apps/mcp-relay/deployment/vps.json", ["verify", "worker-runtime", "mcp-relay"]],
  ["apps/direct-worker/wrangler.jsonc", ["direct-worker", "worker-runtime"]],
  ["apps/push-worker/src/index.mjs", ["push", "worker-runtime"]],
  ["apps/push-worker/src/limits.mjs", ["verify", "web", "push", "worker-runtime"]],
  ["apps/ios/scripts/generate.mjs", ["ios"]],
  ["apps/desktop/package.json", ["ui", "desktop", "native"], ["ui"]],
  ["Cargo.toml", RUST],
  ["Cargo.lock", RUST, ["ui"]],
  ["apps/daemon/Cargo.toml", ["verify", ...RUST]],
  ["apps/desktop/src-tauri/Cargo.toml", ["verify", ...RUST]],
  ["rust-toolchain.toml", RUST],
  ["rustfmt.toml", RUST],
  ["clippy.toml", RUST],
  [".cargo/config.toml", RUST],
  ["pnpm-lock.yaml", JS, ["ui"]],
  ["pnpm-workspace.yaml", JS],
  ["patches/a.patch", JS],
  ["eslint.config.mjs", JS],
  ["packages/ui/eslint.layers.mjs", JS],
  ["scripts/eslint/lucide-aria-hidden.mjs", JS],
  ["package.json", ALL_PACKAGES],
  ["config/holder-floor.txt", ["verify", "ui", "desktop", "daemon"], ["ui"]],
  ["scripts/lib/env.mjs", ["verify", "ui", "desktop", "ios"], ["ui"]],
  ["scripts/lib/env.d.mts", ["verify", "ui", "desktop", "ios"]],
  ["scripts/lib/git.mjs", ["verify", "ui", "desktop", "ios"], ["ui"]],
  ["scripts/cargo.mjs", ["verify", ...RUST]],
  ["scripts/lib/windows-toolchain.mjs", ["verify", "desktop", ...RUST]],
  ["scripts/verify/environment.mjs", ["verify", "desktop"]],
  ["scripts/sync-identity.mjs", ["verify"]],
  ["scripts/sync-identity.test.mjs", ["verify"]],
  ["scripts/fetch-conpty.mjs", ["verify", "desktop"]],
  ["scripts/fetch-conpty.test.mjs", ["verify", "desktop"]],
  [".githooks/hook.sh", ["verify"]],
  [".gitignore", ["verify"]],
  ["config/app.json", ALL_PACKAGES, ["ui"]],
  ["docs/plans/x/README.md", []],
  ["docs/product/launching-agents.md", ["verify"]],
  ["docs/product/files-octoboard-owns.md", ["verify"]],
  ["docs/images/a.png", []],
  [".claude/skills/a/SKILL.md", []],
  [".agents/a", []],
  [".codex/a", []],
  ["assets/branding/logo.svg", []],
  ["assets/branding/logo-brand-h.png", ["verify", "ios"]],
  [".github/workflows/quality.yml", []],
  [".github/workflows/coolify.yml", ["verify", "push", "direct-worker", "worker-runtime", "mcp-relay"]],
  ["CLAUDE.md", []],
  ["AGENTS.md", []],
  ["packages/ui/src/i18n/matchLanguage.ts", ["verify", "ui", "web", "ios"]],
  ["packages/ui/src/i18n/messages/fr.ts", ["verify", "ui", "desktop", "ios"]],
  ["packages/ui/src/website-preview/main.tsx", ["verify", "ui", "web"]],
  ["packages/ui/src/fixtures/fixtureDaemon.ts", ["verify", "ui", "web"]],
  ["packages/ui/src/gallery/scenario.ts", ["ui"]],
  ["apps/daemon/PROTOCOL.md", ["verify", "daemon"]],
  ["apps/daemon/src/protocol/requests.rs", ["verify", "ui", "daemon"]],
  ["contracts/push/v1-vectors.json", ["verify", "daemon", "ios", "push", "worker-runtime"]],
  ["contracts/direct/v1/wire.schema.json", ["direct-contracts"]],
  ["contracts/direct/v1/vectors.mjs", ["direct-contracts"]],
  ["contracts/direct/v1/management.json", ["verify", "ui", "daemon", "direct-contracts"]],
  ["contracts/direct/v1/default-origin.txt", ["verify", "ui", "daemon", "direct-contracts"]],
  ["contracts/direct/v1/vectors.json", ["verify", "daemon", "ios", "direct-contracts", "direct", "direct-worker", "worker-runtime"]],
  ["apps/direct-worker/src/index.mjs", ["direct-worker", "worker-runtime"]],
  ["contracts/protocol/control-output.schema.json", ["verify", "daemon", "ios", "direct-contracts"]],
  ["contracts/protocol/control-input.schema.json", ["verify", "daemon", "ios"]],
  ["contracts/protocol/released/release.json", ["verify", "daemon", "ios"]],
  ["contracts/protocol/released/control-output.schema.json", ["verify", "daemon", "ios"]],
  // The iOS bindings' baseline, the first release of the generation.
  ["apps/ios/protocol-baseline/control-output.schema.json", ["ios"]],
  ["apps/ios/protocol-baseline/release.json", ["ios"]],
  ["packages/ui/src/platform/tauri.ts", ["verify", "ui", "native", "ios"]],
  ["scripts/verify/lock.mjs", ["verify", "ui", "docs"]],
  ["packages/ui/src/i18n/languages.ts", ["verify", "ui", "web", "docs", "desktop", "daemon", "ios"]],
  ["apps/daemon/src/providers/claude.rs", ["verify", "ui", "daemon"]],
  ["apps/desktop/src-tauri/Info.template.plist", ["verify", "ui", "desktop", "native"]],
  ["apps/desktop/src-tauri/localizations/", ["verify", "desktop", "native"]],
  ["apps/desktop/src-tauri/localizations/ja.json", ["verify", "desktop", "native"]],
  ["apps/desktop/src-tauri/tauri.conf.json", ["verify", "web", "docs", "desktop", "daemon", "native"]],
  ["apps/daemon/dist/systemd/octoboardd.service", ["verify", "web", "daemon"]],
  ["apps/daemon/testdata/self_update/test-release-key.txt", ["verify", "web", "daemon"]],
  ["apps/desktop/scripts/release-manifest.mjs", ["verify", "web", "desktop", "ios"]],
  ["apps/desktop/src-tauri/tauri.windows.conf.json", ["verify", "desktop", "native"]],
  ["apps/desktop/src-tauri/windows/installer-hooks.nsh", ["verify", "docs", "desktop", "daemon", "native"]],
  ["apps/daemon/testdata/docs_uninstall_command.json", ["verify", "docs", "daemon"]],
  ["apps/daemon/testdata/docs_short_options.json", ["verify", "docs", "daemon"]],
  ["apps/desktop/src-tauri/testdata/docs_system_paths.json", ["verify", "docs", "native"]],
  ["apps/daemon/testdata/system_changes_wire.json", ["verify", "daemon", "native"]],
  ["apps/daemon/testdata/shell_contract.json", ["verify", "daemon", "native"]],
  ["apps/desktop/src-tauri/tauri.macos.conf.json", ["verify", "desktop", "native"]],
  ["LICENSE", ["verify", "ui"]],
  ["apps/web/site.config.ts", ["verify", "web", "docs"]],
  ["apps/web/public/wordmark.png", ["verify", "web", "docs"]],
  ["apps/web/i18n/locales/ja.json", ["verify", "web", "docs", "ios"]],
  ["packages/ui/src/test/failedFilesReporter.ts", ["verify", "ui"]],
  ["packages/ui/src/i18n/messages/ja.ts", ["verify", "ui", "desktop", "ios"]],
  ["packages/ui/src/i18n/catalog.ts", ["verify", "ui", "ios"]],
  ["packages/ui/src/settings/settingsSearch.ts", ["verify", "ui", "ios"]],
  // The iOS app's Markdown case table is generated from the desktop composer's live Markdown and what it imports.
  ["packages/ui/src/composer/editor/liveMarkdown.ts", ["verify", "ui", "ios"]],
  ["packages/ui/src/format/openableAddress.ts", ["verify", "ui", "ios"]],
  ["packages/ui/src/composer/editor/leadingMarks.ts", ["verify", "ui", "ios"]],
  // The iOS generator reads the daemon codes' records and what their module imports.
  ["packages/ui/src/errors/codes.ts", ["verify", "ui", "ios"]],
  ["packages/ui/src/errors/causes.ts", ["verify", "ui", "ios"]],
  ["packages/ui/src/agents/providers.ts", ["verify", "ui", "ios"]],
  ["packages/ui/src/providers/claude.ts", ["verify", "ui", "web", "ios"]],
  ["packages/ui/src/providers/genericMark.ts", ["verify", "ui", "ios"]],
  // The iOS app's copies of the viewer's palettes, diff fills and image types are held to these by its scripts' test.
  ["packages/ui/src/viewer/code/codeTheme.ts", ["verify", "ui", "ios"]],
  ["packages/ui/src/viewer/content.ts", ["verify", "ui", "ios"]],
  ["apps/ios/scripts/code-theme.mjs", ["ios"]],
  // A verify test imports the iOS status glyph generator to hold the iOS app's UI inputs to its sources.
  ["apps/ios/scripts/status-glyphs.mjs", ["verify", "ios"]],
  // The iOS app's status glyphs are rendered from the desktop's and read the stylesheets of their motion and colours.
  ["packages/ui/src/components/status/StatusIcon.tsx", ["verify", "ui", "ios"]],
  ["packages/ui/src/components/status/statusGlyphs.tsx", ["verify", "ui", "ios"]],
  ["packages/ui/src/components/status/statusGlyphs.css", ["verify", "ui", "ios"]],
  ["packages/ui/src/primitives/Spinner.tsx", ["verify", "ui", "ios"]],
  ["packages/ui/src/styles/surfaces.css", ["verify", "ui", "daemon", "ios"]],
  ["apps/desktop/scripts/native-localizations.mjs", ["verify", "desktop", "ios"]],
  ["apps/desktop/src-tauri/icons/AppIcon.icon/icon.json", ["verify", "native", "ios"]],
  ["apps/daemon/testdata/access_controls_cases.json", ["verify", "ui", "daemon"]],
  ["apps/daemon/testdata/session_title_cases.json", ["verify", "ui", "daemon", "ios"]],
  ["apps/daemon/testdata/connector_field_cases.json", ["verify", "ui", "daemon", "ios"]],
  ["apps/daemon/testdata/transfer_scope_cases.json", ["verify", "ui", "daemon", "ios"]],
  ["apps/daemon/testdata/blank_prompt_cases.json", ["verify", "ui", "daemon", "ios"]],
  ["apps/desktop/src-tauri/icons/128x128.png", ["verify", "ui", "web", "daemon", "native"], ["ui"]],
  ["apps/daemon/src/adapter/claude/compatibility.md", ["verify", "daemon"]],
  ["apps/daemon/src/adapter/codex/compatibility.md", ["verify", "daemon"]],
  ["packages/ui/vite.config.ts", ["ui"], ["ui"]],
  ["packages/ui/index.html", ["ui"], ["ui"]],
  ["packages/ui/scripts/generate-licenses.mjs", ["verify", "ui", "ios", "direct"], ["ui"]],
  ["packages/ui/tsconfig.app.json", ["ui"], ["ui"]],
  ["packages/ui/package.json", ["verify", "ui", "web", "docs", "ios"], ["ui"]],
  // Unknown inputs select everything; Markdown no rule claims is read by nothing.
  ["something/new.txt", ALL_PACKAGES],
  ["apps/web/app/README.md", []],
  ["apps/docs/README.md", []],
  // The templates of the machine-local and release-credential files are read by no check, though the files are.
  [".env.local.example", []],
  [".env.secret.example", []],
  ["apps/daemon/README.md", []],
  ["apps/ios/README.md", []],
  ["packages/ui/src/nested/NOTES.md", []],
  ["scripts/NOTES.md", []],
  // Not UI build inputs.
  ["packages/ui/scripts/gallery-sweep.mjs", ["ui"], []],
  ["packages/ui/scripts/gallery-browser.mjs", ["verify", "ui", "docs"], []],
  ["packages/ui/scripts/wkbench/run.mjs", ["ui"], []],
  ["packages/ui/gallery.html", ["ui"], []],
];

test("every case selects the packages and builds its rule names", () => {
  for (const [file, packages, builds = []] of CASES) {
    const scope = planScope([file]);
    assert.deepEqual(scope.packages, packages, file);
    assert.deepEqual(scope.builds, builds, file);
    assert.equal(scope.mode, packages.length === 0 ? "unread" : "package", file);
  }
});

test("every rule has a case, so a new rule cannot go untested", () => {
  const exercised = new Set(CASES.flatMap(([file]) => matchingRules(file)));
  for (const rule of RULES) {
    assert.ok(exercised.has(rule), `no case for the rule: ${rule.why}`);
    assert.ok(rule.why, "a rule states its premise");
  }
});

test("a rule overrides the Markdown fallback, and a Markdown file no rule names selects nothing", () => {
  assert.equal(mode(["docs/plans/x/README.md", "CLAUDE.md", ".claude/skills/a/SKILL.md", "packages/ui/README.md"]), "unread");
  assert.equal(mode([]), "unread");
  assert.deepEqual(planScope(["apps/daemon/PROTOCOL.md"]).packages, ["verify", "daemon"]);
  assert.deepEqual(planScope(["packages/ui/src/protocol.generated.ts"]).packages, ["verify", "ui", "daemon", "ios"]);
});

test("several changed packages select a union, in package order, without unrelated consumers", () => {
  assert.deepEqual(planScope(["apps/daemon/src/main.rs", "packages/ui/src/App.tsx", "docs/a.md"]).packages, ["ui", "daemon"]);
  assert.deepEqual(planScope(["apps/web/app/app.vue", "apps/desktop/scripts/bundle.mjs"]).packages, ["web", "desktop"]);
});

test("the menu keys select the shell only when the caller reports a change to them", () => {
  // The desktop's script test lists the catalogs' names (`DESKTOP_READS_UI`), so every catalog selects it; the English
  // catalog is also an input of the iOS app's shared strings, whatever line changed.
  assert.deepEqual(planScope([MENU_KEYS_FILE]).packages, ["verify", "ui", "desktop", "ios"]);
  assert.deepEqual(planScope([MENU_KEYS_FILE], { fullFiles: [MENU_KEYS_FILE] }).packages, ["verify", "ui", "desktop", "native", "ios"]);
});

// Every relation list, so a new one is added in one place.
const RELATION_LISTS = [WEB_IMPORTS_FROM_UI, DOCS_IMPORTS_FROM_UI, DOCS_RUNS_UI_GALLERY, DOCS_READS_WEB, DOCS_READS_DAEMON, DOCS_READS_NATIVE, WEB_PREVIEW_INPUTS, WEB_RESOLVES_UI, DESKTOP_CONTRACT, DESKTOP_READS_NATIVE, DESKTOP_READS_UI, SWEEP_SHARED, WIRE_PROTOCOL, PROTOCOL_SCHEMA, DAEMON_READS_DIRECT, WORKER_READS_DIRECT, DIRECT_BUILD_INPUTS, DIRECT_READS_PROTOCOL, DAEMON_READS_MARKDOWN, DAEMON_READS_NATIVE, NATIVE_READS_DAEMON, DAEMON_READS_UI, UI_READS_DAEMON, UI_READS_NATIVE, UI_READS_ELSEWHERE, VERIFY_READS_UI, VERIFY_READS_IOS, VERIFY_READS_DOCS, VERIFY_READS_CRATES, UI_IMPORTS_NATIVE, WEB_READS_DOCS, WEB_READS_PUSH, IOS_READS_UI, IOS_IMPORTS_DESKTOP, IOS_READS_NATIVE, IOS_READS_BRANDING, IOS_READS_WEB, IOS_READS_DAEMON, PUSH_READS_CONTRACT, RELAY_READS_DEVICE, RUNTIME_READS_BINDINGS, RUNTIME_READS_DEPLOYMENT];

test("every file named in a relation list selects verify, so these tests run when it changes", () => {
  for (const file of RELATION_LISTS.flat()) assert.ok(planScope([file]).packages.includes("verify"), file);
});

test("every path the relations name still exists", () => {
  for (const file of [MENU_KEYS_FILE, ...RELATION_LISTS.flat()]) {
    assert.ok(existsSync(path.join(root, file)), file);
  }
});

// The relation lists are kept by hand: this finds reads that leave a package root, and reads of Markdown (which no rule
// selects by default) inside one, so a new one fails here instead of going unnoticed. A test that reads a directory (a
// `new URL("../x/", ...)` with a trailing slash, then `new URL(name, directory)`) reads its files, so a directory
// counts for a test file only. Rust `include_str!`/`include_bytes!` and `new URL("../../..")` reads in sources and
// tests are resolved against the reading file and must land in the reader's own package or in a path the table names.
// So must a relative `import` of a source or test, an asset with a query (`?inline`, `?raw`) included, since the
// bundler reads it as surely as a test reads a file.
test("cross-package file reads are all named by a rule", () => {
  const tracked = execFileSync("git", ["ls-files", "-z", "--", "apps", "packages", "contracts/direct"], { cwd: root, encoding: "utf8" }).split("\0").filter(Boolean);
  const packageOf = (file) => file.split("/").slice(0, file.startsWith("apps/desktop/") ? 3 : 2).join("/");
  const reads = [];
  for (const file of tracked) {
    if (!/\.(rs|ts|tsx|mjs|astro|mdx)$/.test(file) || !existsSync(path.join(root, file))) continue;
    const text = readFileSync(path.join(root, file), "utf8");
    const patterns = file.endsWith(".rs")
      ? [/include_(?:str|bytes)!\(\s*"([^"]+)"/g]
      : [/new URL\(\s*[`"']([^`"']*\.\.[^`"']*)[`"']/g, /(?:from|import)\s*\(?\s*["'](\.\.\/[^"'?]*)(?:\?[^"']*)?["']/g];
    for (const pattern of patterns) {
      const isImport = pattern.source.startsWith("(?:from|import)");
      for (const [, target] of text.matchAll(pattern)) {
        const joined = path.posix.normalize(path.posix.join(path.posix.dirname(file), target.replace(/^\$\{[^}]*\}/, "")));
        // An import names a module without its extension, or a directory by its index.
        const candidates = isImport ? ["", ".ts", ".tsx", ".mjs", "/index.ts", "/index.tsx"].map((suffix) => joined + suffix) : [joined];
        const resolved = candidates.find((candidate) => existsSync(path.join(root, candidate)) && statSync(path.join(root, candidate)).isFile()) ?? joined;
        // Outside tests only files are reads: a directory is an output (the preview build writes into the website).
        const isTest = /\.test\.[a-z]+$/.test(file);
        // Markdown is read by no check unless a rule says so, so a package reading its own Markdown counts as well.
        const crosses = packageOf(resolved) !== packageOf(file) || resolved.endsWith(".md");
        if (!resolved.startsWith("..") && crosses && existsSync(path.join(root, resolved)) && (statSync(path.join(root, resolved)).isFile() || (isTest && target.endsWith("/")))) reads.push([file, resolved]);
      }
    }
  }
  for (const [file, target] of reads) {
    // The reader's own package must already be selected by the file being read, so changing it re-runs the reader.
    // The package's own checks run the reader, not those of another package that also takes the file as input
    // (the website's preview inputs include UI test fixtures).
    const reader = planScope([target]).packages;
    const own = planScope([`${packageOf(file)}/`]).packages;
    assert.ok(own.every((name) => reader.includes(name)) || own.length === 0, `${file} reads ${target}, which does not select ${own.join(", ")}`);
  }
  assert.ok(reads.length > 0, "the scan found no cross-package read; its patterns are stale");
  assert.ok(reads.some(([, target]) => target === "apps/daemon/PROTOCOL.md"), "the scan no longer finds the daemon's read of its protocol document; its patterns are stale");
});

// `WEB_IMPORTS_FROM_UI` and `DOCS_IMPORTS_FROM_UI` are read from the importers' sources (`ui-imports.mjs`), so these hold
// the derivation to the real tree: an empty list, or one without the modules named here, means it has gone stale.
test("what apps/web and apps/docs import from the UI package selects them, the provider modules behind the agent marks included", () => {
  for (const file of ["packages/ui/src/providers/agentMarks.ts", "packages/ui/src/providers/types.ts", "packages/ui/src/i18n/matchLanguage.ts", "packages/ui/src/i18n/languages.ts"]) {
    assert.ok(WEB_IMPORTS_FROM_UI.includes(file), file);
  }
  // No provider module is named in `scope.mjs`: each is found through the marks' own imports (the iOS app's rule names
  // the whole directory, which a new provider cannot outgrow).
  const marks = readFileSync(path.join(root, "packages/ui/src/providers/agentMarks.ts"), "utf8");
  const providers = [...marks.matchAll(/from\s*["']\.\/([^"']+)["']/g)].map(([, name]) => `packages/ui/src/providers/${name}.ts`);
  assert.ok(providers.length > 0, "the agent marks import no provider module; the pattern is stale");
  for (const file of providers) assert.deepEqual(planScope([file]).packages, ["verify", "ui", "web", "ios"], file);
  assert.ok(!/packages\/ui\/src\/providers\/[^"'/\s]/.test(readFileSync(path.join(root, "scripts/verify/scope.mjs"), "utf8")), "a provider module is named by hand in scope.mjs");
  assert.ok(DOCS_IMPORTS_FROM_UI.includes("packages/ui/src/i18n/languages.ts"));
  assert.deepEqual(planScope(["packages/ui/src/i18n/languages.ts"]).packages, ["verify", "ui", "web", "docs", "desktop", "daemon", "ios"]);
});

// The iOS app's status glyphs read these UI sources (`SOURCES` of the generator), so each must select the app.
test("every UI source the iOS status glyphs read selects the iOS app", () => {
  const files = [SOURCES.statusIcon, SOURCES.wireStatuses, SOURCES.shownStatuses, ...SOURCES.stylesheets, ...SOURCES.palette];
  for (const file of files.map((absolute) => path.relative(root, absolute))) {
    assert.ok(IOS_READS_UI.includes(file) || IOS_READS_UI.some((entry) => entry.endsWith("/") && file.startsWith(entry)), file);
    assert.ok(planScope([file]).packages.includes("ios"), file);
  }
});

// The iOS app's context use case table is generated by running the desktop's calculation.
test("the desktop's context use calculation selects the iOS app", () => {
  for (const file of uiImportClosure(root, [IOS_CONTEXT_USAGE])) assert.ok(planScope([file]).packages.includes("ios"), file);
});

// The iOS session mark case table runs the desktop's model and reasoning effort rules.
test("the desktop's tooltip model and effort rules select the iOS app", () => {
  for (const file of uiImportClosure(root, [IOS_SESSION_MARK])) assert.ok(planScope([file]).packages.includes("ios"), file);
});

// The iOS app's case table of an account's usage is generated by running what the desktop draws and says of it.
test("the desktop's account usage rules select the iOS app", () => {
  for (const file of uiImportClosure(root, IOS_ACCOUNT_USAGE)) assert.ok(planScope([file]).packages.includes("ios"), file);
});

// The iOS app's Markdown case table is generated by running the desktop composer's live Markdown with its whole import
// closure, so a module it starts to import selects the app with no edit.
test("every module the desktop composer's live Markdown imports, directly or not, selects the iOS app", () => {
  const closure = uiImportClosure(root, [IOS_LIVE_MARKDOWN]);
  for (const file of [IOS_LIVE_MARKDOWN, "packages/ui/src/composer/editor/leadingMarks.ts"]) assert.ok(closure.includes(file), file);
  for (const file of closure) {
    assert.ok(IOS_READS_UI.includes(file) || IOS_READS_UI.some((entry) => entry.endsWith("/") && file.startsWith(entry)), file);
    assert.ok(planScope([file]).packages.includes("ios"), file);
  }
  // A composer module the live Markdown does not import is not the app's input.
  assert.ok(!closure.includes("packages/ui/src/composer/editor/listEditing.ts"));
});

// The iOS app's case table of short texts and descriptions runs through the desktop's modules with their whole import closure.
test("every module the desktop's short texts and descriptions are read with selects the iOS app", () => {
  const closure = uiImportClosure(root, IOS_TEXT_MARKDOWN);
  for (const file of ["packages/ui/src/format/textMarkdown.ts", "packages/ui/src/viewer/markdown/descriptionSyntax.ts", "packages/ui/src/components/text/listMarks.ts"]) {
    assert.ok(closure.includes(file), file);
  }
  for (const file of closure) assert.ok(planScope([file]).packages.includes("ios"), file);
});

// The iOS app's failure classification and issue report case tables run through the desktop's modules with their whole
// import closure, so each module of it selects the app.
test("every module the desktop's failure classification and issue report import selects the iOS app", () => {
  const closure = uiImportClosure(root, IOS_ERROR_PORTS);
  for (const file of ["packages/ui/src/errors/errorRecovery.ts", "packages/ui/src/errors/issueReport.ts", "packages/ui/src/errors/codes.ts", "packages/ui/src/errors/daemonMessage.ts"]) {
    assert.ok(closure.includes(file), file);
  }
  for (const file of closure) assert.ok(planScope([file]).packages.includes("ios"), file);
});

test("the desktop's write order and wait times select the iOS app, whose case table they generate", () => {
  for (const file of IOS_MESSAGE_QUEUE) assert.ok(planScope([file]).packages.includes("ios"), file);
});

// The iOS app's case table of a terminal's web addresses runs through the desktop's module with its whole import closure.
test("every module the desktop's terminal web addresses are found with selects the iOS app", () => {
  const closure = uiImportClosure(root, [IOS_TERMINAL_LINKS]);
  for (const file of [IOS_TERMINAL_LINKS, "packages/ui/src/terminal/links/terminalLines.ts"]) assert.ok(closure.includes(file), file);
  for (const file of closure) assert.ok(planScope([file]).packages.includes("ios"), file);
});

// The iOS app's settings search parity test executes the desktop's index with its whole import closure, which is derived
// from the module's imports (`uiImportClosure`), so a module the index starts to import selects the app with no edit.
test("every module the desktop's settings search imports, directly or not, selects the iOS app", () => {
  const closure = uiImportClosure(root, [IOS_SETTINGS_SEARCH]);
  for (const file of ["packages/ui/src/settings/settingsSearch.ts", "packages/ui/src/settings/accessState.ts", "packages/ui/src/configuration/booleanSettings.ts", "packages/ui/src/shortcuts/commands.ts"]) {
    assert.ok(closure.includes(file), file);
  }
  for (const file of closure) {
    assert.ok(IOS_READS_UI.includes(file) || IOS_READS_UI.some((entry) => entry.endsWith("/") && file.startsWith(entry)), file);
    assert.ok(planScope([file]).packages.includes("ios"), file);
  }
  // A settings module the index does not import is not the app's input.
  assert.ok(!closure.includes("packages/ui/src/settings/AboutSection.tsx"));
  assert.ok(!planScope(["packages/ui/src/settings/AboutSection.tsx"]).packages.includes("ios"));
});

test("an import closure starts from files only", () => {
  assert.throws(() => uiImportClosure(root, ["packages/ui/src/settings/missing.ts"]), /is not a file/);
});
