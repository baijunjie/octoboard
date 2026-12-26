# Navigation history

The window keeps a history of the places it has shown, and the top bar's **Back** and **Forward** buttons move through
it, as in a web browser (see "The top bar" in `docs/product/window-layout.md`).

## What counts as a place

A place is what the window shows, taken together:

- the current workspace (see "The workspace switcher" in `docs/product/workspace-switcher.md`); a workspace the floating sidebar
  is only previewing is not part of the place;
- the selected session, or none;
- the focus mode the sidebar is in, if any (see `docs/product/focus-mode.md`);
- the archive view and what it is for, while it is open (see "The archive view" in `docs/product/archive-view.md`);
- the Scheduled tasks page and the task it shows, while it shows (see "Opening and leaving the page" in
  `docs/product/scheduled-tasks-page.md`);
- in the main window of the desktop application, the Remote devices page and the device it shows, while it shows (see
  "Opening and leaving the page" in `docs/product/remote-devices-page.md`).

What the right pane shows is not part of a place: Open panel in a project's action menu records no visit, and a move
gives the right pane what selecting the session moved to would, or leaves it as it is when the selected session stays
(see "What the right pane shows" in `docs/product/window-layout.md`).

**Every change of any of these is a visit**, whatever made it: a sidebar row, a workspace avatar on the rail, entering or
leaving focus mode, a chip in a focus mode, the archive view opening or closing, a page of the window opening or
another device or task chosen on it, the notification of a failed scheduled run or of a waiting session, the waiting
count, the menu bar icon's menu, a session this window opened being selected, a keyboard shortcut. A change that leaves
the window where it already was is not recorded again.

**Switching workspace is one visit**: the new current workspace together with the session it shows, the one last
selected there or none (see "What switching workspace shows" in `docs/product/workspace-switcher.md`). Back from it returns
to the workspace before and the session that was selected there.

A press inside the floating sidebar that makes the workspace it previews the current one (see "Previewing a workspace
from the rail" in `docs/product/workspace-switcher.md`) is one visit too: the workspace change together with the session the
press goes on to select there, or, when it selects none, with the workspace's remembered session shown once the press has
ended. Back from it returns to where the window was before the press. A selection made after that press has ended is
a visit of its own.

The history starts once the daemon's state has first arrived. In the main window of the desktop application it starts
with the window: what the window shows while its daemon cannot be used — while it connects at launch, while that first
connection is not answered, and the screens for a daemon that could not start and for a daemon of another version — is a
place of its own, whichever of those it is, and so is the Remote devices page shown meanwhile; both are passed over once
the daemon can be used (see "Without the local daemon" in `docs/product/remote-devices-page.md`). The history is kept in
memory for the window alone: it is not stored, so reloading the window or restarting the application starts it empty,
and every client has its own. It holds the **100** most recent places; older ones are dropped.

## Moving back and forward

- **Back** goes to the place visited before the one on screen, **Forward** to the one after it. Neither records a visit
  of its own.
- **A move that would leave a page form holding changes not saved asks first**, by its button or its shortcut alike; a
  move declined is not made, and nothing is recorded (see `docs/product/leaving-a-form-with-unsaved-changes.md`).
- A **visit after going back** drops every place that was ahead, as a browser does: Forward then has nowhere to go.
- **A place that cannot be shown any more is passed over**: one whose workspace, session, project or hub session has
  since been deleted, whose focus mode no longer exists (a hub session archived, a project removed), or whose focus
  mode does not list its session, one whose Remote devices page shows a device no longer saved, and one whose
  Scheduled tasks page shows a task that no longer exists. So is a place
  identical to the one on screen. Each button is **disabled** while every
  place in its direction is passed over or there is none.
- **Moving shows the place as it was, without acting on it**: going back to an interrupted session shows it without
  resuming it, and going back to a place with the archive view open opens it again. Selecting a session, by contrast,
  resumes an interrupted one (see "Selecting a session" in `docs/product/sidebar.md`). Arriving at an archive view does
  restore a maximized panel that would cover it (see "Maximizing a panel" in `docs/product/right-pane-panels.md`).
- **An archive view comes back as it was left**: moving to a place with the archive view open shows as many rows as were
  loaded when that scope's view was last left, scrolled to the same offset — or as far as the list now goes, if it has
  since become shorter. This is kept per scope (a project, a hub session or a workspace), in memory alone, for as long
  as the history is. Opening the archive view anew with any **View all** starts it at the top with its first rows, while
  asking for the scope that is already open leaves it where it is.
- **When the place on screen stops existing** — its selected session deleted, its workspace deleted, its focus mode gone —
  the window falls back by itself, as described where each of those is, and the place it falls back to takes the place
  of the one that has gone rather than counting as a visit.
- When a move leaves keyboard focus on nothing, or on a control the move has just disabled, such as Back or Forward,
  focus goes to the conversation view, or to the archive view when the place moved to has it open, after a tap too (see "The
  archive view" in `docs/product/archive-view.md`). Where the conversation view takes none — no session selected and no creation
  action in its place (see "With no session selected" in `docs/product/conversation-view-with-no-session-selected.md`),
  or after a tap (see "Focus after a tap" in `docs/product/moving-focus-between-regions.md`) — it goes to the top bar's
  first enabled control.

## Keyboard shortcuts

**In the macOS application**, Back's shortcut goes back and Forward's goes forward: `Cmd+[` and `Cmd+]` unless the
user has changed them (see `docs/product/keyboard-shortcuts.md`), matched on the physical keys whatever the keyboard
layout, and only with no other modifier held.

- They work wherever keyboard focus is, the conversation view included, and the keys never reach the conversation view, so the agent
  never receives them.
- They do nothing while a dialog or a menu is open, and are left alone during an input-method composition.
- In a browser there are no such shortcuts: the keys are left to the browser and the conversation view. The buttons work
  everywhere.
