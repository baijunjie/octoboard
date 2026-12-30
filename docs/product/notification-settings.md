# Notification settings

Settings' **Notifications** section (see "Notifications" in `docs/product/settings.md`): whether Octoboard may show a
system notification at all, in its **System notifications** row, together with the rail's **Turn on notifications**
button, which asks a browser the same thing; in its **Sessions** group, whether a session that starts waiting for the
user raises one (see `docs/product/waiting-session-notifications.md`); and, in its **Scheduled tasks** group,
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

**Settings > General > Notifications** opens the app’s notification settings in iOS, even without a connected device.
On first use iOS asks for permission before opening Settings. The app rechecks permission on returning to the
foreground. Only iOS controls delivery. The app ignores any preference saved by its former switch.

For devices without active remote delivery, the running app announces new waits and failed scheduled task runs
while connected and allowed to notify. Runs that start a session or do not meet a script condition stay silent. Notifications include the connected device's name. A waiting session
already on screen shows its status without a banner. The app icon's badge counts waiting sessions across connected
devices.

Tapping a notification opens the session or scheduled task it names, whether the app was closed, in the background or
in front:

- **A device that is not connected**, as when the tap launched the app, is connected first. The tap waits for the app
  lock, then opens **Devices** and connects that device, with its usual sign-in and host checks, ahead of the last one
  used. The session or task opens once the device's workspace has loaded.
- **A device that is already connecting**, or reconnecting by itself, shows **Sessions** or **Scheduled tasks** at once,
  and the session or task opens there when the device is ready.
- **A connection that fails** shows the usual failure on **Devices** and keeps what was tapped. When the device connects
  later, by **Try again** or by itself, the session or task still opens. Choosing another tab, opening or selecting
  another device, or cancelling the connection or its sign-in gives it up, and a newer tap takes its place.
- **A device whose connection ended while the app ran**, so that it offers **Try again** or its daemon turned out to be
  of an incompatible version, is connected first only for a scheduled task. A session's notification opens
  **Sessions**, which says why the connection ended and has a **Try again** of its own, or shows the incompatible
  versions.
- **A session or task that no longer exists** leaves its list open. Nothing is said.
- **A device that is no longer saved** leads nowhere. Nothing is said, and the app goes on as it would have without the
  tap, connecting to the last device used where the tap launched it.

Each time a notification opens a session, the app expands its project if collapsed and scrolls the selected row
into view, even if the session was already selected. A hidden session list stays hidden and scrolls when it next
appears. Choosing another session or switching workspaces first cancels that scroll.

Revoking permission clears the badge. Restoring permission restores the current count without replaying old
events. Session status and workspace counts remain visible. Desktop and browser preferences are independent.

### Remote notifications

The default build names no service and makes no push requests. A configured computer can send alerts
even while the app is disconnected. Alerts pass through the approved push service and Apple. Both can
see the event type, timing and the receiving device's identifier. Alerts contain no names or session
or task content.

In **Settings > General**, **Language** and **Notifications** stay in one group. When notifications
are allowed and delivery is impaired, one short warning below **Notifications** names all affected
computers. The warning disappears when delivery recovers. No explanation appears when notifications
are off, push is unconfigured or delivery is working normally.

- The owner chose one iOS notification permission for all computers. There is no way in the app to mute just
  one computer or choose only local notifications. Connecting never requests permission.
- With permission, a connection automatically enrolls when the daemon's service matches the approved address,
  topic and environment exactly. A daemon cannot add an address. Push grants no access to a computer.
- Registration failures retry quietly with increasing delays. Local notifications continue until the daemon
  confirms activation. Addresses for the same login and pinned SSH host key share remote delivery.
  Each event keeps the delivery path it had when the computer announced it. A delayed event can still
  raise a local alert after enrollment. A remotely assigned wait does not raise another local alert when
  the app reconnects after removal. The phone remembers recent presentations and taps across launches
  using opaque identifiers and a digest of the verified login and host key.
- Disconnecting preserves enrollment. Removing a device, moving it or changing the service revokes its binding.
  Turning off notifications in iOS revokes all bindings on this installation. Unconfirmed removals are retried
  when reachable. Already submitted alerts may still arrive. After permission returns, each device enrolls on
  its next eligible connection.
- When the same push service moves to another host at the same address, enrollment, renewal and new
  alerts pause. Status checks and revocations remain available until the service freezes all requests
  for the switch. The move preserves expiry dates and daily usage. Revoked or expired enrollments
  stay inactive.
- If the service cannot tell whether Apple accepted an alert, the alert still counts toward the daily
  limit. To avoid duplicates, the service never resubmits it, even after a move. The alert may never arrive.
- Outside a quota pause a subscribed device is announced by remote alerts alone, in front and in the background, under the daemon's own
  notification settings. The app raises no local notification for it. In front, an alert is left out only when it is
  about the session on screen. Other devices keep the local notifications above.
- A registration limit leaves local delivery working and retries after the requested delay without a failure
  warning. The official daily limit defaults to 100 alerts per computer and per app installation across
  all bindings. At the limit the existing warning names the affected computer. Connected phones use local
  delivery until midnight UTC. Remote delivery resumes for new events only.
- An alert says what kind of event happened and names nothing. A tap waits for the app lock, connects to the device the
  alert belongs to, and opens the session or scheduled task that device names, or says that it is no longer available.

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
`notify_session_waiting`, chooses whether a session that starts waiting for the user raises a notification (see "When
one is raised" in `docs/product/waiting-session-notifications.md`). Off, that notification is not raised; everything else the raised
hand makes findable stays as it is: the raised hand on the session's row, its project and its workspace's avatar, the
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
the other switches the daemon holds do (see "How switches save" in `docs/product/settings.md`). A hub session reads
and changes them through the settings tools (see "Application settings: `get_settings` and `update_settings`" in
`docs/product/agent-settings-tools.md`); no configuration document carries them (see "Which settings travel" in
`docs/product/settings-in-a-configuration.md`). Each is found by a settings search as any row is (see
`docs/product/searching-settings.md`).

Both groups are shown in desktop and browser windows connected to a daemon that has the switches (see "A version mismatch" in
`docs/product/remote-daemons.md`), one with no notifications at all included, whatever the System notifications row
says: a switch only chooses what is announced, and a notification the system or the browser does not allow is
still not shown.
