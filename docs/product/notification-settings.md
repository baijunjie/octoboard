# Notification settings

Settings' **Notifications** section (see "Notifications" in `docs/product/settings.md`): whether Octoboard may show a
system notification at all, in its **System notifications** row, together with the rail's **Turn on notifications**
button, which asks a browser the same thing; in its **Sessions** group, whether a session that starts waiting for the
user raises one (see "The raised hand" in `docs/product/session-statuses.md`); and, in its **Scheduled tasks** group,
which outcomes of a scheduled task's run raise one (see "The notification of a run's outcome" in
`docs/product/scheduled-tasks.md`).

## What the System notifications row shows

The section's first row, **System notifications**, under no group heading, says what the current state is:

| Client | What the row shows |
|---|---|
| The macOS application | That Octoboard has no notification switch of its own: macOS manages its notifications, so they are turned off, or the way they appear changed, in System Settings. Beside it is an **Open System Settings** button (see "Opening the system's notification settings" below). No permission prompt is ever shown. |
| The Windows application | The same, with Windows and its Settings app in place of macOS and System Settings, and an **Open Windows Settings** button (see "Opening the system's notification settings" below). |
| A browser, not yet decided | That notifications are not enabled yet, with an **Enable** button that asks the browser. |
| A browser, allowed | That they are allowed. |
| A browser, blocked | That they are blocked, and that they are allowed again from the browser's own settings for the site. |
| The iOS app, not yet asked | That notifications are not enabled yet, with an **Enable** button that asks the system (see "In the iOS app" below). |
| The iOS app, allowed | That they are allowed, with an **Open Settings** button that opens the app's page of the system's Settings. |
| The iOS app, turned off | That they are turned off and are turned on in the system's Settings, with the same **Open Settings** button. |
| A client with no notifications at all | That notifications are not available there. |

## Asking a browser

A browser is asked only from a press of the user's, never on its own: a browser ignores or refuses an ask made
otherwise. Besides the Enable button here, a browser that has not decided yet gets the same ask as the **Turn on
notifications** button on the rail: a bell icon with a small dot on it, shown only while the browser's answer is
undecided (see "The rail" in `docs/product/window-layout.md`). It cannot be dismissed; pressing it asks the
browser. Once the browser has answered, whichever the answer, the bell is gone, and answering from either place
updates the other. The desktop application never shows the bell, since it asks nothing. A browser's state is read
again whenever the window regains focus, since it can be changed in the browser's own settings meanwhile.

## In the iOS app

The iOS app notifies when a session on any connected device starts waiting for the user, naming the device, while that
device's daemon has **Notify when a session is waiting for you** on, and keeps the app icon's badge at the number of
such sessions across the connected devices whatever the switch says. It also notifies of a scheduled task's run on any
connected device by that daemon's Scheduled tasks switches (see "The notification of a run's outcome" in
`docs/product/scheduled-tasks.md`). It does so only while it runs: a suspended app learns nothing until it is brought
forward. While the app is in front, no notification shows for the session already on screen; a run's notification
always shows. Tapping a notification shows that device and session, or that device's Scheduled tasks page on the task.
The row's note says that notifications come from every connected device, and only while the app runs.

Settings is opened over one device, so its Notifications section shows the Sessions and Scheduled tasks groups of that
device's daemon, below the System notifications row, which is the app's own. Until the daemon's settings have
arrived, the app follows the switches' defaults.

- **The system is asked only when the user presses Enable** on the Notifications row, never on its own, at launch or
  when a session first waits. Until notifications are allowed, none is shown and the badge is not set; the number it
  should show is kept, and set as soon as the app finds them allowed.
- **The state is read again** each time the row is shown, and before a notification or a badge would be shown while
  the system has not been asked, since it can be changed in the system's Settings meanwhile.

## Opening the system's notification settings

In the macOS application, **Open System Settings** opens Octoboard's own entry in the system's Notifications settings:
in System Settings on macOS 13 and later, in System Preferences' Notifications pane on macOS 11 and 12. When the system
does not open it, an error alert titled "Could not open System Settings" says that System Settings did not open and to
open it by hand and choose Notifications; it has only its acknowledgement button, with no remedy button and no request
to report an issue (see "The error alert" in `docs/product/error-alerts.md`).

In the Windows application, **Open Windows Settings** opens the Notifications page of Windows' Settings (System >
Notifications), which lists every application's notifications, Octoboard's among them. When it does not open, an error
alert titled "Could not open Settings" says that Settings did not open and to open it by hand and choose Notifications,
with the same buttons as macOS's.

## The Sessions group

Below the System notifications row, under the group heading **Sessions** (see "Group headings" in
`docs/product/settings.md`), one switch, **Notify when a session is waiting for you**, on by default, daemon setting
`notify_session_waiting`, chooses whether a session that starts waiting for the user raises a notification (see "The
raised hand" in `docs/product/session-statuses.md`). Off, that notification is not raised; everything else the raised
hand makes findable stays as it is: the raised hand on the session's row, its project and its console's avatar, the
rail's count, the Dock badge and the menu bar icon. The switch is read as each session starts waiting, so a session
already waiting when it is turned on is not notified for that wait. Its line of text says what it notifies about,
worded for the switch being on or off.

## The Scheduled tasks group

Below the Sessions group, under the group heading **Scheduled tasks**, three switches choose which outcomes of a
scheduled task's run raise a notification (see "Run records" and "The notification of a run's outcome" in
`docs/product/scheduled-tasks.md`):

| Switch | Turns on a notification for | Default | Daemon setting |
|---|---|---|---|
| **Notify when a scheduled task run fails** | a run that failed: its session could not start, or its script timed out or could not start | on | `notify_scheduled_task_failed` |
| **Notify when a script's condition is not met** | a run whose script ended with its condition not met, so that no session started | off | `notify_scheduled_task_condition_not_met` |
| **Notify when a run starts a session** | a run that started its session | off | `notify_scheduled_task_started` |

Each switch's line of text says what it notifies about, worded for the switch being on or off. A change applies from
the next run recorded.

## How the group switches are held

**The daemon holds the switches of the Sessions and Scheduled tasks groups**, one value each, which applies to every
session and every task: every window of that daemon, a browser included, shows and follows the same values, and in a
remote window they are the remote daemon's (see "The remote window" in `docs/product/remote-daemons.md`). They save as
the other switches the daemon holds do (see "How switches save" in `docs/product/settings.md`). A console session reads
and changes them through the settings tools (see "Application settings: `get_settings` and `update_settings`" in
`docs/product/agent-settings-tools.md`); no configuration document carries them (see "Which settings travel" in
`docs/product/settings-in-a-configuration.md`). Each is found by a settings search as any row is (see
`docs/product/searching-settings.md`).

Both groups are shown on every client connected to a daemon that has the switches (see "A version mismatch" in
`docs/product/remote-daemons.md`), one with no notifications at all included, whatever the System notifications row
says: a switch only chooses what is announced, and a notification the system or the browser does not allow is
still not shown.
