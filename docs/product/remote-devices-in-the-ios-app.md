# Remote devices in the iOS app

A saved remote device can have a direct connection, SSH or both. The app keeps the list on this iPhone or iPad,
outside configuration exports. Each computer connects independently. Upgrading preserves the existing SSH devices.

## Direct connection

Scan a pairing QR code or paste the link from the computer. Both import forms offer **Paste** at the end of the field
and the standard edit menu. The button is disabled when the clipboard has no text. Only a tap reads the text.
Both fields start at one line. The SSH field expands as needed. iOS may ask for permission to paste.
The app trims surrounding whitespace.
If the link is invalid, the masked text stays editable and the message appears below the field. Before contacting the connection service, the app
shows the computer, service address and what information the services receive. Check the source, then choose
**Request pairing**. Each link allows one attempt, even if the connection fails or the app restarts.
Check the clocks on both devices and any self-hosted service if a new link expires immediately. The clocks
must agree within 30 seconds.

Compare all six digits. If they match, choose **Allow pairing** once on the computer. Cancel if they differ.
If the app cannot finish pairing after showing the code, the computer may already have approved it.
The app discards the incomplete pairing and asks you to check the computer, revoke that pairing if listed,
and generate a new link.

Only approval saves the pairing. The private keys stay in this device’s Keychain. **Add direct connection** on
an existing SSH device retains its SSH settings. Matching names or addresses never combine devices.
When the public key matches a saved computer, the app shows that device and flags any change of service
address for review. Verify the new address on the computer. Pairing again replaces the previous pairing.
Removing a saved device also deletes the local pairing and its private keys. If the computer already belongs to a different
device, open that device instead. Renaming a device while pairing keeps its new name. Changing its connection
details requires starting over. Leaving the app clears the pasted link and cancels an outstanding request.

Direct connection takes priority. After an offline or unreachable result, **Use SSH** is available if SSH details
exist. Only the user can switch. An identity mismatch or revoked pairing stops the connection without offering
SSH. Pair again with a new link after revocation. Starting the daemon requires SSH. For pages served on the computer's
own loopback, see "Opening a page" in `docs/product/web-pages-on-a-device-in-the-ios-app.md`.
Locking or backgrounding the app stops active direct connections. Once active and unlocked the app reauthenticates
and reloads state. It never resends pending writes. Each automatic retry sequence makes at most five attempts.
After an unreachable computer exhausts those attempts, returning to the foreground or a network change
that restores connectivity starts a fresh sequence. Trust failures stay stopped. An explicit retry clears the remote delay for that computer and service.
Local backoff and revocation still apply. Automatic retries, launch and network changes never clear the delay.

A Direct link starts with `octoboard+direct://v1/` followed by the signed invitation encoded as base64url.
Treat it as a secret. The protected `direct-spent.json` file contains only invitation digests and expiry
times. The `direct` field of `devices.json` stores public grant details. The device-only Keychain service
`dev.octoboard.ios.direct` stores the matching keys and revocation records. Only a successful load of the
entire device list permits removal of orphaned keys. If deleting old keys fails, a separate warning
waits for the current sheet to close. Unlock the device and restart the app to retry cleanup.

Pairing notifications identify the new device and the computer, even when another computer is selected.
They wait until open sheets and dialogs close, so checking a code or editing a device is never interrupted. Review
and revoke pairings on the computer.

## SSH

Choose **Password** (the default) or paste an **OpenSSH private key** when connecting. The app accepts
Ed25519 and RSA keys and asks for the passphrase if needed. It saves only the choice. The password, pasted
key and passphrase stay in memory for that connection's retries and are dropped on disconnect, refusal or
a change of method. A server that accepts only keyboard-interactive sign-in is unsupported.

The password is asked for on a sheet, **Enter password**, whose field is ready to type in, with the software keyboard
up unless a hardware one is in use. The sheet is full height on an iPad, so that the keyboard does not move it, and half
height on an iPhone. The × (**Cancel** to VoiceOver) stops the attempt and returns to the devices.

The private key is asked for on a sheet of its own, **Paste private key**, with a field for the key and one for its
passphrase. It opens at full height, so that both fields show without scrolling. Both sheets say which device and user
they sign in to and name each field above its card, so the only text inside an empty field is its example. **Connect**
with no password or no key keeps the sheet open and says under the field what is missing.

The passphrase is cleared from its field before the private key's sheet closes, so that iOS does not take the two fields
for an account and offer to save them as a password. Swiping the sheet down empties the field as the sheet starts to
move, and letting go before it closes puts the passphrase back.

Choose a method when adding a device or edit it later, even before the first successful connection.
Saving a change of method cancels any pending attempt and its questions, keeping the same host's pinned
fingerprint. A connected device reconnects with the new method. Otherwise the next connection uses it.
If **this app's key** is installed, confirm turning it off before choosing another method.

A host with no pinned fingerprint is confirmed on a sheet, **Confirm the host key**, worded as the desktop
application's question (see "What a connection asks or reports" in `docs/product/remote-daemons.md`): the whole
fingerprint on a line of its own, selectable, and **Learn more** folded under it, which answers nothing; there it says
that a host key that has really changed is cleared when the device is edited. The × (**Cancel** to VoiceOver), or
swiping the sheet away, leaves the key unconfirmed; **Connect** confirms it. Offering to start a daemon that is not
running stays an alert.

## The device list

The list of devices is titled **Remote devices**, as the desktop application's page is (see
`docs/product/remote-devices-page.md`). Each row, in the compact list and the iPad sidebar alike, shows an icon for the device's
connection state, its name, its connection methods or SSH `user@host` on one line, the daemon version when connected and known, and **More
actions**. The icon alone shows the state, as on the desktop application's page: a green server when connected, a
spinner while connecting or reconnecting, a red server with a lightning bolt when the connection failed or the daemon's
version does not match, and a grey crossed-out server when not connected. VoiceOver reads the state right after the
device's name. An address too long for its line fades out and scrolls rather than wrapping. In the compact list a
failure's reason shows under the address; on iPad the detail column shows it instead.
Choose **Remove** in a saved device's **More actions**, or swipe its row and tap **Remove**, to open the **Remove device**
confirmation for that device. It names the device, says it is removed from the list on this iPhone or iPad, and explains
that Octoboard keeps running on the remote computer. Where this app's key is added for the device, the confirmation
also says that the key is removed from the server and its private key from this app, and, where another saved device
signs in to the same account with a key of its own, that such devices keep theirs.

**A list that cannot be read is never taken for an empty one.** The list is readable only while the phone is unlocked.
Where it cannot be read, or not understood, an alert says so, no device is shown and none can be added, and the saved
devices and their keys stay as they are. The app reads the list again each time it comes to the front and before
adding a device, and a device added once that succeeds joins the ones already saved. **A change that cannot be saved**
is told the same way and changes nothing: the device keeps its details, its connection and this app's key.

The **Devices** tab keeps **Add remote device** (+) available even before the first device is saved.
It offers scanning, link import and **SSH link**. The empty page shows only the two direct connection
shortcuts. On iPad the button appears in the detail toolbar when the empty sidebar is hidden.
**Scan QR code** accepts both a direct pairing code and an existing
SSH code from `octoboardd connection`. **Import from Link** accepts either kind. An SSH link fills the SSH form.
In **SSH link**, scan an SSH code, import a link or fill in the fields directly. When scanning is unavailable the scanner offers link import.

On iPad with room for two columns, the sidebar initially selects the current device or the first one. The state icon keeps its
color on the selected row. A sidebar row's **More actions** offers what the compact row's does except **Edit**, since
the detail column edits the device in place.
Selecting or adding a device shows its details without connecting or changing the workspace. The right column
starts with one line: the connection's status, and at its end **Sessions**, with a chevron, when connected, where the
whole line opens it; otherwise a **Connect**, **Retry** (after a failure) or **Cancel connection** (while connecting,
which asks to confirm) button, and tapping the status does nothing. Where the two do not fit side by side, as at the
largest text sizes or in a long translation, the action moves under the status. Tap the
separate failure reason under **Retry** to see the details without retrying. **More actions** is in the detail
toolbar too, so it stays available with the sidebar hidden.

Edit a saved device directly in that column. **Save** validates the fields and **Discard** restores the saved
values. Switching devices with pending edits asks whether to discard them or keep editing. A demo connection
without a saved device shows connection controls only. In compact layouts choose **More actions** →
**Edit** to open the same form in a sheet.

A device paired only through Direct shows just its current name. Enter a name that is nonempty after
trimming. A device with SSH also offers its SSH fields. Renaming changes the saved device on this
iPhone or iPad alone. The pairing, keys and connection stay intact. If saving the device fails, the
app shows an alert and keeps the draft open for another attempt.

In either layout, remove a saved device from **More actions** or by swiping its row left. In two columns **More actions**
removes the device shown, with the sidebar hidden too.
**Accounts** in that menu is available once the device is connected and its accounts have loaded.
The page opens directly on that device’s accounts, independently of the device open in Sessions.
Choose an agent when several are configured. Each agent’s list includes the default and named accounts in saved order, including disabled accounts and those with
no usage reading. Usage refreshes on opening and on pull to refresh. Disabling an account keeps it out of new
sessions until restored. Running sessions continue. Losing the connection closes the page. Use the computer
to sign in, add or remove accounts, edit account details, or redeem usage-limit resets.

**Settings** in the same menu, offered whether or not the device is connected, opens the **Device settings** alert
with one **OK** button. It says, in three sentences, that the device's settings cannot be changed in this app, that
the user can open a hub session on the device and have an agent change them, and that the user must use
the desktop app for settings outside the agent's authority (see "Who reads and changes what" in
`docs/product/agent-settings-tools.md`). Opening the alert does not interrupt a connection in progress.

In compact layouts tap a device to open **Sessions**. An already connected device opens immediately. Otherwise the list stays
visible while the app connects or waits for the connection already in progress. In compact layouts adding a device starts this
same flow after the form closes. Only a device whose workspace has loaded opens, and only while it is still
the latest choice on **Devices**. Switching tabs or choosing another device ends the pending navigation.

In both layouts, opening a device or retrying from **Devices** shows one centred loading toast naming
the device after a quarter of a second. It leaves the status and controls usable and hides while a sign-in
or confirmation needs an answer. It clears on success, failure, cancellation or a change of destination.
Background connections alone keep their progress in the device status.

While the status shows progress, tap the status or the compact row to confirm whether to stop.
**Keep connecting** leaves the attempt and its pending navigation unchanged. **Cancel connection** stops
the attempt and automatic retries for that device alone. The device stays saved and can be tapped again.
A connection that finishes while the confirmation is open closes it and proceeds with the result. Cancelling a sign-in or confirmation opens no error alert. A failed open shows a
system alert on **Devices** after any sign-in sheet closes. It explains the cause, includes available diagnostics
and offers **Try again** or a way to set the daemon path. Dismiss it to stay on the list. Tap the information
button beside the compact row’s reason to review **Details** without retrying, or tap that row to retry.
Automatic retries do not reopen the alert or switch tabs, except that one that succeeds opens what a tapped
notification of that device is still waiting to open (see "In the iOS app" in `docs/product/notification-settings.md`).

To disconnect, choose **Disconnect** in **More actions**. If an open workspace loses its connection, **Sessions**
keeps its content in place. A centred loading toast shows automatic reconnection and the last known reason.
It takes precedence over terminal progress. When the app can offer **Try again**, the reason and action appear
in a warning banner and the toast clears. The workspace switcher stays above the list as you scroll. Switching
workspaces updates the list with that workspace's sessions and projects.

At launch, after App Lock is unlocked, the app connects to the last saved device that was selected and
successfully loaded its workspace. It uses the usual sign-in and host checks and opens the session list only
after the new connection loads the workspace. The device list remains available during this wait. In an
iPad detail column the loading toast names the device in place of the toolbar title. When a tapped notification
launches the app, its device is connected in place of the last one, as long as it is still saved (see "In the iOS app"
in `docs/product/notification-settings.md`).

Only the device ID is remembered for this purpose. An unsuccessful attempt leaves the previous choice
in place. Disconnecting, removing or changing the address or account of the remembered device clears
that choice. Returning from the background does not start another launch attempt.

A session notification of a device that is still connecting selects **Sessions** before the first snapshot
arrives. The same centred toast shows progress and any temporary connection problem. The main tabs stay available
without a device title or a back arrow. Choose **Devices** to cancel from the progress row. A stopped connection or a refusal
shows the reason and **Try again** in place of the toast. An incompatible version keeps its version details.

On a device's first visit, the list highlights the first unarchived session in list order across workspaces. After
you choose a session, the app remembers it for that device on this iPhone or iPad and highlights it on a later
visit or app launch. If the remembered session has been removed or archived, the first available session can
take its place in the list. The list also has controls to start a session.

On iPhone and in iPad windows narrower than 680 points, tap a row for full-screen detail. Back returns to the
same list position and project folds, with the tabs visible. Tap the Report button to open Report, use **More**
for the other panels, or swipe left to open a panel.
Swipe left again to cycle through panels, or swipe right to close the panel.

A raised hand on the Sessions icon means a session on the current device is waiting for you.
VoiceOver announces the waiting count.

On iPad the app has one window, which can share the screen with other apps and be resized. A wide window starts
with the sidebar open. Hide or show it in any tab and the other three follow immediately, keeping their own
selections and edits. The choice lasts while the window is open. The list narrows as space runs out
to leave room for the detail and any side-by-side panel. Use the sidebar button to hide the list and
tap it again to bring the list back. The detail stays open. Opening or closing panels, answering questions
and rotating the iPad preserve that choice.

In iPad windows with columns, the four tabs stay centered at the bottom of the app window as you switch tabs
or open, close or resize a column. Where the tabs overlap the sidebar, Files, Processes or Report, the
content scrolls behind them. At the end of the list or page, the last item clears the tabs with the same
gap as the composer. The composer and shell terminals stay clear of the tabs throughout.
Tap a tab to switch pages immediately. The highlight slides to the selected tab. Press and drag to preview
tabs without leaving the current page. Release over a tab to open it or outside the bar to cancel.
Reduce Motion skips the animations. A docked keyboard covers the tabs, leaving the composer directly above
the keys. Dismiss the keyboard to bring the tabs back. A floating keyboard leaves the tabs in place.

In **Sessions**, tap a panel button at the top right to open the panel. When space is tight, the buttons
other than Report fold into **More** (see "The panel toggles in the top bar" in
`docs/product/right-pane-panels.md`). While the session is visible, tap another panel's button or menu item
to switch.

In iPad windows at least 680 points wide, the sidebar takes up its own column in both orientations.
In landscape from 960 points wide, the panel opens beside the session whether the sidebar is open or closed.
In this layout the panel is 220 to 400 points wide. Its maximum drops below 400 when necessary to leave
room for a 400-point sidebar, system spacing and at least 240 points for the session. This limit applies
even when the sidebar is narrower or hidden.
In other windows with columns, the panel fills the entire session column while the sidebar is open.
Close the panel to see the session beside the sidebar, or hide the sidebar to see the session beside the panel.
The session and panel initially share the space equally. Showing the sidebar again hides the session and keeps your draft.
With both the sidebar and panel hidden, the session fills the window.

In **Sessions** with columns, swipe right from the left edge of the window to bring back the sidebar, even
with a panel open. Swipe left from the right edge to open a panel. Each gesture must start less than 24 points
from its edge. With a panel open, swipe left to cycle through panels or right from the interior to close the panel.
The edges and directions reverse in right-to-left languages.

On iPadOS 26 or later, hold the edge between two columns for 0.15 seconds, then drag to adjust their widths.
A quick swipe leaves the widths unchanged. You can start on either side of the sidebar's edge, whether
the session or a panel is next to it. A full-height line marks the edge while you hold it. The panel has
a shadow along its inner edge beside either the sidebar or the session. In landscape, the sidebar can be
260 to 400 points wide. In portrait, the sidebar and the column beside it each keep at least 240 points.
You can widen the sidebar until the other column reaches that minimum.
In either orientation, the panel buttons other than Report move into **More** when a
panel is beside the session or the session has less than 540 points of width with no panel open.
With VoiceOver, swipe up or down on **Resize panel area** between the session and panel to widen or narrow
the panel. Before iPadOS 26 the panel's width is fixed and a thin line separates it from the session.

On iPadOS 27 or later, the **Sessions** tab remembers separate sidebar widths for portrait and landscape.
Rotate the iPad to restore the width you chose for that orientation, as space permits. Use **Hide sessions**
and **Show sessions** to hide and reopen the sidebar. With VoiceOver, select **Resize sidebar** on the divider
to hear the sidebar’s share of the window width. Swipe up to widen it or down to narrow it, in 40-point steps
up to the limits for that orientation.

Files opens its viewer, search results and changes in a sheet. The sheet stays open when you rotate the iPad
between two layouts with columns. Press and hold a file or folder in the tree or the filtered list to open
its menu. The preview highlights just that row within the Files column.

On iPhone and iPad, a swipe to the next panel slides the current page out to the left and the next page
in from the right. The direction mirrors in right-to-left languages. Back or a reverse swipe still closes
the panel. In iPad windows at least 680 points wide, the panel slides in and out at the trailing edge.
When the panel opens beside the session, the session narrows to make room and expands again on close.
Showing or hiding the sidebar keeps the open panel onscreen without replaying its slide.
Switching panels keeps the panel's edge in place. The app remembers separate panel widths for wide landscape
windows and the split that requires hiding the sidebar. It restores each width as space permits.
Reduce Motion replaces page slides with a fade and skips the column slide.

In iPad windows at least 680 points wide, **Questions** slides up from the bottom to cover the session,
any open panel and the bottom tabs. Reduce Motion skips the slide. Tap the down arrow to collapse Questions.
The tabs and any previous panel return. The same happens when the questions are answered or withdrawn.
To reopen collapsed questions, tap the banner on the session.

The sidebar stays available. If it is hidden, use **Show sessions** in the Questions toolbar to bring it
back. Selecting another session hides the first session’s questions. The tabs return unless the new
session has its own questions expanded. Switch back while the same questions are pending to resume
your draft. Questions you left expanded reopen automatically, and collapsed questions stay collapsed.
Rotation and window resizing keep the selected session, panel and drafts.

When no device is selected, **Sessions** can use a connected device. Disconnecting keeps the remembered session,
and removing a saved device clears it. If you disconnect or remove the selected device, another connected device
can supply the list. A background reconnect keeps the current screen.

When **Sessions** or **Scheduled tasks** needs a connection, **Go to Devices** opens the device list. **Scheduled
tasks** shows the connected device's tasks. Each row leads with an icon of the task's state, as on the desktop (see "The
list of tasks" in `docs/product/scheduled-tasks-page.md`): an alarm clock when enabled, the same clock crossed out in
grey when off, and a spinner while running. VoiceOver reads the state after the row's text. A title too long for its row
stays on one line, which can be dragged to read the rest, as a session's title can. Open a task to edit it or see its
runs. A run's session link and a session notification each open the named session detail directly. A task notification
opens its task in **Scheduled tasks**. Where the device has to be connected first, both open once it is (see "In the
iOS app" in `docs/product/notification-settings.md`).

In an iPad window at least 680 points wide, **Scheduled tasks** and **Settings** open with their lists beside the
selected task or settings page in either orientation. The tabs remain available. The first task and **General**
are the initial selections. Choosing another task with unsaved changes asks whether to discard them or keep editing.
A new task has its own form. The × (**Cancel** to VoiceOver) returns to the previous selection. **Devices** remains a
list with separate actions for editing and account management.

The **Settings** tab is available without a connected device. Its pages are **General**, **Appearance** and
**Security**, in that order. **General** holds **Language** and **Notifications**, which opens the app’s notification
settings in iOS. **Security** holds **App lock** (see
"The iOS app's language" in `docs/product/language.md` and "App lock on iOS" in
`docs/product/settings-the-client-keeps.md`). **Appearance** holds the app's theme (Light, Dark or System), accent color
(blue by default), rendered Markdown document style (Tailwind, GitHub, Newsprint or LaTeX) and conversation font
size. On iPhone and in narrower iPad windows, use the system back button to return to **Settings**. Pick an
accent swatch or use the font-size slider to choose a whole point size from 10 to 24 (15 by default). Changes apply
immediately across devices on this phone and stay on this phone. The conversation size applies to messages and the
session terminal. Shell terminals in the Terminal panel keep their own size.

A primary button in a page's content, such as the lock screen's **Unlock**, is filled with the accent color. Its text
is white in the light appearance and black in the dark one, where the accents are lighter and **Black** fills with
white. A disabled button has the system's own look. The initial of a workspace with no image, and a selected
modifier on the terminal's shortcut bar, are drawn on the accent color by the same rule.

A switch that is on is filled with the accent color, except with **Black** in the dark appearance: the accent is white
there, so the switch takes the system's green and its white knob stays visible.

## Connecting again

A connection that drops, or an attempt that fails for a reason waiting may mend (the server not answering, say), is
tried again by itself after pauses that grow between failed attempts — 1 second, then 2, 4, 8 and 16, up to
**30 seconds** — and the count starts over once a connection has carried the daemon's state. These attempts ask
nothing.

**A refusal** — the server refuses the sign-in, shows a host key other than the one pinned, or the daemon refuses the
key it published for connecting — is tried again by itself only after **5 minutes**, so that a password the server
refuses is not sent again and again. The device row and the connection banner name the refusal.
Tap the row or choose **Try again** in the banner to retry immediately. The app asks again for what the
connection needs, including a password or private key. If a failure stops automatic retries, tap the device row to reconnect.

When reconnecting over Direct, the app uses Bonjour to look up the saved computer's service.
The query can reveal which computer the app is looking for to others on the network. See
"Direct on the same local network" in `docs/product/remote-access-settings.md`.

iOS can ask for local network access on first use, including during discovery. The answer can be
changed in the system's settings. The app reports a failed connection without assuming that the
permission was the cause.

## This app's key

**The app can sign in to a device with a key of its own**, so that later connections ask for no password. It is added
to the device's host only where the user agrees to it, and taken back from the host and from the app when the user
turns it off, removes the device, or confirms a change that gives it up. Adding and taking out this key's line is the only
change the app makes to a host's files.

- The key is an Ed25519 key pair made for that device. The private key is kept in the app's keychain, readable only on
  this phone while it is unlocked, and never synced; only the public key is sent.
- Its line is the public key, marked `Octoboard on <the phone's name>` (with the start of the device's id after it for
  a device whose first sign-in used another's key, see "Signing in with a saved device's key"), in the remote user's authorized keys, the same
  file the desktop application's key goes in (see "Device keys" in `docs/product/remote-daemons.md`), and added and
  taken out by the same rules: the line is appended only where it is not there, every other line is kept as it was, and
  a host that does not accept a key that was just added has it taken out again.
- **One change at a time.** The app changes the file only while it holds a lock on the host, which the desktop
  application takes too, so that one change does not undo another: a line added while another is taken out stays, and a
  line taken out does not come back. It holds whatever device, address, computer or app a change comes from.
  - A change that finds the file locked writes nothing. The app tries again every second for up to 15 seconds, and stops
    adding a key when the user disconnects meanwhile. It tries again only where the host says that the file is locked: a
    lost connection or any other failure is not repeated.
  - If the file stays locked, an alert says that nothing was changed and to wait before trying again.
  - On a macOS or Linux host the lock is the folder `~/.ssh/authorized_keys.octoboard-lock`, so the host needs no tool of
    its own for it. A change that is killed, or cut off by the host shutting down, leaves the folder there. The app
    cannot tell it from a lock in use, so it never deletes it, and no key can be added or taken out until someone on the
    host does. The alert names the folder, and says to make sure that nobody is changing a key before checking it.
  - A host whose `.ssh` folder cannot be written cannot be locked, and no key is changed there.
  - On a Windows host the system lets go of the lock when a change ends, however it ends. Where PowerShell is the SSH
    server's shell, the app does not learn that the file was locked, so it does not try again by itself.
  - Earlier versions of either application, `ssh-copy-id` and an editor take no lock. Taking a line out rewrites the
    file, so the file is compared, byte for byte, with the copy the rewrite was made from just before it is written.
    Where another program changed it meanwhile, or a small host has neither `cmp` nor `od` to compare by, nothing is
    written, the change fails, and it is not tried again by itself. What such a program writes between that comparison
    and the end of the rewrite is still lost.
  - A change whose end the host does not state (its command was killed, or the connection's channel closed early) does
    not count as made.

A device's key is **added**, **not added but asked for at the next connection** (what a new device starts as, and what
turning the key on leads to), or **off** (the user said no when asked, or turned it off).

### Asking before the key is added

After signing in with a password or pasted key, once the daemon has been reached, a connection the user asked for asks about a key
that is neither added nor off, on a sheet titled **Turn on quick sign-in?**: a key of this app's own is added to the
named device so the next connection does not ask for credentials again; its public key goes to the server, its
private key stays in the app's keychain, and it can be turned off at any time when the device is edited. **Learn more**,
folded until opened, says that one line, this app's public key with its mark, is written to the named file for that
user on that host and nothing else in the file changes; that removing the device or turning its key off removes the
line from the server and the private key from the app; and that without it connections keep signing in as they do, the
question is not asked again, and the key can be turned on later when the device is edited. Opening or closing it
answers nothing, and the sheet cannot be swiped away: its two buttons are the only answers. As on the sheet that asks
about a host key, they cannot be used for half a second after the sheet has come up, after another question takes its
place, or after the app comes back from the background.

- **Add** (**Add key** to VoiceOver) adds the key; the device signs in with it from then on, once a sign-in with it has
  been accepted. The device keeps how it signed in before the key, the method alone and never the credentials, as the
  desktop application's saved daemon does (see "The way it signed in before" in
  `docs/product/this-computers-key-on-remote-hosts.md`): what a
  sign-in asks for where the key is refused or lost, and what the device goes back to where the key is turned off, said
  no to, or given up by an edit. A key added again after the host stopped accepting it keeps
  what the first one kept, and a key an earlier version added goes back to the password.
- **Do not add** adds nothing; the answer is remembered with the device, whose key is off
  from then on. Where the app still holds a key for it (one the host stopped accepting, say), that key's line is taken
  out of the host over the same connection.
- **A question left unanswered** — the device disconnected, or its host, port or user changed while it was open — is
  remembered as nothing, and the next connection the user asks for asks again.
- Reconnections and attempts the app makes by itself ask nothing about the key and add none. A host that cannot say
  which file its keys are in is not asked about; the next connection asks again.
- A key the host no longer accepts makes a connection the user asked for ask for the previous sign-in method, after which the key is
  asked about again as at a first connection; an attempt the app makes by itself takes it as a refusal (see
  "Connecting again" above).

### Signing in with a saved device's key

**A new device can sign in the first time with the key this app made for a saved one**, so that the same account on the
same machine, saved again under another address, needs no password. While adding a device, **Sign in** offers **Key of a
saved device** beside the password and the private key text where some saved device signs in with its key and has its
host key pinned. The user picks the saved device; none is picked for them, even where only one can be. An existing
device is not offered this.

- **The account has to be the same.** The user typed for the new device has to be, letter for letter, the one the saved
  device's key was last accepted for; **Add** otherwise names that user under the choice and adds nothing. A device is
  offered only once a sign-in with its own key succeeded and was recorded, with the host key it succeeded on; one whose
  key an earlier version added is offered after its next connection. Where its key can no longer be read, **Add** says
  so under the choice and adds nothing. The app
  reads no SSH configuration, so the user in the form is the user that signs in. A host key the new device already has,
  from its connection details, has to be the one pinned for the saved device.
- **The connection goes to the new device's address and port.** The saved device's own address is not contacted and need
  not answer: only the account, the host key and the key are taken from it. A server that shows any other host key is
  refused before the key is used, and no host key is offered for confirmation in its place.
- **The key is used for one sign-in and is not copied.** It is read from the saved device's place in the keychain as it is
  used. The new device is saved as one that signs in with a password, with nothing in its record of the other device.
- Once the daemon has been reached, the sheet of "Asking before the key is added" asks about a key of the new device's
  own, saying whose key signed in. **Add** makes another key pair, adds its line and uses it from then on, once a
  sign-in with it has been accepted. **Do not add** leaves the device signing in with a password. Either way the saved
  device's key is not used for the new device again.
- **Where the user agreed and no key could be added**, or the question was left unanswered, the connection stays, and an
  alert says that the next one asks for the password and then about the key again, after why where the host's file was
  locked. It names the line's mark where the
  line may be on the server all the same, even where the saved device was changed or removed meanwhile; the app then
  keeps that private key, the next add uses it, and turning the key off or removing the device takes it back.
- **An address that does not answer, or a server without a running daemon,** leaves the choice in place: the app does not
  try again by itself, and the user's next attempt uses the saved device's key again. So does correcting the new
  device's address. While it is in place, the device's form says so under **Sign in**.
- **Everything else ends it**, and the next connection signs in with the password, confirming the host key as for any new
  device: another host key, the server refusing the key, the saved device changed, removed or turned off before the
  new key is added, a disconnect or a cancelled connection, a change of the new device's user, host key or sign-in
  method, and the app closing. Each refusal says which it was. None changes anything of the saved device.
- **From then on the two are independent.** Removing either device, or turning its key off, takes out its own line and
  its own private key. A connection that is already open lasts until it ends, even where the saved device whose key
  signed it in is removed meanwhile.

### The key in the device's form

Editing a saved device with SSH shows **This app's key** with a switch and a footer explaining the key's state: that it is added for
`user@host` (the address it was added at) and connections sign in with it, that it is not added yet and the next connection asks before adding it,
or, while off, that turning it on makes the next connection ask. The switch is unavailable while the key is being
turned off.

- **Off, where the key is added**, asks first, saying that the key's line is taken out of the server's authorized keys,
  its private key removed from the app, and later connections use the previous method. The key is then taken back (see
  "Taking the key back" below) and the device kept, signing in as it did before the key from then
  on. The same is asked, and done, where a line may be on the server although the device does not sign in with the key.
  Where another saved device signs in to the same account with a key of its own, the question adds that it keeps it.
- **Off, where nothing is added**, changes nothing on the host; the answer is only remembered.
- **On** adds nothing by itself; the next connection asks before adding the key.
- **Saving the form** keeps the key as the device has it when saved: a key turned off, or added, while the form was
  open is not undone by the save.
- **A change of host or port alone** (the same machine by its Tailscale name, say) keeps the key, its line and the
  pinned host key, and does not contact the old address. The footer adds that at the new address the key is used only
  if the server shows the pinned host key, until a connection there has signed in. Saving disconnects the device and
  connects it again at the new address where it was connected or connecting; otherwise the next connection goes there.
  A server that shows another host key is refused before any key or password is sent, and the pinned host key is never
  replaced by itself.
- **A change of user, or clearing the pinned host key,** gives the key up, which belongs to one account on one machine.
  Saving asks first, naming the account the key was added for: the key is removed from the server and from the app, and
  keeping it takes adding a separate device instead. **Cancel** saves nothing and leaves the form as it is. Where the
  saved device changed while the question was open, the answer is not used and nothing is saved.
- **Clear**, under the pinned host key, asks before it clears, with or without a key, saying that the next connection
  asks to check the server's host key again. A change of user keeps the pinned host key.

### Taking the key back

The key is taken back when the device is removed, when its key is turned off, and when a confirmed change of its user or
its pinned host key is saved; a save that fails removes nothing. Where a line may be on the host and the keychain cannot
be read, the device stays as it is and an alert gives the keychain's reason. Taking it back signs in to the host with
the key itself, as pinned, takes out exactly the line that carries this key, and then removes the private key from the
keychain.

**The host is the one the key was last known good at.** A device pointed at a new address remembers the earlier one,
with its account and pinned host key, until a sign-in at the new address succeeds on the same host key. So a key whose
device was given a wrong address can still be turned off, or its device removed, with the line taken out where it is,
and the alerts name that host. A device an earlier version saved gets this at its first change of address.

- **A host that cannot be reached, refuses the key, or whose file does not hold the line** does not hold up the
  removal, the change or the switch, and the private key is removed all the same. An alert then says that this app's
  key could not be removed from the host, so the line with its mark may still be in the user's authorized keys there,
  in the named file where the app knows it, for the user to delete on the server; it adds that the private key was
  removed from the app where it was. What the host said follows.
- **A rewrite of the host's file cut short** is told instead, in an alert saying that the user's authorized keys may be
  incomplete and naming the copy of their earlier content the server keeps, to restore the file from.
- **A keychain that does not remove the private key**, or cannot be read to tell whether it still holds it, is told too,
  naming whom the key was kept for, with what the keychain said; where the line stays as well, one alert tells both.
- **A private key kept for a device that no longer signs in with it** (one whose line may still be on the host, see
  below) is taken back the same way where the host's key is pinned: a host that refuses the key holds no line of it in
  effect, and the private key is removed; a host the key signs in to but whose file does not hold its line has the line
  somewhere the app does not look, which is told as a line that may still be there, and the private key is removed too;
  where the line could not be taken out for any other reason (a host that cannot be reached, say), the private key is
  kept, so that a later take-back can still sign in with it, and the alert adds that the app
  keeps the private key for that, and that deleting the device removes it. With no pinned host key and no line recorded
  the private key is removed at once.
- **A recorded line whose private key the app no longer holds** (on a phone restored from a backup, say) is told as one
  that may still be there, and the device goes on naming it while it is kept.

**A key change, once it has started on the host, finishes there** even if the device disconnects or is given another
address or user meanwhile, and a new connection adds no key before it has: the line being added is then taken out again,
and the device is not recorded as signing in with the key. A private key made for an add is removed only once its line
is known to be gone, and none is made while the keychain cannot be read, as it may hold an earlier one; while the line
may still be on the host, the private key stays, for the next add to reuse or for a later take-back.
The same holds for the key taken back after the user said no to it.
