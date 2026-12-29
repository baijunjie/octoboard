# Octoboard for iOS

The native iOS client, a SwiftUI app for iPhone and iPad (iOS 18 and later). Like every other client, it talks to
`octoboardd` (see [`../daemon/`](../daemon/README.md)) only over the protocol in
[`../daemon/PROTOCOL.md`](../daemon/PROTOCOL.md): each device in the app is a connection to one remote daemon.

This is the `@octoboard/ios` package in the repository's pnpm workspace; its scripts generate the Xcode project and
build and test the app.

See [Shipping Octoboard for iOS](../../docs/ios-testflight.md) for the TestFlight commands and release checklist.

## Requirements

- macOS with Xcode 26 or later (swift-format ships with it) and an iOS simulator runtime
  (`xcodebuild -downloadPlatform iOS`).
- XcodeGen: `brew install xcodegen`.
- The pinned Rust toolchain and the iOS standard libraries. Run `pnpm --filter @octoboard/direct targets:ios`
  after installing or changing toolchains. Project generation invokes the same locked builder as
  `pnpm --filter @octoboard/direct build:ios`. SwiftPM links the static XCFramework for arm64 devices and
  arm64 or x86_64 simulators. The app ships the dependency notices in `DirectLicenses.txt`.
- The workspace's Node dependencies: `pnpm install` at the repository root.

## First build and launch

Run these commands from the repository root:

- `pnpm --filter @octoboard/ios generate` — writes the generated inputs and `apps/ios/Octoboard.xcodeproj`. Run it
  again after pulling or after changing `project.yml`; then open the project in Xcode and run the `Octoboard` scheme.
- `pnpm --filter @octoboard/ios build` — builds the app for the simulator (`build -- --device` builds for a device).
- `pnpm --filter @octoboard/ios test` — runs the app's tests on an iPhone simulator: the newest one, or the one
  `OCTOBOARD_IOS_SIMULATOR` names (by name or UDID). Several sessions test at once on this machine, so use a simulator
  of your own (`xcrun simctl create <name> "iPhone 17 Pro"`) and delete it afterwards.
- `pnpm --filter @octoboard/ios test:ui` — runs the UI tests (XCUITest, the `OctoboardUITests` scheme) on the same
  simulator: they drive the debug build's screens in demo mode, one launch per test, and take several minutes, so
  `test` and `pnpm verify` leave them out. Run them after changing what a screen does. The test of a first connection's
  prompts runs only against a scratch SSH server (see the structure doc); without one it is skipped.
  Use the default text size for routine checks and screenshots. Only when explicitly requested, run
  `TEST_RUNNER_OCTOBOARD_LARGE_TEXT=1 pnpm --filter @octoboard/ios test:ui` to include large-text layout checks.
- `pnpm --filter @octoboard/ios test:packages` — runs the local package's tests on the Mac, without a simulator.
  It stages the Rust XCFramework before SwiftPM validates the package, then builds only the test product (every test target and the libraries they use): a plain `swift test` also builds the
  features layer, which uses SwiftUI that macOS lacks and is compiled by `build` and `test`.
- `pnpm --filter @octoboard/ios lint:swift` — checks the Swift sources with swift-format.
- `pnpm --filter @octoboard/ios test:scripts` — runs the tests of the generation and build scripts, including the
  check that the wire types match `contracts/protocol/`.
- `pnpm --filter @octoboard/ios generate:protocol` — regenerates the wire types after the protocol schema changed.
- `pnpm --filter @octoboard/ios generate:code-theme` — regenerates the code colours and image types copied from the UI's
  viewer after those changed.
- `pnpm --filter @octoboard/ios generate:taglines` — redraws the launch screen's taglines (`Launch/taglines.json`) after
  the website's slogan changed. Needs `brew install harfbuzz` and the fonts `apps/web/scripts/generate-og-images.py`
  downloads.
- `pnpm --filter @octoboard/ios generate:markdown-cases` — regenerates the desktop's results in the composer Markdown
  case table (`scripts/markdown-cases.json`) after a case was added or the desktop's editor or its Markdown parser
  changed.
- `pnpm --filter @octoboard/ios generate:text-markdown-cases` — the same for the Markdown of short texts
  (`scripts/text-markdown-cases.json`).
- `pnpm --filter @octoboard/ios generate:context-usage-cases` — regenerates the desktop's results in the context use
  case table (`scripts/context-usage-cases.json`) after a case was added or the desktop's calculation changed.
- `pnpm --filter @octoboard/ios generate:account-usage-cases` — regenerates the desktop's results in the case table of an
  account's usage bar (`scripts/account-usage-cases.json`) after a case was added or the desktop's rules changed.
- `pnpm --filter @octoboard/ios generate:queue-cases` — regenerates the desktop's results in the case table of the order
  a session's waiting messages are written in (`scripts/queue-cases.json`) after a case was added or the desktop's rules
  changed.
- `pnpm --filter @octoboard/ios generate:terminal-link-cases` — regenerates the desktop's results in the case table of
  the web addresses found in terminal text (`scripts/terminal-link-cases.json`) after a case was added or the desktop's
  rules changed.

The build and test scripts generate the project first and wait for the machine-wide heavy-step slot.

## Interactive simulator catalog

Build the Debug simulator app with `pnpm --filter @octoboard/ios build`. Double-click [Demo.command](Demo.command) in Finder or run `./apps/ios/Demo.command` from the repository root. Rebuild after changing the app. The launcher requires an iPhone 17 Pro simulator runtime, Node on the terminal path and the macOS Simulator app.

The first launch creates a dedicated simulator and records its UUID in `~/Library/Application Support/Octoboard-iOS-Demo/udid`. Later launches verify both the UUID and the name. A missing, renamed, unavailable or ambiguous device stops startup. If you intentionally deleted the simulator, move the stale UUID file aside before starting again. Never put another device's UUID there.

The launcher boots the simulator, installs the local Debug build, opens the interactive Toast gallery and opens a Simplified Chinese catalog in the default Mac browser. Keep the Terminal window open. Use the printed URL to reopen the page, or press Control-C to stop the server and run the launcher again for a new URL. The one-time server address and bearer token are private to this run. Only loopback requests with the matching host, origin and token can launch a preset.

Search by name or action, select a category or replay a scene. The appearance controls change the simulator and restart the scene. Keep the app theme set to System. The regular demo button returns to the session list. Each launch replaces the running app, including unsaved input, while local preferences can persist. All presets use scripted devices. Leave the simulator dedicated to demos and do not add real devices, credentials or connections.

The catalog covers Toasts, sheets and approvals, session queues, question cards, reports, terminals, files and Git changes, processes, memory, schedules, accounts and connection failures. Text-only routes describe taps for screens without a launch preset. System permissions and notification banners depend on simulator settings. Real SSH authentication, host keys and device migration are outside this catalog.

## Editable device demo

Launch a Debug simulator build with `-demo YES -demoSavedLaptop YES -demoLanguage zh-CN` to edit the laptop
in the Devices tab. Omit `-resetState`. This mode uses a separate device file and keychain service, in-memory
settings and scripted laptop connections. It blocks SSH even after address changes. A missing laptop is
created on launch, and an existing record keeps its edits. The build server has no saved form.

For offline connection checks, add `-demoOpenDevice YES` to the editable device demo and use one of these options.

- `-demoSnapshotDelay 15` shows the laptop loading toast until Sessions opens.
- `-demoConnection connecting` keeps the attempt pending. Tap the progress row, keep connecting, then tap it
  again and cancel. The toast disappears and the laptop stays saved.
- `-demoConnection disconnected -demoSnapshotDelay 10` shows the sign-in failure. Choose **Try again**
  to see the loading toast until the scripted snapshot arrives.

To start on **Sessions** before its first snapshot, replace `-demoOpenDevice YES` with `-demoDevice 0`.
With `-demoConnection connecting`, check the single toast and use the Devices tab to cancel from the status
row. With `-demoConnection disconnected -demoSnapshotDelay 10`, retry from Sessions and wait for the workspace.

To see the password prompt without a server, add another device by hand in the editable device demo and connect to it.
The laptop and the build server are scripted and never ask. Enter only a made-up password: the prompt is the one a real
sign-in shows, and the attempt then fails as unreachable without opening a connection.

`DevicesUITests` checks that this prompt keeps its focus, text and place in portrait and landscape
(`testPasswordPromptHoldsItsFocusAndKeyboardInPortrait` and `…InLandscape`). Run both on an iPad mini and on a larger
iPad. They also check that the software keyboard comes up and stays, on a simulator that shows one: turn off **I/O** →
**Keyboard** → **Connect Hardware Keyboard**, or that part is reported as skipped.

## Failed push demo

Launch a Debug build with `-demo YES -demoSavedLaptop YES -demoDevice 0 -demoLanguage zh-CN -demoDetail YES
-demoSession s-sidebar -demoPushFailure YES`. In Sessions,
long-press the laptop’s **octoboard** project and choose **Git** → **Push current branch**. The scripted device
answers the push request locally. Choose **Error details** in the alert and check that `lint failed` and the final Git
error are visible. Scroll back to `pre-push: check 1 passed`, close the log, reopen it from the alert, and check that
the first line stays visible. Copy the output and check that it contains all 80 checks and the indented file
name. Close the log, acknowledge the failure and repeat the push to start at the end again. Push the
**Documentation** project to check that a single line starts at the top left.

## Report demo

The Report panel in `s-coord` opens on the read-only release results. Use `-demoReportPage` with a zero-based index
to open the release check (0), performance charts (1), an unsubmitted historical form (2), a submitted historical
form (3) or the latest results (4). The unsubmitted form shows defaults without submit buttons. The submitted form
shows saved values and disabled buttons with the recorded choice highlighted. To enter answers, use the Questions demo.

## Local page demo

In the report above, **the preview** links to `http://localhost:5173`, a small page the scripted device serves, and
opens it in the in-app browser. Add `-demoLoopback nothing`, `refused`, `disconnected` or `failed` to see why a page
does not open instead.

## Skipped items demo

On an existing iPad running the Debug app with scripted devices, launch with
`-demo YES -demoDevice 0 -demoSession s-sidebar -demoDetail YES -demoLanguage zh-CN -demoSkippedItems single`.
Omit `-demoSkippedItems` for the ordinary demo. Change its value to inspect these snapshots above the terminal.

- `legacy` shows a generic summary and a repeated name in Details without counts or sources.
- `single` counts one skill. Open Details to compare the Toolkit plugin in use with the project configuration
  and read how to switch.
- `multiple` counts six items and stands beside an earlier message, so the banner says how many items there are to
  note. Open All to compare the two `commit` badges. Only the skill has switch guidance. Check the agent's plugin, the
  unknown kind and reason, the diagnostic and the two remaining items. The × dismisses both.

These notices are present on selection. VoiceOver reads their rows on navigation and only announces new arrivals.

Add `-demoComposerWarning YES` to send a separate message delivery notice to the same session after the snapshot.
On iPhone or iPad, open All in the banner above the terminal, check both entries and dismiss them together.
Without `-demoSkippedItems`, the same banner shows just the delivery notice.

## Questions demo

Launch a Debug build with `-demo YES -demoDevice 0 -demoSession s-sidebar -demoDetail YES -demoQuestions YES`.
Use `s-coord` instead for a hub session. Pass `-collapsedQuestions.laptop '("questions-s-sidebar")'` to start with the banner for `s-sidebar`.
The optional launch environment variable `DEMO_QUESTION_CONTENT` accepts the JSON content of a question set
for trying other fields or languages, with the set's `images` beside its `body`. The scripted daemon handles reading and submitting the set.

## Action icons

For an action shared with the desktop, use the same Lucide drawing. Keep system controls and prefer SF Symbols for
iOS-only actions. Add the desktop icon's kebab-case name to a JSON array in `Icons/<feature>.json`, for example
`["copy", "refresh-cw", "trash-2"]`. Features may list the same name. Run `pnpm --filter @octoboard/ios generate`
after edits. It takes the union, renders just these icons from the UI's locked `lucide-react`, and bundles the
package's Lucide and Feather notices as `lucide-icons.txt`. The generated Swift cases and template assets are ignored.

Use `Label("Copy", lucide: .copy)` or `Button("Delete", lucide: .trash2, role: .destructive) { … }` in menus.
`Image(lucide: .refreshCw)` is a decorative 20 pt template. For an inline glyph use `LucideIcon.copy.view(size: 16)`
to scale with body text. Supply a localized accessible title on the control, keep its hit target, and let its role
or foreground style set the tint. Apply `.flipsForRightToLeftLayoutDirection(true)` only to directional gestures
or navigation images. The simulator test `OctoboardTests/LucideIconTests` checks every registered image.

## Signing

A simulator build needs no signing setup. To run on a device, set your team in `apps/ios/project.local.yml` (created
from `project.local.example.yml` by the first `generate`, and not committed):

```yaml
settings:
  base:
    DEVELOPMENT_TEAM: "YOUR_TEAM_ID"
```

`build -- --device` lets Xcode create the provisioning profiles; with `ASC_KEY_ID`, `ASC_ISSUER_ID` and `ASC_KEY_PATH`
set, it signs in to App Store Connect with that API key instead of an Xcode account.

## Read next

- [iOS UI standards](../../docs/standards/ios-ui.md)
- [How the app is laid out, where its strings and brand assets come from, and where new code goes](../../docs/structure/ios.md)

## Remote notifications (unreleased)

The default build leaves `CODE_SIGN_ENTITLEMENTS` empty and names no push service. The simulator demo and tests use
synthetic inputs. No signing changes are needed for the default build.

TestFlight archive, export and upload read the [public release settings](../../.env.production) shared with desktop releases. The topic comes from the app bundle ID. Conflicting nonempty environment settings stop distribution. The unsigned `testflight check` leaves push off by default. See [distribution steps](../../docs/ios-testflight.md#testflight-commands).

A push-enabled device build needs a signing team, an explicit App ID with Push Notifications enabled and a matching
profile. The app target's build settings are `OCTOBOARD_PUSH_ENABLED=YES` (selects `Push.entitlements`),
`OCTOBOARD_PUSH_ORIGIN` (one approved canonical HTTPS origin) and `OCTOBOARD_APS_ENVIRONMENT` (`development` for
sandbox or `production` for distribution). Verify the signed entitlement against that environment. The daemon
must name the same origin, bundle ID and environment. Enrollment follows iOS notification permission on connection. Never use live
credentials for local tests. See [distribution checks](../../docs/ios-testflight.md).
