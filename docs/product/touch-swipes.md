# Touch swipes

On desktop and web, swipe sideways with a finger to open and close panes in a window 768 px or narrower.
The sidebar slides in with the rail from the start side (see `docs/product/sidebar-drawer.md`). The right pane's
panels float over the conversation view one at a time from the end side (see "At 768 px and below: one panel
floats over the conversation view" in `docs/product/right-pane-panels.md`). Above 768 px swipes do nothing.
For the iOS app's panel gestures and the window edges used to open iPad columns, see "The device list"
in `docs/product/remote-devices-in-the-ios-app.md`.

## What counts as a swipe

- **Only a finger.** A mouse, a trackpad and a pen never swipe.
- **Anywhere in the window**, over the conversation view, the sidebar overlay, a floating panel or the top bar alike, except:
  - a touch that starts on a resize handle or a slider, which takes the drag itself (in the iOS app also the strip
    along the iPad sidebar's edge from which the system resizes it);
  - a touch that starts in something that can still scroll sideways in the direction the finger moves — a code view,
    a diff, a wide table, a report chart whose axis scrolls — which scrolls instead; one that has nothing more to show
    that way lets the swipe through (the iOS app's scrolling chart keeps every sideways touch that starts in it, at its
    ends too);
  - any touch while a dialog, a menu or a popover is open.
- **It goes sideways.** It counts once the finger has moved **56 px** sideways while having moved at least twice as far
  sideways as up or down, at that moment rather than when the finger lifts; nothing follows the finger meanwhile. A move
  that goes more than 12 px up or down, and further so than sideways, is a scroll, and the rest of that touch is not a
  swipe even if it then goes sideways.
- **One finger.** A second finger touching down cancels it.
- **One swipe per touch.**

Its direction is the reading direction's: in a left-to-right language a finger moving right swipes towards the end and
one moving left towards the start; under a right-to-left language the other way round (see
`docs/product/right-to-left-layout.md`). What follows is written for left-to-right.

## What a swipe does

**A finger moving right:**

- with a panel floating over the conversation view, closes it;
- otherwise opens the floating sidebar, while there is a workspace and it is closed;
- otherwise does nothing.

**A finger moving left:**

- with the sidebar overlay open, closes it;
- otherwise, while the right pane has an owner (see "What the right pane shows" in `docs/product/window-layout.md`):
  - with no panel floating over the conversation view, floats the panel last on screen for the owner's kind (see "At 768 px and
    below: one panel floats over the conversation view" in `docs/product/right-pane-panels.md`) while a swipe can open it, or,
    when it cannot, the first panel a swipe can open, in the top bar's order of toggles (see "The panel toggles in the
    top bar" in `docs/product/right-pane-panels.md`);
  - with a panel floating, puts the next panel a swipe can open in its place, in that order, the last one wrapping round
    to the first; with no other panel a swipe can open, it does nothing;
- with no owner, or with no panel a swipe can open, does nothing.

A swipe skips Terminal while its project or workspace has no shell terminal, so a swipe never starts a shell.
The desktop window also skips Processes once its list is known to be empty (see "Loading, refreshing and failures"
in `docs/product/processes-panel.md`). Their toggles still open them. On iPhone, Processes stays in the cycle
even when empty, so loading the list cannot leave a hub session stuck on Report.

A swipe opens and closes these as their toggles do, so the sidebar overlay and a floating panel are still never on
screen together. The Questions card is not a panel: a swipe neither shows, collapses nor expands it (see "Where the card shows" in
`docs/product/questions-card.md`). With no workspace (the welcome screen, see `docs/product/welcome-screen.md`) there is neither a sidebar
overlay nor a right pane, so no swipe does anything, unless a page of the window shows, whose sidebar overlay swipes
open and close as a workspace's does (see `docs/product/scheduled-tasks-page.md` and
`docs/product/remote-devices-page.md`).

## Keyboard focus after a swipe

- **A swipe that floats a panel** moves focus into it as a panel opened by a tap does (see "Focus after a tap" in
  `docs/product/moving-focus-between-regions.md`).
- **A swipe that opens the sidebar overlay** leaves focus where it is; a tooltip already showing on a top bar control
  that has keyboard focus stays until focus moves.
- **A swipe that closes the sidebar overlay or a panel** hands focus on as any other close does (see "When the sidebar
  cannot dock" in `docs/product/sidebar-drawer.md` and "At 768 px and below: one panel floats over the conversation view" in
  `docs/product/right-pane-panels.md`).
