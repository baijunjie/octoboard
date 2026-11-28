# iOS app level with the desktop client after 0.1.0

## Problem

`main` moved the protocol to generation 6 after release 0.1.0 and added features a remote-connected desktop window
offers: a Markdown composer with chips and the `@` picker, messages sent as ordered segments, transferring a queued
message to another session, the agent skill picker, a library of skills, plugins and connectors with marketplaces,
updates and delivery rules, connectors (standalone MCP servers), images in report pages, and the file viewer's SVG
image-or-source choice. The iOS app speaks generation 5, so it is refused by every current daemon at `hello`, and it
offers none of these features.

## Plan outline

A foundation milestone brings the app to generation 6 and moves sending and the queue to segments, so the app connects
and works again; it lands on `ios-app` first. The feature milestones then build on it independently, each on a branch
of its own from `ios-app`; only connectors wait for the library.

## Key design decisions

- **The app's features align, in principle, with the desktop window connected to a remote daemon.** What the desktop
  offers only on its own host (reading a file from this computer by dropping it on the window, the native folder and
  file dialogs, the update settings, the uninstall clean-up) stays out; a host path is reached the way a remote window
  reaches it, by the daemon's directory listing or a typed path. (user)
- **The composer gets the desktop's chips, Markdown rendered as typed, the `@` picker, Add as context and the file
  viewer's Quote.** This replaces the earlier decision that the app offers none of the last three
  (`docs/product/message-composer.md`, "In the iOS app"). (user)
- **A connector's OAuth sign-in is shown, never started, in the app.** The sign-in page returns to a loopback address
  on the daemon's computer, so a client on another device cannot finish it. The app shows each connector's sign-in
  state, including a sign-in another window is waiting on, offers Cancel and Sign out, and says that signing in is done
  on the daemon's computer. (user)
- **Client settings stay global across the saved devices**, unlike the desktop's per-window settings; this is already
  recorded in `docs/structure/ios.md` (TODO). (user)
- **Branches follow the umbrella plan**: each milestone is developed on its own branch from `ios-app` and merged back
  into it (`docs/plans/20261119-ios-app/README.md`, "Branches", TODO).

## Milestones

1. 01 Protocol generation 6 and message segments (closed)
2. 02 Composer chips, Markdown, the @ picker and the skill picker (closed)
3. 03 Transferring a queued message (closed)
4. 04 Skills and plugins library (closed)
5. 05 Connectors (closed)
6. 06 Report page images and the SVG viewer (closed)
7. [Final confirmation](07-final-confirmation.md)

Milestones 02, 03, 04 and 06 depend only on 01 and can be developed in parallel; 05 depends on 04.
