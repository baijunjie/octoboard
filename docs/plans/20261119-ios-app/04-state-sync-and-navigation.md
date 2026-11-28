# State sync and navigation

> Goal: a connected device shows its daemon's consoles, projects and sessions, kept current, inside a navigation that
> follows the application's narrow-screen mode.
> Completion criteria: against a real daemon the sidebar lists the selected console's projects and sessions with their
> statuses and follows changes made from another client; on an iPhone the sidebar and a placeholder panel open, close
> and switch by button and by swipe as the table below says; on an iPad in a wide window they dock beside the session
> view; switching between two connected devices shows each one's own state; dropping and restoring the connection
> brings the state back from a fresh snapshot. Unit tests cover the store's handling of `snapshot`, record deltas and a
> replacing snapshot.

## Technical design

- [x] **Store**: one per connected device, filled from `snapshot` and kept current by the broadcast deltas, each of
      which carries a whole record. A later `snapshot` replaces the state. Views observe the slices they show. The
      stores of all connected devices stay current while the interface shows one device.
- [x] **Requests**: sent with an id and answered by `ack`, `error` or a typed reply; a request in flight when the
      connection drops is never resent. Errors are shown through one shared path keyed by the daemon's error codes.
- [x] **Heartbeat**: the app answers the daemon's pings and treats 45 s of silence as a lost connection.
- [x] **Two layouts**: a narrow window (an iPhone, a narrow iPad window) uses the sliding layout described next; a
      wide window (an iPad) docks the sidebar and the panels beside the session view as the desktop window's wide
      layout does, with the same rules for what can dock and what floats.
- [x] **Main screen** (narrow): the top bar and the selected session's view at full width, with at most one overlay at
      a time: the sidebar or one panel.
- [x] **Session status glyphs**: the app's own native rendering of the statuses the desktop window shows (its icons,
      animations and pings as the reference), used in the sidebar, the session view and notifications.
- [x] **Sidebar**: comes in from the leading edge over a dimmed background and holds the console switcher, the
      session and project lists with status glyphs, and the way back to the device list. Selecting a session closes it.
- [x] **Panels**: come in from the trailing edge beside a dimmed strip of the session view; the session view under an
      open panel does not react. Which panels exist depends on the owner: a project has Report (only while the
      selected session has pages), Terminal, Files and Processes; a console session has Report and Processes. The
      panel last shown is remembered per owner kind.
- [x] **Swipes**, mirrored under right-to-left languages:

  | Finger moves | Effect, in order of precedence |
  |---|---|
  | Toward the trailing edge | Close the open panel; else open the sidebar |
  | Toward the leading edge | Close the sidebar; else open the last-shown panel (or the first that can open); with a panel open, switch to the next one and wrap |

  A swipe skips Processes when its list is known to be empty and Terminal when no shell exists, and does not start
  where content can still scroll sideways.
- [x] **Connection states**: connecting, reconnecting, disconnected with its reason, and a daemon of another
      generation, each with its own screen or banner.

## Implementation plan

- [x] Session status, the top status of a project or console, and ordering and pinning are computed as the UI
      computes them, from the same snapshot fields.
- [x] The panels of this milestone are placeholders; their content arrives in later milestones.

## Notes for the developer

- **Reusable capabilities**: the UI's store and its derived selectors are the reference for what is derived from
  which snapshot field; the UI's swipe handling is the reference for thresholds and precedence; native navigation and
  gesture components are preferred over hand-built ones wherever they can express these rules.
- **Development notes**: `session_notice` is not stored by the daemon, so a notice is shown when it arrives or not at
  all. The daemon holds the language; the app follows it as every window does.
- **Reference docs**: `apps/daemon/PROTOCOL.md` (state sync and transport), `docs/product/window-layout.md`,
  `docs/product/sidebar-drawer.md`, `docs/product/touch-swipes.md`, `docs/product/right-pane-panels.md`,
  `docs/product/pane-docking.md`,
  `docs/product/sidebar.md`, `docs/product/session-statuses.md`, `docs/product/console-switcher.md`,
  `docs/product/order-of-projects-and-sessions.md`, `docs/product/language.md`, `docs/product/error-alerts.md`,
  `docs/conventions/error-codes.md`.
