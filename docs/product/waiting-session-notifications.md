# Notifications of waiting sessions

The system notification Octoboard raises when a session starts waiting for the user, one of the ways the raised hand
is made findable (see "The raised hand" in `docs/product/session-statuses.md`): when it is raised, what choosing it
does, and when it is taken back again. Whether it is raised at all is chosen in Settings (see "The Sessions group" in
`docs/product/notification-settings.md`).

## When one is raised

**A notification is raised once as a session enters *waiting for the user***, naming the session by its title and the
project it runs in — or the workspace whose hub session it is. A session that is answered and later waits again is
notified again. It is raised only while **Notify when a session is waiting for you** is on (see "The Sessions group" in
`docs/product/notification-settings.md`), and never for a session the user is looking at as it starts to wait (see
"Looking at a session" below): that session is not notified later for the same wait either, even once the user looks
away.

- **It follows the stored status alone**: it is raised as that status enters *waiting for the user*, whatever is shown,
  so a session shown *reconnecting* is still notified, and a session whose process is reached again is not notified
  again for a wait it was already notified of (see "Which status a session shows" in
  `docs/product/session-statuses.md`).
- **Sessions already waiting when a window gets its first snapshot are not notified** — as the application starts, as a
  window is reopened — and a reconnect of the same window notifies none of the sessions already waiting before it.
- **Each window notifies for its own daemon's sessions** in the desktop application, a remote window's included (see
  `docs/product/remote-daemons.md`).
- The macOS application asks for no notification permission, and macOS showed no prompt for one. The banner has been
  seen while Octoboard was not the frontmost application, and not while it was. A notification that cannot be shown is
  not reported as having failed — the sidebar's own marker carries the same signal.

## Looking at a session

**The user is looking at a session** while both hold:

- the window is attended: its page is visible (not minimized, hidden or in a background tab) and the window has the
  focus;
- the session's conversation view is on screen: it is the selected session, no page (the Scheduled tasks page, the
  Remote devices page) is shown in its place, the archive view is not open, and neither a maximized panel covers the
  conversation view's area nor, at 768 px and below, a panel floats over it (see "Maximizing a panel" and "At 768 px and
  below: one panel floats over the conversation view" in `docs/product/right-pane-panels.md`). The Questions card over
  its top does not keep the user from looking at it (see "Where the card shows" in `docs/product/questions-card.md`).

On iOS, **Settings > General > Notifications** opens system settings for this app. The app continues tracking waiting
sessions even when notifications are disabled. See "In the iOS app"
in `docs/product/notification-settings.md`.

## Choosing one

**A click on the notification brings forward the window that raised it and opens that session there**, as choosing it
in the menu bar icon's menu does (see "Choosing a session" in `docs/product/menu-bar-icon.md`): the sidebar follows it
to its workspace, whichever workspace was shown, a page shown in the window is left — asking first where its form holds
changes not saved (see `docs/product/leaving-a-form-with-unsaved-changes.md`) — and keyboard focus goes to its
conversation view. A session gone by then only brings the window forward, and where the window that raised it has
closed since, the main window comes forward and nothing is opened. In a browser, the click asks the browser to focus
the tab and opens the session the same way. On Windows the click is seen only while the notification is on screen, not
once it is in the notification centre.

## When one is taken back

**A session's notification is taken back once nobody needs to answer it**, where the client can take one back (see
"What each client can take back" below) — removed from the screen and from the system's list of notifications alike:

- **when the session stops waiting for the user**: answered, in Octoboard or anywhere else, ended, archived or deleted;
- **when the user looks at the session** (see "Looking at a session" above), whether it was raised before or while
  the user looked away.

**A new notification for the same session takes the place of the earlier one** rather than adding another, and alerts
again with a banner.

**When a window gets its first snapshot** — as the application starts, as a window is reopened — every waiting-session
notification that an earlier window on the same daemon left behind is taken back, those of sessions deleted since
included, except those of the sessions still waiting; theirs are taken back later by the rules above. Notifications are
matched by the daemon the window shows, not by the window, so a remote window opened again on a daemon reaches what an
earlier remote window on that daemon left. Of the notifications an earlier version of Octoboard left, only the main
window's are recognised; an earlier version's remote window's stay until the user dismisses them.

## What each client can take back

| Client | Taken back and replaced |
|---|---|
| The macOS application | Every notification the rules above cover, an earlier window's on the same daemon included. |
| The Windows application | None: each notification stays until the user dismisses it, and a new one is added beside the earlier one. A session the user is looking at is still not notified. |
| A browser | Only the notifications this page itself showed; one shown by an earlier load of the page or by another tab cannot be reached and stays. |

What each client can take back or replace is the same for the notification of a scheduled task's run, which is
replaced but never taken back (see "The notification of a run's outcome" in `docs/product/scheduled-tasks.md`).
