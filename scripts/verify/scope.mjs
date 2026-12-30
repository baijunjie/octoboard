// Maps changed inputs to their consumers: the packages whose checks read them. Every changed file is
// matched against every rule of `RULES` and the results are unioned, so a file that several packages
// read selects each of them without pulling in unrelated ones. A file no rule matches is unknown and
// selects every package; only when none does, a Markdown file is read by no check and selects nothing
// (a rule can therefore make a Markdown file count, as `DAEMON_READS_MARKDOWN` does).
//
// Packages: `verify` is this command's own code, hook scripts and the tests of the scripts directory;
// `daemon`, `native`, `direct`, `mcp-device` and `mcp-authority` share the Rust steps and one workspace feature set.
// `direct` lints the iOS packaging script. `daemon` runs the `node:test` files beside the JavaScript the daemon compiles in (`apps/daemon/src/**/*.test.mjs`),
// which its own rule selects with the rest of the crate's directory. `ios` is the iOS app. `push` is the push
// service. `direct-contracts` checks the versioned Direct schema and test vectors. `direct-worker` covers the
// separately deployed rendezvous service and its offline workerd tests outside application release groups.
// `mcp-relay` checks the relay and TCP ingress. `worker-runtime` packages all three services.

import path from "node:path";
import { fileURLToPath } from "node:url";
import { importsFromUi, uiImportClosure } from "./ui-imports.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

// What `apps/web` imports from `@octoboard/ui`: the modules its `exports` map names and what they import in turn (the
// provider presentation modules the agent marks come from, and their types). Read from the website's own sources, so a
// module it starts to reach is in scope with no edit here.
export const WEB_IMPORTS_FROM_UI = importsFromUi(root, "apps/web");

// What `apps/docs` imports from `@octoboard/ui`, read from its sources the same way (the language list its locale
// table is built from), and the manifest whose `exports` map resolves it.
export const DOCS_IMPORTS_FROM_UI = [...importsFromUi(root, "apps/docs"), "packages/ui/package.json"];

// The inputs of the preview build `apps/web` takes from `packages/ui`.
export const WEB_PREVIEW_INPUTS = [
  "packages/ui/vite.preview.config.ts",
  "packages/ui/website-preview.html",
  "packages/ui/src/website-preview/",
  "packages/ui/src/fixtures/",
];

// What `apps/docs` reads from `apps/web`: the logo and wordmark its title component imports
// (`src/components/SiteTitle.astro`), and the website modules a docs test reads to hold the docs to the website's
// redirects, addresses and download links, and the website's message catalogs, whose navigation labels another docs
// test compares with the docs' own.
export const DOCS_READS_WEB = [
  "apps/web/i18n/locales/",
  "apps/web/public/logo-640.png",
  "apps/web/public/wordmark.png",
  "apps/web/seo/redirect-pages.ts",
  "apps/web/seo/page-outline.ts",
  "apps/web/seo/site-seo.ts",
  "apps/web/site.config.ts",
  "apps/web/seo/downloads.ts",
  "apps/web/public/install.sh",
];
// What a docs test (`src/commands.test.ts`) holds the facts "Your system stays as it was" quotes to, and the one-letter
// options the command-line page lists: the daemon's uninstall command and its short options, each as a fixture its own
// tests (`cli/mod.rs`, `cli/uninstall.rs`) hold to the source, ...
export const DOCS_READS_DAEMON = ["apps/daemon/testdata/docs_uninstall_command.json", "apps/daemon/testdata/docs_short_options.json"];
// ... and the desktop application's identifier, its installer hooks, and the link's places and the clean-up's log as
// a fixture its own tests (`command_line/macos.rs`, `system_changes/headless.rs`) hold to the source.
export const DOCS_READS_NATIVE = ["apps/desktop/src-tauri/testdata/docs_system_paths.json", "apps/desktop/src-tauri/tauri.conf.json", "apps/desktop/src-tauri/windows/installer-hooks.nsh"];

// The manifest whose `exports` map is how the website resolves `@octoboard/ui`.
export const WEB_RESOLVES_UI = ["packages/ui/package.json"];

// The UI side of the desktop contract: the Tauri bridge, the window URL's parameters, the native
// menu labels (their `menu.*` message keys are `MENU_KEYS_FILE`) and the status item icons.
export const DESKTOP_CONTRACT = [
  "packages/ui/src/platform/index.ts",
  "packages/ui/src/platform/tauri.ts",
  "packages/ui/src/daemon.ts",
  "packages/ui/src/i18n/language.ts",
  "packages/ui/src/lifecycle/useNativeMenuLabels.ts",
  "packages/ui/src/statusItem/statusItemIcons.ts",
  "packages/ui/src/statusItem/statusItemIconKeys.ts",
  "packages/ui/src/statusItem/statusItemMenu.ts",
];
export const MENU_KEYS_FILE = "packages/ui/src/i18n/messages/en.ts";

// The modules of `scripts/verify/` that the UI's gallery sweep also uses, which the UI's tests run: the
// machine-wide heavy-step lock and the process-group helpers it imports.
export const SWEEP_SHARED = ["scripts/verify/lock.mjs", "scripts/verify/process-group.mjs"];

// What the docs' screenshot script (`apps/docs/scripts/screenshots.mjs`) imports from the UI's gallery sweep (its browser
// and dev server helpers) and takes from `scripts/verify/` (the heavy-step lock).
export const DOCS_RUNS_UI_GALLERY = ["packages/ui/scripts/gallery-browser.mjs", ...SWEEP_SHARED];

// `protocol.generated.ts` is written by a daemon test from the Rust types (`protocol/bindings.rs`) and re-exported
// by `protocol.ts`, through which the UI reads it. The desktop shell is not a consumer: it does not depend on the
// daemon crate and talks to the daemon only over its WebSocket.
export const WIRE_PROTOCOL = ["apps/daemon/src/protocol/", "packages/ui/src/protocol.ts", "packages/ui/src/protocol.generated.ts"];

// The protocol schema, `contracts/protocol/*.schema.json`, is written by a daemon test from the Rust types
// (`protocol/schema.rs`), which fails when it is stale; `contracts/protocol/released/` is the snapshot of the last
// release that the daemon's compatibility guard (`protocol/compatibility/`) compares it with. The iOS
// app's wire types (`apps/ios/Packages/OctoboardKit/Sources/OctoboardProtocol/*.generated.swift`) are generated from it,
// holding them to every release of the generation, whose snapshots the app keeps in `apps/ios/protocol-baseline/`
// (selected by the app's own rule); nothing is compared while the schema's generation is ahead of every release, and
// a test of the app's scripts fails when they are stale.
export const PROTOCOL_SCHEMA = ["contracts/protocol/"];
export const DIRECT_BUILD_INPUTS = ["packages/ui/scripts/generate-licenses.mjs", "apps/ios/project.yml"];
export const DIRECT_READS_PROTOCOL = ["contracts/protocol/control-output.schema.json"];
export const WORKER_READS_DIRECT = ["contracts/direct/v1/vectors.json"];
// The JS relay and Rust device check the same WebSocket frame, origin and flow-control cases.
export const RELAY_READS_DEVICE = ["packages/mcp-device/testdata/relay_cases.json"];
export const RUNTIME_READS_DEPLOYMENT = [
  ".github/workflows/coolify.yml",
  "apps/mcp-relay/src/protocol.mjs",
];
export const RUNTIME_READS_BINDINGS = [
  "apps/direct-worker/deployment/vps.json",
  "apps/push-worker/deployment/vps.json",
  "apps/mcp-relay/deployment/vps.json",
];
export const DAEMON_READS_DIRECT = ["contracts/direct/v1/vectors.json", "contracts/direct/v1/management.json", "contracts/direct/v1/default-origin.txt"];

// The signing vectors of the push contract, which a test of the push service holds its own signatures to.
export const PUSH_READS_CONTRACT = ["contracts/push/v1-vectors.json"];
export const WEB_READS_PUSH = ["apps/push-worker/src/limits.mjs"];

// Markdown the daemon reads with `include_str!`, which the daemon rule's Markdown exclusion would otherwise leave
// unchecked: the agent instructions compiled into the compatibility sources, the built-in orchestration plugin's skill,
// and the protocol document, whose table of each role's tools a test (`session_tools/catalogue/tests.rs`) compares with
// the catalogues. `scope.test.mjs` fails when a Markdown file a package reads that way is not named.
export const DAEMON_READS_MARKDOWN = [
  "apps/daemon/PROTOCOL.md",
  "apps/daemon/src/adapter/claude/compatibility.md",
  "apps/daemon/src/adapter/codex/compatibility.md",
  "apps/daemon/src/extensions/built_in/orchestration/skills/orchestrate-child-sessions/SKILL.md",
];

// Files another package reads: from disk in a test, or through its bundler's imports. Found by searching for
// `include_str!`, `readFileSync(new URL(...))`, relative imports and relative paths that leave a package root;
// `scope.test.mjs` fails when a new read of that kind is not named here.
// Daemon tests parse the UI's language list (`interface_language.rs`) and hold the copies the sign-in callback page
// keeps to the UI's window words and surface colours (`connectors/callback_page.rs`).
export const DAEMON_READS_UI = ["packages/ui/src/i18n/languages.ts", "packages/ui/src/i18n/platformTerms.ts", "packages/ui/src/styles/surfaces.css"];
// A UI test (`bundleLocalizations.test.ts`) compares the bundle's languages with the shell's Info.plist template, and
// another (`commandLineTool.test.ts`) holds the directories the command-line tool's row names to the ones the shell
// links in. A third (`sshDestination.test.ts`) holds the remote form's default SSH port and key file to the shell's.
// A desktop script test (`installer-hooks.test.mjs`) reads the UI's language list and the names of its message
// catalogs, to hold the Windows installer's languages to the UI's.
export const DESKTOP_READS_UI = ["packages/ui/src/i18n/languages.ts", "packages/ui/src/i18n/messages/"];
export const UI_READS_NATIVE = ["apps/desktop/src-tauri/Info.template.plist", "apps/desktop/src-tauri/src/command_line/macos.rs", "apps/desktop/src-tauri/src/remote/ssh.rs", "apps/desktop/src-tauri/src/remote/ssh_config.rs"];
// Desktop script tests read the native permission catalogs, the template and the macOS overlay's bundle resource
// mappings (`native-localizations.test.mjs`), and the Windows installer hooks with the base and Windows configurations
// whose shipped files the hooks list (`installer-hooks.test.mjs`), which also holds the registry key and the argument
// the hooks name to the shell's own (`launch_at_login/windows.rs`, `menu/jump_list.rs`), and the argument and status
// of the clean-up before the uninstall (`system_changes/headless.rs`).
export const DESKTOP_READS_NATIVE = ["apps/desktop/src-tauri/src/launch_at_login/windows.rs", "apps/desktop/src-tauri/src/menu/jump_list.rs", "apps/desktop/src-tauri/src/system_changes/headless.rs", "apps/desktop/src-tauri/localizations/", "apps/desktop/src-tauri/Info.template.plist", "apps/desktop/src-tauri/tauri.macos.conf.json", "apps/desktop/src-tauri/tauri.conf.json", "apps/desktop/src-tauri/tauri.windows.conf.json", "apps/desktop/src-tauri/windows/installer-hooks.nsh"];
// A daemon test (`platform/build_files.rs`) holds the name the Windows installer hooks give a file they move aside to
// the one the daemon removes, and another (`self_update/tests.rs`) holds the daemon's update key to the updater's. The
// daemon compiles the app icon into the page its connector sign-in callback serves (`include_bytes!` in
// `connectors/callback_page.rs`).
export const DAEMON_READS_NATIVE = ["apps/desktop/src-tauri/windows/installer-hooks.nsh", "apps/desktop/src-tauri/tauri.conf.json", "apps/desktop/src-tauri/icons/128x128.png"];
// A desktop shell test (`system_changes/daemon.rs`) reads the bodies of the daemon's clean-up routes that a daemon test
// (`coordinator/system_changes/wire.rs`) writes them as, and others (`sidecar/mod.rs`) hold the shell's copies of the
// clean-up run option and the instance lock's exit status to the values daemon tests (`cli/mod.rs`,
// `instance_lock.rs`) pin in `shell_contract.json`.
export const NATIVE_READS_DAEMON = ["apps/daemon/testdata/system_changes_wire.json", "apps/daemon/testdata/shell_contract.json"];
// A website test (`install-script.test.ts`) holds the install script's public key to the updater's.
export const WEB_READS_NATIVE = ["apps/desktop/src-tauri/tauri.conf.json"];
// The same test holds the example systemd unit's port to the configured server port, and checks the install script's
// signature verification against the daemon's signed self-update fixtures.
export const WEB_READS_DAEMON = ["apps/daemon/dist/systemd/octoboardd.service", "apps/daemon/testdata/self_update/"];
// A website test (`site-seo.test.ts`) checks that every docs page the website links to exists in every language, so it
// reads the docs' content directory.
export const WEB_READS_DOCS = ["apps/docs/src/content/docs/"];
// The same test builds its release manifests with the desktop release scripts' own builder.
export const WEB_IMPORTS_DESKTOP = ["apps/desktop/scripts/release-manifest.mjs"];
// A UI test (`appConfig.test.ts`) holds `config/app.json` to the license.
export const UI_READS_ELSEWHERE = ["LICENSE", "contracts/direct/v1/default-origin.txt"];
// UI tests (`daemonCodes.test.ts`, `fixtureProviders.test.ts`) read the provider modules' sources, where each provider
// declares its codes and facts; `useAppExit.test.ts` runs the restart and quit cases the daemon's checks run too, and `sessions/order.test.ts` the transfer scope cases.
// RemoteAccessSection.test.tsx checks the same access paths and permissions as the daemon.
export const UI_READS_DAEMON = ["apps/daemon/testdata/access_controls_cases.json", "apps/daemon/src/providers/", "apps/daemon/testdata/restart_impact_cases.json", "apps/daemon/testdata/quit_holders_cases.json", "apps/daemon/testdata/blank_prompt_cases.json", "apps/daemon/testdata/transfer_scope_cases.json", "apps/daemon/testdata/connector_field_cases.json", "apps/daemon/testdata/model_family_cases.json", "apps/daemon/testdata/session_account_cases.json", "apps/daemon/testdata/session_title_cases.json", "apps/daemon/testdata/opening_account_cases.json"];
// A UI module (`settings/AboutSection.tsx`) inlines the app icon into the UI bundle, and so into the preview of the app
// the website ships.
export const UI_IMPORTS_NATIVE = ["apps/desktop/src-tauri/icons/128x128.png"];
// The desktop's settings search index, which a test of the iOS app's scripts runs.
export const IOS_SETTINGS_SEARCH = "packages/ui/src/settings/settingsSearch.ts";
// The desktop's session status glyph, which the iOS app's generator renders for each status into the app's glyphs.
export const IOS_STATUS_GLYPHS = "packages/ui/src/components/status/StatusIcon.tsx";
// The desktop's session status order and shown statuses, which a test of the iOS app's scripts runs the app's case
// table through (`session-order.test.mjs`).
export const IOS_SESSION_ORDER = ["packages/ui/src/sessions/order.ts", "packages/ui/src/sessions/sessionStatus.ts"];
// The desktop's calculation of a session's context use, which generates the case table of the iOS app's port
// (`context-usage-cases.mjs`), held to a fresh run by a test of its scripts (`context-usage-cases.test.mjs`).
export const IOS_CONTEXT_USAGE = "packages/ui/src/sessions/contextUsage.ts";
// The desktop tooltip rules used to generate the iOS session mark case table (session-mark-cases.mjs).
export const IOS_SESSION_MARK = "packages/ui/src/sessions/sessionModel.ts";
// What the desktop draws and says of an account's usage in a picker, which generates the case table of the iOS app's port
// (`apps/ios/scripts/account-usage-cases.mjs`), held to a fresh run by a test of the app's scripts
// (`account-usage-cases.test.mjs`).
export const IOS_ACCOUNT_USAGE = ["packages/ui/src/quota/accountUsage.tsx", "packages/ui/src/accounts/quotaFormat.ts"];
// The desktop composer's live Markdown, which the iOS app's generator runs, with `@lezer/markdown` as it configures it,
// into the case table of the app's Markdown ports (`markdown-cases.mjs`), and a test of its scripts holds that table to
// (`markdown-cases.test.mjs`). A new version of the parser changes the lock file, which selects the app's scripts too.
export const IOS_LIVE_MARKDOWN = "packages/ui/src/composer/editor/liveMarkdown.ts";
// The order the desktop writes a session's messages in and the time it shows a wait to end at, which generate the iOS app's
// case table of them (`apps/ios/scripts/queue-cases.mjs`), held to a fresh run by a test of the app's scripts
// (`queue-cases.test.mjs`).
export const IOS_MESSAGE_QUEUE = ["packages/ui/src/composer/writeOrder.ts", "packages/ui/src/store/boxWaits.ts"];
// The desktop's web addresses in a terminal, which generate the case table of the iOS app's port
// (`apps/ios/scripts/terminal-link-cases.mjs`), held to a fresh run by a test of the app's scripts
// (`terminal-link-cases.test.mjs`).
export const IOS_TERMINAL_LINKS = "packages/ui/src/terminal/links/terminalLinks.ts";
// The desktop's Markdown in short texts and in descriptions, run the same way into the case table of the app's port
// (`text-markdown-cases.mjs`, `text-markdown-cases.test.mjs`).
export const IOS_TEXT_MARKDOWN = ["packages/ui/src/format/textMarkdown.ts", "packages/ui/src/viewer/markdown/documentPlugins.ts"];
// The desktop's failure classification and issue report, which generate the iOS app's case tables
// (`apps/ios/scripts/error-cases.mjs`), held to a fresh run by a test of the app's scripts (`error-cases.test.mjs`).
export const IOS_ERROR_PORTS = [
  "packages/ui/src/errors/errorRecovery.ts",
  "packages/ui/src/errors/issueReport.ts",
  "packages/ui/src/errors/errorText.ts",
  "packages/ui/src/errors/codedError.ts",
  "packages/ui/src/errors/codes.ts",
];
// The iOS app's generator (`apps/ios/scripts/generate.mjs`) loads the UI's catalogs, with what they import (the providers'
// modules, the application configuration's reader and the platform words), and the providers' marks and colours, and resolves
// HeroUI's theme, whose accent the app takes, through the UI's manifest. Its copies of the viewer's code palettes, diff
// fills and image types (`apps/ios/scripts/code-theme.mjs`) are held to the viewer's modules, and to the Shiki themes the
// UI's manifest pins, by a test of its scripts. Its session status glyphs (`apps/ios/scripts/status-glyphs.mjs`) are
// rendered from the desktop's `StatusIcon`, executing every module it imports, and read the stylesheets declaring their
// animations and colour tokens.
export const IOS_READS_UI = [...new Set([
  "packages/ui/package.json",
  "packages/ui/src/appConfig.ts",
  // The generator reads the daemon codes' records (`errors/codes.ts`: fixed words, variants, the params naming an
  // account, nesting) into `DaemonCodes.json`, executing what that module imports.
  "packages/ui/src/agents/conversationId.ts",
  "packages/ui/src/agents/providers.ts",
  "packages/ui/src/errors/causes.ts",
  "packages/ui/src/errors/codedError.ts",
  "packages/ui/src/errors/codes.ts",
  "packages/ui/src/i18n/catalog.ts",
  "packages/ui/src/i18n/isolate.ts",
  "packages/ui/src/i18n/languages.ts",
  "packages/ui/src/i18n/platformTerms.ts",
  "packages/ui/src/i18n/messages/",
  "packages/ui/src/providers/",
  "packages/ui/src/viewer/code/codeTheme.ts",
  "packages/ui/src/viewer/content.ts",
  // The iOS app's settings search index is checked against the desktop's (`settings-search-index.test.mjs`), which
  // executes `settingsSearch.ts` with every module it imports.
  ...uiImportClosure(root, [IOS_SETTINGS_SEARCH]),
  ...uiImportClosure(root, [IOS_STATUS_GLYPHS]),
  ...uiImportClosure(root, IOS_SESSION_ORDER),
  ...uiImportClosure(root, [IOS_CONTEXT_USAGE]),
  ...uiImportClosure(root, [IOS_SESSION_MARK]),
  ...uiImportClosure(root, IOS_ACCOUNT_USAGE),
  ...uiImportClosure(root, [IOS_LIVE_MARKDOWN, "packages/ui/src/composer/editor/listEditing.ts"]),
  "packages/ui/src/composer/editor/composerEditor.css",
  ...uiImportClosure(root, IOS_TEXT_MARKDOWN),
  ...uiImportClosure(root, IOS_ERROR_PORTS),
  ...uiImportClosure(root, IOS_MESSAGE_QUEUE),
  ...uiImportClosure(root, [IOS_TERMINAL_LINKS]),
  "packages/ui/src/style.css",
  "packages/ui/src/components/status/statusGlyphs.css",
  "packages/ui/src/primitives/Spinner.css",
  "packages/ui/src/styles/surfaces.css",
  "packages/ui/src/styles/palette.css",
])];
// The same generator maps language tags to Apple's localization identifiers with the desktop scripts' function, which a
// test of the app's scripts (`apple-localization.test.mjs`) also holds the app's own copy to.
// The protocol generator orders the release snapshots of its baseline with the release scripts' version order.
export const IOS_IMPORTS_DESKTOP = ["apps/desktop/scripts/native-localizations.mjs", "apps/desktop/scripts/release-manifest.mjs"];
// The app's project takes the desktop application's icon, and a Swift test holds the app's copies of the commands that
// change a remote user's authorized keys to the desktop application's (`AuthorizedKeysParityTests`). Another runs the case
// table of the loopback addresses both forward (`LoopbackAddressCasesTests`).
export const IOS_READS_NATIVE = ["apps/desktop/src-tauri/icons/AppIcon.icon/", "apps/desktop/src-tauri/src/remote/authorized_keys.rs", "apps/desktop/src-tauri/testdata/loopback_address_cases.json"];
// The brand lockup the app's generator cuts the launch screen's logo from (`apps/ios/scripts/launch-logo.mjs`), and what a
// test of the app's scripts holds the launch screen's taglines to: the website's slogan in each language.
export const IOS_READS_BRANDING = ["assets/branding/logo-brand-h.png"];
export const IOS_READS_WEB = ["apps/web/i18n/locales/"];
// The daemon's case tables a Swift test of the iOS app runs too (`ConnectorFieldCasesTests` the connector field cases,
// `QueueTransferTests` the transfer scope cases, `OpeningAccountCasesTests` the opening account cases,
// `ScheduledTasksTests` the blank prompt cases), each read by `#filePath` from the test's own source.
export const IOS_READS_DAEMON = ["apps/daemon/testdata/session_title_cases.json", "apps/daemon/testdata/connector_field_cases.json", "apps/daemon/testdata/transfer_scope_cases.json", "apps/daemon/testdata/opening_account_cases.json", "apps/daemon/testdata/blank_prompt_cases.json"];
// A verify test (`rerun.test.mjs`) reads the reporter that shares `REPORT_ENV` with `rerun.mjs`.
export const VERIFY_READS_UI = ["packages/ui/src/test/failedFilesReporter.ts"];
export const VERIFY_READS_CRATES = ["apps/daemon/Cargo.toml", "apps/desktop/src-tauri/Cargo.toml", "packages/direct/Cargo.toml", "packages/mcp-device/Cargo.toml", "apps/mcp-authority/Cargo.toml"];
// A verify test (`scope.test.mjs`) imports the iOS app's status glyph generator, with what it imports, to hold
// `IOS_READS_UI` to the UI sources it names.
export const VERIFY_READS_IOS = ["apps/ios/scripts/status-glyphs.mjs", "apps/ios/scripts/brand-assets.mjs"];

// The registered writes check (`registered-writes.mjs`), a step of every plan, holds each exception of the crates'
// registrations to the product doc section that states it, so that document counts although it is Markdown under
// `docs/`: a change to it alone would otherwise run nothing, and renaming the section would pass its own push. The
// check fails on a document an exception names that is not listed here.
export const VERIFY_READS_DOCS = ["docs/product/launching-agents.md", "docs/product/files-octoboard-owns.md"];

export const ALL_PACKAGES = ["verify", "ui", "web", "docs", "desktop", "daemon", "native", "ios", "push", "direct-contracts", "direct", "direct-worker", "worker-runtime", "mcp-relay", "mcp-device", "mcp-authority"];
// The iOS app counts as a JavaScript package too: its generator and build scripts are linted, and the generator loads the
// UI's modules through Vite.
const JS_PACKAGES = ["verify", "ui", "web", "docs", "desktop", "ios", "push", "direct-contracts", "direct", "direct-worker", "worker-runtime", "mcp-relay"];
export const RUST_PACKAGES = ["daemon", "native", "direct", "mcp-device", "mcp-authority"];

// `match` entries are a prefix (ending in "/"), an exact path or a RegExp. A source rule names its own
// directory with a pattern that leaves Markdown out, since documentation is read by no check.
const notMarkdown = (prefix) => new RegExp(`^${prefix.replaceAll("/", "\\/")}(?!.*\\.md$)`);

export const RULES = [
  // `scripts/verify/heavy.mjs` is run by the UI's test scripts and the root Rust and Windows scripts, but selects
  // only the verify package: `heavy.test.mjs` covers the wrapper on its own, and selecting the UI and all crates
  // for it would run their full suites in a quick run whenever it changes.
  { match: ["scripts/verify/", "scripts/verify.mjs", "scripts/hooks/", "scripts/lib/", "scripts/format-staged.mjs", "scripts/pre-push.mjs"], consumers: ["verify"], why: "the verification command, the hook scripts, the shared script libraries and their tests (the two top-level hook paths are forwarding stubs for older installed hooks)" },
  { match: [notMarkdown("packages/ui/")], consumers: ["ui"], why: "the UI package" },
  { match: [notMarkdown("packages/mcp-device/")], consumers: ["daemon", "mcp-device", "mcp-authority"], why: "the daemon terminates tunneled TLS and shares device proofs with the registry" },
  { match: [notMarkdown("apps/mcp-authority/")], consumers: ["mcp-authority"], why: "the private MCP registry" },
  { match: [notMarkdown("packages/direct/")], consumers: ["ios", "direct"], why: "the shared Rust transport and its iOS packaging script" },
  { match: [notMarkdown("apps/web/")], consumers: ["web"], why: "the website" },
  // The docs' pages are Markdown the docs build reads, so its content directory is matched whole.
  { match: [notMarkdown("apps/docs/"), "apps/docs/src/content/"], consumers: ["docs"], why: "the documentation site, its Markdown pages included" },
  { match: [notMarkdown("apps/daemon/")], consumers: ["daemon"], why: "the daemon crate" },
  { match: [notMarkdown("apps/desktop/src-tauri/")], consumers: ["native"], why: "the desktop shell crate" },
  { match: ["apps/desktop/scripts/"], consumers: ["desktop"], why: "the desktop build and release scripts and their tests" },
  { match: [notMarkdown("apps/ios/")], consumers: ["ios"], why: "the iOS app: its Swift sources, project manifest, String Catalog and scripts" },
  { match: RUNTIME_READS_BINDINGS, consumers: ["verify", "worker-runtime"], why: "the Compose parity tests read the runtime binding list of each service" },
  { match: RUNTIME_READS_DEPLOYMENT, consumers: ["verify", "push", "direct-worker", "worker-runtime", "mcp-relay"], why: "the portable packager validates the relay settings and the deployment tests check the automatic deployment workflow" },
  { match: [notMarkdown("packages/worker-runtime/")], consumers: ["push", "direct-worker", "worker-runtime", "mcp-relay"], why: "the portable packager and VPS boundary are shared by all independently deployed Workers" },
  { match: [notMarkdown("apps/mcp-relay/")], consumers: ["mcp-relay", "worker-runtime"], why: "the MCP relay, its TCP ingress and portable package" },
  { match: [notMarkdown("apps/direct-worker/")], consumers: ["direct-worker", "worker-runtime"], why: "the Direct rendezvous service and portable package checks that bundle its sources and bindings" },
  { match: RELAY_READS_DEVICE, consumers: ["verify", "mcp-relay", "worker-runtime"], why: "the relay checks the device tunnel protocol cases" },
  { match: WORKER_READS_DIRECT, consumers: ["verify", "direct-worker", "worker-runtime"], why: "the rendezvous service checks signed exchanges and refusals" },
  { match: [notMarkdown("apps/push-worker/")], consumers: ["push", "worker-runtime"], why: "the push service and portable package checks that bundle its sources and bindings" },
  { match: ["apps/desktop/package.json"], consumers: ["desktop", "native", "ui"], builds: ["ui"], why: "its scripts are the desktop scripts' commands, `tauri.conf.json` runs them as the shell's build commands, and its version is the application's, which the shell's build script checks and the UI's `vite.config.ts` builds in as the page's own version" },

  // Cargo features unify across workspace members, so a member manifest can affect every crate.
  { match: ["Cargo.toml", "Cargo.lock", "rust-toolchain.toml", "rustfmt.toml", "clippy.toml", ".cargo/", /\/Cargo\.toml$/], consumers: RUST_PACKAGES, why: "the Cargo workspace, its feature set and toolchain are shared by all crates" },
  { match: ["pnpm-lock.yaml", "pnpm-workspace.yaml", "patches/", "eslint.config.mjs", "packages/ui/eslint.layers.mjs", "scripts/eslint/"], consumers: JS_PACKAGES, why: "dependency versions and the lint rules apply to every JavaScript package; the UI's layering blocks are spread into the root lint configuration, and the local rules in `scripts/eslint/` are loaded by it as plugins" },
  { match: ["package.json"], consumers: ALL_PACKAGES, why: "holds the scripts of every package, including `test:rust`, and the shared dev dependencies" },
  { match: ["scripts/lib/git.mjs"], consumers: ["verify", "ui", "desktop", "ios"], why: "imported by `scripts/verify.mjs`, `scripts/hooks/*.mjs`, `scripts/verify/tree.mjs` and `scripts/lib/env.mjs` (so by the UI's `vite.config.ts` too), by the desktop release publishing script, and by the iOS app's scripts" },
  { match: ["scripts/lib/env.mjs", "scripts/lib/env.d.mts"], consumers: ["verify", "ui", "desktop", "ios"], why: "imported by `scripts/verify/lock.mjs`, `packages/ui/vite.config.ts` and the desktop and iOS release scripts" },
  { match: ["scripts/cargo.mjs"], consumers: ["verify", ...RUST_PACKAGES], why: "the command the Rust check steps run (and the Linux CI job), linted with the scripts" },
  { match: ["scripts/lib/windows-toolchain.mjs"], consumers: ["verify", "desktop", ...RUST_PACKAGES], why: "imported by `scripts/cargo.mjs`, which every Rust check step runs, and by the desktop release script, which checks the Windows cross-check's toolchain before preparing a version" },
  { match: ["scripts/verify/environment.mjs"], consumers: ["verify", "desktop"], why: "verification entry points and foreign Git fixtures, including desktop release tests, refuse inherited repository locations" },
  { match: ["scripts/sync-identity.mjs", "scripts/sync-identity.test.mjs"], consumers: ["verify"], why: "generates and checks the LICENSE and Cargo author fields from config/app.json" },
  { match: ["scripts/fetch-conpty.mjs", "scripts/fetch-conpty.test.mjs"], consumers: ["verify", "desktop"], why: "fetches the bundled ConPTY the Windows daemon tests and CI run on, tested with the scripts; the desktop Windows release scripts and the installer hooks test import it (`windows-release.mjs` and `installer-hooks.test.mjs` take the installer layout from it), so their tests run too" },
  { match: [".githooks/"], consumers: ["verify"], why: "the hook entry point is exercised by the pre-push tests; nothing else reads it" },
  { match: [".gitignore"], consumers: ["verify"], why: "decides which files the working-tree snapshot (`tree.mjs`) counts; no other check reads it" },
  { match: [/^config\/(?!holder-floor\.txt$)/], consumers: ALL_PACKAGES, builds: ["ui"], why: "`config/app.json` is the product identity every package reads, and `vite.config.ts` bakes it into the UI build" },

  { match: ["config/holder-floor.txt"], consumers: ["verify", "ui", "desktop", "daemon"], builds: ["ui"], why: "the daemon compiles in the holder floor, the desktop release scripts read it for validation and publishing, and `vite.config.ts` builds it into the UI as `__OCTOBOARD_HOLDER_FLOOR__`" },

  // Nothing local reads these. Listed so that they do not fall through to "unknown".
  { match: ["docs/", ".claude/", ".agents/", ".codex/", "assets/branding/", ".github/", "CLAUDE.md", "AGENTS.md", ".env.local.example", ".env.secret.example"], consumers: [], why: "documentation, agent files, brand assets, CI definitions and the templates of the machine-local and release-credential files (`scripts/lib/env.mjs` reads the files, not their templates) are read by no local check" },

  // Cross-package reads. Each also selects `verify`, whose tests check that the paths named here exist.
  { match: [...WEB_IMPORTS_FROM_UI, ...WEB_PREVIEW_INPUTS, ...WEB_RESOLVES_UI], consumers: ["verify", "ui", "web"], why: "the website imports these modules, builds its preview from them, or resolves the package through its `exports` map" },
  { match: DOCS_IMPORTS_FROM_UI, consumers: ["verify", "ui", "docs"], why: "the docs build their locale table from the UI's language list, resolved through its `exports` map" },
  { match: DOCS_RUNS_UI_GALLERY, consumers: ["verify", "ui", "docs"], why: "the docs' screenshot script, run by hand, imports the gallery sweep's browser and dev server helpers" },
  { match: DOCS_READS_WEB, consumers: ["verify", "web", "docs"], why: "the docs import the website's logo and wordmark, and a docs test reads the website's redirect, address and download modules, its navigation labels and the install script" },
  { match: DOCS_READS_DAEMON, consumers: ["verify", "daemon", "docs"], why: "a docs test reads the uninstall command's quoted facts and the one-letter options the docs list, which daemon tests hold to the source" },
  { match: DOCS_READS_NATIVE, consumers: ["verify", "native", "docs"], why: "a docs test reads the desktop application's identifier, installer hooks and quoted paths" },
  { match: WIRE_PROTOCOL, consumers: ["verify", "ui", "daemon"], why: "the wire protocol is kept in step across the daemon and the UI: the UI reads the generated types, which the daemon writes from its own, and a UI test (`daemonCodes.test.ts`) reads the daemon's code registry from `protocol/codes.rs`" },
  { match: PROTOCOL_SCHEMA, consumers: ["verify", "daemon", "ios"], why: "the protocol schema is written by a daemon test from the daemon's types, and the same test fails when it is stale; the compatibility guard reads it and its release snapshot; the iOS app's wire types are generated from it, and a test of the app's scripts fails when they are stale" },
  { match: [notMarkdown("contracts/direct/")], consumers: ["direct-contracts"], why: "the Direct contract generator, schema, fixtures and their tests" },
  { match: ["contracts/direct/v1/vectors.json"], consumers: ["verify", "ios", "direct"], why: "the Direct endpoints test the signed peer fixtures over the native transport" },
  { match: DIRECT_BUILD_INPUTS, consumers: ["verify", "ios", "direct"], why: "the Direct archive builder reads the iOS deployment target and imports the Cargo license collector" },
  { match: DIRECT_READS_PROTOCOL, consumers: ["verify", "direct-contracts"], why: "the Direct protocol tests validate the management examples against the generated output schema" },
  { match: ["contracts/direct/v1/management.json"], consumers: ["verify", "ui"], why: "the Access gallery and interaction tests use the Direct management replies" },
  { match: DAEMON_READS_DIRECT, consumers: ["verify", "daemon"], why: "the daemon includes the default origin and its tests read the Direct peer vectors, render the management replies and check the authorization cases" },
  { match: PUSH_READS_CONTRACT, consumers: ["verify", "daemon", "ios", "push", "worker-runtime"], why: "the daemon, iOS client and push service check the shared signing vectors" },
  { match: DESKTOP_CONTRACT, consumers: ["verify", "ui", "native"], why: "the UI side of the contract with the desktop shell" },
  { match: SWEEP_SHARED, consumers: ["verify", "ui"], why: "the UI's gallery sweep, which its tests run, imports it" },
  { match: DAEMON_READS_UI, consumers: ["verify", "ui", "daemon"], why: "a daemon test parses it" },
  { match: UI_READS_DAEMON, consumers: ["verify", "ui", "daemon"], why: "a UI test reads them" },
  { match: UI_READS_NATIVE, consumers: ["verify", "ui", "native"], why: "a UI test reads it" },
  { match: ["apps/ios/project.yml", "apps/ios/scripts/push-config.mjs", ".env.production"], consumers: ["desktop", "ios"], why: "the desktop sidecar and TestFlight share the public push settings and iOS app ID" },
  { match: DESKTOP_READS_UI, consumers: ["verify", "ui", "desktop"], why: "a desktop script test holds the installer's languages to the UI's language list and catalogs" },
  { match: DESKTOP_READS_NATIVE, consumers: ["verify", "desktop", "native"], why: "desktop script tests read the native permission catalogs, template, the macOS bundle resource mappings, and the Windows installer hooks with the configurations whose files they list" },
  { match: DAEMON_READS_NATIVE, consumers: ["verify", "daemon", "native"], why: "read by the daemon (include_str!/include_bytes! or a test)" },
  { match: NATIVE_READS_DAEMON, consumers: ["verify", "daemon", "native"], why: "desktop shell tests read the bodies a daemon test writes and the values daemon tests pin for the shell" },
  { match: WEB_READS_NATIVE, consumers: ["verify", "web", "native"], why: "a website test holds the install script's key to the updater's" },
  { match: WEB_READS_PUSH, consumers: ["verify", "web", "push"], why: "the website checks its privacy disclosures against the push service retention periods" },
  { match: WEB_READS_DAEMON, consumers: ["verify", "web", "daemon"], why: "a website test holds the example unit's port to the install script's and verifies the daemon's signed update fixtures" },
  { match: WEB_READS_DOCS, consumers: ["verify", "web", "docs"], why: "a website test checks that every docs page the website links to exists in every language" },
  { match: WEB_IMPORTS_DESKTOP, consumers: ["verify", "web", "desktop"], why: "a website test imports the release manifest builder" },
  { match: UI_READS_ELSEWHERE, consumers: ["verify", "ui"], why: "a UI test reads it" },
  { match: VERIFY_READS_UI, consumers: ["verify", "ui"], why: "a verify test reads it" },
  { match: VERIFY_READS_CRATES, consumers: ["verify"], why: "the quick selection test checks each crate's test targets against its manifest" },
  { match: VERIFY_READS_IOS, consumers: ["verify", "ios"], why: "a verify test imports it" },
  { match: VERIFY_READS_DOCS, consumers: ["verify"], why: "the registered writes check reads the section each registered exception names in it" },
  { match: IOS_READS_UI, consumers: ["verify", "ui", "ios"], why: "the iOS app's String Catalog of shared strings, its daemon codes' records, its agent marks and colours, its accent colour and its session status glyphs are generated from them, its copies of the viewer's code palettes are held to them, its settings search index is checked against the desktop's, which a test of its scripts runs with every module it imports, its session order's case table is run through the desktop's order, its account usage's case table through the desktop's, its Markdown ports' case table through the desktop composer's live Markdown, and its failure classification's and issue report's case tables through the desktop's" },
  { match: IOS_IMPORTS_DESKTOP, consumers: ["verify", "desktop", "ios"], why: "the iOS app's generators import its language-tag mapping and its release version order, and a test of its scripts holds the app's copy of the mapping to it" },
  { match: IOS_READS_DAEMON, consumers: ["verify", "daemon", "ios"], why: "the daemon's checks and a Swift test of the iOS app run the same case table" },
  { match: IOS_READS_BRANDING, consumers: ["verify", "ios"], why: "the iOS app's launch screen logo is cut from it" },
  { match: IOS_READS_WEB, consumers: ["ios"], why: "a test of the iOS app's scripts holds the launch screen's taglines to the website's slogans" },
  { match: IOS_READS_NATIVE, consumers: ["verify", "native", "ios"], why: "the iOS app's project takes the desktop application's icon, and a test of the app holds its authorized-keys commands to the desktop application's, and another runs the desktop application's case table of loopback addresses" },
  { match: UI_IMPORTS_NATIVE, consumers: ["verify", "ui", "web"], builds: ["ui"], why: "the UI bundle inlines it, and the website's preview of the app is built from that bundle" },
  { match: DAEMON_READS_MARKDOWN, consumers: ["verify", "daemon"], why: "read by the daemon with `include_str!`, compiled in or as a test's input" },

  // The UI build runs only for changes to what it reads besides `src/`. The gallery and benchmark
  // scripts and pages are not among them, and the website's preview build has no step of its own.
  { match: ["packages/ui/vite.config.ts", "packages/ui/index.html", "packages/ui/typography.mjs", "packages/ui/scripts/generate-licenses.mjs", "packages/ui/package.json", "packages/ui/tsconfig.json", "packages/ui/tsconfig.app.json", "Cargo.lock", "pnpm-lock.yaml", "scripts/lib/env.mjs", "scripts/lib/git.mjs"], consumers: [], builds: ["ui"], why: "the inputs of `pnpm build` of the UI: the bundler configuration, the page, and the lock files and manifests the license generator reads" },
];

export const matches = (matcher, file) => matcher instanceof RegExp ? matcher.test(file) : matcher.endsWith("/") ? file.startsWith(matcher) : file === matcher;

export const matchingRules = (file) => RULES.filter((rule) => rule.match.some((matcher) => matches(matcher, file)));

export function planScope(files, { fullFiles = [] } = {}) {
  const packages = new Set();
  const builds = new Set();
  for (const file of files) {
    const hits = matchingRules(file);
    for (const rule of hits) {
      rule.consumers.forEach((name) => packages.add(name));
      rule.builds?.forEach((name) => builds.add(name));
    }
    if (hits.length === 0 && !file.endsWith(".md")) ALL_PACKAGES.forEach((name) => packages.add(name));
    // The message catalog's `menu.*` keys are read by the desktop shell's menu, but only a change to
    // one of those lines counts (the caller decides, from the diff).
    if (fullFiles.includes(file)) ["verify", "ui", "native"].forEach((name) => packages.add(name));
  }
  const selected = ALL_PACKAGES.filter((name) => packages.has(name));
  return {
    mode: selected.length === 0 && builds.size === 0 ? "unread" : "package",
    reason: selected.length === 0 && builds.size === 0 ? "no checked input changed" : `affected: ${selected.join(", ")}`,
    packages: selected, builds: [...builds],
  };
}
