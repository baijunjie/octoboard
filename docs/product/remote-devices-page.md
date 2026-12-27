# The Remote devices page

The main window of the macOS and Windows applications has a **Remote devices page**, where the remote devices the
owner has saved are listed, added, changed, removed and connected to. It is a page of the main window as a workspace's
sessions are, and takes their place while it shows: the sidebar lists the saved remote devices instead of a workspace,
and the content area shows the selected one's settings instead of a session. A remote window and a browser have no
such page. What a remote device is, what is saved of one and what connecting to one does are in
`docs/product/remote-daemons.md`.

## Connection methods

**Add remote device** opens **Direct connection** first. The **SSH** tab keeps its draft when the owner
switches tabs. The app checks the link locally on paste, Enter or **Review pairing**. Leaving the field does not check it. Review
the target and the connection service before requesting pairing. Only a custom service shows its address.
The link is single use. Check that both computers show the same code and approve once on the target.
Leaving while waiting for approval asks whether to cancel pairing, including Escape in **Pair again**.
Switching to SSH keeps its draft. Canceling the entire form asks before discarding a hidden SSH draft. An expired link requires a new one. Check the
clocks on both devices and on a self-hosted service when the times differ by more than 30 seconds.

**Add direct connection** pairs an existing SSH device in place. The pairing link does not import SSH
settings. A Direct-only device shows **Rename** next to its name. **Add SSH** keeps this name, even
when the pasted SSH details include another one. Confirm that a changed SSH destination
belongs to the paired computer before saving. The connection methods card shows the route in use, a
reconnecting route or a pairing that needs to be renewed. In that last case **Pair again** is the main
action and the card omits the SSH fallback suggestion. Retry requests an immediate attempt. Switching
to SSH is always explicit and appears only for the failures listed in [Remote daemons](remote-daemons.md).

**Pair again** uses a new invitation. Removing Direct deletes the local pairing and private keys and
keeps any SSH settings. A Direct-only device has just **Remove device**. Removing a device also deletes its
pairing and private keys. To revoke a pairing on the target, use its **Settings → Access → Direct connection**.

## Opening and leaving the page

The page is opened by:

- the rail's **Remote devices** button, under the Scheduled tasks button (see "The rail" in
  `docs/product/window-layout.md`). The
  button only opens the page: pressed while the page shows, it does nothing. While the page shows, the button is drawn
  with a filled circle behind its glyph and tells assistive technology it is the current item, and no workspace's avatar is
  marked current. Its tooltip, and its name, are Remote devices, followed while any connection is held by how many
  are connected;
- the **Remote Devices** item of the application's menus (see "Where remote devices are reached from" in
  `docs/product/remote-daemons.md`), which brings the main window forward, back from the background or from being
  hidden, showing the page;
- a question or a failure of a connection that the page has to show (see "Connecting from the page" and "What is handed
  to the page" below).

**The page is left by going to another place of the window**: choosing a workspace's avatar on the rail, or anything that
changes the current workspace or the selected session — a session chosen from a notification, the menu bar icon's menu
or the waiting count — Back and Forward to a place without the page, the Scheduled tasks button, whose page then
shows instead (see `docs/product/scheduled-tasks-page.md`), or Quote in the file viewer or the Find in files preview,
which shows the conversation view it writes into (see "Selecting and copying" in `docs/product/file-viewer.md`). `Escape` does not leave it. What the window
showed before is kept as it was while the page shows — the terminals go on with their state, the sidebar keeps its
workspace's folds and filters — and is there again once the page is left.

**The page is part of the navigation history** (see `docs/product/navigation-history.md`): opening it is a visit, and so
is choosing another device on it. Opening a new device's form is not. A place naming a device that is no longer saved
is passed over.

**Which device the page shows when it opens**: the one last chosen on it, remembered across launches, while it is still
saved, else the first saved one.

**Leaving the page, choosing another device or starting Add remote device while the form holds changes not saved asks
first**, and a change the user did not make keeps the form (see `docs/product/leaving-a-form-with-unsaved-changes.md`).

## What the page shows

The top bar keeps **Back**, **Forward** and the sidebar toggle, which reads **Show remote devices** or **Hide remote
devices**. Its breadcrumb is **Remote devices** followed by the shown device's name, or Remote devices alone while a new
device is being added or none is saved. There are no panel toggles and no right pane on the page.

Nothing but the frame is drawn, in the sidebar and in the content area, until the saved remote devices have been read.

### The list of devices

The sidebar lists the saved remote devices. It is the sessions' sidebar, docked, resized, hidden, floating and opened as
a drawer as that one is (see `docs/product/pane-docking.md` and `docs/product/sidebar-drawer.md`), and it is there even
with no workspace at all. To assistive technology it is named Remote devices.

- **Its header** reads **Remote devices**, with a **+** button, Add remote device.
- **One row for each saved remote device**, in the order they were saved: a leading glyph that shows its connection
  state, then its name. A green server means **Connected**, and also **Opened in browser**, which a small grey browser
  window at the row's end tells apart, with **Opened in browser** in its tooltip; no other
  state shows anything there. The grey spinner means **Connecting** (the device being connected from this page,
  including while an update offered by the version mismatch dialog connects it) or **Reconnecting**, and holds still
  with reduced motion. A connection started outside this page, from a menu that lists the saved devices (see
  "Where remote devices are reached from" in `docs/product/remote-daemons.md`), leaves the row at **Not connected**
  until it is made. A device not connected whose window a launch could not bring
  back for a version mismatch (see "Bringing remote windows back at launch" in `docs/product/remote-daemons.md`) shows
  an amber server with a lightning bolt, **Versions do not match**. Any other device shows a grey crossed-out server,
  **Not connected**, the quiet look of an ordinary row. Every glyph takes the same place, so the names stay in one
  column as states change. As in a session row, the ⋮ menu folds away while the row is not hovered, focused or
  selected, and slides in at the row's end when it is, moving the browser window to its left. Hovering over the glyph shows the state
  in words, and the row's accessible name includes it. The glyphs follow connections as they are made, dropped and
  ended.
  The row of the device the content area shows is marked as the selected one, and choosing a row shows that device.
- **A row's ⋮ menu**, also opened by a right-click on the row, holds **Connect** (**Open** for one that is connected)
  and, after a separator, **Remove**. Connect and Open are unavailable while another device is being connected.
- **With none saved**, one compact empty row says there are no remote devices yet; pressing it starts Add remote device
  (see "The compact row" in `docs/product/empty-states.md`). It stays while a new device's form is open.

While the page shows, resting the mouse on a workspace's avatar does not float the sidebar in. In a window too narrow
for the sidebar to dock, pressing the Remote devices button inside the open drawer leaves the drawer open, now listing
the devices; choosing a device, or starting Add remote device, closes the drawer, as choosing a session does. The
dimmed area behind the drawer is named Close remote devices.

### A saved device

The content area shows the selected device under a header holding its name, as the page's heading, the badge of its
connection where it is connected, its SSH destination as saved, `user@host:port` with a blank user or port left out,
read left to right in every language, and
**Connect** (**Open** for one that is connected; see "Connecting from the page" below). The **Reconnecting** badge, a
warning badge, pairs a spinner in the badge's text colour with its status text. A device not connected that a launch
left behind for a version mismatch has a warning badge, **Versions do not match**, in its place; its Connect shows the
version mismatch dialog where the mismatch is still there. Under the header is the device's form (see "The form" below), then
the **This computer's key** card (see "This computer's key" below), and last, in a card of its own, the **Remove
device** row with **Remove**. The This computer's key card is not shown for a device saved to sign in **Automatic**ally
or with a **Private key file**, for which the key is never offered (see
`docs/product/this-computers-key-on-remote-hosts.md`).

**Remove**, from this row or from the row's menu in the sidebar, opens the **Remove device** confirmation. It names
the device, says that it is removed from this device's list, and explains that Octoboard keeps running on the remote
computer. Where this app's key is added for the device, it also says the key is removed from the server and its
private key from this app. Confirmed, it takes the key back where one is added, which may
take seconds, and removes the saved daemon (see "Taking the key back" in
`docs/product/this-computers-key-on-remote-hosts.md`). A window open on it stays until it is closed; where its key was
taken back, it cannot reconnect once its connection drops (see "Turning the key off and on" there). The page then shows the first saved device, or, with none left, the empty state.

### This computer's key

The card holds one switch row, **This computer's key**, which shows and changes the state of this computer's key for
the device (see `docs/product/this-computers-key-on-remote-hosts.md`). The switch is on in two of the three states, so
its line, which says which state it is, is also the switch's description to assistive technology:

- **Added**: the switch is on, and its line says the key is added for the `user@host` where it last signed in, which
  after the device is saved with another address stays the earlier one until the key has signed in at the new one (see
  "Changing a remote device whose key is added" in `docs/product/this-computers-key-on-remote-hosts.md`), and that
  connections from this computer sign in with it without asking for a password or passphrase.
- **Not added, asked for at the next connection**: the switch is on, and its line says the key is not added yet and
  that the next connection asks before adding it to the server.
- **Off**: the switch is off, and its line says that once it is on, the next connection asks before adding this
  computer's key to the server, and that once it is added, later connections sign in with it.

**Turning it off where the key is added asks first**, in a destructive confirmation titled **Turn off this
computer's key**, saying the key will be removed from the daemon, that its line is taken out of the server's authorized
keys and the private key removed from this computer, and that later connections ask for the password, or ask to paste
the private key for a device that signed in with pasted private key text before the key was added. Its
confirm button is **Turn off and remove**. Confirmed, the key is taken back and the switch turns off; cancelled, nothing
changes. Turning it off where nothing is added, and turning it on, ask nothing. A change that fails is an error
alert titled that this computer's key could not be changed. One that left the key's line on the server, or its private
key in the credential store, is done all the same and raises the alerts "Taking the key back" in
`docs/product/this-computers-key-on-remote-hosts.md` describes; so do a Remove and a save that take the key back.

### Adding a device

**Add remote device** — the sidebar header's **+**, the empty row or the empty state's button — shows a blank form in
the content area, headed **Add remote device**, with focus in its first field. Its **Save** saves the new device and
then shows it, once the list holds it. **Cancel** returns to the device shown before, or to the empty state. Leaving
the page drops the form, asking first once anything in it was changed.

### With none saved

With no remote device saved, the content area shows only the empty state, centred (see "The full panel" in
`docs/product/empty-states.md`): a server glyph, the heading **No remote devices yet**, as the page's heading, a line
saying that a remote device is another computer this application connects to over SSH, **Add remote device** as its
action, and a button-styled link, **SSH connection guide**, to the documentation site's direct SSH guide (see
"Links from the application" in `docs/product/documentation-site.md`).

## The form

The form holds the fields of a saved remote device, whose meaning and rules are in "Saved remote devices" in
`docs/product/remote-daemons.md`, in three cards:

- **Connection**: its heading row ends with **Fill in from connection details…** (see "Filling in from connection
  details" below). Then Name, then User, Host and SSH port in one row, which stacks where the content area is too
  narrow for it. The row mirrors under a right-to-left language, as any row of controls does; the fields' text stays
  left to right. User and SSH port are optional. The User placeholder says the default is the same as for `ssh`, and
  the SSH port placeholder shows 22. Host's description says it can be a host name from `~/.ssh/config`. A help tip
  beside its label, **About the host**, says that this computer must be able to reach it, and that where it cannot, an
  address from a VPN or a port mapping is used, with the port under SSH port, with a link, **Connecting from another
  network**, to the documentation site's guide on it (see "Links from the application" in
  `docs/product/documentation-site.md`); and that a blank User or SSH port takes the one in `~/.ssh/config`, and where
  it sets none, this computer's user name and port 22.
- **Sign-in**: the choice of how to sign in (see "Sign-in methods" in `docs/product/signing-in-to-remote-daemons.md`),
  with no label of its own over it, the card's title naming it: **Automatic**, **Password**, **Private key file** and
  **Private key text**, each with a line under it saying, in turn, that it signs in like `ssh`, through an SSH agent
  too; that the password is entered when connecting and never saved; that it signs in with the private key file given;
  and that the key is pasted when connecting and never saved. A new device's form ends the choice with **Key of a saved
  device** where a saved one has this computer's key added, and then a **Saved device** field with nothing chosen; Save
  with none chosen says to choose one (see "Starting from another device's key" in
  `docs/product/this-computers-key-on-remote-hosts.md`). With Private key file chosen, the **Private key file path**
  field follows, whose placeholder is `~/.ssh/id_ed25519`, the key a blank path stands for, with a **Browse** button at
  its end: it opens the system's open dialog, titled to choose a private key file and listing every file, where the
  field points (the folder it names, or the one holding the file it names, else their nearest existing folder), or at
  `~/.ssh` while the field is blank; the chosen file's path takes the field's place, and dismissing the dialog changes
  nothing. The button shows as busy while the dialog is open, and a dialog that cannot be opened raises an error alert
  titled that the file dialog could not be opened. For a device whose host has this computer's key added, a line in
  place of the choice says connections sign in with this computer's key, and that to use a password (private key text,
  for a device that signed in with it before the key) or a private key file instead the key is turned off (see "This
  computer's key" above).
- **Advanced** shows Path of octoboardd. The pinned host key follows for a saved device or when a new device's
  connection details supplied a fingerprint. Confirming **Clear fingerprint** removes it from the form and moves focus
  to **Save**. The change takes effect only when saved (see "Saved remote devices" in
  `docs/product/remote-daemons.md`).

Under the cards are **Save** and **Revert** for a saved device, and **Save** and **Cancel** for a new one.

- **Save** is available whenever the form would save something other than what is saved, and is disabled only while
  nothing is changed or while a save is under way. Two inputs that save the same count as no change: text is saved
  without the spaces around it, a host in brackets without them, a blank name as the host, the port as a number or, left
  blank, none, and a private key file's path only where Private key file is the way to sign in. A save that fails is
  an error alert titled that the remote device could not be saved, and leaves the form as it was. For a device whose
  key is added, a save the key cannot serve asks first, in the **Remove this computer's key** confirmation, whose
  Cancel keeps the changes in the form; agreed to, the save also takes the key back, which may take seconds, and focus
  then moves to the form's first field. Which saves ask is in "Changing a remote device whose key is added" in
  `docs/product/this-computers-key-on-remote-hosts.md`.
- **Revert** drops what was changed, and is disabled while nothing is or while a save is under way.
- **A field that was not changed follows the saved device** when that changes elsewhere — the host key pinned at a
  connection, the path of `octoboardd` saved from a question — and a changed field the saved device comes to match
  follows it again from then on. A field being edited is never overwritten.

**What is wrong with a field is said under it** (see "Errors under a field" in `docs/product/error-alerts.md`) once the
field was edited and then left, never merely because another control changed: a missing host, a host that ends in a port
(saying to enter only the host there, the port going under SSH port), and a port outside 1 to 65535. Pressing Save while anything is wrong saves nothing, says what is wrong under every such field, and moves focus
to the first of them.

### Filling in from connection details

**Fill in from connection details…**, a small button at the end of the Connection card's heading row, for a new device
and a saved one alike, opens the **Connection details** dialog. It holds one monospace text area, whose placeholder is
an example line and whose description says to run `octoboardd connection` on the server and paste what it prints, and
a **Paste** button at its end. **Fill in** fills the form from the line (what it fills is in "Saved remote devices" in
`docs/product/remote-daemons.md`) and closes the dialog; the form then holds those changes, not saved yet. Text that
is not connection details fills nothing: pressing Fill in says under the text area that these are not connection
details and to paste the whole line the command printed, and the dialog stays. **Cancel**, and the close button,
change nothing.

The **Paste** button is an icon button there only where the application can read the clipboard. It reads the
clipboard only when pressed, and puts the clipboard's text, without the spaces around it, in place of the text area's.
Its tooltip and name, **Paste**, turn to **Pasted** after a paste, which is also announced, and its icon to a check,
going back as a copy button's do (see "Copy buttons" in `docs/product/labels-and-tooltips.md`). A clipboard with no
text — empty, or holding only an image — pastes nothing and says nothing. A clipboard that cannot be read raises an
error alert titled that the connection details could not be pasted, saying the clipboard could not be read (see
"Recovery and unexpected errors" in `docs/product/error-alerts.md`). The private key dialog's Paste button (see "What a
connection asks or reports" in `docs/product/remote-daemons.md`) behaves the same, its failure titled that the private
key could not be pasted, and puts the clipboard's text in as it is.

## Connecting from the page

**Connect** connects to the device (see "Connecting" in `docs/product/remote-daemons.md`). One connection is made at a
time from the page: the pressed button shows that it is under way, and every other device's Connect and Open, in the
content area and in the rows' menus, is unavailable meanwhile. **Open** brings forward the window that shows that
daemon, or opens the browser at it again, and asks for nothing. A device changed while it is connected keeps Open where
it still names the same account and server, and is offered Connect otherwise (see "One window per daemon" in
`docs/product/remote-daemons.md`). Once connected, the daemon opens in a window of its own, in front, and the page stays
as it was.

What the connection asks or reports — a password, a host key to confirm, a failure — is a dialog over the main window
(see "What a connection asks or reports" in `docs/product/remote-daemons.md`). A connection started from the page goes
on when the page is left, or when the main window's page is loaded again; where it then has something to ask or report,
the page comes back to show it, unless a page's form holds changes not saved, when the dialog opens over the window as
it is.

## What is handed to the page

A question or a failure of a connection made from a menu's item for a saved daemon (see "Where remote devices are
reached from" in `docs/product/remote-daemons.md`) is handed to the page, and so is, when the notification of the
windows a launch could not bring back for a version mismatch is chosen, the version mismatch of each daemon still
marked then (see "Bringing remote windows back at launch" in `docs/product/remote-daemons.md`): the main
window is shown and focused, and
the page shows it, selecting its device — except while a page's form holds changes not saved, when its dialog opens over
the window with the page, and the device it shows, left as they are. What is handed over waits until the saved remote devices have been read, no
connection from the page is under way and none of the page's dialogs is open, and is then shown one at a time, in the
order it came; only the latest one of each saved daemon is kept. One for a daemon no longer saved is dropped, and so is
a question for a daemon that has been connected since; a failure is still shown.

## Without the local daemon

Remote connections do not go through the local daemon, so the page works while the main window has nothing from the
local daemon to show: while it connects to the daemon at launch, before anything has been read from it, and while
that first connection is not answered; on the screen for a daemon that could not start; and on the screen for a daemon
of another version, which takes the place of whatever the window showed. The main window then keeps its top bar, with
Back and Forward, and its rail, which holds only the Remote devices button: no workspaces, no New workspace and nothing of
the rail's bottom group, Settings included. The content panel shows the daemon's state where the panes would be (see
"The window chrome and the content panel" in `docs/product/window-layout.md`), with the connection banner as usual
while that first connection is not answered.

**A daemon lost once the window has shown what it read from it does not bring this frame back**: the window keeps the
workspaces, sessions and everything else it last read, with the connection banner along its bottom, while it reconnects
(see "Losing the daemon connection" in `docs/product/application-lifecycle.md`).

- **The page shows only when asked for**, by the Remote devices button, the menus' Remote Devices item or a question or
  failure handed to it; the brief connecting at launch never shows it.
- **Back from the page returns to the daemon's state**, whichever of those states it is.
- **A page opened while the local daemon could not be used is left once it can**, and the window shows its workspaces,
  unless its form holds changes not saved: the page then stays, as one opened while the daemon could be used.
- **A page opened while the local daemon could be used stays** when the daemon becomes unusable, and again when it
  becomes usable, with the form as it was.

## Keyboard and assistive technology

- **Opening the page moves keyboard focus into it**, once the saved remote devices have been read: to a new device's
  first field while one is being added, otherwise to the page's first control. It does not while a dialog is open, nor
  where focus is already in the page, nor while the narrow window's drawer is open over it, where focus moves in once
  the drawer closes. A page opened with the mouse shows no focus ring there.
- **The content area is a region of its own** in the `F6` cycle, right after the sidebar (see "Moving focus between
  regions with F6" in `docs/product/moving-focus-between-regions.md`), named by the page's heading: the device's name,
  Add remote device, or the empty state's heading. Where the window would hand focus to the conversation view, it hands it to
  the page.
- **Each button and menu is named with its daemon**: "Connect to Staging", "Open Staging", "Remove Staging", and the
  row's ⋮ "Actions for remote device Staging". A row is named by the daemon's name and, where it is connected, the
  state its glyph shows. Tapping the glyph selects the row.
- **Focus mode's shortcuts do nothing** while the page shows (see "The focus mode shortcuts" in
  `docs/product/focus-mode.md`).
