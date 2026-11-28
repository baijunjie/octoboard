# Octoboard for iOS

## Problem

Octoboard has no mobile client. A phone should be able to drive the daemons a developer already runs: the iOS app runs
no task of its own and holds no agent, project or session data; every device in it is a connection to one remote
`octoboardd`, and once connected the app is a full client of that daemon, as the desktop window and the browser are.

Requirements as given:

- Native iOS development with native interaction; designed for remote connections only.
- Device management: each device is one remote daemon connection.
- A device is added by scanning a QR code.
- Once connected, the app offers every feature the remote daemon provides to a client.
- Panels slide in following the application's narrow-screen mode.
- A native composer that sends messages to a session's terminal.
- The agent view is either the conversation view (the terminal TUI) or a mobile-friendly native message view like the
  Claude and Codex mobile apps; the user switches freely between the two.
- Mature third-party UI components are preferred over writing every component ourselves.

## Plan outline

The app is built in three stages:

1. **A full client** (milestones 01 to 10): the project and its checks, Swift protocol bindings, devices with QR and
   the SSH transport, state sync and navigation, the session terminal with a native composer, session management, the
   right-pane panels, and settings, agents and accounts. Two small daemon additions come before the parts that use
   them: watching a terminal without taking over its size, and paged reads with chunked uploads.
2. **The native message view** (milestones 11 to 13): the daemon gains a live structured conversation feed and
   structured pending interactions, then the app gains the native view and the switch between it and the TUI.
3. **Reachability beyond SSH** (milestone 14): a separate design for a relay and push notifications.

## Key design decisions

Decisions marked "(user)" were chosen by the user.

### Order and scope

- **The client comes before the conversation feed, and the full client before the message view.** The existing
  protocol already covers devices, the full client, the conversation view and a native composer (`send_message`); the
  native message view does not, because the daemon publishes only a one-shot history with each turn's final reply
  (no tool calls, no live updates) and only a `waiting_user` status for permission prompts and questions. Building the
  client first makes the app usable earliest and lets a real client shape the new protocol. (user)
- **Host-side actions are hidden.** Requests that open something on the daemon's machine have no meaning on a phone,
  as in a desktop remote window.

### Connection

- **SSH is the transport of the first version.** It is the only remote path the daemon has, and the connection details'
  QR code (`octoboard+ssh://…`, carrying no secret) was built for a mobile client. The app follows what the desktop
  application does for a remote daemon: host key check against the QR's fingerprint, first login by password or key, a
  per-device Ed25519 key kept in the Keychain, the owner key read over each new SSH connection and never stored, and
  one `octoboardd proxy` exec per HTTP or WebSocket connection. Off the local network the user brings their own network
  path. A relay and push notifications are a separate design, placed last. (user)
- **Several devices stay connected at once.** The interface shows one device at a time, and a session that starts
  waiting on the user on any connected device raises a notification. (user)
- **No push in the first version.** A backgrounded app is dropped by the daemon after 45 s of silence and learns
  nothing until it is brought forward again; notifications fire only while the app runs, as on every other client.
- **An optional biometric lock.** A setting, off by default, asks for Face ID, Touch ID or the device passcode when the
  app is opened or brought back. Device keys are readable only on this device while it is unlocked and never sync to
  iCloud. (user)

### Daemon additions

- **A terminal can be watched without taking over its size.** Today the most recently active client decides a
  terminal's size and a client cannot learn that size, so a phone that attaches narrows the program for the desktop
  too. The daemon publishes the terminal's size and lets a client attach without resizing; the phone shows the
  terminal at its current size and resizes it only when the user takes it over. (user)
- **Any file can be attached, not only an image.** A phone shares no file system with the daemon, so a file picked
  on it is uploaded to the session's scratch directory and its path given to the agent. (user)
- **Paged reads and chunked uploads.** Files, patches and images travel as single control frames under the daemon's
  30 s write and 45 s silence limits, which mobile links can exceed; the protocol gains paging and chunking for
  them. (user)
- **Wire types stay generated.** The Swift types come from the JSON Schema in `contracts/protocol/`, never written by
  hand, with the compatibility rules of `apps/daemon/PROTOCOL.md` built into the generator's output.
- **Wire shapes are designed and confirmed first.** No daemon milestone in this plan fixes the shape of its messages;
  each starts with a protocol design the user confirms.

### App

- **Minimum iOS 18.** (user)
- **iPad gets the wide layout in the first version**: in a wide window the sidebar and the panels dock beside the
  session view as in the desktop window; a narrow window uses the sliding layout. (user)
- **System-native look with brand elements**: system controls, fonts, navigation and forms, with Octoboard's accent
  colour, session status glyphs and agent marks. (user)
- **The message view is the default** for a session that supports it, the conversation view for one that does not; the
  default can be changed and each session remembers its own choice. (user)
- **Seventeen languages from the first screen.** A generator derives the strings the app shares with the desktop
  window (status names, settings, error messages) from the UI's catalogs into the app's String Catalog; strings only
  the app has are translated for it. (user)

### Libraries and tooling

- **Terminal engine: SwiftTerm.** MIT, actively maintained, a source dependency, used by comparable apps; preferred
  over libghostty's third-party prebuilt wrapper for maintainability. (user)
- **SSH library: Citadel** (on SwiftNIO SSH). Only exec channels are needed, which it provides; no Unix socket forward
  is involved.
- **QR scanning: VisionKit's data scanner.** The system component; no third-party library.
- **The message view is our own list on mature rendering libraries.** No mature, cleanly licensed component
  library for agent conversations exists in Swift: Stream's AI components carry Stream's own license and depend on its
  core, exyte/Chat is an instant-messaging model, the rest are too young. Comparable open-source apps build their own
  message list and reuse libraries for Markdown, code highlighting and diffs; we do the same. (user)
- **Markdown: Textual 0.5.0; code and diffs: Highlightr 2.3.0** (both MIT, pinned with `exact:` in the features layer).
  A prototype on macOS compared Textual with Microsoft's SwiftStreamingMarkdown 0.7.0 and decided it. The latter cannot
  be pinned: its manifest depends on two packages by revision, which SwiftPM refuses beneath an exact version, and it
  also has no image-loader hook (images come from allow-listed URLs and the app bundle only), selects text in a separate
  sheet and builds in Swift 5 mode. Textual parses a 2,000-line document in 34 ms and a 6 KB
  streamed message in 0.6 ms per append; SwiftStreamingMarkdown re-parses the whole text on every append too (1.6 ms
  median, after a first parse of 1.6 to 2.6 s) and takes 0.65 s for the 2,000-line document, its streaming being
  presentation (fade-in) rather than cheaper parsing. Textual lays a whole piece out at once (1.9 s for the 2,000
  lines), so the app cuts a document into pieces of prose and draws them lazily. Textual's own highlighter is internal (Prism, 39
  languages), so fenced code, code files and diffs all go through Highlightr (highlight.js, 192 languages, no
  dependencies; the 2024-stale HighlightSwift is not used), which takes 41 ms for 10 KB and 4 s for 1 MB: files are
  highlighted a page of lines at a time as they scroll into view and not at all past 1 MiB. Textual draws no task boxes,
  footnotes or alerts: boxes are substituted before rendering, the rest reads as text.
- **The Xcode project is generated with XcodeGen.** Only the manifest is committed; the generated project is not. A
  text manifest reviews and merges cleanly when several sessions work in parallel. (user)
- **Bundle identifier `dev.octoboard.ios`**, named as the desktop application's `dev.octoboard.desktop` is. (user)
- **Formatting and lint: swift-format**, which ships with the Xcode toolchain, wired into the staged-file formatter
  and the verification's format check. (user)
- **Signing with the user's paid developer account**; the team identifier lives in local configuration that is not
  committed. Real-device runs verify what the simulator cannot (the camera).
- **No CI job for the app for now**; the local verification and the pre-push hook cover it. (user)

## Branches

- `ios-app` is the umbrella branch of the app, merged into `main` once every milestone is in and the whole branch has
  passed the final checks. Each iOS milestone is developed on a branch of its own from `ios-app` and merged back into
  it when done; checks in between are kept to what a milestone needs to establish its own behaviour. (user)
- Each daemon milestone does not depend on the app: it is developed on a branch of its own from `main` and merged into
  `main` when done, so protocol changes do not drift on an unmerged branch and ship with the desktop application;
  `ios-app` takes them by catching up with `main`. (user)

## Milestones

1. [Project scaffold and repository checks](01-project-scaffold-and-repository-checks.md)
2. [Swift protocol bindings](02-swift-protocol-bindings.md)
3. [Devices, QR and the SSH transport](03-devices-qr-and-ssh-transport.md)
4. [State sync and navigation](04-state-sync-and-navigation.md)
5. [Daemon: watching a terminal without resizing it](05-daemon-terminal-observation.md)
6. [Daemon: paged reads and chunked uploads](06-daemon-paged-reads-and-chunked-uploads.md)
7. [Session terminal and composer](07-session-terminal-and-composer.md)
8. [Session management](08-session-management.md)
9. [Right-pane panels](09-right-pane-panels.md)
10. [Settings, agents and accounts](10-settings-agents-and-accounts.md)
11. [Daemon: live conversation feed](11-daemon-live-conversation-feed.md)
12. [Daemon: pending interactions and composer requests](12-daemon-pending-interactions-and-composer-requests.md)
13. [Native message view](13-native-conversation-view.md)
14. [Relay and push design](14-relay-and-push-design.md)
15. [Daemon: file attachments](15-daemon-file-attachments.md)
16. [Features added on main since the plan](16-features-added-on-main.md)
17. [Tool call file changes in the conversation feed](17-tool-call-file-changes.md)

Milestones 05, 06, 11, 12 and 15 touch only the daemon and do not depend on the app; they can be developed in parallel
with the iOS milestones before the ones that use them.

## Open

- **When the app is distributed** (TestFlight, App Store) and what that needs beyond signing.
- **Third-party notices before distribution.** The app bundles MIT-licensed SwiftTerm, Citadel, Textual and Highlightr,
  whose copyright and permission notices must ship with copies; the app has no third-party notices page yet (the
  desktop's About has one). It is a must before TestFlight or App Store distribution.
- **Keyboard-interactive sign-in.** SwiftNIO SSH, which Citadel is built on, has no keyboard-interactive method, so a
  server that accepts only keyboard-interactive sign-in (some PAM setups) cannot be signed in to; and Citadel's
  single-call authentication delegate cannot tell such a server apart from a refused password. Supporting it means a
  fork of swift-nio-ssh (and a way past Citadel's delegate).
