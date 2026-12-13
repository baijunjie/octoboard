# Octoboard for iOS

The native iOS client, a SwiftUI app for iPhone and iPad (iOS 18 and later). Like every other client, it talks to
`octoboardd` (see [`../daemon/`](../daemon/README.md)) only over the protocol in
[`../daemon/PROTOCOL.md`](../daemon/PROTOCOL.md): each device in the app is a connection to one remote daemon.

This is the `@octoboard/ios` package in the repository's pnpm workspace; its scripts generate the Xcode project and
build and test the app.

## Requirements

- macOS with Xcode 26 or later (swift-format ships with it) and an iOS simulator runtime
  (`xcodebuild -downloadPlatform iOS`).
- XcodeGen: `brew install xcodegen`.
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
- `pnpm --filter @octoboard/ios test:packages` — runs the local package's tests on the Mac, without a simulator.
- `pnpm --filter @octoboard/ios lint:swift` — checks the Swift sources with swift-format.
- `pnpm --filter @octoboard/ios test:scripts` — runs the tests of the generation and build scripts, including the
  check that the wire types match `contracts/protocol/`.
- `pnpm --filter @octoboard/ios generate:protocol` — regenerates the wire types after the protocol schema changed.
- `pnpm --filter @octoboard/ios generate:code-theme` — regenerates the code colours and image types copied from the UI's
  viewer after those changed.
- `pnpm --filter @octoboard/ios generate:markdown-cases` — regenerates the desktop's results in the composer Markdown
  case table (`scripts/markdown-cases.json`) after a case was added or the desktop's editor or its Markdown parser
  changed.

The build and test scripts generate the project first and wait for the machine-wide heavy-step slot.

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

- [How the app is laid out, where its strings and brand assets come from, and where new code goes](../../docs/structure/ios.md)
